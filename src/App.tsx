import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AuditLogEntry,
  AutoBackupSettings,
  AutoBackupSnapshotRecord,
  AutoBackupTriggerReason,
  BackupEnvelope,
  Category,
  CloudSyncConfig,
  CustomerProfile,
  DeliveryInfo,
  DiscountRule,
  DiskAutoBackupStatus,
  EmailBackupConfig,
  ExpenseCategory,
  ExpenseEntry,
  FloorTable,
  KdsStatus,
  KdsTicket,
  KotStation,
  MenuItem,
  NavTab,
  Order,
  OrderItem,
  OrderType,
  PaymentMethod,
  PaymentSplit,
  PrinterSettings,
  PrintStationConfig,
  RemotePrintJob,
  RemotePrintJobType,
  ShiftClosingSummary,
  ShiftOpeningPayments,
  ShopConfig,
  ShopDatabase,
  ShopLicenseState,
  StaffUser,
  StockAdjustmentEntry,
  StockAdjustmentReason,
} from './types/pos';
import {
  applyKdsAutoServeSweep,
  computeCartTotals,
  createBackupEnvelope,
  deductInventoryForOrder,
  formatKitchenKotText,
  getAllowedTabsForRole,
  getBusinessDateKey,
  hasPermission,
  restockInventoryForOrder,
  roundMoney,
} from './core/posEngine';
import {
  dispatchThermalPrintJob,
  loadDevicePrintStationConfig,
  resolveEffectiveKotPrinter,
  saveDevicePrintStationConfig,
} from './services/printerService';
import {
  DEFAULT_AUTO_BACKUP_SETTINGS,
  deriveShopWebsiteSlug,
  getActiveShopId,
  getConnectedTerminalShopId,
  getRegisteredShops,
  hasLocalShopDatabase,
  loadShopDatabase,
  loadShopDatabaseFromIdb,
  registerShopEntry,
  saveAutoBackupSnapshot,
  saveShopDatabase,
  setActiveShopId,
  setConnectedTerminalShopId,
  storageKey,
  type ShopRegistryEntry,
} from './services/storageService';
import { createNewShopDatabase } from './services/seedData';
import {
  getLinkedBackupStatus,
  linkBackupDirectory,
  pullSnapshotFromCloud,
  pushSnapshotToCloud,
  runAutomaticBackupCycle,
  writeSilentDiskBackup,
} from './services/backupService';
import { playPosBeep, setPosSoundEnabled } from './services/soundService';
import { GoogleAuthProvider, onAuthStateChanged, signInWithCredential, type User } from 'firebase/auth';
import { firebaseAuth, signInWithGooglePopup } from './firebase';
import {
  applyShopVaultToDatabase,
  buildRestorableEnvelopeFromCloudBackup,
  claimRemotePrintJob,
  enqueueRemotePrintJob,
  fetchCloudBackupSnapshots,
  fetchLatestAndroidRelease,
  fetchShopVaultByKeyHash,
  mergeBackupEnvelopeIntoDatabase,
  subscribeLatestShopCloudBackup,
  subscribePendingRemotePrintJobs,
  subscribeRecentRemotePrintJobs,
  subscribeToShopWebOrders,
  syncCatalogAndStorefrontToFirestore,
  syncShopToFirestore,
  updateRemotePrintJobStatus,
  updateWebOrderStatus,
  upsertShopVaultSnapshot,
  type AndroidReleaseManifest,
  type WebOrderRecord,
} from './services/firebaseSyncService';
import { CURRENT_POS_APK_VERSION_CODE } from './config/appVersion';
import {
  buildAutoLandedPosOrderAndTickets,
  type IncomingExternalOrder,
} from './services/whatsappOrderService';
import { formatMoney } from './core/posEngine';
import { AuthEntryScreen, type ConnectedShopHint } from './components/AuthEntryScreen';
import { AppShell } from './components/AppShell';
import { PosTerminalView } from './components/PosTerminalView';
import { FloorTablesView } from './components/FloorTablesView';
import { KdsBoardView } from './components/KdsBoardView';
import { OrdersAnalyticsView } from './components/OrdersAnalyticsView';
import { InventoryMenuView } from './components/InventoryMenuView';
import { ShiftExpensesView } from './components/ShiftExpensesView';
import { CustomersLoyaltyView } from './components/CustomersLoyaltyView';
import { PrintersRoutingView } from './components/PrintersRoutingView';
import { BackupSyncView } from './components/BackupSyncView';
import { SettingsUsersView } from './components/SettingsUsersView';
import { RemoteAnalyticsPortal } from './components/RemoteAnalyticsPortal';
import { StorefrontWebsiteView } from './components/StorefrontWebsiteView';
import { WebsiteSetupModal } from './components/WebsiteSetupModal';
import { LicenseActivationGate } from './components/LicenseActivationGate';
import { MasterLicensePortal } from './components/MasterLicensePortal';
import { ShopWebsiteQrModal } from './components/ShopWebsiteQrModal';
import { MobileAuthBridgeView } from './components/MobileAuthBridgeView';
import {
  activateShopLicense,
  isMasterLicenseProvider,
  isShopLicenseValid,
  resolveAndActivateShopByNameAndKey,
  verifyExistingShopLicenseInCloud,
} from './services/licenseService';

