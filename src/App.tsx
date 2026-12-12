import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AuditLogEntry,
  AutoBackupSettings,
  AutoBackupTriggerReason,
  BackupEnvelope,
  Category,
  CloudSyncConfig,
  CustomerProfile,
  DeliveryInfo,
  DiscountRule,
  DiskAutoBackupStatus,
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
  PaymentSplit,
  PrinterSettings,
  ShopConfig,
  ShopDatabase,
  ShopLicenseState,
  StaffUser,
} from './types/pos';
import {
  computeCartTotals,
  deductInventoryForOrder,
  getAllowedTabsForRole,
  hasPermission,
  roundMoney,
} from './core/posEngine';
import {
  DEFAULT_AUTO_BACKUP_SETTINGS,
  deriveShopWebsiteSlug,
  getActiveShopId,
  getRegisteredShops,
  loadShopDatabase,
  registerShopEntry,
  saveShopDatabase,
  setActiveShopId,
  type ShopRegistryEntry,
} from './services/storageService';
import {
  getLinkedBackupStatus,
  linkBackupDirectory,
  runAutomaticBackupCycle,
  writeSilentDiskBackup,
} from './services/backupService';
import { playPosBeep, setPosSoundEnabled } from './services/soundService';
import { GoogleAuthProvider, onAuthStateChanged, signInWithCredential, type User } from 'firebase/auth';
import { firebaseAuth } from './firebase';
import {
  buildPosOrderFromWebOrder,
  subscribeToShopWebOrders,
  syncCatalogAndStorefrontToFirestore,
  syncShopToFirestore,
  updateWebOrderStatus,
  type WebOrderRecord,
} from './services/firebaseSyncService';
import { formatMoney } from './core/posEngine';
import {
  ensureWebsiteApiKey,
  fetchWebsiteOrders,
  updateWebsiteOrderStatus as updateLocalWebsiteOrderStatus,
} from './services/websiteOrderApiService';
import { AuthEntryScreen } from './components/AuthEntryScreen';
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
import { PublishGuideModal } from './components/PublishGuideModal';
import { MobileAuthBridgeView } from './components/MobileAuthBridgeView';
import {
  activateShopLicense,
  isMasterLicenseProvider,
  isShopLicenseValid,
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
  const [activeShopId, setActiveShopIdState] = useState<string>(() => getActiveShopId());
  const [db, setDb] = useState<ShopDatabase>(() => loadShopDatabase(getActiveShopId()));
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
  const [showPublishGuideModal, setShowPublishGuideModal] = useState(false);
  const [cloudUser, setCloudUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [webOrders, setWebOrders] = useState<WebOrderRecord[]>([]);
  const [apiWebOrders, setApiWebOrders] = useState<WebOrderRecord[]>([]);
  const websiteApiKeyRef = useRef<string | null>(null);
  const prevApiPendingCountRef = useRef<number>(0);
  const [showWebOrdersModal, setShowWebOrdersModal] = useState(false);
  const [websiteSyncState, setWebsiteSyncState] = useState<
    'idle' | 'syncing' | 'synced' | 'error'
  >('idle');
  const [lastWebsiteSyncAt, setLastWebsiteSyncAt] = useState<string | undefined>(undefined);

  const lastActivityRef = useRef<number>(Date.now());
  const lastSyncedCatalogFingerprintRef = useRef<string>('');
  const lastLicenseVerifiedTagRef = useRef<string>('');
  const prevPendingWebOrderCountRef = useRef<number>(0);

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
    return unsub;
  }, []);

  useEffect(() => {
    const licenseOk = isShopLicenseValid(db.shop).valid;
    if (!authReady || !cloudUser || !db.shop.websitePublished || !licenseOk) {
      setWebOrders([]);
      prevPendingWebOrderCountRef.current = 0;
      return;
    }
    const unsub = subscribeToShopWebOrders(db.shop.shop_id, cloudUser, (nextOrders) => {
      const pendingCount = nextOrders.filter((w) => w.status === 'pending').length;
      if (pendingCount > prevPendingWebOrderCountRef.current) {
        playPosBeep('web_order');
      }
      prevPendingWebOrderCountRef.current = pendingCount;
      setWebOrders(nextOrders);
    });
    return unsub;
  }, [authReady, cloudUser, db.shop]);

  // Website -> POS API ingestion: poll orders pushed by the shop's own website via X-API-Key
  useEffect(() => {
    const shopId = db.shop?.shop_id;
    if (!shopId) return;
    let alive = true;

    const poll = async () => {
      try {
        if (!websiteApiKeyRef.current) {
          const key = await ensureWebsiteApiKey(shopId);
          if (!key) return; // Backend offline — retry on next tick
          websiteApiKeyRef.current = key;
        }
        const orders = await fetchWebsiteOrders(shopId, websiteApiKeyRef.current, 'pending');
        if (!alive) return;
        const pendingCount = orders.length;
        if (pendingCount > prevApiPendingCountRef.current) {
          playPosBeep('web_order');
        }
        prevApiPendingCountRef.current = pendingCount;
        setApiWebOrders(orders);
      } catch {
        // Local backend not running — website orders simply wait until it is
      }
    };

    void poll();
    const timer = setInterval(() => void poll(), 15000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [db.shop?.shop_id]);

  // Firestore storefront orders + local-backend website API orders in one list
  const mergedWebOrders = useMemo<WebOrderRecord[]>(() => {
    const byId = new Map<string, WebOrderRecord>();
    for (const order of apiWebOrders) byId.set(order.orderId, order);
    for (const order of webOrders) byId.set(order.orderId, order);
    return Array.from(byId.values()).sort(
      (a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0)
    );
  }, [apiWebOrders, webOrders]);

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

  const handleManualSyncWebsite = useCallback(async () => {
    if (
      !cloudUser ||
      !cloudUser.emailVerified ||
      !db.shop.websitePublished ||
      !isShopLicenseValid(db.shop).valid
    ) {
      return;
    }
    setWebsiteSyncState('syncing');
    try {
      const res = await syncCatalogAndStorefrontToFirestore(db, cloudUser);
      lastSyncedCatalogFingerprintRef.current = catalogSyncFingerprint;
      setWebsiteSyncState('synced');
      setLastWebsiteSyncAt(res.syncedAt);
    } catch {
      setWebsiteSyncState('error');
    }
  }, [cloudUser, db, catalogSyncFingerprint]);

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
      if (reason === 'shift_close' && !cfg.backupOnShiftClose) return null;

      const res = await runAutomaticBackupCycle(snapshotDb, {
        reason,
        orderEvent,
        cloudUser,
      });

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
        const nextAuto: AutoBackupSettings = {
          ...(prev.autoBackup ?? DEFAULT_AUTO_BACKUP_SETTINGS),
          lastAutoBackupAt: res.at,
          lastAutoBackupReason: reason,
          lastAutoBackupChecksum: res.checksum,
        };
        const updated = { ...prev, autoBackup: nextAuto };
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
    if (!cfg.enabled || !cfg.intervalMinutes || cfg.intervalMinutes <= 0) return;
    const ms = cfg.intervalMinutes * 60000;
    const timer = window.setInterval(() => {
      const currentSnap = latestDbRef.current;
      void runAutomaticBackupCycle(currentSnap, {
        reason: 'scheduled',
        cloudUser,
      }).then((res) => {
        if (res.idbSaved || res.diskWritten || res.cloudSynced || res.firebaseSynced) {
          setDb((prev) => {
            if (prev.shop.shop_id !== currentSnap.shop.shop_id) return prev;
            const updated: ShopDatabase = {
              ...prev,
              autoBackup: {
                ...(prev.autoBackup ?? DEFAULT_AUTO_BACKUP_SETTINGS),
                lastAutoBackupAt: res.at,
                lastAutoBackupReason: 'scheduled',
                lastAutoBackupChecksum: res.checksum,
              },
            };
            saveShopDatabase(updated);
            return updated;
          });
        }
      });
    }, ms);
    return () => window.clearInterval(timer);
  }, [db.shop.shop_id, db.autoBackup?.enabled, db.autoBackup?.intervalMinutes, cloudUser]);

  const handleSelectShop = (shopId: string) => {
    setActiveShopId(shopId);
    setActiveShopIdState(shopId);
    const loaded = loadShopDatabase(shopId);
    setDb(loaded);
    setCurrentUser(null);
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
    deliveryInfo?: DeliveryInfo;
  }) => {
    if (!currentUser) return;
    const existing = payload.orderId ? db.orders.find((o) => o.id === payload.orderId) : undefined;
    const totals = computeCartTotals(
      payload.items,
      payload.billDiscount,
      db.shop.taxRate,
      db.shop.taxMode,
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

    const nowIso = new Date().toISOString();
    const orderNumber = existing?.orderNumber || `ORD-${db.nextOrderSeq}`;
    const tokenNumber = existing?.tokenNumber || db.nextTokenNumber;
    const orderId = existing?.id || `ord-${Date.now()}`;
    const paidTotal = roundMoney(payload.payments.reduce((s, p) => s + p.amount, 0));
    const earnedPoints = Math.floor((totals.grandTotal / 100) * db.shop.loyaltyEarnRate);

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
                totalSpend: roundMoney(c.totalSpend + totals.grandTotal),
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
          totalSpend: totals.grandTotal,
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
      grandTotal: totals.grandTotal,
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
              ? { ...t, status: 'available', activeOrderId: undefined, occupiedSince: undefined }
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
              ? { ...t, status: 'available', activeOrderId: undefined, occupiedSince: undefined }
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
    triggerAutoBackups(nextDb, { event: 'ORDER_VOIDED', order: voidedOrder });
  };

  const handleAcceptWebOrder = async (webOrder: WebOrderRecord) => {
    if (!currentUser) return;
    const posOrder = buildPosOrderFromWebOrder(
      db.shop.shop_id,
      webOrder,
      db.menuItems,
      db.nextOrderSeq,
      db.nextTokenNumber,
      db.shop.taxRate,
      db.shop.taxMode
    );
    const ticket: KdsTicket = {
      id: `kds-web-${Date.now()}`,
      orderId: posOrder.id,
      orderNumber: posOrder.orderNumber,
      tokenNumber: posOrder.tokenNumber,
      orderType: posOrder.orderType,
      waiterName: posOrder.createdByName,
      station: 'hot_kitchen',
      status: 'queued',
      items: posOrder.items.map((i) => ({ ...i, kdsChecked: false })),
      createdAt: posOrder.createdAt,
    };
    commitDb((prev) => ({
      ...prev,
      orders: [posOrder, ...prev.orders],
      kdsTickets: [ticket, ...prev.kdsTickets],
      nextOrderSeq: prev.nextOrderSeq + 1,
      nextTokenNumber: prev.nextTokenNumber + 1,
      auditLogs: [
        createAuditEntry(
          currentUser,
          'ORDER_KOT_SENT',
          `Accepted Website Order ${webOrder.orderId} as ${posOrder.orderNumber}`
        ),
        ...prev.auditLogs,
      ],
    }));
    const isApiOrder = webOrder.customerUid === 'website-api';
    if (isApiOrder) {
      if (websiteApiKeyRef.current) {
        await updateLocalWebsiteOrderStatus(
          db.shop.shop_id,
          websiteApiKeyRef.current,
          webOrder.orderId,
          'accepted'
        );
      }
      setApiWebOrders((prev) => prev.filter((o) => o.orderId !== webOrder.orderId));
    } else {
      await updateWebOrderStatus(db.shop.shop_id, webOrder.orderId, 'accepted');
    }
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
          currentUser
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
          cloudUser={cloudUser}
          theme={theme}
          onToggleTheme={() => setTheme((prev) => (prev === 'light' ? 'dark' : 'light'))}
          onSelectShop={handleSelectShop}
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
  const pendingWebOrders = mergedWebOrders.filter((w) => w.status === 'pending');

  const handleCancelWebOrder = async (wo: WebOrderRecord) => {
    if (wo.customerUid === 'website-api') {
      if (websiteApiKeyRef.current) {
        await updateLocalWebsiteOrderStatus(
          db.shop.shop_id,
          websiteApiKeyRef.current,
          wo.orderId,
          'cancelled'
        );
      }
      setApiWebOrders((prev) => prev.filter((o) => o.orderId !== wo.orderId));
      return;
    }
    await updateWebOrderStatus(db.shop.shop_id, wo.orderId, 'cancelled');
  };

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
      pendingWebOrdersCount={pendingWebOrders.length}
      cloudConnected={Boolean(cloudUser)}
      onOpenWebOrders={() => setShowWebOrdersModal(true)}
      onOpenRemoteAnalytics={() => setPortalMode('remote_analytics')}
      onOpenShopQr={() => setShowShopQrModal(true)}
      onOpenPublishGuide={() => setShowPublishGuideModal(true)}
      diskStatus={diskStatus}
      onQuickLinkDisk={handleLinkDiskFolder}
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
          kdsTickets={db.kdsTickets}
          customers={db.customers}
          printers={db.printers}
          nextTokenNumber={db.nextTokenNumber}
          activeTableOrderId={activeTableOrderId}
          onClearActiveTableOrder={() => setActiveTableOrderId(undefined)}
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
          onSavePrinters={(next: PrinterSettings) =>
            commitDb((prev) => ({ ...prev, printers: next }))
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
          canAddTable={hasPermission(currentUser.role, 'settings_tax_users') || hasPermission(currentUser.role, 'tables_manage')}
          onAddTable={({ name, zone, seats }) => {
            const newTable: FloorTable = {
              id: `tbl-${Date.now()}`,
              name,
              zone,
              seats,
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
          onOpenTableInPos={(_tableId, orderId) => {
            if (orderId) setActiveTableOrderId(orderId);
            setActiveTab('pos');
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
                  return { ...t, status: 'available', activeOrderId: undefined, occupiedSince: undefined };
                }
                if (t.id === toId) {
                  return {
                    ...t,
                    status: fromTable.status,
                    activeOrderId: orderId,
                    occupiedSince: fromTable.occupiedSince,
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
            commitDb((prev) => ({
              ...prev,
              tables: prev.tables.map((t) =>
                t.id === sourceId
                  ? { ...t, status: 'available', activeOrderId: undefined, occupiedSince: undefined }
                  : t
              ),
              orders: prev.orders
                .filter((o) => o.id !== srcOrder.id)
                .map((o) =>
                  o.id === tgtOrder.id
                    ? {
                        ...o,
                        items: combinedItems,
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
          onVoidOrder={handleVoidOrder}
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
          initialCreateBarcode={pendingCreateBarcode}
          onClearInitialCreateBarcode={() => setPendingCreateBarcode(null)}
          cloudConnected={Boolean(cloudUser && cloudUser.emailVerified)}
          websiteSyncState={websiteSyncState}
          lastWebsiteSyncAt={lastWebsiteSyncAt}
          onSyncWebsiteNow={() => void handleManualSyncWebsite()}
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
        />
      )}

      {activeTab === 'shift_expenses' && (
        <ShiftExpensesView
          shop={db.shop}
          shifts={db.shifts}
          orders={db.orders}
          expenses={db.expenses}
          printers={db.printers}
          onOpenShift={(openingFloat) => {
            commitDb((prev) => ({
              ...prev,
              shifts: [
                {
                  id: `shift-${Date.now()}`,
                  openedByUserId: currentUser.id,
                  openedByName: currentUser.name,
                  openedAt: new Date().toISOString(),
                  openingFloat,
                  cashPayouts: 0,
                  status: 'open',
                },
                ...prev.shifts,
              ],
              auditLogs: [
                createAuditEntry(
                  currentUser,
                  'SHIFT_OPENED',
                  `Opened shift with float ${db.shop.currency} ${openingFloat}`
                ),
                ...prev.auditLogs,
              ],
            }));
          }}
          onCloseShift={(shiftId, countedCash, expectedCash) => {
            const variance = roundMoney(countedCash - expectedCash);
            const nextDb: ShopDatabase = {
              ...db,
              shifts: db.shifts.map((s) =>
                s.id === shiftId
                  ? {
                      ...s,
                      status: 'closed',
                      closedAt: new Date().toISOString(),
                      closedByName: currentUser.name,
                      countedCash,
                      expectedCash,
                      variance,
                    }
                  : s
              ),
              auditLogs: [
                createAuditEntry(
                  currentUser,
                  'SHIFT_CLOSED',
                  `Closed shift ${shiftId} · Expected ${expectedCash}, Counted ${countedCash}, Variance ${variance}`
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
              autoBackup: {
                ...(prev.autoBackup ?? DEFAULT_AUTO_BACKUP_SETTINGS),
                lastAutoBackupAt: res.at,
                lastAutoBackupReason: 'manual',
                lastAutoBackupChecksum: res.checksum,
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
          onToggleWebsitePublished={(published, ownerEmail) => {
            registerShopEntry({
              shop_id: db.shop.shop_id,
              name: db.shop.name,
              branch: db.shop.branch,
              city: db.shop.city,
              currency: db.shop.currency,
              businessType: db.shop.businessType,
              websiteSlug: db.shop.websiteSlug || deriveShopWebsiteSlug(db.shop.name, db.shop.shop_id),
              websitePublished: published,
              websiteCustomDomain: db.shop.websiteCustomDomain,
              createdAt: db.shop.createdAt,
            });
            setShops(getRegisteredShops());
            commitDb((prev) => ({
              ...prev,
              shop: {
                ...prev.shop,
                websitePublished: published,
                cloudOwnerEmail: ownerEmail || prev.shop.cloudOwnerEmail,
              },
            }));
          }}
          onOpenRemoteAnalytics={() => setPortalMode('remote_analytics')}
          onOpenWebsite={() => {
            setLockedWebsiteMode(false);
            setWebsiteShopParam(db.shop.websiteSlug || db.shop.shop_id);
            setPortalMode('website');
          }}
          onOpenWebsiteSetup={() => setShowWebsiteSetupModal(true)}
        />
      )}

      {activeTab === 'settings' && (
        <SettingsUsersView
          shop={db.shop}
          users={db.users}
          currentUserId={currentUser.id}
          auditLogs={db.auditLogs}
          onOpenWebsiteSetup={() => setShowWebsiteSetupModal(true)}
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
              {pendingWebOrders.length === 0 ? (
                <p className="py-8 text-center text-xs text-slate-500">
                  No pending website orders right now.
                </p>
              ) : (
                pendingWebOrders.map((wo) => (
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
                        onClick={() => void handleCancelWebOrder(wo)}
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
                ))
              )}
            </div>
          </div>
        </div>
      )}
      {showWebsiteSetupModal && (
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
      {showPublishGuideModal && (
        <PublishGuideModal
          shop={db.shop}
          onOpenWebsiteSetup={() => {
            setShowPublishGuideModal(false);
            setShowWebsiteSetupModal(true);
          }}
          onOpenStorefront={() => {
            setShowPublishGuideModal(false);
            setLockedWebsiteMode(false);
            setWebsiteShopParam(db.shop.websiteSlug || db.shop.shop_id);
            setPortalMode('website');
          }}
          onClose={() => setShowPublishGuideModal(false)}
        />
      )}
    </AppShell>
    {licensePortalModal}
    </>
  );
}