function createAuditEntry(
  user: StaffUser,
  action: AuditLogEntry['action'],
  details: string
): AuditLogEntry {
  return {
    id: `aud-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    timestamp: new Date().toISOString(),
    user_id: user.id,
    user_name: user.name,
    role: user.role,
    action,
    details,
  };
}

// --- Remote print relay: persisted de-duplication -------------------------
// The processed-job set must survive reloads, otherwise every still-'pending'
// job replays and ghost-prints each time the app restarts.
const PROCESSED_PRINT_JOBS_STORAGE_KEY = 'trivox_pos_processed_print_jobs_v1';
const MAX_PROCESSED_PRINT_JOB_IDS = 300;
/** Jobs older than this are expired instead of printed (stuck queue entries). */
const PRINT_JOB_MAX_AGE_MS = 60 * 60 * 1000;

function loadProcessedPrintJobIds(): Set<string> {
  if (typeof window === 'undefined') return new Set();
  try {
    const raw = window.localStorage.getItem(PROCESSED_PRINT_JOBS_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((id): id is string => typeof id === 'string'));
  } catch {
    return new Set();
  }
}

let processedPrintJobIdsCache: Set<string> | null = null;
function getProcessedPrintJobIds(): Set<string> {
  if (!processedPrintJobIdsCache) {
    processedPrintJobIdsCache = loadProcessedPrintJobIds();
  }
  return processedPrintJobIdsCache;
}

function persistProcessedPrintJobIds(ids: Set<string>): void {
  if (typeof window === 'undefined') return;
  try {
    const all = Array.from(ids);
    window.localStorage.setItem(
      PROCESSED_PRINT_JOBS_STORAGE_KEY,
      JSON.stringify(all.slice(-MAX_PROCESSED_PRINT_JOB_IDS))
    );
  } catch {
    // ignore storage quota errors — de-duplication degrades to in-memory only
  }
}

function computeOperationalFingerprint(target: ShopDatabase): string {
  return JSON.stringify({
    shopId: target.shop.shop_id,
    name: target.shop.name,
    branch: target.shop.branch,
    city: target.shop.city,
    address: target.shop.address,
    phone: target.shop.phone,
    ntnTaxId: target.shop.ntnTaxId,
    tagline: target.shop.tagline,
    currency: target.shop.currency,
    taxRate: target.shop.taxRate,
    taxMode: target.shop.taxMode,
    serviceChargePercent: target.shop.serviceChargePercent,
    deliveryFee: target.shop.deliveryFee,
    defaultPackagingFee: target.shop.defaultPackagingFee,
    deliveryZones: target.shop.deliveryZones,
    openingTime: target.shop.openingTime,
    closingTime: target.shop.closingTime,
    kdsAutoServeMinutes: target.shop.kdsAutoServeMinutes,
    autoLockMinutes: target.shop.autoLockMinutes,
    requirePinOnStaffTap: target.shop.requirePinOnStaffTap,
    hideQuickLoginOnLock: target.shop.hideQuickLoginOnLock,
    loyaltyEarnRate: target.shop.loyaltyEarnRate,
    loyaltyPointValue: target.shop.loyaltyPointValue,
    receiptHeader: target.shop.receiptHeader,
    receiptFooter: target.shop.receiptFooter,
    showLogoOnReceipt: target.shop.showLogoOnReceipt,
    logoDataUrl: target.shop.logoDataUrl,
    customBillQrValue: target.shop.customBillQrValue,
    customBillQrLabel: target.shop.customBillQrLabel,
    customBillQrImageDataUrl: target.shop.customBillQrImageDataUrl,
    websitePublished: target.shop.websitePublished,
    websiteSlug: target.shop.websiteSlug,
    websiteCustomDomain: target.shop.websiteCustomDomain,
    billPartnerDomain: target.shop.billPartnerDomain,
    categories: target.categories,
    menuItems: target.menuItems.map((m) => [
      m.id,
      m.name,
      m.categoryId,
      m.sku,
      m.barcode,
      m.price,
      m.costPrice,
      m.available,
      m.trackStock,
      m.stockQty,
      m.variants,
      m.modifiers,
    ]),
    tables: target.tables.map((t) => [t.id, t.name, t.zone, t.seats, t.status, t.shape]),
    orders: target.orders.map((o) => [
      o.id,
      o.status,
      o.grandTotal,
      o.paidTotal,
      o.items.length,
      o.settledAt,
      o.refundedAt,
    ]),
    expenses: target.expenses.map((e) => [e.id, e.amount, e.category, e.description]),
    shifts: target.shifts.map((s) => [s.id, s.status, s.cashPayouts, s.closedAt, s.variance]),
    customers: target.customers.map((c) => [
      c.id,
      c.phone,
      c.orderCount,
      c.loyaltyPoints,
      c.totalSpend,
    ]),
    nextTokenNumber: target.nextTokenNumber,
    nextOrderSeq: target.nextOrderSeq,
  });
}

export default function App() {
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    if (typeof window !== 'undefined') {
      const saved = window.localStorage.getItem('butterpos_ui_theme');
      if (saved === 'dark' || saved === 'light') return saved;
    }
    return 'light';
  });

  const [soundEnabled, setSoundEnabled] = useState<boolean>(() => {
    if (typeof window !== 'undefined') {
      const saved = window.localStorage.getItem('butterpos_ui_sound');
      if (saved === 'false') return false;
    }
    return true;
  });

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.classList.toggle('dark', theme === 'dark');
      window.localStorage.setItem('butterpos_ui_theme', theme);
    }
  }, [theme]);

  useEffect(() => {
    setPosSoundEnabled(soundEnabled);
    if (typeof window !== 'undefined') {
      window.localStorage.setItem('butterpos_ui_sound', String(soundEnabled));
    }
  }, [soundEnabled]);

  const [shops, setShops] = useState<ShopRegistryEntry[]>(() => getRegisteredShops());
  const [connectedShopId, setConnectedShopIdState] = useState<string | null>(() => {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      if (params.get('autostart') === '1') {
        return getActiveShopId();
      }
    }
    const stored = getConnectedTerminalShopId();
    return stored && hasLocalShopDatabase(stored) ? stored : null;
  });
  const [activeShopId, setActiveShopIdState] = useState<string>(() => {
    const stored = getConnectedTerminalShopId();
    if (stored && hasLocalShopDatabase(stored)) {
      setActiveShopId(stored);
      return stored;
    }
    return getActiveShopId();
  });
  const [db, setDb] = useState<ShopDatabase>(() => loadShopDatabase(activeShopId));
  const [justConnectedHint, setJustConnectedHint] = useState<ConnectedShopHint | null>(null);
  const [currentUser, setCurrentUser] = useState<StaffUser | null>(() => {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      if (params.get('autostart') === '1') {
        const initialDb = loadShopDatabase(getActiveShopId());
        return initialDb.users.find((u) => u.role === 'owner' && u.active) || initialDb.users[0] || null;
      }
    }
    return null;
  });

  const [activeTab, setActiveTab] = useState<NavTab>('pos');
  const [activeTableOrderId, setActiveTableOrderId] = useState<string | undefined>(undefined);
  const [preselectedFloorTable, setPreselectedFloorTable] = useState<
    { tableId: string; guests?: number } | undefined
  >(undefined);
  const [pendingCreateBarcode, setPendingCreateBarcode] = useState<string | null>(null);
  const [pendingReorderItems, setPendingReorderItems] = useState<OrderItem[] | null>(null);
  const [diskStatus, setDiskStatus] = useState<DiskAutoBackupStatus>({
    linked: false,
    supported: false,
    lastFiles: [],
  });

  const [portalMode, setPortalMode] = useState<'terminal' | 'remote_analytics' | 'website'>(() => {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      if (params.get('mode') === 'analytics') return 'remote_analytics';
      if (params.get('website') || params.get('site')) return 'website';
    }
    return 'terminal';
  });
  const [websiteShopParam, setWebsiteShopParam] = useState<string | undefined>(() => {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      return params.get('website') || params.get('site') || undefined;
    }
    return undefined;
  });
  const [lockedWebsiteMode, setLockedWebsiteMode] = useState<boolean>(() => {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      return Boolean(params.get('website') || params.get('site'));
    }
    return false;
  });
  const [embedWebsiteMode] = useState<boolean>(() => {
    if (typeof window !== 'undefined') {
      return new URLSearchParams(window.location.search).get('embed') === '1';
    }
    return false;
  });
  const [showWebsiteSetupModal, setShowWebsiteSetupModal] = useState(false);
  const [showMasterLicensePortal, setShowMasterLicensePortal] = useState(false);
  const [showShopQrModal, setShowShopQrModal] = useState(false);
  const [cloudUser, setCloudUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [webOrders, setWebOrders] = useState<WebOrderRecord[]>([]);
  const [pendingExternalOrders, setPendingExternalOrders] = useState<IncomingExternalOrder[]>([]);
  const [autoLandBanner, setAutoLandBanner] = useState<{
    id: string;
    text: string;
    source: 'website' | 'whatsapp';
  } | null>(null);
  const [showWebOrdersModal, setShowWebOrdersModal] = useState(false);
  const [printStation, setPrintStation] = useState<PrintStationConfig>(() =>
    loadDevicePrintStationConfig()
  );
  const [remotePrintJobs, setRemotePrintJobs] = useState<RemotePrintJob[]>([]);
  const [printRelayBanner, setPrintRelayBanner] = useState<string | null>(null);
  const [latestAndroidRelease, setLatestAndroidRelease] =
    useState<AndroidReleaseManifest | null>(null);
  const [, setWebsiteSyncState] = useState<
    'idle' | 'syncing' | 'synced' | 'error'
  >('idle');
  const [, setLastWebsiteSyncAt] = useState<string | undefined>(undefined);

  const lastActivityRef = useRef<number>(Date.now());
  const lastSyncedCatalogFingerprintRef = useRef<string>('');
  const lastServerIntegrationFingerprintRef = useRef<string>('');
  const lastOperationalPushFingerprintRef = useRef<string>('');
  const lastGoogleMergeTagRef = useRef<string>('');
  const lastLicenseVerifiedTagRef = useRef<string>('');
  const landedExternalIdsRef = useRef<Set<string>>(new Set());
  const processedPrintJobIdsRef = useRef<Set<string>>(getProcessedPrintJobIds());
  const bannerTimerRef = useRef<number | null>(null);
  const printBannerTimerRef = useRef<number | null>(null);
  const dbRef = useRef<ShopDatabase>(db);
  dbRef.current = db;

  const [mobileAuthBridgeMode] = useState<boolean>(() => {
    if (typeof window !== 'undefined') {
      return new URLSearchParams(window.location.search).get('mobileAuth') === '1';
    }
    return false;
  });

  useEffect(() => {
    const unsub = onAuthStateChanged(firebaseAuth, (user) => {
      setCloudUser(user);
      setAuthReady(true);
    });
    if (typeof window !== 'undefined' && window.TrivoxAndroidAuth?.consumePendingAuthUrl) {
      const pendingUrl = window.TrivoxAndroidAuth.consumePendingAuthUrl();
      if (pendingUrl) {
        const hashPart = pendingUrl.includes('#') ? pendingUrl.split('#')[1] : '';
        const params = new URLSearchParams(hashPart);
        const idToken = params.get('id_token') || undefined;
        const accessToken = params.get('access_token') || undefined;
        if (idToken || accessToken) {
          const cred = GoogleAuthProvider.credential(idToken, accessToken);
          void signInWithCredential(firebaseAuth, cred).catch(() => {
            // Ignored; user can retry sign-in
          });
        }
      }
    }
    void fetchLatestAndroidRelease().then((rel) => {
      if (rel) setLatestAndroidRelease(rel);
    });
    return unsub;
  }, []);

  // Offline safety net: restore a shop from the IndexedDB mirror when
  // localStorage lost it (quota pressure, private browsing, cleared site data).
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const registry = getRegisteredShops();
        for (const entry of registry) {
          try {
            if (window.localStorage.getItem(storageKey(entry.shop_id, 'shop'))) continue;
            const snapshot = await loadShopDatabaseFromIdb(entry.shop_id);
            if (!snapshot || cancelled) continue;
            saveShopDatabase(snapshot);
            if (entry.shop_id === activeShopId && !cancelled) {
              setDb(snapshot);
            }
          } catch {
            // Continue recovering the remaining shops
          }
        }
      } catch {
        // Registry unavailable — nothing to recover
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activeShopId]);

  // Surface local-storage quota failures so the cashier can free space / back up.
  useEffect(() => {
    const onStorageIssue = (e: Event) => {
      const detail = (e as CustomEvent<{ collections?: string[] }>).detail;
      const cols = Array.isArray(detail?.collections) && detail.collections.length
        ? detail.collections.join(', ')
        : 'data';
      setPrintRelayBanner(
        `Storage full: ${cols} could not be saved on this device. Free up device space and export a backup now.`
      );
      if (printBannerTimerRef.current) {
        window.clearTimeout(printBannerTimerRef.current);
      }
      printBannerTimerRef.current = window.setTimeout(() => setPrintRelayBanner(null), 12000);
    };
    window.addEventListener('trivox:storage-partial-failure', onStorageIssue);
    return () => window.removeEventListener('trivox:storage-partial-failure', onStorageIssue);
  }, []);

  const isProviderAdmin = isMasterLicenseProvider(cloudUser);

  // Cloud print relay (mobile → counter tablet) only exists over Google cloud.
  // Without it every print must still go out locally from this device.
  const canRelayPrints = Boolean(cloudUser?.emailVerified && connectedShopId);

  // Deterministic catalog/price/category/storefront fingerprint for live website auto-sync
  const catalogSyncFingerprint = useMemo(
    () =>
      JSON.stringify({
        shopId: db.shop.shop_id,
        name: db.shop.name,
        tagline: db.shop.tagline,
        branch: db.shop.branch,
        city: db.shop.city,
        currency: db.shop.currency,
        taxRate: db.shop.taxRate,
        taxMode: db.shop.taxMode,
        deliveryFee: db.shop.deliveryFee,
        businessType: db.shop.businessType,
        website: db.shop.website,
        websiteCustomDomain: db.shop.websiteCustomDomain,
        websiteSlug: db.shop.websiteSlug,
        websiteHeadline: db.shop.websiteHeadline,
        websiteAccent: db.shop.websiteAccent,
        websiteWhatsapp: db.shop.websiteWhatsapp,
        websiteAllowTakeaway: db.shop.websiteAllowTakeaway,
        websiteAllowDelivery: db.shop.websiteAllowDelivery,
        billPartnerDomain: db.shop.billPartnerDomain,
        websitePublished: db.shop.websitePublished,
        categories: db.categories.map((c) => [c.id, c.name, c.sortOrder, c.kotStation]),
        menuItems: db.menuItems.map((m) => [
          m.id,
          m.name,
          m.categoryId,
          m.sku,
          m.barcode,
          m.price,
          m.unit,
          m.available,
          m.variants.map((v) => [v.id, v.name, v.priceOverride]),
        ]),
      }),
    [db.shop, db.categories, db.menuItems]
  );

  // Automatic debounced upload/update of POS items, prices & categories whenever connected to website
  useEffect(() => {
    if (
      !authReady ||
      !cloudUser ||
      !cloudUser.emailVerified ||
      !db.shop.websitePublished ||
      !isShopLicenseValid(db.shop).valid
    ) {
      return;
    }
    if (lastSyncedCatalogFingerprintRef.current === catalogSyncFingerprint) {
      return;
    }

    const timer = window.setTimeout(async () => {
      setWebsiteSyncState('syncing');
      try {
        const res = await syncCatalogAndStorefrontToFirestore(db, cloudUser);
        lastSyncedCatalogFingerprintRef.current = catalogSyncFingerprint;
        setWebsiteSyncState('synced');
        setLastWebsiteSyncAt(res.syncedAt);
      } catch {
        setWebsiteSyncState('error');
      }
    }, 1200);

    return () => window.clearTimeout(timer);
  }, [authReady, cloudUser, db, catalogSyncFingerprint]);

  // Sync catalog & website/WhatsApp settings to Express integration webhook server (works without Google login)
  const serverIntegrationFingerprint = useMemo(
    () =>
      JSON.stringify({
        catalogSyncFingerprint,
        websiteAddress: db.shop.websiteAddress,
        whatsappBusinessNumber: db.shop.whatsappBusinessNumber,
        whatsappPhoneNumberId: db.shop.whatsappPhoneNumberId,
        whatsappVerifyToken: db.shop.whatsappVerifyToken,
        autoLandOnlineOrders: db.shop.autoLandOnlineOrders,
      }),
    [
      catalogSyncFingerprint,
      db.shop.websiteAddress,
      db.shop.whatsappBusinessNumber,
      db.shop.whatsappPhoneNumberId,
      db.shop.whatsappVerifyToken,
      db.shop.autoLandOnlineOrders,
    ]
  );

  useEffect(() => {
    if (!isShopLicenseValid(db.shop).valid) return;
    if (lastServerIntegrationFingerprintRef.current === serverIntegrationFingerprint) return;

    const timer = window.setTimeout(async () => {
      try {
        const res = await fetch('/api/integrations/register-shop', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            shopId: db.shop.shop_id,
            shopName: db.shop.name,
            websiteSlug: db.shop.websiteSlug || deriveShopWebsiteSlug(db.shop.name, db.shop.shop_id),
            websiteAddress: db.shop.websiteAddress || db.shop.website || '',
            websiteCustomDomain: db.shop.websiteCustomDomain || '',
            websiteWebhookToken: db.shop.websiteWebhookToken,
            whatsappBusinessNumber: db.shop.whatsappBusinessNumber || db.shop.websiteWhatsapp || '',
            whatsappPhoneNumberId: db.shop.whatsappPhoneNumberId || '',
            whatsappVerifyToken: db.shop.whatsappVerifyToken || '',
            autoLandOnlineOrders: db.shop.autoLandOnlineOrders !== false,
            currency: db.shop.currency,
            taxRate: db.shop.taxRate,
            taxMode: db.shop.taxMode,
            deliveryFee: db.shop.deliveryFee || 0,
            categories: db.categories,
            menuItems: db.menuItems,
          }),
        });
        if (res.ok) {
          lastServerIntegrationFingerprintRef.current = serverIntegrationFingerprint;
        }
      } catch {
        // Ignore offline/static hosting environments
      }
    }, 900);

    return () => window.clearTimeout(timer);
  }, [db, serverIntegrationFingerprint]);

  // Sync Layer 2 disk folder status when shop switches
  useEffect(() => {
    getLinkedBackupStatus(activeShopId).then(setDiskStatus);
  }, [activeShopId]);

  // Persist database whenever it updates
  const commitDb = useCallback((updater: (prev: ShopDatabase) => ShopDatabase) => {
    setDb((prev) => {
      const next = updater(prev);
      saveShopDatabase(next);
      return next;
    });
  }, []);

  // Re-verify active shop license against Firestore when online so remote revocations/extensions apply
  useEffect(() => {
    if (!db.shop.license) {
      return;
    }
    const verifyTag = `${db.shop.shop_id}:${db.shop.license.keyHash}:${cloudUser?.uid || 'anon'}`;
    if (lastLicenseVerifiedTagRef.current === verifyTag) {
      return;
    }
    lastLicenseVerifiedTagRef.current = verifyTag;

    let cancelled = false;
    void verifyExistingShopLicenseInCloud(db.shop, cloudUser).then((nextLicense) => {
      if (cancelled || !nextLicense) return;
      const cur = db.shop.license;
      if (
        !cur ||
        cur.status !== nextLicense.status ||
        cur.expiresAt !== nextLicense.expiresAt ||
        cur.plan !== nextLicense.plan
      ) {
        commitDb((prev) => ({
          ...prev,
          shop: {
            ...prev.shop,
            license: nextLicense,
          },
          auditLogs: [
            {
              id: `aud-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              timestamp: new Date().toISOString(),
              user_id: 'system',
              user_name: 'License Server',
              role: 'owner',
              action: nextLicense.status === 'active' ? 'LICENSE_ACTIVATED' : 'LICENSE_REVOKED',
              details: `Cloud license check updated status to ${nextLicense.status.toUpperCase()} (expires ${nextLicense.expiresAt})`,
            },
            ...prev.auditLogs,
          ],
        }));
      }
    });

    return () => {
      cancelled = true;
    };
  }, [authReady, cloudUser, db.shop, commitDb]);

  const autoLandIncomingExternalOrder = useCallback(
    (incoming: IncomingExternalOrder, forceAccept = false) => {
      const currentDb = dbRef.current;
      if (incoming.shopId && incoming.shopId !== currentDb.shop.shop_id) return;

      const ackServerOrder = (orderId: string) => {
        fetch('/api/integrations/orders/ack', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ shopId: currentDb.shop.shop_id, orderId }),
        }).catch(() => {
          // Non-blocking ack
        });
      };

      if (
        landedExternalIdsRef.current.has(incoming.id) ||
        currentDb.orders.some((o) => o.externalOrderId === incoming.id)
      ) {
        ackServerOrder(incoming.id);
        return;
      }

      if (!forceAccept && currentDb.shop.autoLandOnlineOrders === false) {
        setPendingExternalOrders((prev) =>
          prev.some((p) => p.id === incoming.id) ? prev : [incoming, ...prev]
        );
        playPosBeep('web_order');
        return;
      }

      landedExternalIdsRef.current.add(incoming.id);
      let builtOrderNumber = '';
      let builtOrderId = '';
      let builtTickets: KdsTicket[] = [];

      commitDb((prev) => {
        if (prev.orders.some((o) => o.externalOrderId === incoming.id)) {
          return prev;
        }
        const built = buildAutoLandedPosOrderAndTickets({
          shop: prev.shop,
          categories: prev.categories,
          menuItems: prev.menuItems,
          printers: prev.printers,
          incomingOrder: incoming,
          nextOrderSeq: prev.nextOrderSeq,
          nextTokenNumber: prev.nextTokenNumber,
        });
        builtOrderNumber = built.order.orderNumber;
        builtOrderId = built.order.id;
        builtTickets = built.kdsTickets;

        const actor: StaffUser = currentUser || {
          id: 'system',
          name: incoming.source === 'whatsapp' ? 'WhatsApp Auto-Order' : 'Website Auto-Order',
          username: 'auto-order',
          password: '',
          pin: '',
          role: 'cashier',
          active: true,
        };

        return {
          ...prev,
          orders: [built.order, ...prev.orders],
          kdsTickets: [...built.kdsTickets, ...prev.kdsTickets],
          nextOrderSeq: built.nextOrderSeq,
          nextTokenNumber: built.nextTokenNumber,
          auditLogs: [
            createAuditEntry(
              actor,
              'ORDER_KOT_SENT',
              `Auto-landed ${incoming.source === 'whatsapp' ? 'WhatsApp' : 'Website'} order ${built.order.orderNumber} (${built.order.items.length} item(s)) directly to POS & Kitchen`
            ),
            ...prev.auditLogs,
          ],
        };
      });

      setPendingExternalOrders((prev) => prev.filter((p) => p.id !== incoming.id));
      ackServerOrder(incoming.id);

      if (builtOrderNumber) {
        playPosBeep('web_order');
        const sourceLabel = incoming.source === 'whatsapp' ? 'WhatsApp' : 'Website';
        setAutoLandBanner({
          id: builtOrderId || incoming.id,
          source: incoming.source,
          text: `${sourceLabel} Order ${builtOrderNumber} (${incoming.customerName}) auto-landed in POS & Kitchen!`,
        });
        if (bannerTimerRef.current) {
          window.clearTimeout(bannerTimerRef.current);
        }
        bannerTimerRef.current = window.setTimeout(() => {
          setAutoLandBanner(null);
        }, 10000);

        if (currentDb.printers.kotPrinter.autoPrintOnAction && builtTickets.length > 0) {
          const kotDevice = resolveEffectiveKotPrinter(currentDb.printers);
          const combinedKot = builtTickets
            .map((t) => formatKitchenKotText(t, currentDb.shop))
            .join('\n\n');
          void dispatchThermalPrintJob(kotDevice, 'kitchen_kot', combinedKot).catch(() => {
            // Non-blocking KOT print
          });
        }
      }
    },
    [commitDb, currentUser]
  );

  // Real-time SSE stream + fallback polling for external Website & WhatsApp orders (works even without Google login)
  useEffect(() => {
    const licenseOk = isShopLicenseValid(db.shop).valid;
    if (!licenseOk || !db.shop.shop_id) return;

    const shopId = db.shop.shop_id;
    let es: EventSource | null = null;
    if (typeof EventSource !== 'undefined') {
      es = new EventSource(`/api/integrations/orders/stream?shopId=${encodeURIComponent(shopId)}`);
      es.addEventListener('new_order', (evt) => {
        try {
          const incoming = JSON.parse((evt as MessageEvent).data) as IncomingExternalOrder;
          if (incoming && incoming.id) {
            autoLandIncomingExternalOrder(incoming);
          }
        } catch {
          // Ignore malformed SSE payload
        }
      });
    }

    const pollPending = async () => {
      try {
        const res = await fetch(`/api/integrations/orders/pending?shopId=${encodeURIComponent(shopId)}`);
        if (!res.ok) return;
        const data = await res.json();
        const list = Array.isArray(data?.orders) ? (data.orders as IncomingExternalOrder[]) : [];
        for (const ord of list) {
          autoLandIncomingExternalOrder(ord);
        }
      } catch {
        // Ignore network errors
      }
    };
    void pollPending();
    const interval = window.setInterval(pollPending, 12000);

    return () => {
      es?.close();
      window.clearInterval(interval);
    };
  }, [db.shop.shop_id, db.shop.license?.keyHash, autoLandIncomingExternalOrder]);

  // Firestore storefront web orders listener -> auto-land directly into POS when active
  useEffect(() => {
    const licenseOk = isShopLicenseValid(db.shop).valid;
    if (!authReady || !cloudUser || !db.shop.websitePublished || !licenseOk) {
      setWebOrders([]);
      return;
    }
    const unsub = subscribeToShopWebOrders(db.shop.shop_id, cloudUser, (nextOrders) => {
      const pending = nextOrders.filter((w) => w.status === 'pending');
      if (dbRef.current.shop.autoLandOnlineOrders !== false) {
        for (const wo of pending) {
          const converted: IncomingExternalOrder = {
            id: `fs_${wo.orderId}`,
            shopId: dbRef.current.shop.shop_id,
            source: 'website',
            orderType: wo.orderType || 'takeaway',
            customerName: wo.customerName || 'Website Customer',
            customerPhone: wo.customerPhone || '',
            deliveryAddress: wo.deliveryAddress,
            orderNote: wo.note,
            items: wo.items.map((it) => ({
              menuItemId: it.itemId,
              name: it.name,
              quantity: it.quantity,
              unitPrice: it.unitPrice,
            })),
            createdAt: new Date().toISOString(),
          };
          autoLandIncomingExternalOrder(converted);
          void updateWebOrderStatus(dbRef.current.shop.shop_id, wo.orderId, 'accepted');
        }
        setWebOrders(nextOrders.filter((w) => w.status !== 'pending'));
      } else {
        setWebOrders(nextOrders);
      }
    });
    return unsub;
  }, [authReady, cloudUser, db.shop.shop_id, db.shop.websitePublished, autoLandIncomingExternalOrder]);

  const handleApplyShopLicense = useCallback(
    (license: ShopLicenseState) => {
      lastLicenseVerifiedTagRef.current = `${db.shop.shop_id}:${license.keyHash}:${cloudUser?.uid || ''}`;
      commitDb((prev) => ({
        ...prev,
        shop: {
          ...prev.shop,
          license,
        },
        auditLogs: [
          {
            id: `aud-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            timestamp: new Date().toISOString(),
            user_id: currentUser?.id || 'system',
            user_name: currentUser?.name || 'License Activation',
            role: currentUser?.role || 'owner',
            action: 'LICENSE_ACTIVATED',
            details: `Activated ${license.plan} license (${license.keyPreview}) for ${prev.shop.shop_id}, valid until ${license.expiresAt}`,
          },
          ...prev.auditLogs,
        ],
      }));
    },
    [commitDb, currentUser, db.shop.shop_id, cloudUser?.uid]
  );

  // Ensure role always lands on an allowed tab
  useEffect(() => {
    if (!currentUser) return;
    const allowed = getAllowedTabsForRole(currentUser.role);
    if (!allowed.includes(activeTab)) {
      setActiveTab(allowed[0]);
    }
  }, [currentUser, activeTab]);

  // Idle Auto-Lock Timer
  useEffect(() => {
    if (!currentUser || db.shop.autoLockMinutes <= 0) return;
    const resetActivity = () => {
      lastActivityRef.current = Date.now();
    };
    window.addEventListener('pointerdown', resetActivity);
    window.addEventListener('keydown', resetActivity);
    const interval = setInterval(() => {
      const idleMs = Date.now() - lastActivityRef.current;
      if (idleMs >= db.shop.autoLockMinutes * 60000) {
        setCurrentUser(null);
      }
    }, 15000);
    return () => {
      window.removeEventListener('pointerdown', resetActivity);
      window.removeEventListener('keydown', resetActivity);
      clearInterval(interval);
    };
  }, [currentUser, db.shop.autoLockMinutes]);

  const triggerAutoBackups = useCallback(
    async (
      snapshotDb: ShopDatabase,
      orderEvent?: { event: string; order: Order },
      reason: AutoBackupTriggerReason = 'settlement'
    ) => {
      const cfg = snapshotDb.autoBackup ?? DEFAULT_AUTO_BACKUP_SETTINGS;
      if (!cfg.enabled) return null;
      if (reason === 'settlement' && !cfg.backupOnSettlement) return null;
      if (reason === 'shift_open' && cfg.backupOnShiftOpen === false) return null;
      if (reason === 'shift_close' && !cfg.backupOnShiftClose) return null;
      if (reason === 'catalog_change' && cfg.backupOnCatalogChange === false) return null;
      if (reason === 'app_hide' && cfg.backupOnAppHide === false) return null;

      const res = await runAutomaticBackupCycle(snapshotDb, {
        reason,
        orderEvent,
        cloudUser,
      });

      if (res.skippedUnchanged) {
        return res;
      }

      if (res.diskWritten) {
        setDiskStatus((prev) => ({
          ...prev,
          linked: true,
          lastWrittenAt: res.at,
          lastFiles: res.diskFiles,
        }));
      }

      setDb((prev) => {
        if (prev.shop.shop_id !== snapshotDb.shop.shop_id) return prev;
        const prevAuto = prev.autoBackup ?? DEFAULT_AUTO_BACKUP_SETTINGS;
        const offlineNow = typeof navigator !== 'undefined' && navigator.onLine === false;
        const cloudFailed = Boolean(
          (res.cloudAttempted && !res.cloudSynced) ||
            (res.firebaseAttempted && !res.firebaseSynced) ||
            (offlineNow && Boolean(cloudUser?.emailVerified || prev.cloudSync.autoSyncOnSettlement))
        );
        const nextPendingCloud =
          res.cloudSynced || res.firebaseSynced
            ? false
            : cloudFailed
            ? true
            : prevAuto.pendingCloudRetry;

        const emailFailed = Boolean(
          (res.emailAttempted && !res.emailSent) ||
            (offlineNow && prev.shop.emailBackup?.enabled)
        );
        const nextPendingEmail = res.emailSent
          ? false
          : emailFailed
          ? true
          : prevAuto.pendingEmailRetry;

        const nextAuto: AutoBackupSettings = {
          ...prevAuto,
          lastAutoBackupAt: res.at,
          lastAutoBackupReason: reason,
          lastAutoBackupChecksum: res.checksum,
          lastDiskBackupAt: res.diskWritten ? res.at : prevAuto.lastDiskBackupAt,
          lastFirebaseBackupAt: res.firebaseSynced ? res.at : prevAuto.lastFirebaseBackupAt,
          pendingCloudRetry: nextPendingCloud,
          pendingEmailRetry: nextPendingEmail,
        };
        const nextEmailCfg =
          prev.shop.emailBackup && (res.emailSent || res.emailError)
            ? {
                ...prev.shop.emailBackup,
                lastEmailBackupAt: res.emailSent ? res.at : prev.shop.emailBackup.lastEmailBackupAt,
                lastEmailChecksum: res.emailSent
                  ? res.emailChecksum
                  : prev.shop.emailBackup.lastEmailChecksum,
                lastError: res.emailSent ? undefined : res.emailError,
              }
            : prev.shop.emailBackup;
        const updated: ShopDatabase = {
          ...prev,
          shop: nextEmailCfg ? { ...prev.shop, emailBackup: nextEmailCfg } : prev.shop,
          autoBackup: nextAuto,
        };
        saveShopDatabase(updated);
        return updated;
      });
      return res;
    },
    [cloudUser]
  );

  // Timed background auto-backup scheduler (runs only when enabled & intervalMinutes > 0)
  const latestDbRef = useRef<ShopDatabase>(db);
  useEffect(() => {
    latestDbRef.current = db;
  }, [db]);

  useEffect(() => {
    const cfg = db.autoBackup ?? DEFAULT_AUTO_BACKUP_SETTINGS;
    const emailEnabled = Boolean(
      db.shop.emailBackup?.enabled && (db.shop.emailBackup?.intervalMinutes || 0) > 0
    );
    if ((!cfg.enabled || !cfg.intervalMinutes || cfg.intervalMinutes <= 0) && !emailEnabled) return;
    const intervalMins =
      cfg.enabled && cfg.intervalMinutes > 0
        ? cfg.intervalMinutes
        : db.shop.emailBackup?.intervalMinutes || 30;
    const ms = intervalMins * 60000;
    const timer = window.setInterval(() => {
      const currentSnap = latestDbRef.current;
      void runAutomaticBackupCycle(currentSnap, {
        reason: 'scheduled',
        cloudUser,
      }).then((res) => {
        if (res.skippedUnchanged) return;
        if (
          res.idbSaved ||
          res.diskWritten ||
          res.cloudSynced ||
          res.firebaseSynced ||
          res.emailSent ||
          res.emailError ||
          res.cloudAttempted ||
          res.firebaseAttempted
        ) {
          if (res.diskWritten) {
            setDiskStatus((prev) => ({
              ...prev,
              linked: true,
              lastWrittenAt: res.at,
              lastFiles: res.diskFiles,
            }));
          }
          setDb((prev) => {
            if (prev.shop.shop_id !== currentSnap.shop.shop_id) return prev;
            const prevAuto = prev.autoBackup ?? DEFAULT_AUTO_BACKUP_SETTINGS;
            const cloudFailed = Boolean(
              (res.cloudAttempted && !res.cloudSynced) ||
                (res.firebaseAttempted && !res.firebaseSynced)
            );
            const nextPendingCloud =
              res.cloudSynced || res.firebaseSynced
                ? false
                : cloudFailed
                ? true
                : prevAuto.pendingCloudRetry;
            const nextPendingEmail = res.emailSent
              ? false
              : res.emailAttempted && !res.emailSent
              ? true
              : prevAuto.pendingEmailRetry;
            const nextEmailCfg =
              prev.shop.emailBackup && (res.emailSent || res.emailError)
                ? {
                    ...prev.shop.emailBackup,
                    lastEmailBackupAt: res.emailSent
                      ? res.emailAt
                      : prev.shop.emailBackup.lastEmailBackupAt,
                    lastEmailChecksum: res.emailSent
                      ? res.emailChecksum
                      : prev.shop.emailBackup.lastEmailChecksum,
                    lastError: res.emailSent ? undefined : res.emailError,
                  }
                : prev.shop.emailBackup;
            const updated: ShopDatabase = {
              ...prev,
              shop: nextEmailCfg ? { ...prev.shop, emailBackup: nextEmailCfg } : prev.shop,
              autoBackup: {
                ...prevAuto,
                lastAutoBackupAt: res.at,
                lastAutoBackupReason: 'scheduled',
                lastAutoBackupChecksum: res.checksum,
                lastDiskBackupAt: res.diskWritten ? res.at : prevAuto.lastDiskBackupAt,
                lastFirebaseBackupAt: res.firebaseSynced ? res.at : prevAuto.lastFirebaseBackupAt,
                pendingCloudRetry: nextPendingCloud,
                pendingEmailRetry: nextPendingEmail,
              },
            };
            saveShopDatabase(updated);
            return updated;
          });
        }
      });
    }, ms);
    return () => window.clearInterval(timer);
  }, [
    db.shop.shop_id,
    db.autoBackup?.enabled,
    db.autoBackup?.intervalMinutes,
    db.shop.emailBackup?.enabled,
    db.shop.emailBackup?.intervalMinutes,
    cloudUser,
  ]);

  const persistRestoredRecoveryPoint = useCallback(
    async (targetDb: ShopDatabase, label: string) => {
      try {
        const envelope = createBackupEnvelope(targetDb);
        const settledRevenue = roundMoney(
          targetDb.orders
            .filter((o) => o.status === 'settled')
            .reduce((sum, o) => sum + o.grandTotal, 0)
        );
        const record: AutoBackupSnapshotRecord = {
          id: `${targetDb.shop.shop_id}_restore_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          shopId: targetDb.shop.shop_id,
          createdAt: new Date().toISOString(),
          reason: 'restore_sync',
          label,
          ordersCount: targetDb.orders.length,
          settledRevenue,
          checksum: envelope.checksum,
          sizeBytes: JSON.stringify(envelope).length,
          envelope,
        };
        await saveAutoBackupSnapshot(record, targetDb.autoBackup?.maxLocalSnapshots || 12);
      } catch {
        // Non-blocking if IndexedDB unavailable
      }
    },
    []
  );

  const pullAndMergeRemoteShopData = useCallback(
    async (
      baseDb: ShopDatabase,
      options: {
        keyHash?: string;
        preferRemoteCatalog: boolean;
        googleUser?: User | null;
      }
    ): Promise<{
      mergedDb: ShopDatabase;
      restoredFrom: 'vault' | 'server' | 'cloud' | null;
    }> => {
      let workingDb = baseDb;
      let restoredFrom: 'vault' | 'server' | 'cloud' | null = null;
      const preserveLocalCatalog = !options.preferRemoteCatalog;
      const resolvedKeyHash = options.keyHash || baseDb.shop.license?.keyHash;

      // Layer A: License-scoped Shop Vault (menu, logo, custom QR, tables, recent operational records)
      if (resolvedKeyHash) {
        try {
          const vault = await fetchShopVaultByKeyHash(resolvedKeyHash);
          if (vault) {
            workingDb = applyShopVaultToDatabase(vault, workingDb, {
              preserveLocalCatalog,
            });
            restoredFrom = 'vault';
          }
        } catch {
          // Non-blocking if offline or vault not yet created
        }
      }

      // Layer B: Express / LAN Server Full Backup Envelope (works without Google sign-in)
      try {
        const srvRes = await pullSnapshotFromCloud(baseDb.shop.shop_id, baseDb.cloudSync);
        if (srvRes.ok && srvRes.envelope) {
          workingDb = mergeBackupEnvelopeIntoDatabase(srvRes.envelope, workingDb, {
            preserveLocalCatalog,
          });
          restoredFrom = 'server';
        }
      } catch {
        // Non-blocking when Express/server sync is unavailable
      }

      // Layer C: Google Account Full Cloud Backup (complete order/expense/shift/customer history)
      if (options.googleUser?.emailVerified) {
        try {
          const backups = await fetchCloudBackupSnapshots(baseDb.shop.shop_id);
          if (backups.length > 0) {
            const env = buildRestorableEnvelopeFromCloudBackup(backups[0], workingDb, {
              preserveLocalCatalog,
            });
            workingDb = {
              ...env.data,
              shop: {
                ...env.data.shop,
                name: baseDb.shop.name || env.data.shop.name,
                license: baseDb.shop.license || env.data.shop.license,
              },
            };
            restoredFrom = 'cloud';
          }
        } catch {
          // Non-blocking if user hasn't linked Google backups for this shop
        }
      }

      return { mergedDb: workingDb, restoredFrom };
    },
    []
  );

  // Operational fingerprint for continuous two-way multi-device auto-sync (excludes noisy auditLogs/autoBackup meta)
  const operationalSyncFingerprint = useMemo(() => computeOperationalFingerprint(db), [db]);

  // KDS Auto-Serve Sweep every 15s (automatically serves tickets older than shop.kdsAutoServeMinutes, default 40 min)
  useEffect(() => {
    const autoServeMins = db.shop.kdsAutoServeMinutes ?? 40;
    if (autoServeMins <= 0 || !isShopLicenseValid(db.shop).valid) return;

    const runSweep = () => {
      setDb((prev) => {
        const res = applyKdsAutoServeSweep(
          prev.kdsTickets,
          prev.shop.kdsAutoServeMinutes ?? 40,
          Date.now()
        );
        if (!res.changed) return prev;
        const actor: StaffUser = {
          id: 'system-kds',
          name: 'KDS Auto-Serve',
          username: 'kds',
          password: '',
          pin: '',
          role: 'kitchen',
          active: true,
        };
        const updated: ShopDatabase = {
          ...prev,
          kdsTickets: res.tickets,
          auditLogs: [
            createAuditEntry(
              actor,
              'KDS_AUTO_SERVED',
              `Auto-served ${res.autoServedCount} kitchen ticket(s) after ${prev.shop.kdsAutoServeMinutes ?? 40}m (${res.autoServedOrders.join(', ')})`
            ),
            ...prev.auditLogs,
          ],
        };
        saveShopDatabase(updated);
        return updated;
      });
    };

    runSweep();
    const interval = window.setInterval(runSweep, 15000);
    return () => window.clearInterval(interval);
  }, [db.shop.shop_id, db.shop.kdsAutoServeMinutes, db.shop.license?.keyHash]);

  // Debounced live multi-device push whenever shop settings, menu, tables, orders, expenses, or shifts change
  useEffect(() => {
    if (!connectedShopId || !isShopLicenseValid(db.shop).valid) return;
    if (lastOperationalPushFingerprintRef.current === operationalSyncFingerprint) return;

    const timer = window.setTimeout(async () => {
      const currentSnap = latestDbRef.current;
      if (currentSnap.shop.shop_id !== connectedShopId) return;
      const env = createBackupEnvelope(currentSnap);
      let pushed = false;

      if (cloudUser?.emailVerified) {
        try {
          await upsertShopVaultSnapshot(currentSnap, cloudUser, env.checksum);
          await syncShopToFirestore(currentSnap, cloudUser);
          pushed = true;
        } catch {
          // Offline or Firestore transient error; will retry on next change
        }
      }

      if (currentSnap.cloudSync?.autoSyncOnSettlement) {
        const srvRes = await pushSnapshotToCloud(currentSnap, currentSnap.cloudSync);
        if (srvRes.ok) {
          pushed = true;
        }
      }

      if (pushed) {
        lastOperationalPushFingerprintRef.current = operationalSyncFingerprint;
      }
    }, 2500);

    return () => window.clearTimeout(timer);
  }, [connectedShopId, db.shop, cloudUser, operationalSyncFingerprint]);

  // Debounced auto-backup on catalog, menu, staff, table, or store settings changes (10s)
  useEffect(() => {
    if (!connectedShopId || !isShopLicenseValid(db.shop).valid) return;
    const cfg = db.autoBackup ?? DEFAULT_AUTO_BACKUP_SETTINGS;
    if (!cfg.enabled || cfg.backupOnCatalogChange === false) return;

    const timer = window.setTimeout(() => {
      const currentSnap = latestDbRef.current;
      if (currentSnap.shop.shop_id !== connectedShopId) return;
      const env = createBackupEnvelope(currentSnap);
      if (currentSnap.autoBackup?.lastAutoBackupChecksum === env.checksum) return;
      void triggerAutoBackups(currentSnap, undefined, 'catalog_change');
    }, 10000);

    return () => window.clearTimeout(timer);
  }, [
    connectedShopId,
    db.shop,
    db.autoBackup?.enabled,
    db.autoBackup?.backupOnCatalogChange,
    operationalSyncFingerprint,
    triggerAutoBackups,
  ]);

  // App background / hide safety flush + automatic online reconnect retry
  useEffect(() => {
    if (!connectedShopId) return;

    const handleHideFlush = () => {
      const currentSnap = latestDbRef.current;
      if (currentSnap.shop.shop_id !== connectedShopId) return;
      if (!isShopLicenseValid(currentSnap.shop).valid) return;
      const cfg = currentSnap.autoBackup ?? DEFAULT_AUTO_BACKUP_SETTINGS;
      if (!cfg.enabled || cfg.backupOnAppHide === false) return;
      const env = createBackupEnvelope(currentSnap);
      if (currentSnap.autoBackup?.lastAutoBackupChecksum === env.checksum) return;
      void triggerAutoBackups(currentSnap, undefined, 'app_hide');
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') {
        handleHideFlush();
      }
    };

    const handleOnlineRetry = () => {
      const currentSnap = latestDbRef.current;
      if (currentSnap.shop.shop_id !== connectedShopId) return;
      if (!isShopLicenseValid(currentSnap.shop).valid) return;
      const cfg = currentSnap.autoBackup ?? DEFAULT_AUTO_BACKUP_SETTINGS;
      if (!cfg.enabled || cfg.autoRetryOnReconnect === false) return;
      if (cfg.pendingCloudRetry || cfg.pendingEmailRetry) {
        void triggerAutoBackups(currentSnap, undefined, 'online_retry');
      }
    };

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('pagehide', handleHideFlush);
    window.addEventListener('online', handleOnlineRetry);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('pagehide', handleHideFlush);
      window.removeEventListener('online', handleOnlineRetry);
    };
  }, [connectedShopId, triggerAutoBackups]);

  // Live two-way multi-device snapshot listener (syncs orders, expenses, shifts & settings across signed-in devices)
  useEffect(() => {
    if (!authReady || !cloudUser?.emailVerified || !connectedShopId) return;
    const unsub = subscribeLatestShopCloudBackup(connectedShopId, cloudUser, (snapshot) => {
      const current = dbRef.current;
      if (current.shop.shop_id !== connectedShopId) return;
      if (snapshot.checksum && snapshot.checksum === current.autoBackup?.lastAutoBackupChecksum) {
        return;
      }
      const env = buildRestorableEnvelopeFromCloudBackup(snapshot, current, {
        preserveLocalCatalog: current.menuItems.length > 0,
      });
      const beforeCheck = createBackupEnvelope(current).checksum;
      const afterCheck = createBackupEnvelope(env.data).checksum;
      if (beforeCheck === afterCheck) return;

      const mergedNext: ShopDatabase = {
        ...env.data,
        shop: {
          ...env.data.shop,
          name: current.shop.name || env.data.shop.name,
          license: current.shop.license || env.data.shop.license,
        },
      };
      lastOperationalPushFingerprintRef.current = computeOperationalFingerprint(mergedNext);
      saveShopDatabase(mergedNext);
      setDb(mergedNext);
    });
    return unsub;
  }, [authReady, cloudUser, connectedShopId]);

  const handleSavePrintStation = useCallback((next: PrintStationConfig) => {
    saveDevicePrintStationConfig(next);
    setPrintStation(next);
  }, []);

  const handleEnqueueRemotePrint = useCallback(
    async (params: {
      jobType: RemotePrintJobType;
      targetPrinter: 'customer' | 'kot';
      order?: Order;
      textPayload: string;
    }): Promise<{ ok: boolean; message: string }> => {
      const currentDb = dbRef.current;

      // Local print is the guaranteed path: no Google account, offline, or a
      // failed cloud write must never leave the customer without a slip.
      const printLocal = async (note: string): Promise<{ ok: boolean; message: string }> => {
        const device =
          params.targetPrinter === 'kot'
            ? resolveEffectiveKotPrinter(currentDb.printers)
            : currentDb.printers.customerPrinter;
        const thermalJobType =
          params.jobType === 'kitchen_kot'
            ? 'kitchen_kot'
            : params.jobType === 'delivery_slip'
            ? 'delivery_slip'
            : 'customer_receipt';
        const structured =
          params.order && thermalJobType === 'customer_receipt'
            ? {
                order: params.order,
                shop: currentDb.shop,
                cashierName: params.order.createdByName || currentUser?.name || 'Cashier',
                showQr: currentDb.printers.showQrOnReceipt !== false,
                showBarcode: currentDb.printers.showBarcodeOnReceipt !== false,
                textSize:
                  currentDb.printers.customerPrinter.receiptTextSize ??
                  currentDb.printers.receiptTextSize ??
                  'standard',
                useFontB:
                  (currentDb.printers.customerPrinter.receiptTextSize ??
                    currentDb.printers.receiptTextSize) === 'compact' ||
                  currentDb.printers.customerPrinter.useFontB,
              }
            : undefined;
        try {
          const res = await dispatchThermalPrintJob(device, thermalJobType, params.textPayload, structured);
          return {
            ok: res.ok,
            message: res.ok
              ? `Printed locally on ${device.label} (${note}). ${res.message}`
              : res.message,
          };
        } catch (err) {
          return {
            ok: false,
            message: err instanceof Error ? err.message : 'Local print failed.',
          };
        }
      };

      const showRelayBanner = (text: string) => {
        setPrintRelayBanner(text);
        if (printBannerTimerRef.current) {
          window.clearTimeout(printBannerTimerRef.current);
        }
        printBannerTimerRef.current = window.setTimeout(() => setPrintRelayBanner(null), 8000);
      };

      // 1. Not connected to Google → print straight from this device.
      if (!canRelayPrints) {
        return printLocal('Google cloud relay not connected');
      }

      // 2. Offline → do not create a cloud job (the write would hang until the
      //    connection returns and then print late on the counter). Print now.
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        return printLocal('offline');
      }

      let enqueueFailed = false;
      const enqueuePromise = enqueueRemotePrintJob({
        shopId: currentDb.shop.shop_id,
        user: cloudUser!,
        sourceDeviceId: printStation.deviceId,
        sourceDeviceName: printStation.deviceName || 'Mobile Terminal',
        jobType: params.jobType,
        targetPrinter: params.targetPrinter,
        order: params.order,
        textPayload: params.textPayload,
      })
        .then(() => {
          return 'ok' as const;
        })
        .catch((err) => {
          enqueueFailed = true;
          console.warn('Remote print enqueue failed:', err);
          return 'fail' as const;
        });

      const timeoutPromise = new Promise<'timeout'>((resolve) => {
        window.setTimeout(() => resolve('timeout'), 7000);
      });
      const outcome = await Promise.race([enqueuePromise, timeoutPromise]);

      if (outcome === 'timeout') {
        // Firestore only acks from the server — the job is queued locally and
        // will flush on reconnect. If it ultimately fails, print locally instead.
        void enqueuePromise.then((final) => {
          if (final === 'fail') {
            void printLocal('cloud relay unavailable').then((localRes) => {
              showRelayBanner(
                localRes.ok
                  ? `Cloud relay failed — ${localRes.message}`
                  : `Cloud relay failed and local print did not run: ${localRes.message}`
              );
            });
          }
        });
        return {
          ok: true,
          message: 'Relay queued for the Counter Tablet — it will print automatically once its connection recovers.',
        };
      }

      if (outcome === 'fail' || enqueueFailed) {
        // Cloud write rejected (permissions/network) → guarantee the slip prints here.
        return printLocal('cloud relay unavailable');
      }

      if (currentUser) {
        try {
          commitDb((prev) => ({
            ...prev,
            auditLogs: [
              createAuditEntry(
                currentUser,
                'REMOTE_PRINT_QUEUED',
                `Relayed ${params.jobType} (${params.order?.orderNumber || 'Slip'}) to Counter Tablet`
              ),
              ...prev.auditLogs,
            ],
          }));
        } catch {
          // Audit logging must never break a successful print relay.
        }
      }
      return {
        ok: true,
        message: `Sent ${params.targetPrinter === 'kot' ? 'Kitchen KOT' : 'Bill'} to Counter Tablet Printer.`,
      };
    },
    [canRelayPrints, cloudUser, printStation.deviceId, printStation.deviceName, currentUser, commitDb]
  );

  // Recent relayed print jobs feed (visible on Printers tab) + Counter Tablet Auto-Print Relay listener
  useEffect(() => {
    if (!authReady || !cloudUser?.emailVerified || !connectedShopId) {
      setRemotePrintJobs([]);
      return;
    }

    const unsubRecent = subscribeRecentRemotePrintJobs(connectedShopId, cloudUser, (jobs) => {
      setRemotePrintJobs(jobs);
    });

    let unsubPending: (() => void) | undefined;
    if (printStation.role === 'counter_host') {
      unsubPending = subscribePendingRemotePrintJobs(connectedShopId, cloudUser, (pending) => {
        for (const job of pending) {
          if (processedPrintJobIdsRef.current.has(job.jobId)) continue;
          const isKotJob = job.targetPrinter === 'kot';
          if (isKotJob && printStation.autoPrintRemoteKots === false) continue;
          if (!isKotJob && printStation.autoPrintRemoteBills === false) continue;

          // Expire ghost jobs instead of reprinting them forever (a status
          // write that failed earlier would otherwise leave them 'pending').
          const ageMs = Date.now() - (job.createdAtMs || 0);
          if (ageMs > PRINT_JOB_MAX_AGE_MS) {
            processedPrintJobIdsRef.current.add(job.jobId);
            persistProcessedPrintJobIds(processedPrintJobIdsRef.current);
            void updateRemotePrintJobStatus(connectedShopId, job.jobId, {
              status: 'failed',
              printedByDevice: printStation.deviceName || 'Counter Tablet',
              errorMessage: 'Expired: not printed within 60 minutes of queueing',
            }).catch(() => undefined);
            continue;
          }

          processedPrintJobIdsRef.current.add(job.jobId);
          persistProcessedPrintJobIds(processedPrintJobIdsRef.current);
          void (async () => {
            // Atomically claim the job first so a second counter device or an
            // app reload never double-prints it. Never delays the local print
            // by more than 1.5s — printing locally always takes priority.
            const claimed = await Promise.race([
              claimRemotePrintJob(
                connectedShopId,
                job.jobId,
                printStation.deviceName || 'Counter Tablet'
              ),
              new Promise<boolean>((resolve) => window.setTimeout(() => resolve(true), 1500)),
            ]);
            if (!claimed) return;

            const currentDb = dbRef.current;
            const printerDevice = isKotJob
              ? resolveEffectiveKotPrinter(currentDb.printers)
              : currentDb.printers.customerPrinter;

            let parsedOrder: Order | undefined;
            if (job.orderSnapshotJson) {
              try {
                parsedOrder = JSON.parse(job.orderSnapshotJson) as Order;
              } catch {
                parsedOrder = undefined;
              }
            }

            const structured =
              parsedOrder && !isKotJob && job.jobType === 'customer_receipt'
                ? {
                    order: parsedOrder,
                    shop: currentDb.shop,
                    cashierName: parsedOrder.createdByName || job.sourceDeviceName,
                    showQr: currentDb.printers.showQrOnReceipt !== false,
                    showBarcode: currentDb.printers.showBarcodeOnReceipt !== false,
                    textSize:
                      currentDb.printers.customerPrinter.receiptTextSize ??
                      currentDb.printers.receiptTextSize ??
                      'standard',
                    useFontB:
                      (currentDb.printers.customerPrinter.receiptTextSize ??
                        currentDb.printers.receiptTextSize) === 'compact' ||
                      currentDb.printers.customerPrinter.useFontB,
                  }
                : undefined;

            const thermalJobType =
              job.jobType === 'kitchen_kot'
                ? 'kitchen_kot'
                : job.jobType === 'delivery_slip'
                ? 'delivery_slip'
                : 'customer_receipt';

            // Honor the copies field written by the sending device (clamped 1-5).
            const copies = Math.min(5, Math.max(1, job.copies || 1));
            let printRes = await dispatchThermalPrintJob(
              printerDevice,
              thermalJobType,
              job.textPayload,
              structured
            );
            for (let copy = 1; copy < copies && printRes.ok; copy++) {
              printRes = await dispatchThermalPrintJob(
                printerDevice,
                thermalJobType,
                job.textPayload,
                structured
              );
            }

            // Status write with one delayed retry: a dropped update would leave
            // the job 'pending' forever and reprint it on every reconnect.
            const finalPatch = {
              status: printRes.ok ? ('printed' as const) : ('failed' as const),
              printedByDevice: printStation.deviceName || 'Counter Tablet',
              printedAtIso: new Date().toISOString(),
              errorMessage: printRes.ok ? undefined : printRes.message,
            };
            try {
              await updateRemotePrintJobStatus(connectedShopId, job.jobId, finalPatch);
            } catch {
              await new Promise((resolve) => window.setTimeout(resolve, 2500));
              try {
                await updateRemotePrintJobStatus(connectedShopId, job.jobId, finalPatch);
              } catch (statusErr) {
                console.warn('Could not update remote print job status:', statusErr);
              }
            }

            if (printRes.ok) {
              playPosBeep('print');
              setPrintRelayBanner(
                `Auto-printed ${job.orderNumber || job.jobType} from ${job.sourceDeviceName} on ${printerDevice.label}${
                  copies > 1 ? ` (${copies} copies)` : ''
                }`
              );
              if (printBannerTimerRef.current) {
                window.clearTimeout(printBannerTimerRef.current);
              }
              printBannerTimerRef.current = window.setTimeout(() => {
                setPrintRelayBanner(null);
              }, 8000);
            } else {
              playPosBeep('error');
              setPrintRelayBanner(
                `Remote print failed for ${job.orderNumber || job.jobType}: ${printRes.message}`
              );
            }
          })();
        }
      });
    }

    return () => {
      unsubRecent();
      if (unsubPending) unsubPending();
    };
  }, [
    authReady,
    cloudUser,
    connectedShopId,
    printStation.role,
    printStation.deviceName,
    printStation.autoPrintRemoteBills,
    printStation.autoPrintRemoteKots,
  ]);

  // Automatic full cloud merge when a new device links its Google owner account after shop activation
  useEffect(() => {
    if (!authReady || !cloudUser?.emailVerified || !connectedShopId) return;
    const tag = `${connectedShopId}:${cloudUser.uid}`;
    if (lastGoogleMergeTagRef.current === tag) return;
    lastGoogleMergeTagRef.current = tag;

    let cancelled = false;
    void (async () => {
      const base = latestDbRef.current;
      if (base.shop.shop_id !== connectedShopId) return;
      const localHasData = base.menuItems.length > 0 || base.orders.length > 0;
      const { mergedDb, restoredFrom } = await pullAndMergeRemoteShopData(base, {
        keyHash: base.shop.license?.keyHash,
        preferRemoteCatalog: !localHasData,
        googleUser: cloudUser,
      });
      if (cancelled || !restoredFrom) return;
      const beforeEnv = createBackupEnvelope(base);
      const afterEnv = createBackupEnvelope(mergedDb);
      if (beforeEnv.checksum === afterEnv.checksum) return;

      saveShopDatabase(mergedDb);
      setDb(mergedDb);
      await persistRestoredRecoveryPoint(
        mergedDb,
        restoredFrom === 'cloud'
          ? 'Restored · Google Cloud Auto-Merge'
          : restoredFrom === 'server'
          ? 'Restored · Server Auto-Merge'
          : 'Restored · Shop Vault Auto-Merge'
      );
      setJustConnectedHint((prev) =>
        prev
          ? {
              ...prev,
              restoredFrom,
              restoredCounts: {
                items: mergedDb.menuItems.length,
                orders: mergedDb.orders.length,
                expenses: mergedDb.expenses.length,
                shifts: mergedDb.shifts.length,
                customers: mergedDb.customers.length,
              },
            }
          : prev
      );
    })();

    return () => {
      cancelled = true;
    };
  }, [
    authReady,
    cloudUser,
    connectedShopId,
    pullAndMergeRemoteShopData,
    persistRestoredRecoveryPoint,
  ]);

  const handleConnectShopByNameAndKey = async (shopName: string, licenseKey: string) => {
    const localCandidates: ShopConfig[] = [];
    for (const entry of shops) {
      if (hasLocalShopDatabase(entry.shop_id)) {
        try {
          localCandidates.push(loadShopDatabase(entry.shop_id).shop);
        } catch {
          // ignore unreadable local entry
        }
      }
    }

    const res = await resolveAndActivateShopByNameAndKey({
      shopName,
      rawKey: licenseKey,
      localCandidates,
      user: cloudUser,
    });

    let targetDb: ShopDatabase;
    let createdNew = false;

    if (hasLocalShopDatabase(res.shopId)) {
      const existingDb = loadShopDatabase(res.shopId);
      targetDb = {
        ...existingDb,
        shop: {
          ...existingDb.shop,
          name: res.shopName || existingDb.shop.name,
          license: res.license,
        },
      };
    } else {
      createdNew = true;
      const defaultAdmin: StaffUser = {
        id: `usr-admin-${Date.now()}`,
        name: `${res.shopName} Owner`,
        username: 'admin',
        password: 'admin123',
        pin: '1234',
        role: 'owner',
        active: true,
      };
      const newShopConfig: ShopConfig = {
        shop_id: res.shopId,
        name: res.shopName,
        branch: 'Main Branch',
        city: 'Lahore',
        address: 'Main Boulevard',
        phone: '+92 300 0000000',
        ntnTaxId: '',
        currency: 'PKR',
        taxRate: 16,
        taxMode: 'exclusive',
        serviceChargePercent: 0,
        deliveryFee: 0,
        receiptHeader: `Welcome to ${res.shopName}`,
        receiptFooter: 'Thank you for your business!',
        autoLockMinutes: 15,
        loyaltyEarnRate: 5,
        loyaltyPointValue: 1,
        businessType: 'restaurant',
        websiteSlug: deriveShopWebsiteSlug(res.shopName, res.shopId),
        billPartnerDomain: 'trivoxsolutions.online',
        license: res.license,
        createdAt: new Date().toISOString(),
      };
      targetDb = createNewShopDatabase(newShopConfig, defaultAdmin, 'blank');
    }

    // Always run 3-layer pull/merge on login (new device OR returning device) while keeping previous devices logged in
    const preferRemoteCatalog =
      createdNew || (targetDb.menuItems.length === 0 && targetDb.orders.length === 0);
    const { mergedDb, restoredFrom } = await pullAndMergeRemoteShopData(targetDb, {
      keyHash: res.license.keyHash,
      preferRemoteCatalog,
      googleUser: cloudUser,
    });

    targetDb = {
      ...mergedDb,
      shop: {
        ...mergedDb.shop,
        name: res.shopName || mergedDb.shop.name,
        license: res.license,
      },
    };
    saveShopDatabase(targetDb);

    if (cloudUser?.emailVerified) {
      lastGoogleMergeTagRef.current = `${targetDb.shop.shop_id}:${cloudUser.uid}`;
    }

    if (restoredFrom) {
      const sourceLabel =
        restoredFrom === 'cloud'
          ? 'Restored · Google Cloud Login'
          : restoredFrom === 'server'
          ? 'Restored · Server Sync Login'
          : 'Restored · Shop Vault Login';
      await persistRestoredRecoveryPoint(targetDb, sourceLabel);
    }

    const updatedShops = registerShopEntry({
      shop_id: targetDb.shop.shop_id,
      name: targetDb.shop.name,
      branch: targetDb.shop.branch,
      city: targetDb.shop.city,
      currency: targetDb.shop.currency,
      businessType: targetDb.shop.businessType,
      websiteSlug:
        targetDb.shop.websiteSlug ||
        deriveShopWebsiteSlug(targetDb.shop.name, targetDb.shop.shop_id),
      websitePublished: Boolean(targetDb.shop.websitePublished),
      websiteCustomDomain: targetDb.shop.websiteCustomDomain,
      createdAt: targetDb.shop.createdAt,
    });

    setShops(updatedShops);
    setActiveShopId(targetDb.shop.shop_id);
    setActiveShopIdState(targetDb.shop.shop_id);
    setConnectedTerminalShopId(targetDb.shop.shop_id);
    setConnectedShopIdState(targetDb.shop.shop_id);
    setDb(targetDb);
    setCurrentUser(null);
    setJustConnectedHint(
      createdNew || restoredFrom
        ? {
            shopName: targetDb.shop.name,
            shopId: targetDb.shop.shop_id,
            defaultPin: '1234',
            defaultUsername: 'admin',
            defaultPassword: 'admin123',
            restoredFrom,
            restoredCounts: {
              items: targetDb.menuItems.length,
              orders: targetDb.orders.length,
              expenses: targetDb.expenses.length,
              shifts: targetDb.shifts.length,
              customers: targetDb.customers.length,
            },
          }
        : null
    );
  };

  const handleRestoreCloudBackupForConnectedShop = async (): Promise<{
    ok: boolean;
    message: string;
  }> => {
    let activeUser = cloudUser;
    if (!activeUser) {
      activeUser = await signInWithGooglePopup();
    }
    const localHasData = db.menuItems.length > 0 && db.orders.length > 0;
    const backups = await fetchCloudBackupSnapshots(db.shop.shop_id);
    const { mergedDb, restoredFrom } = await pullAndMergeRemoteShopData(db, {
      keyHash: db.shop.license?.keyHash,
      preferRemoteCatalog: !localHasData,
      googleUser: activeUser,
    });
    if (!restoredFrom && backups.length === 0) {
      return {
        ok: false,
        message: `No Google Cloud backup snapshots found for ${db.shop.shop_id} under ${activeUser.email || 'this account'}.`,
      };
    }
    const finalDb: ShopDatabase = {
      ...mergedDb,
      shop: {
        ...mergedDb.shop,
        license: db.shop.license || mergedDb.shop.license,
      },
    };
    saveShopDatabase(finalDb);
    setDb(finalDb);
    lastGoogleMergeTagRef.current = `${finalDb.shop.shop_id}:${activeUser.uid}`;
    await persistRestoredRecoveryPoint(finalDb, 'Restored · Google Cloud Snapshot');
    setJustConnectedHint((prev) =>
      prev
        ? {
            ...prev,
            restoredFrom: restoredFrom || 'cloud',
            restoredCounts: {
              items: finalDb.menuItems.length,
              orders: finalDb.orders.length,
              expenses: finalDb.expenses.length,
              shifts: finalDb.shifts.length,
              customers: finalDb.customers.length,
            },
          }
        : prev
    );
    return {
      ok: true,
      message: `Synced ${finalDb.menuItems.length} items, ${finalDb.orders.length} orders, ${finalDb.expenses.length} expenses & ${finalDb.shifts.length} shifts (${finalDb.customers.length} customers).`,
    };
  };

  const handlePullLatestMultiDeviceData = async (): Promise<{
    ok: boolean;
    message: string;
  }> => {
    const localHasData = db.menuItems.length > 0 && db.orders.length > 0;
    const { mergedDb, restoredFrom } = await pullAndMergeRemoteShopData(db, {
      keyHash: db.shop.license?.keyHash,
      preferRemoteCatalog: !localHasData,
      googleUser: cloudUser,
    });
    if (!restoredFrom) {
      return {
        ok: false,
        message: cloudUser?.emailVerified
          ? 'No newer vault, Express server, or Google Cloud backup found for this shop yet.'
          : 'No Shop Vault or local server snapshot reachable yet. Sign into Google Cloud on the primary terminal once to publish live data.',
      };
    }
    const finalDb: ShopDatabase = {
      ...mergedDb,
      shop: {
        ...mergedDb.shop,
        license: db.shop.license || mergedDb.shop.license,
      },
    };
    saveShopDatabase(finalDb);
    setDb(finalDb);
    await persistRestoredRecoveryPoint(finalDb, 'Restored · Live Multi-Device Pull');
    return {
      ok: true,
      message: `Pulled & merged latest shop data (${finalDb.menuItems.length} items, ${finalDb.orders.length} orders, ${finalDb.expenses.length} expenses, ${finalDb.shifts.length} shifts).`,
    };
  };

  const handleDisconnectShop = () => {
    setConnectedTerminalShopId(null);
    setConnectedShopIdState(null);
    setCurrentUser(null);
    setJustConnectedHint(null);
  };

  const handleCreateShop = (newDb: ShopDatabase, adminUser: StaffUser) => {
    if (!isMasterLicenseProvider(cloudUser)) {
      return;
    }
    const slug =
      newDb.shop.websiteSlug || deriveShopWebsiteSlug(newDb.shop.name, newDb.shop.shop_id);
    const enrichedDb: ShopDatabase = {
      ...newDb,
      shop: {
        ...newDb.shop,
        websiteSlug: slug,
        billPartnerDomain: newDb.shop.billPartnerDomain || 'trivoxsolutions.online',
      },
    };
    saveShopDatabase(enrichedDb);
    const updatedShops = registerShopEntry({
      shop_id: enrichedDb.shop.shop_id,
      name: enrichedDb.shop.name,
      branch: enrichedDb.shop.branch,
      city: enrichedDb.shop.city,
      currency: enrichedDb.shop.currency,
      businessType: enrichedDb.shop.businessType,
      websiteSlug: slug,
      websitePublished: Boolean(enrichedDb.shop.websitePublished),
      websiteCustomDomain: enrichedDb.shop.websiteCustomDomain,
      createdAt: enrichedDb.shop.createdAt,
    });
    setShops(updatedShops);
    setActiveShopId(enrichedDb.shop.shop_id);
    setActiveShopIdState(enrichedDb.shop.shop_id);
    setConnectedTerminalShopId(enrichedDb.shop.shop_id);
    setConnectedShopIdState(enrichedDb.shop.shop_id);
    setDb(enrichedDb);
    setCurrentUser(adminUser);
    setActiveTab('pos');
  };

  const handleLoginSuccess = (user: StaffUser) => {
    lastActivityRef.current = Date.now();
    commitDb((prev) => ({
      ...prev,
      auditLogs: [
        createAuditEntry(user, 'USER_LOGIN', `${user.name} (${user.role}) signed in`),
        ...prev.auditLogs,
      ],
    }));
    setCurrentUser(user);
    const allowed = getAllowedTabsForRole(user.role);
    setActiveTab(allowed[0]);
  };

  const handleLinkDiskFolder = async () => {
    try {
      const status = await linkBackupDirectory(db.shop.shop_id);
      setDiskStatus(status);
      if (status.linked) {
        await writeSilentDiskBackup(db);
      }
    } catch {
      // User cancelled folder picker
    }
  };

  const handleSendKot = (payload: {
    orderId?: string;
    orderType: OrderType;
    tableId?: string;
    guestCount?: number;
    orderNote?: string;
    items: OrderItem[];
    billDiscount?: DiscountRule;
    serviceChargePercent?: number;
    deliveryFeeAmount?: number;
    deliveryInfo?: DeliveryInfo;
  }): { order: Order; createdTickets: KdsTicket[] } => {
    if (!currentUser) throw new Error('Not authenticated');
    const existing = payload.orderId ? db.orders.find((o) => o.id === payload.orderId) : undefined;
    const tableObj = payload.tableId ? db.tables.find((t) => t.id === payload.tableId) : undefined;
    const totals = computeCartTotals(
      payload.items,
      payload.billDiscount,
      db.shop.taxRate,
      db.shop.taxMode,
      0,
      payload.serviceChargePercent || 0,
      payload.deliveryFeeAmount || 0,
      0
    );

    const nowIso = new Date().toISOString();
    const orderNumber = existing?.orderNumber || `ORD-${db.nextOrderSeq}`;
    const tokenNumber = existing?.tokenNumber || db.nextTokenNumber;
    const orderId = existing?.id || `ord-${Date.now()}`;

    const order: Order = {
      id: orderId,
      shop_id: db.shop.shop_id,
      orderNumber,
      tokenNumber,
      orderType: payload.orderType,
      tableId: payload.tableId,
      tableName: tableObj?.name,
      guestCount: payload.guestCount,
      orderNote: payload.orderNote,
      status: 'open',
      items: payload.items,
      billDiscount: payload.billDiscount,
      subtotal: totals.subtotal,
      discountTotal: totals.discountTotal,
      serviceChargeAmount: totals.serviceChargeAmount,
      deliveryFeeAmount: totals.deliveryFeeAmount,
      tipAmount: 0,
      taxTotal: totals.taxTotal,
      grandTotal: totals.grandTotal,
      payments: [],
      paidTotal: 0,
      changeDue: 0,
      loyaltyPointsEarned: 0,
      loyaltyPointsRedeemed: 0,
      loyaltyDiscountAmount: 0,
      deliveryInfo: payload.deliveryInfo,
      createdByUserId: existing?.createdByUserId || currentUser.id,
      createdByName: existing?.createdByName || currentUser.name,
      createdAt: existing?.createdAt || nowIso,
      kotSentAt: nowIso,
    };

    const groups = new Map<KotStation, OrderItem[]>();
    for (const item of payload.items) {
      const station: KotStation = db.printers.splitKotByCategory ? item.kotStation : 'hot_kitchen';
      const arr = groups.get(station) || [];
      arr.push(item);
      groups.set(station, arr);
    }

    const createdTickets: KdsTicket[] = Array.from(groups.entries()).map(([station, items], idx) => ({
      id: `kds-${Date.now()}-${idx}`,
      orderId: order.id,
      orderNumber: order.orderNumber,
      tokenNumber: order.tokenNumber,
      orderType: order.orderType,
      tableName: order.tableName,
      waiterName: currentUser.name,
      station,
      status: 'queued',
      items: items.map((i) => ({ ...i, kdsChecked: false })),
      createdAt: nowIso,
    }));

    commitDb((prev) => ({
      ...prev,
      orders: existing
        ? prev.orders.map((o) => (o.id === existing.id ? order : o))
        : [order, ...prev.orders],
      kdsTickets: [...createdTickets, ...prev.kdsTickets],
      tables: payload.tableId
        ? prev.tables.map((t) =>
            t.id === payload.tableId
              ? {
                  ...t,
                  status: t.status === 'prebill' ? 'prebill' : 'occupied',
                  activeOrderId: order.id,
                  occupiedSince: t.occupiedSince || nowIso,
                  currentGuests: payload.guestCount ?? t.currentGuests,
                  assignedWaiterName: currentUser.name,
                  reservation: undefined,
                }
              : t
          )
        : prev.tables,
      nextOrderSeq: existing ? prev.nextOrderSeq : prev.nextOrderSeq + 1,
      nextTokenNumber: existing ? prev.nextTokenNumber : prev.nextTokenNumber + 1,
      auditLogs: [
        createAuditEntry(
          currentUser,
          'ORDER_KOT_SENT',
          `Sent KOT for ${order.orderNumber} (${createdTickets.length} station slip)`
        ),
        ...prev.auditLogs,
      ],
    }));

    return { order, createdTickets };
  };

  const handleHoldOrder = (payload: {
    orderId?: string;
    orderType: OrderType;
    tableId?: string;
    guestCount?: number;
    orderNote?: string;
    items: OrderItem[];
    billDiscount?: DiscountRule;
    deliveryFeeAmount?: number;
    deliveryInfo?: DeliveryInfo;
  }) => {
    if (!currentUser) return;
    const existing = payload.orderId ? db.orders.find((o) => o.id === payload.orderId) : undefined;
    const totals = computeCartTotals(
      payload.items,
      payload.billDiscount,
      db.shop.taxRate,
      db.shop.taxMode,
      0,
      0,
      payload.deliveryFeeAmount || 0,
      0
    );
    const heldOrder: Order = {
      id: existing?.id || `ord-hold-${Date.now()}`,
      shop_id: db.shop.shop_id,
      orderNumber: existing?.orderNumber || `HLD-${db.nextOrderSeq}`,
      tokenNumber: existing?.tokenNumber || db.nextTokenNumber,
      orderType: payload.orderType,
      tableId: payload.tableId,
      guestCount: payload.guestCount,
      orderNote: payload.orderNote,
      status: 'held',
      items: payload.items,
      billDiscount: payload.billDiscount,
      subtotal: totals.subtotal,
      discountTotal: totals.discountTotal,
      deliveryFeeAmount: totals.deliveryFeeAmount,
      taxTotal: totals.taxTotal,
      grandTotal: totals.grandTotal,
      payments: [],
      paidTotal: 0,
      changeDue: 0,
      loyaltyPointsEarned: 0,
      loyaltyPointsRedeemed: 0,
      loyaltyDiscountAmount: 0,
      deliveryInfo: payload.deliveryInfo,
      createdByUserId: currentUser.id,
      createdByName: currentUser.name,
      createdAt: existing?.createdAt || new Date().toISOString(),
    };

    commitDb((prev) => ({
      ...prev,
      orders: existing
        ? prev.orders.map((o) => (o.id === existing.id ? heldOrder : o))
        : [heldOrder, ...prev.orders],
      nextOrderSeq: existing ? prev.nextOrderSeq : prev.nextOrderSeq + 1,
      auditLogs: [
        createAuditEntry(currentUser, 'ORDER_HELD', `Placed ${heldOrder.orderNumber} on hold`),
        ...prev.auditLogs,
      ],
    }));
  };

  const handleSettleOrder = (payload: {
    existingOrderId?: string;
    orderType: OrderType;
    tableId?: string;
    guestCount?: number;
    orderNote?: string;
    items: OrderItem[];
    billDiscount?: DiscountRule;
    serviceChargePercent?: number;
    deliveryFeeAmount?: number;
    deliveryInfo?: DeliveryInfo;
    payments: PaymentSplit[];
    changeDue: number;
    customerName: string;
    customerPhone: string;
    redeemPoints: number;
    loyaltyDiscountAmount: number;
    tipAmount: number;
    finalGrandTotal: number;
    roundOffAmount?: number;
  }): { order: Order; tickets: KdsTicket[] } => {
    if (!currentUser) throw new Error('Not authenticated');
    const existing = payload.existingOrderId
      ? db.orders.find((o) => o.id === payload.existingOrderId)
      : undefined;
    const tableObj = payload.tableId ? db.tables.find((t) => t.id === payload.tableId) : undefined;
    const totals = computeCartTotals(
      payload.items,
      payload.billDiscount,
      db.shop.taxRate,
      db.shop.taxMode,
      payload.loyaltyDiscountAmount,
      payload.serviceChargePercent || 0,
      payload.deliveryFeeAmount || 0,
      payload.tipAmount || 0
    );

    const finalGrandTotal = roundMoney(totals.grandTotal + (payload.roundOffAmount || 0));
    const nowIso = new Date().toISOString();
    const orderNumber = existing?.orderNumber || `ORD-${db.nextOrderSeq}`;
    const tokenNumber = existing?.tokenNumber || db.nextTokenNumber;
    const orderId = existing?.id || `ord-${Date.now()}`;
    const paidTotal = roundMoney(payload.payments.reduce((s, p) => s + p.amount, 0));
    const earnedPoints = Math.floor((finalGrandTotal / 100) * db.shop.loyaltyEarnRate);

    let customerId = existing?.customerId;
    let updatedCustomers: CustomerProfile[] = db.customers;
    if (payload.customerPhone) {
      const cleaned = payload.customerPhone.replace(/\s+/g, '');
      const existingCust = db.customers.find((c) => c.phone.replace(/\s+/g, '') === cleaned);
      if (existingCust) {
        customerId = existingCust.id;
        updatedCustomers = db.customers.map((c) =>
          c.id === existingCust.id
            ? {
                ...c,
                name: payload.customerName || c.name,
                orderCount: c.orderCount + 1,
                totalSpend: roundMoney(c.totalSpend + finalGrandTotal),
                loyaltyPoints: Math.max(0, c.loyaltyPoints - payload.redeemPoints + earnedPoints),
                lastVisitAt: nowIso,
              }
            : c
        );
      } else {
        const newCust: CustomerProfile = {
          id: `cust-${Date.now()}`,
          name: payload.customerName || 'VIP Guest',
          phone: payload.customerPhone,
          orderCount: 1,
          totalSpend: finalGrandTotal,
          loyaltyPoints: earnedPoints,
          lastVisitAt: nowIso,
        };
        customerId = newCust.id;
        updatedCustomers = [newCust, ...db.customers];
      }
    }

    const settledOrder: Order = {
      id: orderId,
      shop_id: db.shop.shop_id,
      orderNumber,
      tokenNumber,
      orderType: payload.orderType,
      tableId: payload.tableId,
      tableName: tableObj?.name,
      guestCount: payload.guestCount,
      orderNote: payload.orderNote,
      status: 'settled',
      items: payload.items,
      billDiscount: payload.billDiscount,
      subtotal: totals.subtotal,
      discountTotal: totals.discountTotal,
      serviceChargeAmount: totals.serviceChargeAmount,
      deliveryFeeAmount: totals.deliveryFeeAmount,
      tipAmount: totals.tipAmount,
      taxTotal: totals.taxTotal,
      roundOffAmount: payload.roundOffAmount || undefined,
      grandTotal: finalGrandTotal,
      payments: payload.payments,
      paidTotal,
      changeDue: payload.changeDue,
      loyaltyPointsEarned: payload.customerPhone ? earnedPoints : 0,
      loyaltyPointsRedeemed: payload.redeemPoints,
      loyaltyDiscountAmount: payload.loyaltyDiscountAmount,
      customerId,
      customerName: payload.customerName || undefined,
      customerPhone: payload.customerPhone || undefined,
      deliveryInfo: payload.deliveryInfo,
      createdByUserId: existing?.createdByUserId || currentUser.id,
      createdByName: existing?.createdByName || currentUser.name,
      settledByUserId: currentUser.id,
      settledByName: currentUser.name,
      createdAt: existing?.createdAt || nowIso,
      settledAt: nowIso,
      kotSentAt: existing?.kotSentAt || nowIso,
    };

    const existingTickets = db.kdsTickets.filter((t) => t.orderId === settledOrder.id);
    let createdTickets: KdsTicket[] = [];
    if (existingTickets.length === 0) {
      const groups = new Map<KotStation, OrderItem[]>();
      for (const item of payload.items) {
        const station: KotStation = db.printers.splitKotByCategory ? item.kotStation : 'hot_kitchen';
        const arr = groups.get(station) || [];
        arr.push(item);
        groups.set(station, arr);
      }
      createdTickets = Array.from(groups.entries()).map(([station, items], idx) => ({
        id: `kds-${Date.now()}-${idx}`,
        orderId: settledOrder.id,
        orderNumber: settledOrder.orderNumber,
        tokenNumber: settledOrder.tokenNumber,
        orderType: settledOrder.orderType,
        tableName: settledOrder.tableName,
        waiterName: currentUser.name,
        station,
        status: 'queued',
        items,
        createdAt: nowIso,
      }));
    }

    const updatedMenu = deductInventoryForOrder(db.menuItems, payload.items);

    const nextDb: ShopDatabase = {
      ...db,
      menuItems: updatedMenu,
      customers: updatedCustomers,
      orders: existing
        ? db.orders.map((o) => (o.id === existing.id ? settledOrder : o))
        : [settledOrder, ...db.orders],
      kdsTickets: [...createdTickets, ...db.kdsTickets],
      tables: payload.tableId
        ? db.tables.map((t) =>
            t.id === payload.tableId
              ? {
                  ...t,
                  status: 'available',
                  activeOrderId: undefined,
                  occupiedSince: undefined,
                  currentGuests: undefined,
                  assignedWaiterName: undefined,
                  reservation: undefined,
                }
              : t
          )
        : db.tables,
      nextOrderSeq: existing ? db.nextOrderSeq : db.nextOrderSeq + 1,
      nextTokenNumber: existing ? db.nextTokenNumber : db.nextTokenNumber + 1,
      auditLogs: [
        createAuditEntry(
          currentUser,
          'ORDER_SETTLED',
          `Settled ${settledOrder.orderNumber} (${db.shop.currency} ${settledOrder.grandTotal}) via ${payload.payments
            .map((p) => p.method.toUpperCase())
            .join(' + ')}`
        ),
        ...db.auditLogs,
      ],
    };

    saveShopDatabase(nextDb);
    setDb(nextDb);
    triggerAutoBackups(nextDb, { event: 'ORDER_SETTLED', order: settledOrder });

    return {
      order: settledOrder,
      tickets: existingTickets.length > 0 ? existingTickets : createdTickets,
    };
  };

  const handleVoidOrder = (orderId: string, reason: string) => {
    if (!currentUser) return;
    const target = db.orders.find((o) => o.id === orderId);
    if (!target) return;
    const voidedOrder: Order = { ...target, status: 'voided', voidReason: reason };
    const nextDb: ShopDatabase = {
      ...db,
      orders: db.orders.map((o) => (o.id === orderId ? voidedOrder : o)),
      tables: target.tableId
        ? db.tables.map((t) =>
            t.id === target.tableId
              ? {
                  ...t,
                  status: 'available',
                  activeOrderId: undefined,
                  occupiedSince: undefined,
                  currentGuests: undefined,
                  assignedWaiterName: undefined,
                  reservation: undefined,
                }
              : t
          )
        : db.tables,
      auditLogs: [
        createAuditEntry(currentUser, 'ORDER_VOIDED', `Voided ${target.orderNumber}: ${reason}`),
        ...db.auditLogs,
      ],
    };
    saveShopDatabase(nextDb);
    setDb(nextDb);
    void triggerAutoBackups(nextDb, { event: 'ORDER_VOIDED', order: voidedOrder }, 'void_refund');
  };

  const handleRefundOrder = (
    orderId: string,
    opts: { reason: string; method: PaymentMethod; restock: boolean }
  ): { ok: boolean; message: string } => {
    if (!currentUser) {
      return { ok: false, message: 'You must be logged in to issue a refund.' };
    }
    if (!hasPermission(currentUser.role, 'pos_void_order')) {
      return { ok: false, message: 'Your role does not have permission to refund settled orders.' };
    }
    const target = db.orders.find((o) => o.id === orderId);
    if (!target) {
      return { ok: false, message: 'Order record was not found.' };
    }
    if (target.status !== 'settled') {
      return { ok: false, message: 'Only settled orders can be refunded.' };
    }
    const cleanReason = opts.reason.trim();
    if (!cleanReason) {
      return { ok: false, message: 'Please enter a refund reason.' };
    }

    const nowIso = new Date().toISOString();
    const refundedOrder: Order = {
      ...target,
      status: 'refunded',
      refundedAt: nowIso,
      refund: {
        amount: target.grandTotal,
        reason: cleanReason,
        by: currentUser.name,
        at: nowIso,
        method: opts.method,
      },
    };
    const updatedMenu = opts.restock
      ? restockInventoryForOrder(db.menuItems, target.items)
      : db.menuItems;

    const nextDb: ShopDatabase = {
      ...db,
      menuItems: updatedMenu,
      orders: db.orders.map((o) => (o.id === orderId ? refundedOrder : o)),
      auditLogs: [
        createAuditEntry(
          currentUser,
          'ORDER_REFUNDED',
          `Refunded ${target.orderNumber} (${formatMoney(target.grandTotal, db.shop.currency)}) via ${opts.method.toUpperCase()}${opts.restock ? ' + restocked' : ''}: ${cleanReason}`
        ),
        ...db.auditLogs,
      ],
    };
    saveShopDatabase(nextDb);
    setDb(nextDb);
    void triggerAutoBackups(nextDb, { event: 'ORDER_REFUNDED', order: refundedOrder }, 'void_refund');
    return {
      ok: true,
      message: `Refunded ${target.orderNumber} (${formatMoney(target.grandTotal, db.shop.currency)}).`,
    };
  };

  const handleOpenShift = useCallback(
    (
      openingFloat: number,
      openingPayments?: ShiftOpeningPayments,
      openingNote?: string,
      meta?: { shiftLabel?: string; registerName?: string }
    ) => {
      if (!currentUser) return;
      const extraOpening = roundMoney(
        (openingPayments?.bank || 0) +
          (openingPayments?.card || 0) +
          (openingPayments?.online || 0)
      );
      const prev = dbRef.current;
      const nextDb: ShopDatabase = {
        ...prev,
        shifts: [
          {
            id: `shift-${Date.now()}`,
            openedByUserId: currentUser.id,
            openedByName: currentUser.name,
            openedAt: new Date().toISOString(),
            businessDateKey: getBusinessDateKey(new Date(), prev.shop),
            shiftLabel: meta?.shiftLabel,
            registerName: meta?.registerName,
            openingFloat,
            openingPayments,
            openingNote,
            cashTopUps: 0,
            cashPayouts: 0,
            cashMovements: [],
            status: 'open',
          },
          ...prev.shifts,
        ],
        auditLogs: [
          createAuditEntry(
            currentUser,
            'SHIFT_OPENED',
            `Opened ${meta?.shiftLabel || 'shift'}${meta?.registerName ? ` (${meta.registerName})` : ''} · Cash Float ${prev.shop.currency} ${openingFloat}${
              extraOpening > 0
                ? ` + Bank/Card/Online ${prev.shop.currency} ${extraOpening}`
                : ''
            }${openingNote ? ` (${openingNote})` : ''}`
          ),
          ...prev.auditLogs,
        ],
      };
      saveShopDatabase(nextDb);
      dbRef.current = nextDb;
      setDb(nextDb);
      void triggerAutoBackups(nextDb, undefined, 'shift_open');
    },
    [currentUser, triggerAutoBackups]
  );

  const handleAcceptWebOrder = async (webOrder: WebOrderRecord) => {
    const converted: IncomingExternalOrder = {
      id: `fs_${webOrder.orderId}`,
      shopId: db.shop.shop_id,
      source: 'website',
      orderType: webOrder.orderType || 'takeaway',
      customerName: webOrder.customerName || 'Website Customer',
      customerPhone: webOrder.customerPhone || '',
      deliveryAddress: webOrder.deliveryAddress,
      orderNote: webOrder.note,
      items: webOrder.items.map((it) => ({
        menuItemId: it.itemId,
        name: it.name,
        quantity: it.quantity,
        unitPrice: it.unitPrice,
      })),
      createdAt: new Date().toISOString(),
    };
    autoLandIncomingExternalOrder(converted, true);
    await updateWebOrderStatus(db.shop.shop_id, webOrder.orderId, 'accepted');
  };

  if (mobileAuthBridgeMode) {
    return <MobileAuthBridgeView />;
  }

  if (portalMode === 'remote_analytics') {
    return (
      <RemoteAnalyticsPortal
        cloudUser={cloudUser}
        authReady={authReady}
        localDb={db}
        onClose={() => setPortalMode('terminal')}
      />
    );
  }

  if (portalMode === 'website') {
    return (
      <StorefrontWebsiteView
        cloudUser={cloudUser}
        localDb={db}
        initialShopId={websiteShopParam}
        lockedToSingleShop={lockedWebsiteMode}
        embedMode={embedWebsiteMode}
        isProvider={isProviderAdmin}
        onWebsitePublished={(publishedShopId) => {
          if (publishedShopId === db.shop.shop_id) {
            const nextEntry: ShopRegistryEntry = {
              shop_id: db.shop.shop_id,
              name: db.shop.name,
              branch: db.shop.branch,
              city: db.shop.city,
              currency: db.shop.currency,
              businessType: db.shop.businessType,
              websiteSlug: db.shop.websiteSlug || deriveShopWebsiteSlug(db.shop.name, db.shop.shop_id),
              websitePublished: true,
              websiteCustomDomain: db.shop.websiteCustomDomain,
              createdAt: db.shop.createdAt,
            };
            registerShopEntry(nextEntry);
            setShops(getRegisteredShops());
            commitDb((prev) => ({
              ...prev,
              shop: {
                ...prev.shop,
                websitePublished: true,
                cloudOwnerEmail: cloudUser?.email || prev.shop.cloudOwnerEmail,
              },
            }));
          }
        }}
        onOpenSetup={
          isProviderAdmin
            ? () => {
                setPortalMode('terminal');
                setShowWebsiteSetupModal(true);
              }
            : undefined
        }
        onClose={() => {
          setLockedWebsiteMode(false);
          setPortalMode('terminal');
        }}
      />
    );
  }

  const licensePortalModal = showMasterLicensePortal ? (
    <MasterLicensePortal
      cloudUser={cloudUser}
      currentShopId={db.shop.shop_id}
      currentShopName={db.shop.name}
      currentShop={db.shop}
      shops={shops}
      latestAndroidRelease={latestAndroidRelease}
      onAndroidReleasePublished={(rel) => setLatestAndroidRelease(rel)}
      onQuickActivateLocalKey={async (rawKey) => {
        if (!cloudUser) return;
        const activated = await activateShopLicense({
          rawKey,
          shopId: db.shop.shop_id,
          user: cloudUser,
        });
        handleApplyShopLicense(activated);
        setShowMasterLicensePortal(false);
      }}
      onUpdateShopIntegration={(patch) => {
        commitDb((prev) => ({
          ...prev,
          shop: {
            ...prev.shop,
            ...patch,
          },
        }));
      }}
      onBindShopEmail={(targetShopId, email) => {
        const cleanEmail = email.trim().toLowerCase();
        if (targetShopId === db.shop.shop_id) {
          const nextShop: ShopConfig = {
            ...db.shop,
            cloudOwnerEmail: cleanEmail || undefined,
            emailBackup: {
              ...(db.shop.emailBackup ?? {
                enabled: Boolean(cleanEmail),
                backupOnSettlement: true,
                backupOnShiftClose: true,
                intervalMinutes: 15,
              }),
              enabled: cleanEmail ? true : false,
              connectedEmail: cleanEmail || undefined,
              lastError: undefined,
            },
          };
          const auditActor: StaffUser =
            currentUser ??
            db.users[0] ?? {
              id: 'master-provider',
              name: 'Master Provider',
              username: 'provider',
              password: '',
              pin: '',
              role: 'owner',
              active: true,
            };
          commitDb((prev) => ({
            ...prev,
            shop: nextShop,
            auditLogs: [
              createAuditEntry(
                auditActor,
                'SETTINGS_UPDATED',
                cleanEmail
                  ? `Provider bound dedicated shop Gmail ${cleanEmail}`
                  : 'Provider cleared shop Gmail binding'
              ),
              ...prev.auditLogs,
            ],
          }));
        } else {
          const targetDb = loadShopDatabase(targetShopId);
          targetDb.shop = {
            ...targetDb.shop,
            cloudOwnerEmail: cleanEmail || undefined,
            emailBackup: {
              ...(targetDb.shop.emailBackup ?? {
                enabled: Boolean(cleanEmail),
                backupOnSettlement: true,
                backupOnShiftClose: true,
                intervalMinutes: 15,
              }),
              enabled: cleanEmail ? true : false,
              connectedEmail: cleanEmail || undefined,
              lastError: undefined,
            },
          };
          saveShopDatabase(targetDb);
        }
        const existingEntry = shops.find((s) => s.shop_id === targetShopId);
        if (existingEntry) {
          registerShopEntry({
            ...existingEntry,
            emailBackupConnectedEmail: cleanEmail || undefined,
          });
          setShops(getRegisteredShops());
        }
      }}
      onOpenWebsiteSetup={
        isProviderAdmin ? () => setShowWebsiteSetupModal(true) : undefined
      }
      onClose={() => setShowMasterLicensePortal(false)}
    />
  ) : null;

  if (!currentUser) {
    return (
      <>
        <AuthEntryScreen
          shops={shops}
          activeShopId={activeShopId}
          currentDb={db}
          isTerminalConnected={Boolean(connectedShopId)}
          justConnectedHint={justConnectedHint}
          onDismissConnectedHint={() => setJustConnectedHint(null)}
          cloudUser={cloudUser}
          theme={theme}
          onToggleTheme={() => setTheme((prev) => (prev === 'light' ? 'dark' : 'light'))}
          onConnectShopByNameAndKey={handleConnectShopByNameAndKey}
          onRestoreCloudBackup={handleRestoreCloudBackupForConnectedShop}
          onDisconnectShop={handleDisconnectShop}
          onCreateShop={handleCreateShop}
          onLoginSuccess={handleLoginSuccess}
          onOpenRemoteAnalytics={() => setPortalMode('remote_analytics')}
          onOpenWebsite={() => {
            setLockedWebsiteMode(false);
            setWebsiteShopParam(db.shop.websiteSlug || db.shop.shop_id);
            setPortalMode('website');
          }}
          onOpenLicensePortal={() => setShowMasterLicensePortal(true)}
        />
        {licensePortalModal}
      </>
    );
  }

  const shopLicenseStatus = isShopLicenseValid(db.shop);
  if (!shopLicenseStatus.valid) {
    return (
      <>
        <LicenseActivationGate
          shop={db.shop}
          cloudUser={cloudUser}
          onActivated={handleApplyShopLicense}
          onOpenProviderPortal={() => setShowMasterLicensePortal(true)}
          onSwitchOrLogout={() => setCurrentUser(null)}
        />
        {licensePortalModal}
      </>
    );
  }

  const openShiftActive = db.shifts.some((s) => s.status === 'open');
  const kdsPendingCount = db.kdsTickets.filter((t) => t.status !== 'served').length;
  const pendingWebOrders = webOrders.filter((w) => w.status === 'pending');

  return (
    <>
      <AppShell
      shop={db.shop}
      currentUser={currentUser}
      activeTab={activeTab}
      onSelectTab={setActiveTab}
      onLockScreen={() => setCurrentUser(null)}
      openShiftActive={openShiftActive}
      kdsPendingCount={kdsPendingCount}
      pendingWebOrdersCount={pendingWebOrders.length + pendingExternalOrders.length}
      cloudConnected={Boolean(cloudUser)}
      onOpenWebOrders={() => setShowWebOrdersModal(true)}
      onOpenRemoteAnalytics={() => setPortalMode('remote_analytics')}
      onOpenShopQr={
        isProviderAdmin || db.shop.websitePublished ? () => setShowShopQrModal(true) : undefined
      }
      diskStatus={diskStatus}
      onQuickLinkDisk={handleLinkDiskFolder}
      autoLandBanner={autoLandBanner}
      onDismissAutoLandBanner={() => setAutoLandBanner(null)}
      onJumpToAutoLandedOrder={() => {
        setActiveTab('pos');
        setAutoLandBanner(null);
      }}
      printRelayBanner={printRelayBanner}
      onDismissPrintRelayBanner={() => setPrintRelayBanner(null)}
      availableApkUpdate={
        latestAndroidRelease && latestAndroidRelease.versionCode > CURRENT_POS_APK_VERSION_CODE
          ? latestAndroidRelease
          : null
      }
      onOpenApkUpdate={() => setActiveTab('backups')}
      theme={theme}
      soundEnabled={soundEnabled}
      onToggleTheme={() => setTheme((prev) => (prev === 'light' ? 'dark' : 'light'))}
      onToggleSound={() => setSoundEnabled((prev) => !prev)}
    >
      {activeTab === 'pos' && (
        <PosTerminalView
          shop={db.shop}
          currentUser={currentUser}
          categories={db.categories}
          menuItems={db.menuItems}
          tables={db.tables}
          orders={db.orders}
          shifts={db.shifts}
          kdsTickets={db.kdsTickets}
          customers={db.customers}
          printers={db.printers}
          printStation={printStation}
          canRelayPrints={canRelayPrints}
          onEnqueueRemotePrint={handleEnqueueRemotePrint}
          onQuickOpenShift={handleOpenShift}
          nextTokenNumber={db.nextTokenNumber}
          activeTableOrderId={activeTableOrderId}
          onClearActiveTableOrder={() => setActiveTableOrderId(undefined)}
          preselectedFloorTable={preselectedFloorTable}
          onClearPreselectedFloorTable={() => setPreselectedFloorTable(undefined)}
          onToggleFavoriteItem={(menuItemId) => {
            commitDb((prev) => ({
              ...prev,
              menuItems: prev.menuItems.map((m) =>
                m.id === menuItemId ? { ...m, isFavorite: !m.isFavorite } : m
              ),
            }));
          }}
          onSendKot={handleSendKot}
          onHoldOrder={handleHoldOrder}
          onSettleOrder={handleSettleOrder}
          onVoidOrder={handleVoidOrder}
          onReprintKot={(orderId) => db.kdsTickets.filter((t) => t.orderId === orderId)}
          onSavePrinters={(next: PrinterSettings) =>
            commitDb((prev) => ({ ...prev, printers: next }))
          }
          onSaveDeliveryRiders={(riders: string[]) =>
            commitDb((prev) => ({
              ...prev,
              shop: { ...prev.shop, deliveryRiders: riders },
            }))
          }
          onQuickCreateBarcodeProduct={(barcode) => {
            setPendingCreateBarcode(barcode);
            setActiveTab('inventory');
          }}
          pendingReorderItems={pendingReorderItems}
          onClearPendingReorder={() => setPendingReorderItems(null)}
        />
      )}

      {activeTab === 'tables' && (
        <FloorTablesView
          shop={db.shop}
          tables={db.tables}
          orders={db.orders}
          printers={db.printers}
          canAddTable={hasPermission(currentUser.role, 'settings_tax_users') || hasPermission(currentUser.role, 'tables_manage')}
          onAddTable={({ name, zone, seats, shape }) => {
            const newTable: FloorTable = {
              id: `tbl-${Date.now()}`,
              name,
              zone,
              seats,
              shape,
              status: 'available',
            };
            commitDb((prev) => ({
              ...prev,
              tables: [...prev.tables, newTable],
            }));
          }}
          onUpdateTable={(tableId, updates) => {
            commitDb((prev) => ({
              ...prev,
              tables: prev.tables.map((t) =>
                t.id === tableId ? { ...t, ...updates } : t
              ),
              orders: prev.orders.map((o) =>
                o.tableId === tableId && o.status === 'open'
                  ? { ...o, tableName: updates.name }
                  : o
              ),
            }));
          }}
          onDeleteTable={(tableId) => {
            commitDb((prev) => {
              const target = prev.tables.find((t) => t.id === tableId);
              if (!target || target.status !== 'available' || target.activeOrderId) {
                return prev;
              }
              return {
                ...prev,
                tables: prev.tables.filter((t) => t.id !== tableId),
              };
            });
          }}
          onOpenTableInPos={(tableId, orderId, prefillGuests) => {
            if (orderId) {
              setActiveTableOrderId(orderId);
            } else {
              setPreselectedFloorTable({ tableId, guests: prefillGuests });
            }
            setActiveTab('pos');
          }}
          onSetTableStatus={(tableId, status, patch) => {
            commitDb((prev) => ({
              ...prev,
              tables: prev.tables.map((t) => {
                if (t.id !== tableId) return t;
                const clearOccupied = status === 'available' || status === 'cleaning';
                return {
                  ...t,
                  status,
                  ...(clearOccupied
                    ? {
                        activeOrderId: undefined,
                        occupiedSince: undefined,
                        currentGuests: undefined,
                        assignedWaiterName: undefined,
                        reservation: undefined,
                      }
                    : {}),
                  ...(patch || {}),
                };
              }),
            }));
          }}
          onTransferTable={(fromId, toId) => {
            const fromTable = db.tables.find((t) => t.id === fromId);
            const toTable = db.tables.find((t) => t.id === toId);
            if (!fromTable?.activeOrderId || !toTable) return;
            const orderId = fromTable.activeOrderId;
            commitDb((prev) => ({
              ...prev,
              tables: prev.tables.map((t) => {
                if (t.id === fromId) {
                  return {
                    ...t,
                    status: 'available',
                    activeOrderId: undefined,
                    occupiedSince: undefined,
                    currentGuests: undefined,
                    assignedWaiterName: undefined,
                    reservation: undefined,
                  };
                }
                if (t.id === toId) {
                  return {
                    ...t,
                    status: fromTable.status,
                    activeOrderId: orderId,
                    occupiedSince: fromTable.occupiedSince,
                    currentGuests: fromTable.currentGuests,
                    assignedWaiterName: fromTable.assignedWaiterName,
                    reservation: undefined,
                  };
                }
                return t;
              }),
              orders: prev.orders.map((o) =>
                o.id === orderId ? { ...o, tableId: toId, tableName: toTable.name } : o
              ),
              kdsTickets: prev.kdsTickets.map((k) =>
                k.orderId === orderId ? { ...k, tableName: toTable.name } : k
              ),
              auditLogs: [
                createAuditEntry(
                  currentUser,
                  'TABLE_TRANSFERRED',
                  `Transferred order from ${fromTable.name} to ${toTable.name}`
                ),
                ...prev.auditLogs,
              ],
            }));
          }}
          onMergeTables={(sourceId, targetId) => {
            const src = db.tables.find((t) => t.id === sourceId);
            const tgt = db.tables.find((t) => t.id === targetId);
            if (!src?.activeOrderId || !tgt?.activeOrderId) return;
            const srcOrder = db.orders.find((o) => o.id === src.activeOrderId);
            const tgtOrder = db.orders.find((o) => o.id === tgt.activeOrderId);
            if (!srcOrder || !tgtOrder) return;
            const combinedItems = [...tgtOrder.items, ...srcOrder.items];
            const totals = computeCartTotals(
              combinedItems,
              tgtOrder.billDiscount,
              db.shop.taxRate,
              db.shop.taxMode,
              0
            );
            const mergedGuests =
              (tgt.currentGuests ?? tgtOrder.guestCount ?? 0) +
              (src.currentGuests ?? srcOrder.guestCount ?? 0);
            commitDb((prev) => ({
              ...prev,
              tables: prev.tables.map((t) => {
                if (t.id === sourceId) {
                  return {
                    ...t,
                    status: 'available',
                    activeOrderId: undefined,
                    occupiedSince: undefined,
                    currentGuests: undefined,
                    assignedWaiterName: undefined,
                  };
                }
                if (t.id === targetId && mergedGuests > 0) {
                  return {
                    ...t,
                    currentGuests: mergedGuests,
                  };
                }
                return t;
              }),
              orders: prev.orders
                .filter((o) => o.id !== srcOrder.id)
                .map((o) =>
                  o.id === tgtOrder.id
                    ? {
                        ...o,
                        items: combinedItems,
                        guestCount: mergedGuests > 0 ? mergedGuests : o.guestCount,
                        subtotal: totals.subtotal,
                        discountTotal: totals.discountTotal,
                        taxTotal: totals.taxTotal,
                        grandTotal: totals.grandTotal,
                      }
                    : o
                ),
              auditLogs: [
                createAuditEntry(
                  currentUser,
                  'TABLE_MERGED',
                  `Merged ${src.name} (${srcOrder.orderNumber}) into ${tgt.name} (${tgtOrder.orderNumber})`
                ),
                ...prev.auditLogs,
              ],
            }));
          }}
          onMarkPreBill={(tableId) => {
            commitDb((prev) => ({
              ...prev,
              tables: prev.tables.map((t) => (t.id === tableId ? { ...t, status: 'prebill' } : t)),
            }));
          }}
        />
      )}

      {activeTab === 'kds' && (
        <KdsBoardView
          tickets={db.kdsTickets}
          autoServeMinutes={db.shop.kdsAutoServeMinutes ?? 40}
          onAdvanceTicket={(ticketId, nextStatus: KdsStatus) => {
            const nowIso = new Date().toISOString();
            commitDb((prev) => ({
              ...prev,
              kdsTickets: prev.kdsTickets.map((t) => {
                if (t.id !== ticketId) return t;
                return {
                  ...t,
                  status: nextStatus,
                  startedAt: nextStatus === 'cooking' ? nowIso : t.startedAt,
                  readyAt: nextStatus === 'ready' ? nowIso : t.readyAt,
                  servedAt: nextStatus === 'served' ? nowIso : t.servedAt,
                };
              }),
            }));
          }}
          onRecallTicket={(ticketId) => {
            commitDb((prev) => ({
              ...prev,
              kdsTickets: prev.kdsTickets.map((t) =>
                t.id === ticketId ? { ...t, status: 'ready', servedAt: undefined } : t
              ),
            }));
          }}
          onToggleItemChecked={(ticketId, lineId) => {
            commitDb((prev) => ({
              ...prev,
              kdsTickets: prev.kdsTickets.map((t) =>
                t.id === ticketId
                  ? {
                      ...t,
                      items: t.items.map((item) =>
                        item.lineId === lineId ? { ...item, kdsChecked: !item.kdsChecked } : item
                      ),
                    }
                  : t
              ),
            }));
          }}
          onPrintTicket={async (ticket) => {
            const kotDevice = resolveEffectiveKotPrinter(db.printers);
            const kotText = formatKitchenKotText(ticket, db.shop);
            return dispatchThermalPrintJob(kotDevice, 'kitchen_kot', kotText);
          }}
        />
      )}

      {activeTab === 'orders' && (
        <OrdersAnalyticsView
          shop={db.shop}
          currentUser={currentUser}
          orders={db.orders}
          shifts={db.shifts}
          expenses={db.expenses}
          categories={db.categories}
          menuItems={db.menuItems}
          kdsTickets={db.kdsTickets}
          printers={db.printers}
          printStation={printStation}
          canRelayPrints={canRelayPrints}
          onEnqueueRemotePrint={handleEnqueueRemotePrint}
          onVoidOrder={handleVoidOrder}
          onRefundOrder={handleRefundOrder}
          onUpdateDeliveryInfo={(orderId, patch) => {
            if (!currentUser) return;
            const nowIso = new Date().toISOString();
            commitDb((prev) => {
              const ord = prev.orders.find((o) => o.id === orderId);
              if (!ord) return prev;
              const prevInfo: DeliveryInfo = ord.deliveryInfo || {
                customerName: ord.customerName || 'Guest',
                phone: ord.customerPhone || '',
                address: '',
                riderName: '',
              };
              const nextStatus = patch.dispatchStatus ?? prevInfo.dispatchStatus ?? 'pending';
              const nextInfo: DeliveryInfo = {
                ...prevInfo,
                ...patch,
                dispatchStatus: nextStatus,
                dispatchedAt:
                  patch.dispatchedAt ??
                  (nextStatus === 'out_for_delivery' && !prevInfo.dispatchedAt
                    ? nowIso
                    : prevInfo.dispatchedAt),
                deliveredAt:
                  patch.deliveredAt ??
                  (nextStatus === 'delivered' && !prevInfo.deliveredAt
                    ? nowIso
                    : prevInfo.deliveredAt),
              };
              return {
                ...prev,
                orders: prev.orders.map((o) =>
                  o.id === orderId ? { ...o, deliveryInfo: nextInfo } : o
                ),
                auditLogs: [
                  createAuditEntry(
                    currentUser,
                    'ORDER_DELIVERY_UPDATED',
                    `${ord.orderNumber}: rider=${nextInfo.riderName || 'Unassigned'}, status=${nextStatus}`
                  ),
                  ...prev.auditLogs,
                ],
              };
            });
          }}
          onSettleRiderCod={(riderName: string) => {
            const targetKey = riderName.trim().toLowerCase();
            const eligible = db.orders.filter((o) => {
              if (o.orderType !== 'delivery') return false;
              if (o.status === 'voided' || o.status === 'refunded') return false;
              const oRider = (o.deliveryInfo?.riderName || '').trim().toLowerCase();
              if (oRider !== targetKey) return false;
              if (o.deliveryInfo?.codSettled) return false;
              const cashSum = o.payments
                .filter((p) => p.method === 'cash')
                .reduce((s, p) => s + p.amount, 0);
              return cashSum > 0;
            });
            if (eligible.length === 0) {
              return {
                ok: false,
                count: 0,
                totalAmount: 0,
                message: `No unsettled cash COD orders found for ${riderName}.`,
              };
            }
            const totalAmount = roundMoney(
              eligible.reduce(
                (sum, o) =>
                  sum +
                  o.payments.filter((p) => p.method === 'cash').reduce((s, p) => s + p.amount, 0),
                0
              )
            );
            const nowIso = new Date().toISOString();
            const targetIds = new Set(eligible.map((o) => o.id));
            commitDb((prev) => ({
              ...prev,
              orders: prev.orders.map((o) =>
                targetIds.has(o.id)
                  ? {
                      ...o,
                      deliveryInfo: {
                        ...(o.deliveryInfo || {
                          customerName: o.customerName || 'Guest',
                          phone: o.customerPhone || '',
                          address: '',
                          riderName,
                        }),
                        codSettled: true,
                        codSettledAt: nowIso,
                        codSettledBy: currentUser.name,
                      },
                    }
                  : o
              ),
              auditLogs: [
                createAuditEntry(
                  currentUser,
                  'RIDER_COD_SETTLED',
                  `Settled ${eligible.length} COD order(s) for ${riderName} (${db.shop.currency} ${totalAmount})`
                ),
                ...prev.auditLogs,
              ],
            }));
            return {
              ok: true,
              count: eligible.length,
              totalAmount,
              message: `Settled ${eligible.length} COD order(s) for ${riderName} (${db.shop.currency} ${totalAmount.toLocaleString()})`,
            };
          }}
          onReorderOrder={(items) => {
            setPendingReorderItems(items);
            setActiveTab('pos');
          }}
        />
      )}

      {activeTab === 'inventory' && (
        <InventoryMenuView
          shop={db.shop}
          currency={db.shop.currency}
          currentUser={currentUser}
          categories={db.categories}
          menuItems={db.menuItems}
          printers={db.printers}
          stockAdjustments={db.stockAdjustments ?? []}
          initialCreateBarcode={pendingCreateBarcode}
          onClearInitialCreateBarcode={() => setPendingCreateBarcode(null)}
          cloudConnected={Boolean(cloudUser && cloudUser.emailVerified)}
          onSaveCategory={(cat: Category) =>
            commitDb((prev) => {
              const exists = prev.categories.some((c) => c.id === cat.id);
              return {
                ...prev,
                categories: exists
                  ? prev.categories.map((c) => (c.id === cat.id ? cat : c))
                  : [...prev.categories, cat],
              };
            })
          }
          onSaveMenuItem={(item: MenuItem) =>
            commitDb((prev) => {
              const exists = prev.menuItems.some((m) => m.id === item.id);
              return {
                ...prev,
                menuItems: exists
                  ? prev.menuItems.map((m) => (m.id === item.id ? item : m))
                  : [item, ...prev.menuItems],
              };
            })
          }
          onDeleteMenuItem={(itemId) =>
            commitDb((prev) => ({
              ...prev,
              menuItems: prev.menuItems.filter((m) => m.id !== itemId),
            }))
          }
          onRestockItem={(itemId, newQty) =>
            commitDb((prev) => {
              const item = prev.menuItems.find((m) => m.id === itemId);
              return {
                ...prev,
                menuItems: prev.menuItems.map((m) =>
                  m.id === itemId ? { ...m, stockQty: newQty, available: newQty > 0 } : m
                ),
                auditLogs: [
                  createAuditEntry(
                    currentUser,
                    'STOCK_RESTOCKED',
                    `Updated stock for ${item?.name || itemId} to ${newQty} units`
                  ),
                  ...prev.auditLogs,
                ],
              };
            })
          }
          onBulkRestockLowStock={(increment) =>
            commitDb((prev) => {
              let count = 0;
              const updated = prev.menuItems.map((m) => {
                if (m.trackStock && m.stockQty <= m.lowStockThreshold) {
                  count += 1;
                  const nextQty = Math.round((m.stockQty + increment) * 1000) / 1000;
                  return { ...m, stockQty: nextQty, available: true };
                }
                return m;
              });
              if (count === 0) return prev;
              return {
                ...prev,
                menuItems: updated,
                auditLogs: [
                  createAuditEntry(
                    currentUser,
                    'STOCK_RESTOCKED',
                    `Bulk restocked ${count} low-stock SKU(s) by +${increment}`
                  ),
                  ...prev.auditLogs,
                ],
              };
            })
          }
          onAdjustStock={({ itemId, delta, reason, note, supplierName, costPrice }) =>
            commitDb((prev) => {
              const target = prev.menuItems.find((m) => m.id === itemId);
              if (!target) return prev;
              const prevQty = target.stockQty;
              const nextQty = Math.max(0, Math.round((prevQty + delta) * 1000) / 1000);
              const adjEntry: StockAdjustmentEntry = {
                id: `adj-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                menuItemId: target.id,
                itemName: target.name,
                sku: target.sku,
                reason,
                delta: Math.round((nextQty - prevQty) * 1000) / 1000,
                previousQty: prevQty,
                newQty: nextQty,
                costPrice,
                supplierName,
                note,
                recordedBy: currentUser.name,
                createdAt: new Date().toISOString(),
              };
              return {
                ...prev,
                menuItems: prev.menuItems.map((m) =>
                  m.id === itemId
                    ? {
                        ...m,
                        stockQty: nextQty,
                        available: nextQty > 0 ? true : m.available && !m.trackStock,
                        costPrice: costPrice !== undefined ? costPrice : m.costPrice,
                      }
                    : m
                ),
                stockAdjustments: [adjEntry, ...(prev.stockAdjustments ?? [])].slice(0, 500),
                auditLogs: [
                  createAuditEntry(
                    currentUser,
                    'STOCK_ADJUSTED',
                    `${reason.toUpperCase()} ${adjEntry.delta >= 0 ? `+${adjEntry.delta}` : adjEntry.delta} for ${target.name} (qty: ${prevQty} -> ${nextQty})`
                  ),
                  ...prev.auditLogs,
                ],
              };
            })
          }
          onImportMenuBatch={({ categories, menuItems, summary }) =>
            commitDb((prev) => ({
              ...prev,
              categories,
              menuItems,
              auditLogs: [
                createAuditEntry(currentUser, 'MENU_IMPORTED', summary),
                ...prev.auditLogs,
              ],
            }))
          }
        />
      )}

      {activeTab === 'shift_expenses' && (
        <ShiftExpensesView
          shop={db.shop}
          shifts={db.shifts}
          orders={db.orders}
          expenses={db.expenses}
          printers={db.printers}
          onOpenShift={handleOpenShift}
          onCloseShift={(
            shiftId: string,
            countedCash: number,
            expectedCash: number,
            summary?: { totalRevenue: number; closingSummary: ShiftClosingSummary; closingNote?: string }
          ) => {
            const variance = roundMoney(countedCash - expectedCash);
            const totalRevenueAtClose = summary?.totalRevenue;
            const closingSummary = summary?.closingSummary;
            const closingNote = summary?.closingNote;
            const nextDb: ShopDatabase = {
              ...db,
              shifts: db.shifts.map((s) =>
                s.id === shiftId
                  ? {
                      ...s,
                      status: 'closed',
                      closedAt: new Date().toISOString(),
                      closedByName: currentUser.name,
                      closingNote,
                      countedCash,
                      expectedCash,
                      variance,
                      totalRevenueAtClose,
                      closingSummary,
                    }
                  : s
              ),
              auditLogs: [
                createAuditEntry(
                  currentUser,
                  'SHIFT_CLOSED',
                  `Closed shift ${shiftId} · Total Revenue ${db.shop.currency} ${
                    totalRevenueAtClose ?? 0
                  } · Expected ${expectedCash}, Counted ${countedCash}, Variance ${variance}`
                ),
                ...db.auditLogs,
              ],
            };
            saveShopDatabase(nextDb);
            setDb(nextDb);
            void triggerAutoBackups(nextDb, undefined, 'shift_close');
          }}
          onAddCashPayout={(shiftId, amount) => {
            commitDb((prev) => ({
              ...prev,
              shifts: prev.shifts.map((s) =>
                s.id === shiftId ? { ...s, cashPayouts: roundMoney(s.cashPayouts + amount) } : s
              ),
            }));
          }}
          onAddCashMovement={(shiftId, movement) => {
            const nowIso = new Date().toISOString();
            const entry = {
              id: `mv-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
              type: movement.type,
              amount: roundMoney(movement.amount),
              reason: movement.reason.trim() || (movement.type === 'in' ? 'Cash Top-Up' : 'Cash Payout'),
              by: currentUser.name,
              at: nowIso,
            };
            commitDb((prev) => ({
              ...prev,
              shifts: prev.shifts.map((s) => {
                if (s.id !== shiftId) return s;
                return {
                  ...s,
                  cashTopUps:
                    movement.type === 'in'
                      ? roundMoney((s.cashTopUps || 0) + entry.amount)
                      : s.cashTopUps || 0,
                  cashPayouts:
                    movement.type === 'out'
                      ? roundMoney(s.cashPayouts + entry.amount)
                      : s.cashPayouts,
                  cashMovements: [entry, ...(s.cashMovements || [])],
                };
              }),
            }));
          }}
          onAddExpense={(payload: {
            category: ExpenseCategory;
            description: string;
            amount: number;
            paidFromDrawer: boolean;
          }) => {
            const exp: ExpenseEntry = {
              id: `exp-${Date.now()}`,
              ...payload,
              recordedBy: currentUser.name,
              createdAt: new Date().toISOString(),
            };
            commitDb((prev) => ({
              ...prev,
              expenses: [exp, ...prev.expenses],
              auditLogs: [
                createAuditEntry(
                  currentUser,
                  'EXPENSE_LOGGED',
                  `${exp.category}: ${exp.description} (${db.shop.currency} ${exp.amount})`
                ),
                ...prev.auditLogs,
              ],
            }));
          }}
        />
      )}

      {activeTab === 'customers' && (
        <CustomersLoyaltyView
          shop={db.shop}
          customers={db.customers}
          orders={db.orders}
          onAddCustomer={({ name, phone }) => {
            const newCust: CustomerProfile = {
              id: `cust-${Date.now()}`,
              name,
              phone,
              orderCount: 0,
              totalSpend: 0,
              loyaltyPoints: 0,
              lastVisitAt: new Date().toISOString(),
            };
            commitDb((prev) => ({ ...prev, customers: [newCust, ...prev.customers] }));
          }}
        />
      )}

      {activeTab === 'printers' && (
        <PrintersRoutingView
          shop={db.shop}
          printers={db.printers}
          categories={db.categories}
          printStation={printStation}
          onSavePrintStation={handleSavePrintStation}
          remotePrintJobs={remotePrintJobs}
          relayCloudReady={canRelayPrints}
          relayCloudEmail={cloudUser?.email || undefined}
          onSavePrinters={(next: PrinterSettings) =>
            commitDb((prev) => ({ ...prev, printers: next }))
          }
          onUpdateCategoryStation={(categoryId: string, station: KotStation) =>
            commitDb((prev) => ({
              ...prev,
              categories: prev.categories.map((c) =>
                c.id === categoryId ? { ...c, kotStation: station } : c
              ),
            }))
          }
        />
      )}

      {activeTab === 'backups' && (
        <BackupSyncView
          db={db}
          currentUser={currentUser}
          cloudUser={cloudUser}
          diskStatus={diskStatus}
          latestAndroidRelease={latestAndroidRelease}
          onRefreshAndroidRelease={async () => {
            const rel = await fetchLatestAndroidRelease();
            if (rel) setLatestAndroidRelease(rel);
            return rel;
          }}
          onLinkDiskFolder={handleLinkDiskFolder}
          onExportLogged={(env: BackupEnvelope) =>
            commitDb((prev) => ({
              ...prev,
              auditLogs: [
                createAuditEntry(
                  currentUser,
                  'BACKUP_EXPORTED',
                  `Exported ${env.shop_id} snapshot (${env.checksum})`
                ),
                ...prev.auditLogs,
              ],
            }))
          }
          onApplyRestore={(env: BackupEnvelope, crossShopMigration: boolean) => {
            void runAutomaticBackupCycle(db, {
              reason: 'pre_restore',
              forceSnapshot: true,
            });
            const restoredData: ShopDatabase = {
              ...env.data,
              shop: crossShopMigration ? { ...env.data.shop, shop_id: db.shop.shop_id } : env.data.shop,
              autoBackup: env.data.autoBackup ?? db.autoBackup ?? DEFAULT_AUTO_BACKUP_SETTINGS,
              auditLogs: [
                createAuditEntry(
                  currentUser,
                  'BACKUP_RESTORED',
                  crossShopMigration
                    ? `Cross-shop migration restored from ${env.shop_id} (${env.exported_at})`
                    : `Restored backup snapshot from ${env.exported_at}`
                ),
                ...env.data.auditLogs,
              ],
            };
            saveShopDatabase(restoredData);
            setDb(restoredData);
          }}
          onSaveCloudConfig={(next: CloudSyncConfig) =>
            commitDb((prev) => ({ ...prev, cloudSync: next }))
          }
          onSaveAutoBackupSettings={(next: AutoBackupSettings) =>
            commitDb((prev) => ({ ...prev, autoBackup: next }))
          }
          onSaveEmailBackupConfig={(next: EmailBackupConfig, auditDetails?: string) =>
            commitDb((prev) => ({
              ...prev,
              shop: { ...prev.shop, emailBackup: next },
              auditLogs: auditDetails
                ? [
                    createAuditEntry(currentUser, 'EMAIL_BACKUP_SENT', auditDetails),
                    ...prev.auditLogs,
                  ]
                : prev.auditLogs,
            }))
          }
          onRunBackupAllLayers={async () => {
            const res = await runAutomaticBackupCycle(db, {
              reason: 'manual',
              cloudUser,
              forceSnapshot: true,
              forceCloud: true,
            });
            if (res.diskWritten) {
              setDiskStatus((prev) => ({
                ...prev,
                linked: true,
                lastWrittenAt: res.at,
                lastFiles: res.diskFiles,
              }));
            }
            commitDb((prev) => ({
              ...prev,
              shop:
                prev.shop.emailBackup && (res.emailSent || res.emailError)
                  ? {
                      ...prev.shop,
                      emailBackup: {
                        ...prev.shop.emailBackup,
                        lastEmailBackupAt: res.emailSent
                          ? res.emailAt
                          : prev.shop.emailBackup.lastEmailBackupAt,
                        lastEmailChecksum: res.emailSent
                          ? res.emailChecksum
                          : prev.shop.emailBackup.lastEmailChecksum,
                        lastError: res.emailSent ? undefined : res.emailError,
                      },
                    }
                  : prev.shop,
              autoBackup: {
                ...(prev.autoBackup ?? DEFAULT_AUTO_BACKUP_SETTINGS),
                lastAutoBackupAt: res.at,
                lastAutoBackupReason: 'manual',
                lastAutoBackupChecksum: res.checksum,
                lastDiskBackupAt: res.diskWritten ? res.at : prev.autoBackup?.lastDiskBackupAt,
                lastFirebaseBackupAt: res.firebaseSynced
                  ? res.at
                  : prev.autoBackup?.lastFirebaseBackupAt,
                pendingCloudRetry:
                  res.cloudSynced || res.firebaseSynced
                    ? false
                    : Boolean(res.cloudAttempted && !res.cloudSynced) ||
                      Boolean(res.firebaseAttempted && !res.firebaseSynced),
                pendingEmailRetry: res.emailSent
                  ? false
                  : Boolean(res.emailAttempted && !res.emailSent),
              },
              auditLogs: [
                createAuditEntry(
                  currentUser,
                  'BACKUP_EXPORTED',
                  `Full auto-backup cycle completed (${res.checksum})`
                ),
                ...prev.auditLogs,
              ],
            }));
            return res;
          }}
          onRecordCloudSync={(direction, syncedAt) =>
            commitDb((prev) => ({
              ...prev,
              cloudSync: { ...prev.cloudSync, lastSyncedAt: syncedAt },
              auditLogs: [
                createAuditEntry(
                  currentUser,
                  direction === 'push' ? 'CLOUD_SYNC_PUSH' : 'CLOUD_SYNC_PULL',
                  `Cloud ${direction} completed for ${prev.shop.shop_id}`
                ),
                ...prev.auditLogs,
              ],
            }))
          }
          onPullLatestCloudData={handlePullLatestMultiDeviceData}
          onOpenRemoteAnalytics={() => setPortalMode('remote_analytics')}
        />
      )}

      {activeTab === 'settings' && (
        <SettingsUsersView
          shop={db.shop}
          users={db.users}
          currentUserId={currentUser.id}
          auditLogs={db.auditLogs}
          onOpenLicensePortal={() => setShowMasterLicensePortal(true)}
          onUpdateShop={(nextShop: ShopConfig) => {
            registerShopEntry({
              shop_id: nextShop.shop_id,
              name: nextShop.name,
              branch: nextShop.branch,
              city: nextShop.city,
              currency: nextShop.currency,
              businessType: nextShop.businessType,
              websiteSlug:
                nextShop.websiteSlug || deriveShopWebsiteSlug(nextShop.name, nextShop.shop_id),
              websitePublished: Boolean(nextShop.websitePublished),
              websiteCustomDomain: nextShop.websiteCustomDomain,
              createdAt: nextShop.createdAt,
            });
            setShops(getRegisteredShops());
            commitDb((prev) => ({
              ...prev,
              shop: nextShop,
              auditLogs: [
                createAuditEntry(
                  currentUser,
                  'SETTINGS_UPDATED',
                  'Updated shop branding, website setup, tax rules, or lockscreen security settings'
                ),
                ...prev.auditLogs,
              ],
            }));
          }}
          onSaveUser={(user: StaffUser, auditDetails?: string) => {
            if (user.id === currentUser.id) {
              setCurrentUser(user);
            }
            commitDb((prev) => {
              const exists = prev.users.some((u) => u.id === user.id);
              return {
                ...prev,
                users: exists
                  ? prev.users.map((u) => (u.id === user.id ? user : u))
                  : [...prev.users, user],
                auditLogs: [
                  createAuditEntry(
                    currentUser,
                    exists ? 'STAFF_UPDATED' : 'STAFF_CREATED',
                    auditDetails ||
                      `${exists ? 'Updated' : 'Created'} staff @${user.username} (${user.role})`
                  ),
                  ...prev.auditLogs,
                ],
              };
            });
          }}
          onDeleteUser={(userId: string) =>
            commitDb((prev) => {
              const target = prev.users.find((u) => u.id === userId);
              if (!target) return prev;
              return {
                ...prev,
                users: prev.users.filter((u) => u.id !== userId),
                auditLogs: [
                  createAuditEntry(
                    currentUser,
                    'STAFF_DELETED',
                    `Removed staff account @${target.username} (${target.role})`
                  ),
                  ...prev.auditLogs,
                ],
              };
            })
          }
        />
      )}

      {showWebOrdersModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-md flex items-center justify-center p-4">
          <div className="glass-bubble-panel rounded-[28px] w-full max-w-xl max-h-[85vh] flex flex-col shadow-2xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200/70 dark:border-slate-800 flex items-center justify-between">
              <div>
                <h2 className="text-base font-extrabold text-slate-900 dark:text-white">
                  Incoming Online Website Orders
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Accept customer web orders straight into your POS counter &amp; Kitchen KDS
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowWebOrdersModal(false)}
                className="h-9 px-4 rounded-full btn-3d-surface text-xs font-bold"
              >
                Close
              </button>
            </div>
            <div className="p-5 overflow-y-auto pos-scroll space-y-3">
              {pendingWebOrders.length === 0 && pendingExternalOrders.length === 0 ? (
                <p className="py-8 text-center text-xs text-slate-500">
                  No pending website or WhatsApp orders right now.
                </p>
              ) : (
                <>
                  {pendingExternalOrders.map((ext) => (
                    <div
                      key={ext.id}
                      className="rounded-2xl border border-emerald-200 dark:border-emerald-800 bg-white/80 dark:bg-slate-900/70 p-4 space-y-2.5"
                    >
                      <div className="flex items-center justify-between">
                        <div>
                          <div className="text-sm font-extrabold text-slate-900 dark:text-white">
                            {ext.customerName} ·{' '}
                            <span className="uppercase text-emerald-600 dark:text-emerald-400">
                              {ext.source} ({ext.orderType})
                            </span>
                          </div>
                          <div className="font-mono text-[11px] text-slate-500">{ext.id}</div>
                        </div>
                      </div>
                      <div className="text-xs text-slate-700 dark:text-slate-300 space-y-0.5">
                        {ext.items.map((it, idx) => (
                          <div key={idx}>
                            {it.quantity}× {it.name}
                          </div>
                        ))}
                        {(ext.customerPhone || ext.deliveryAddress) && (
                          <div className="text-[11px] text-slate-600 dark:text-slate-400 pt-1">
                            {ext.customerPhone && <span>Phone: {ext.customerPhone}</span>}
                            {ext.customerPhone && ext.deliveryAddress && <span> · </span>}
                            {ext.deliveryAddress && <span>Address: {ext.deliveryAddress}</span>}
                          </div>
                        )}
                        {ext.orderNote && (
                          <div className="text-[11px] text-slate-500 pt-0.5">Note: {ext.orderNote}</div>
                        )}
                      </div>
                      <div className="flex items-center justify-end gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => {
                            setPendingExternalOrders((prev) => prev.filter((p) => p.id !== ext.id));
                            fetch('/api/integrations/orders/ack', {
                              method: 'POST',
                              headers: { 'Content-Type': 'application/json' },
                              body: JSON.stringify({ shopId: db.shop.shop_id, orderId: ext.id }),
                            }).catch(() => {});
                          }}
                          className="h-9 px-3.5 rounded-full btn-3d-surface text-xs font-bold text-rose-600"
                        >
                          Decline
                        </button>
                        <button
                          type="button"
                          onClick={() => autoLandIncomingExternalOrder(ext, true)}
                          className="h-9 px-4 rounded-full btn-3d-primary text-xs font-bold"
                        >
                          Accept to POS &amp; Kitchen
                        </button>
                      </div>
                    </div>
                  ))}
                  {pendingWebOrders.map((wo) => (
                  <div
                    key={wo.orderId}
                    className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white/80 dark:bg-slate-900/70 p-4 space-y-2.5"
                  >
                    <div className="flex items-center justify-between">
                      <div>
                        <div className="text-sm font-extrabold text-slate-900 dark:text-white">
                          {wo.customerName} ·{' '}
                          <span className="uppercase text-blue-600 dark:text-blue-400">
                            {wo.orderType}
                          </span>
                        </div>
                        <div className="font-mono text-[11px] text-slate-500">{wo.orderId}</div>
                      </div>
                      <div className="font-mono text-base font-extrabold text-emerald-600 dark:text-emerald-400 tabular-nums">
                        {formatMoney(wo.grandTotal, db.shop.currency)}
                      </div>
                    </div>
                    <div className="text-xs text-slate-700 dark:text-slate-300 space-y-0.5">
                      {wo.items.map((it, idx) => (
                        <div key={idx}>
                          {it.quantity}× {it.name}
                        </div>
                      ))}
                      {(wo.customerPhone || wo.deliveryAddress) && (
                        <div className="text-[11px] text-slate-600 dark:text-slate-400 pt-1">
                          {wo.customerPhone && <span>Phone: {wo.customerPhone}</span>}
                          {wo.customerPhone && wo.deliveryAddress && <span> · </span>}
                          {wo.deliveryAddress && <span>Address: {wo.deliveryAddress}</span>}
                        </div>
                      )}
                      {wo.note && (
                        <div className="text-[11px] text-slate-500 pt-0.5">Note: {wo.note}</div>
                      )}
                    </div>
                    <div className="flex items-center justify-end gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => void updateWebOrderStatus(db.shop.shop_id, wo.orderId, 'cancelled')}
                        className="h-9 px-3.5 rounded-full btn-3d-surface text-xs font-bold text-rose-600"
                      >
                        Decline
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleAcceptWebOrder(wo)}
                        className="h-9 px-4 rounded-full btn-3d-primary text-xs font-bold"
                      >
                        Accept to POS &amp; Kitchen
                      </button>
                    </div>
                  </div>
                ))}
                </>
              )}
            </div>
          </div>
        </div>
      )}
      {showWebsiteSetupModal && isProviderAdmin && (
        <WebsiteSetupModal
          db={db}
          shops={shops}
          cloudUser={cloudUser}
          onUpdateShop={(nextShop) => {
            registerShopEntry({
              shop_id: nextShop.shop_id,
              name: nextShop.name,
              branch: nextShop.branch,
              city: nextShop.city,
              currency: nextShop.currency,
              businessType: nextShop.businessType,
              websiteSlug:
                nextShop.websiteSlug || deriveShopWebsiteSlug(nextShop.name, nextShop.shop_id),
              websitePublished: Boolean(nextShop.websitePublished),
              websiteCustomDomain: nextShop.websiteCustomDomain,
              createdAt: nextShop.createdAt,
            });
            setShops(getRegisteredShops());
            commitDb((prev) => ({
              ...prev,
              shop: nextShop,
              auditLogs: [
                createAuditEntry(
                  currentUser,
                  'SETTINGS_UPDATED',
                  `Updated storefront website setup (/?website=${nextShop.websiteSlug || nextShop.shop_id})`
                ),
                ...prev.auditLogs,
              ],
            }));
          }}
          onSelectShop={(targetShopId) => {
            setActiveShopId(targetShopId);
            setActiveShopIdState(targetShopId);
            const loaded = loadShopDatabase(targetShopId);
            setDb(loaded);
            const targetOwner =
              loaded.users.find((u) => u.role === 'owner' && u.active) || loaded.users[0] || null;
            if (targetOwner) {
              setCurrentUser(targetOwner);
            } else {
              setShowWebsiteSetupModal(false);
              setCurrentUser(null);
            }
          }}
          onOpenStorefront={(slugOrShopId) => {
            setShowWebsiteSetupModal(false);
            setLockedWebsiteMode(true);
            setWebsiteShopParam(slugOrShopId);
            setPortalMode('website');
          }}
          onRecordCloudSync={(direction, syncedAt) =>
            commitDb((prev) => ({
              ...prev,
              cloudSync: { ...prev.cloudSync, lastSyncedAt: syncedAt },
              auditLogs: [
                createAuditEntry(
                  currentUser,
                  direction === 'push' ? 'CLOUD_SYNC_PUSH' : 'CLOUD_SYNC_PULL',
                  `Cloud ${direction} completed for ${prev.shop.shop_id}`
                ),
                ...prev.auditLogs,
              ],
            }))
          }
          onClose={() => setShowWebsiteSetupModal(false)}
        />
      )}
      {showShopQrModal && (
        <ShopWebsiteQrModal
          shop={db.shop}
          tables={db.tables}
          onOpenStorefront={(tableName) => {
            setShowShopQrModal(false);
            setLockedWebsiteMode(false);
            const slug = db.shop.websiteSlug || db.shop.shop_id;
            if (typeof window !== 'undefined') {
              const url = new URL(window.location.href);
              url.searchParams.set('website', slug);
              if (tableName) {
                url.searchParams.set('table', tableName);
              } else {
                url.searchParams.delete('table');
              }
              window.history.replaceState({}, '', url.toString());
            }
            setWebsiteShopParam(slug);
            setPortalMode('website');
          }}
          onClose={() => setShowShopQrModal(false)}
        />
      )}
    </AppShell>
    {licensePortalModal}
    </>
  );
}
