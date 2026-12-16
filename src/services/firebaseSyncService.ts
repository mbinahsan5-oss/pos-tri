import type { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type Unsubscribe,
} from 'firebase/firestore';
import { firestoreDb, handleFirestoreError, OperationType } from '../firebase';
import {
  computeSalesAnalytics,
  createBackupEnvelope,
  getBusinessDateKey,
  roundMoney,
} from '../core/posEngine';
import type {
  BackupEnvelope,
  DeliveryInfo,
  DeliveryZoneOption,
  ExpenseCategory,
  ExpenseEntry,
  FloorTable,
  KotStation,
  MenuItem,
  MenuModifier,
  MenuVariant,
  Order,
  OrderItem,
  OrderStatus,
  OrderType,
  PaymentMethod,
  ProductUnit,
  RemotePrintJob,
  RemotePrintJobStatus,
  RemotePrintJobType,
  ShiftSession,
  ShopDatabase,
  WebsiteAccentColor,
} from '../types/pos';
import { deriveShopWebsiteSlug } from './storageService';

export interface CloudShopSummary {
  shopId: string;
  ownerUid: string;
  ownerEmail: string;
  name: string;
  branch: string;
  city: string;
  currency: string;
  taxRate: number;
  taxMode: 'inclusive' | 'exclusive';
  businessType?: 'restaurant' | 'mart_grocery';
  websitePublished?: boolean;
  websiteSlug?: string;
  websiteCustomDomain?: string;
  openingTime?: string;
  closingTime?: string;
  kdsAutoServeMinutes?: number;
  totalRevenue: number;
  settledCount: number;
  avgTicket: number;
  totalExpenses: number;
  netProfit: number;
  openShiftCount?: number;
  activeStaffCount?: number;
  lowStockCount?: number;
  paymentSummary?: Record<string, number>;
  channelSummary?: Record<string, number>;
  topItems?: Array<{ name: string; qty: number; revenue: number }>;
  updatedAtMs?: number;
}

export interface CloudOrderRecord {
  orderId: string;
  shopId: string;
  orderNumber: string;
  orderType: 'dine_in' | 'takeaway' | 'delivery';
  status: 'open' | 'settled' | 'held' | 'voided' | 'refunded';
  cashierName: string;
  subtotal?: number;
  discountTotal?: number;
  taxTotal?: number;
  grandTotal: number;
  paidTotal?: number;
  itemCount?: number;
  paymentMethods?: string[];
  tokenNumber?: number;
  deliveryFeeAmount?: number;
  riderName?: string;
  customerName?: string;
  businessDateKey?: string;
  orderCreatedAt: string;
}

export interface CloudBackupRecord {
  backupId: string;
  shopId: string;
  ownerUid: string;
  ownerEmail: string;
  reason: string;
  checksum: string;
  createdAtIso: string;
  createdAtMs: number;
  shopProfile: {
    name: string;
    branch: string;
    city: string;
    currency: string;
    taxRate: number;
    taxMode: 'inclusive' | 'exclusive';
    businessType: 'restaurant' | 'mart_grocery';
    tagline?: string;
    phone?: string;
    address?: string;
    ntnTaxId?: string;
    logoDataUrl?: string;
    customBillQrImageDataUrl?: string;
    showLogoOnReceipt?: boolean;
    websitePublished?: boolean;
    websiteSlug?: string;
    websiteCustomDomain?: string;
    billPartnerDomain?: string;
    requirePinOnStaffTap?: boolean;
    hideQuickLoginOnLock?: boolean;
    nextTokenNumber?: number;
    nextOrderSeq?: number;
    receiptHeader?: string;
    receiptFooter?: string;
    serviceChargePercent?: number;
    deliveryFee?: number;
    autoLockMinutes?: number;
    loyaltyEarnRate?: number;
    loyaltyPointValue?: number;
    customBillQrValue?: string;
    customBillQrLabel?: string;
    openingTime?: string;
    closingTime?: string;
    kdsAutoServeMinutes?: number;
    defaultPackagingFee?: number;
    deliveryZones?: DeliveryZoneOption[];
  };
  summary: {
    totalRevenue: number;
    settledCount: number;
    totalExpenses: number;
    netProfit: number;
    ordersCount: number;
    itemsCount: number;
    tablesCount: number;
    paymentSummary: Record<string, number>;
    channelSummary: Record<string, number>;
  };
  categories: Array<{ id: string; name: string; sortOrder: number; kotStation: string }>;
  menuItems: Array<{
    id: string;
    categoryId: string;
    name: string;
    sku: string;
    barcode?: string;
    price: number;
    costPrice?: number;
    unit?: string;
    iconKey?: string;
    isFavorite?: boolean;
    trackStock?: boolean;
    stockQty: number;
    lowStockThreshold?: number;
    available: boolean;
    variants?: Array<{ id: string; name: string; priceOverride: number }>;
    modifiers?: Array<{ id: string; name: string; priceDelta: number }>;
  }>;
  tables: Array<{
    id: string;
    name: string;
    zone: string;
    seats: number;
    status: string;
    shape?: 'round' | 'square' | 'booth';
  }>;
  recentOrders: Array<{
    id: string;
    orderNumber: string;
    tokenNumber?: number;
    orderType: string;
    status: string;
    tableId?: string;
    tableName?: string;
    customerName?: string;
    customerPhone?: string;
    orderNote?: string;
    deliveryInfo?: DeliveryInfo;
    cashierName?: string;
    subtotal?: number;
    discountTotal?: number;
    taxTotal?: number;
    roundOffAmount?: number;
    grandTotal: number;
    paidTotal?: number;
    changeDue?: number;
    paymentMethods: string[];
    payments?: Array<{ id: string; method: string; amount: number }>;
    items?: Array<{
      lineId: string;
      menuItemId: string;
      name: string;
      categoryId: string;
      kotStation: string;
      quantity: number;
      unitPrice: number;
      variantName?: string;
    }>;
    createdAt: string;
    settledAt?: string;
  }>;
  recentExpenses: Array<{
    id: string;
    category: string;
    description: string;
    amount: number;
    paidFromDrawer?: boolean;
    recordedBy?: string;
    createdAt: string;
  }>;
  recentShifts: Array<{
    id: string;
    openedByName: string;
    openedAt: string;
    closedAt?: string;
    closedByName?: string;
    businessDateKey?: string;
    status: string;
    openingFloat: number;
    cashPayouts?: number;
    expectedCash?: number;
    countedCash?: number;
    variance?: number;
  }>;
  customers?: Array<{
    id: string;
    name: string;
    phone: string;
    loyaltyPoints: number;
    totalSpend: number;
    orderCount: number;
    lastVisitAt: string;
  }>;
}

export interface ShopVaultRecord {
  keyHash: string;
  shopId: string;
  ownerUid: string;
  checksum: string;
  shopProfile: {
    name: string;
    branch: string;
    city: string;
    currency: string;
    taxRate: number;
    taxMode: 'inclusive' | 'exclusive';
    businessType: 'restaurant' | 'mart_grocery';
    tagline?: string;
    receiptHeader?: string;
    receiptFooter?: string;
    serviceChargePercent?: number;
    deliveryFee?: number;
    autoLockMinutes?: number;
    loyaltyEarnRate?: number;
    loyaltyPointValue?: number;
    billPartnerDomain?: string;
    websiteSlug?: string;
    websitePublished?: boolean;
    showLogoOnReceipt?: boolean;
    requirePinOnStaffTap?: boolean;
    hideQuickLoginOnLock?: boolean;
    nextTokenNumber?: number;
    nextOrderSeq?: number;
    logoDataUrl?: string;
    customBillQrImageDataUrl?: string;
    customBillQrValue?: string;
    customBillQrLabel?: string;
    openingTime?: string;
    closingTime?: string;
    kdsAutoServeMinutes?: number;
    defaultPackagingFee?: number;
    deliveryZones?: DeliveryZoneOption[];
  };
  summary?: CloudBackupRecord['summary'];
  categories: CloudBackupRecord['categories'];
  menuItems: CloudBackupRecord['menuItems'];
  tables: CloudBackupRecord['tables'];
  recentOrders?: CloudBackupRecord['recentOrders'];
  recentExpenses?: CloudBackupRecord['recentExpenses'];
  recentShifts?: CloudBackupRecord['recentShifts'];
  backupTimestampIso?: string;
  backupTimestampMs?: number;
}

export interface AndroidReleaseManifest {
  releaseId: string;
  versionCode: number;
  versionName: string;
  apkUrl: string;
  releaseNotes: string;
  mandatory: boolean;
  updatedByUid: string;
  updatedAtMs?: number;
}

export interface CloudExpenseRecord {
  expenseId: string;
  shopId: string;
  category: string;
  description: string;
  amount: number;
  recordedBy: string;
  expenseCreatedAt: string;
}

export interface PublicCategorySummary {
  id: string;
  name: string;
  sortOrder: number;
}

export interface PublicStorefrontRecord {
  shopId: string;
  ownerUid: string;
  name: string;
  tagline?: string;
  branch: string;
  city: string;
  currency: string;
  taxRate: number;
  taxMode: 'inclusive' | 'exclusive';
  deliveryFee?: number;
  businessType?: 'restaurant' | 'mart_grocery';
  websiteSlug?: string;
  headline?: string;
  accentColor?: WebsiteAccentColor;
  customDomain?: string;
  websiteDomain?: string;
  billPartner?: string;
  categories?: PublicCategorySummary[];
  whatsappPhone?: string;
  allowTakeaway?: boolean;
  allowDelivery?: boolean;
  isPublished: boolean;
}

export interface PublicCatalogItemRecord {
  itemId: string;
  shopId: string;
  ownerUid: string;
  name: string;
  categoryId?: string;
  categoryName: string;
  categorySortOrder?: number;
  sku?: string;
  barcode?: string;
  price: number;
  unit?: string;
  variants?: MenuVariant[];
  available: boolean;
}

export interface WebOrderItemPayload {
  itemId: string;
  name: string;
  unitPrice: number;
  quantity: number;
}

export interface WebOrderRecord {
  orderId: string;
  shopId: string;
  customerUid: string;
  customerName: string;
  customerPhone?: string;
  deliveryAddress?: string;
  orderType: 'takeaway' | 'delivery';
  status: 'pending' | 'accepted' | 'completed' | 'cancelled';
  items: WebOrderItemPayload[];
  grandTotal: number;
  note?: string;
  createdAtMs?: number;
}

function sanitizeId(raw: string): string {
  const clean = raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
  return clean || `id_${Date.now()}`;
}

export function sanitizeWebsiteSlug(raw: string, fallbackName: string, shopId: string): string {
  const clean = raw
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  if (clean.length >= 2) return clean;
  const fallback = deriveShopWebsiteSlug(fallbackName, shopId).replace(/[^a-z0-9_-]/g, '-');
  return fallback.length >= 2 ? fallback : 'shop-store';
}

export async function ensureCloudUserProfile(user: User): Promise<void> {
  const path = `users/${user.uid}`;
  const ref = doc(firestoreDb, 'users', user.uid);
  try {
    const snap = await getDoc(ref);
    const displayName = (user.displayName || user.email?.split('@')[0] || 'Owner').slice(0, 120);
    const email = (user.email || 'unknown@example.com').slice(0, 160);
    if (!snap.exists()) {
      await setDoc(ref, {
        uid: user.uid,
        email,
        displayName,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, {
        displayName,
        email,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

async function upsertShopSummaryDoc(
  dbSnapshot: ShopDatabase,
  user: User,
  websitePublished: boolean,
  websiteSlug: string,
  websiteCustomDomain: string
): Promise<string> {
  const shopId = sanitizeId(dbSnapshot.shop.shop_id);
  const shopRef = doc(firestoreDb, 'shops', shopId);
  const analytics = computeSalesAnalytics(dbSnapshot.orders);
  const totalExpenses = roundMoney(
    dbSnapshot.expenses.reduce((sum, e) => sum + e.amount, 0)
  );
  const netProfit = roundMoney(analytics.totalRevenue - totalExpenses);
  const lowStockCount = dbSnapshot.menuItems.filter(
    (m) => m.trackStock && m.stockQty <= m.lowStockThreshold
  ).length;
  const openShiftCount = dbSnapshot.shifts.filter((s) => s.status === 'open').length;
  const activeStaffCount = dbSnapshot.users.filter((u) => u.active).length;

  const paymentSummary: Record<string, number> = {
    cash: roundMoney(analytics.byPaymentMethod.cash),
    card: roundMoney(analytics.byPaymentMethod.card),
    bank: roundMoney(analytics.byPaymentMethod.bank),
    online: roundMoney(analytics.byPaymentMethod.online),
  };

  const settledOrders = dbSnapshot.orders.filter((o) => o.status === 'settled');
  const channelSummary: Record<string, number> = {
    dine_in: roundMoney(
      settledOrders
        .filter((o) => o.orderType === 'dine_in')
        .reduce((sum, o) => sum + o.grandTotal, 0)
    ),
    takeaway: roundMoney(
      settledOrders
        .filter((o) => o.orderType === 'takeaway')
        .reduce((sum, o) => sum + o.grandTotal, 0)
    ),
    delivery: roundMoney(
      settledOrders
        .filter((o) => o.orderType === 'delivery')
        .reduce((sum, o) => sum + o.grandTotal, 0)
    ),
  };

  const topItems = analytics.topItems.slice(0, 10).map((t) => ({
    name: t.name.slice(0, 80),
    qty: t.quantity,
    revenue: roundMoney(t.revenue),
  }));

  const existingShop = await getDoc(shopRef);
  const updatableShopFields = {
    ownerEmail: (user.email || 'owner@trivoxpos.app').slice(0, 160),
    name: (dbSnapshot.shop.name || 'Shop').slice(0, 120),
    branch: (dbSnapshot.shop.branch || 'Main').slice(0, 120),
    city: (dbSnapshot.shop.city || 'Lahore').slice(0, 80),
    currency: (dbSnapshot.shop.currency || 'PKR').slice(0, 8),
    taxRate: Math.min(50, Math.max(0, Number(dbSnapshot.shop.taxRate) || 0)),
    taxMode: dbSnapshot.shop.taxMode,
    businessType: dbSnapshot.shop.businessType || 'restaurant',
    websitePublished,
    websiteSlug,
    ...(websiteCustomDomain ? { websiteCustomDomain } : {}),
    ...(dbSnapshot.shop.openingTime ? { openingTime: dbSnapshot.shop.openingTime.slice(0, 10) } : {}),
    ...(dbSnapshot.shop.closingTime ? { closingTime: dbSnapshot.shop.closingTime.slice(0, 10) } : {}),
    ...(dbSnapshot.shop.kdsAutoServeMinutes !== undefined
      ? { kdsAutoServeMinutes: Math.min(240, Math.max(0, Math.round(Number(dbSnapshot.shop.kdsAutoServeMinutes) || 0))) }
      : {}),
    totalRevenue: roundMoney(analytics.totalRevenue),
    settledCount: analytics.settledCount,
    avgTicket: roundMoney(analytics.avgTicket),
    totalExpenses,
    netProfit,
    openShiftCount,
    activeStaffCount,
    lowStockCount,
    paymentSummary,
    channelSummary,
    topItems,
    updatedAt: serverTimestamp(),
  };

  if (!existingShop.exists()) {
    await setDoc(shopRef, {
      shopId,
      ownerUid: user.uid,
      ...updatableShopFields,
      createdAt: serverTimestamp(),
    });
  } else {
    await updateDoc(shopRef, updatableShopFields);
  }
  return shopId;
}

export async function syncCatalogAndStorefrontToFirestore(
  dbSnapshot: ShopDatabase,
  user: User,
  options?: { websitePublished?: boolean; skipShopSummaryUpdate?: boolean }
): Promise<{ syncedAt: string; catalogSynced: number; deletedCount: number }> {
  const shopId = sanitizeId(dbSnapshot.shop.shop_id);
  const publicPath = `publicShops/${shopId}`;
  const websitePublished =
    options?.websitePublished !== undefined
      ? options.websitePublished
      : Boolean(dbSnapshot.shop.websitePublished);
  const websiteSlug = sanitizeWebsiteSlug(
    dbSnapshot.shop.websiteSlug || '',
    dbSnapshot.shop.name,
    shopId
  );
  const websiteCustomDomain = (dbSnapshot.shop.websiteCustomDomain || '')
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/+$/, '')
    .slice(0, 120);
  const websiteDomain = (
    websiteCustomDomain ||
    dbSnapshot.shop.website ||
    `pos-web/${websiteSlug}`
  )
    .trim()
    .slice(0, 160);
  const billPartner = (dbSnapshot.shop.billPartnerDomain || 'trivoxsolutions.online')
    .trim()
    .slice(0, 120);

  try {
    if (!options?.skipShopSummaryUpdate) {
      await ensureCloudUserProfile(user);
      await upsertShopSummaryDoc(
        dbSnapshot,
        user,
        websitePublished,
        websiteSlug,
        websiteCustomDomain
      );
    }

    const publicRef = doc(firestoreDb, 'publicShops', shopId);
    const existingPublic = await getDoc(publicRef);
    const headline = (dbSnapshot.shop.websiteHeadline || dbSnapshot.shop.name || 'Shop')
      .trim()
      .slice(0, 140);
    const whatsappPhone = (dbSnapshot.shop.websiteWhatsapp || dbSnapshot.shop.phone || '')
      .trim()
      .slice(0, 32);

    const sortedCategories = [...dbSnapshot.categories]
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .slice(0, 40)
      .map((c, idx) => ({
        id: sanitizeId(c.id),
        name: (c.name || 'Menu').slice(0, 80),
        sortOrder: Number.isFinite(c.sortOrder) && c.sortOrder >= 0 ? c.sortOrder : idx + 1,
      }));

    const publicFields = {
      name: (dbSnapshot.shop.name || 'Shop').slice(0, 120),
      ...(dbSnapshot.shop.tagline ? { tagline: dbSnapshot.shop.tagline.slice(0, 180) } : {}),
      branch: (dbSnapshot.shop.branch || 'Main').slice(0, 120),
      city: (dbSnapshot.shop.city || 'Lahore').slice(0, 80),
      currency: (dbSnapshot.shop.currency || 'PKR').slice(0, 8),
      taxRate: Math.min(50, Math.max(0, Number(dbSnapshot.shop.taxRate) || 0)),
      taxMode: dbSnapshot.shop.taxMode,
      deliveryFee: Math.max(0, Number(dbSnapshot.shop.deliveryFee) || 0),
      businessType: dbSnapshot.shop.businessType || 'restaurant',
      websiteSlug,
      headline,
      accentColor: dbSnapshot.shop.websiteAccent || 'blue',
      ...(websiteCustomDomain ? { customDomain: websiteCustomDomain } : {}),
      websiteDomain,
      billPartner,
      categories: sortedCategories,
      ...(whatsappPhone ? { whatsappPhone } : {}),
      allowTakeaway: dbSnapshot.shop.websiteAllowTakeaway !== false,
      allowDelivery: dbSnapshot.shop.websiteAllowDelivery !== false,
      isPublished: websitePublished,
      updatedAt: serverTimestamp(),
    };

    if (!existingPublic.exists() && websitePublished) {
      await setDoc(publicRef, {
        shopId,
        ownerUid: user.uid,
        ...publicFields,
        createdAt: serverTimestamp(),
      });
    } else if (existingPublic.exists()) {
      await updateDoc(publicRef, publicFields);
    }

    let catalogSynced = 0;
    let deletedCount = 0;

    if (websitePublished) {
      const catById = new Map(
        sortedCategories.map((c, idx) => [c.id, { name: c.name, sortOrder: c.sortOrder ?? idx + 1 }])
      );
      const rawCatById = new Map(
        dbSnapshot.categories.map((c, idx) => [
          c.id,
          { name: c.name, sortOrder: Number.isFinite(c.sortOrder) && c.sortOrder >= 0 ? c.sortOrder : idx + 1 },
        ])
      );

      const itemsToPublish = dbSnapshot.menuItems.slice(0, 150);
      const activeIds = new Set(itemsToPublish.map((m) => sanitizeId(m.id)));

      const existingSnap = await getDocs(
        collection(firestoreDb, 'publicShops', shopId, 'catalog')
      );
      const existingIds = new Set(existingSnap.docs.map((d) => d.id));

      // Remove deleted items from connected storefront catalog
      const orphanedDocs = existingSnap.docs.filter((d) => !activeIds.has(d.id));
      for (const orphan of orphanedDocs) {
        await deleteDoc(doc(firestoreDb, 'publicShops', shopId, 'catalog', orphan.id));
        deletedCount++;
      }

      const catBatch = writeBatch(firestoreDb);
      for (const item of itemsToPublish) {
        const iid = sanitizeId(item.id);
        const itemRef = doc(firestoreDb, 'publicShops', shopId, 'catalog', iid);
        const catInfo =
          rawCatById.get(item.categoryId) ||
          catById.get(sanitizeId(item.categoryId)) || { name: 'Menu', sortOrder: 99 };

        const compactVariants = (item.variants || []).slice(0, 15).map((v) => ({
          id: sanitizeId(v.id),
          name: (v.name || 'Regular').slice(0, 60),
          priceOverride: Math.max(0, roundMoney(v.priceOverride)),
        }));

        const fields = {
          name: item.name.slice(0, 140),
          categoryId: sanitizeId(item.categoryId || 'general'),
          categoryName: (catInfo.name || 'Menu').slice(0, 80),
          categorySortOrder: Math.max(0, Number(catInfo.sortOrder) || 0),
          ...(item.sku ? { sku: item.sku.slice(0, 64) } : {}),
          ...(item.barcode ? { barcode: item.barcode.slice(0, 64) } : {}),
          price: Math.max(0, roundMoney(item.price)),
          unit: (item.unit || 'pcs').slice(0, 16),
          variants: compactVariants,
          available: Boolean(item.available),
          updatedAt: serverTimestamp(),
        };

        if (!existingIds.has(iid)) {
          catBatch.set(itemRef, {
            itemId: iid,
            shopId,
            ownerUid: user.uid,
            ...fields,
            createdAt: serverTimestamp(),
          });
        } else {
          catBatch.update(itemRef, fields);
        }
        catalogSynced++;
      }
      if (catalogSynced > 0) {
        await catBatch.commit();
      }
    }

    return {
      syncedAt: new Date().toISOString(),
      catalogSynced,
      deletedCount,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, publicPath);
  }
}

export async function syncShopToFirestore(
  dbSnapshot: ShopDatabase,
  user: User,
  options?: { websitePublished?: boolean }
): Promise<{ syncedAt: string; ordersSynced: number; catalogSynced: number }> {
  await ensureCloudUserProfile(user);

  const shopId = sanitizeId(dbSnapshot.shop.shop_id);
  const shopPath = `shops/${shopId}`;

  const websitePublished =
    options?.websitePublished !== undefined
      ? options.websitePublished
      : Boolean(dbSnapshot.shop.websitePublished);
  const websiteSlug = sanitizeWebsiteSlug(
    dbSnapshot.shop.websiteSlug || '',
    dbSnapshot.shop.name,
    shopId
  );
  const websiteCustomDomain = (dbSnapshot.shop.websiteCustomDomain || '')
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/+$/, '')
    .slice(0, 120);

  try {
    await upsertShopSummaryDoc(
      dbSnapshot,
      user,
      websitePublished,
      websiteSlug,
      websiteCustomDomain
    );

    // Sync up to 60 recent orders using bounded batches
    const recentOrders = dbSnapshot.orders.slice(0, 60);
    const orderBatch = writeBatch(firestoreDb);
    let ordersSynced = 0;

    for (const order of recentOrders) {
      const oid = sanitizeId(order.id);
      const oRef = doc(firestoreDb, 'shops', shopId, 'orders', oid);
      const existingOrder = await getDoc(oRef);
      const itemCount = order.items.reduce((s, it) => s + it.quantity, 0);
      const paymentMethods = Array.from(
        new Set(order.payments.map((p) => String(p.method).slice(0, 24)))
      ).slice(0, 5);
      const tokenNumber = Math.max(0, Math.round(Number(order.tokenNumber) || 0));
      const deliveryFeeAmount =
        order.orderType === 'delivery'
          ? Math.max(0, roundMoney(order.deliveryFeeAmount ?? dbSnapshot.shop.deliveryFee ?? 0))
          : 0;
      const riderName = order.deliveryInfo?.riderName?.trim().slice(0, 120) || '';
      const customerName = (order.deliveryInfo?.customerName || order.customerName || '')
        .trim()
        .slice(0, 120);
      const businessDateKey = getBusinessDateKey(order.settledAt || order.createdAt, dbSnapshot.shop);

      if (!existingOrder.exists()) {
        orderBatch.set(oRef, {
          orderId: oid,
          shopId,
          ownerUid: user.uid,
          orderNumber: order.orderNumber.slice(0, 64),
          orderType: order.orderType,
          status: order.status,
          cashierName: (order.settledByName || order.createdByName || 'Staff').slice(0, 120),
          subtotal: roundMoney(order.subtotal),
          discountTotal: roundMoney(order.discountTotal),
          taxTotal: roundMoney(order.taxTotal),
          grandTotal: roundMoney(order.grandTotal),
          paidTotal: roundMoney(order.paidTotal),
          itemCount,
          paymentMethods,
          tokenNumber,
          deliveryFeeAmount,
          ...(riderName ? { riderName } : {}),
          ...(customerName ? { customerName } : {}),
          businessDateKey,
          orderCreatedAt: order.createdAt.slice(0, 64),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } else {
        orderBatch.update(oRef, {
          status: order.status,
          subtotal: roundMoney(order.subtotal),
          discountTotal: roundMoney(order.discountTotal),
          taxTotal: roundMoney(order.taxTotal),
          grandTotal: roundMoney(order.grandTotal),
          paidTotal: roundMoney(order.paidTotal),
          itemCount,
          paymentMethods,
          tokenNumber,
          deliveryFeeAmount,
          ...(riderName ? { riderName } : {}),
          ...(customerName ? { customerName } : {}),
          businessDateKey,
          updatedAt: serverTimestamp(),
        });
      }
      ordersSynced++;
    }
    if (ordersSynced > 0) {
      await orderBatch.commit();
    }

    // Sync up to 50 recent expenses
    const recentExpenses = dbSnapshot.expenses.slice(0, 50);
    if (recentExpenses.length > 0) {
      const expBatch = writeBatch(firestoreDb);
      for (const exp of recentExpenses) {
        const eid = sanitizeId(exp.id);
        const eRef = doc(firestoreDb, 'shops', shopId, 'expenses', eid);
        const existingExp = await getDoc(eRef);
        if (!existingExp.exists()) {
          expBatch.set(eRef, {
            expenseId: eid,
            shopId,
            ownerUid: user.uid,
            category: exp.category.slice(0, 64),
            description: exp.description.slice(0, 240),
            amount: roundMoney(exp.amount),
            recordedBy: exp.recordedBy.slice(0, 120),
            expenseCreatedAt: exp.createdAt.slice(0, 64),
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        } else {
          expBatch.update(eRef, {
            category: exp.category.slice(0, 64),
            description: exp.description.slice(0, 240),
            amount: roundMoney(exp.amount),
            updatedAt: serverTimestamp(),
          });
        }
      }
      await expBatch.commit();
    }

    const catalogResult = await syncCatalogAndStorefrontToFirestore(dbSnapshot, user, {
      websitePublished,
      skipShopSummaryUpdate: true,
    });

    return {
      syncedAt: catalogResult.syncedAt,
      ordersSynced,
      catalogSynced: catalogResult.catalogSynced,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, shopPath);
  }
}

export async function fetchOwnerCloudShops(user: User): Promise<CloudShopSummary[]> {
  const path = 'shops';
  try {
    const q = query(
      collection(firestoreDb, path),
      where('ownerUid', '==', user.uid),
      limit(25)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        shopId: data.shopId,
        ownerUid: data.ownerUid,
        ownerEmail: data.ownerEmail,
        name: data.name,
        branch: data.branch,
        city: data.city,
        currency: data.currency,
        taxRate: data.taxRate,
        taxMode: data.taxMode,
        businessType: data.businessType,
        websitePublished: Boolean(data.websitePublished),
        websiteSlug: data.websiteSlug,
        websiteCustomDomain: data.websiteCustomDomain,
        openingTime: data.openingTime,
        closingTime: data.closingTime,
        kdsAutoServeMinutes:
          data.kdsAutoServeMinutes !== undefined ? Number(data.kdsAutoServeMinutes) : undefined,
        totalRevenue: Number(data.totalRevenue || 0),
        settledCount: Number(data.settledCount || 0),
        avgTicket: Number(data.avgTicket || 0),
        totalExpenses: Number(data.totalExpenses || 0),
        netProfit: Number(data.netProfit || 0),
        openShiftCount: Number(data.openShiftCount || 0),
        activeStaffCount: Number(data.activeStaffCount || 0),
        lowStockCount: Number(data.lowStockCount || 0),
        paymentSummary: (data.paymentSummary || {}) as Record<string, number>,
        channelSummary: (data.channelSummary || {}) as Record<string, number>,
        topItems: (data.topItems || []) as Array<{ name: string; qty: number; revenue: number }>,
        updatedAtMs:
          data.updatedAt && typeof data.updatedAt.toMillis === 'function'
            ? data.updatedAt.toMillis()
            : undefined,
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function pushCloudBackupSnapshotToFirestore(
  dbSnapshot: ShopDatabase,
  user: User,
  options: { reason: string; checksum: string; ensureShopSummary?: boolean }
): Promise<string> {
  const shopId = sanitizeId(dbSnapshot.shop.shop_id);
  const backupId = sanitizeId(`bkp_${Date.now()}_${options.checksum}`);
  const path = `shops/${shopId}/backups/${backupId}`;

  try {
    if (options.ensureShopSummary !== false) {
      await ensureCloudUserProfile(user);
      const slug = sanitizeWebsiteSlug(
        dbSnapshot.shop.websiteSlug || '',
        dbSnapshot.shop.name,
        shopId
      );
      const customDom = (dbSnapshot.shop.websiteCustomDomain || '')
        .trim()
        .replace(/^https?:\/\//i, '')
        .replace(/\/+$/, '')
        .slice(0, 120);
      await upsertShopSummaryDoc(
        dbSnapshot,
        user,
        Boolean(dbSnapshot.shop.websitePublished),
        slug,
        customDom
      );
    }

    const analytics = computeSalesAnalytics(dbSnapshot.orders);
    const totalExpenses = roundMoney(
      dbSnapshot.expenses.reduce((sum, e) => sum + e.amount, 0)
    );
    const netProfit = roundMoney(analytics.totalRevenue - totalExpenses);
    const settledOrders = dbSnapshot.orders.filter((o) => o.status === 'settled');

    const payload: CloudBackupRecord = {
      backupId,
      shopId,
      ownerUid: user.uid,
      ownerEmail: (user.email || 'owner@trivoxpos.app').slice(0, 160),
      reason: (options.reason || 'scheduled').slice(0, 32),
      checksum: options.checksum.slice(0, 32),
      createdAtIso: new Date().toISOString(),
      createdAtMs: Date.now(),
      shopProfile: {
        name: (dbSnapshot.shop.name || 'Shop').slice(0, 120),
        branch: (dbSnapshot.shop.branch || 'Main').slice(0, 120),
        city: (dbSnapshot.shop.city || 'Lahore').slice(0, 80),
        currency: (dbSnapshot.shop.currency || 'PKR').slice(0, 8),
        taxRate: Math.min(50, Math.max(0, Number(dbSnapshot.shop.taxRate) || 0)),
        taxMode: dbSnapshot.shop.taxMode,
        businessType: dbSnapshot.shop.businessType || 'restaurant',
        ...(dbSnapshot.shop.tagline ? { tagline: dbSnapshot.shop.tagline.slice(0, 180) } : {}),
        ...(dbSnapshot.shop.phone ? { phone: dbSnapshot.shop.phone.slice(0, 32) } : {}),
        ...(dbSnapshot.shop.address ? { address: dbSnapshot.shop.address.slice(0, 200) } : {}),
        ...(dbSnapshot.shop.ntnTaxId ? { ntnTaxId: dbSnapshot.shop.ntnTaxId.slice(0, 40) } : {}),
        ...(dbSnapshot.shop.receiptHeader
          ? { receiptHeader: dbSnapshot.shop.receiptHeader.slice(0, 240) }
          : {}),
        ...(dbSnapshot.shop.receiptFooter
          ? { receiptFooter: dbSnapshot.shop.receiptFooter.slice(0, 240) }
          : {}),
        ...(dbSnapshot.shop.serviceChargePercent !== undefined
          ? { serviceChargePercent: Math.max(0, Number(dbSnapshot.shop.serviceChargePercent) || 0) }
          : {}),
        ...(dbSnapshot.shop.deliveryFee !== undefined
          ? { deliveryFee: Math.max(0, Number(dbSnapshot.shop.deliveryFee) || 0) }
          : {}),
        ...(dbSnapshot.shop.autoLockMinutes !== undefined
          ? { autoLockMinutes: Math.max(1, Number(dbSnapshot.shop.autoLockMinutes) || 15) }
          : {}),
        ...(dbSnapshot.shop.loyaltyEarnRate !== undefined
          ? { loyaltyEarnRate: Math.max(0, Number(dbSnapshot.shop.loyaltyEarnRate) || 0) }
          : {}),
        ...(dbSnapshot.shop.loyaltyPointValue !== undefined
          ? { loyaltyPointValue: Math.max(0, Number(dbSnapshot.shop.loyaltyPointValue) || 0) }
          : {}),
        ...(dbSnapshot.shop.logoDataUrl && dbSnapshot.shop.logoDataUrl.length <= 36000
          ? { logoDataUrl: dbSnapshot.shop.logoDataUrl }
          : {}),
        ...(dbSnapshot.shop.customBillQrImageDataUrl &&
        dbSnapshot.shop.customBillQrImageDataUrl.length <= 36000
          ? { customBillQrImageDataUrl: dbSnapshot.shop.customBillQrImageDataUrl }
          : {}),
        ...(dbSnapshot.shop.showLogoOnReceipt !== undefined
          ? { showLogoOnReceipt: Boolean(dbSnapshot.shop.showLogoOnReceipt) }
          : {}),
        ...(dbSnapshot.shop.websitePublished !== undefined
          ? { websitePublished: Boolean(dbSnapshot.shop.websitePublished) }
          : {}),
        ...(dbSnapshot.shop.websiteSlug
          ? { websiteSlug: dbSnapshot.shop.websiteSlug.slice(0, 80) }
          : {}),
        ...(dbSnapshot.shop.websiteCustomDomain
          ? { websiteCustomDomain: dbSnapshot.shop.websiteCustomDomain.slice(0, 120) }
          : {}),
        ...(dbSnapshot.shop.billPartnerDomain
          ? { billPartnerDomain: dbSnapshot.shop.billPartnerDomain.slice(0, 120) }
          : {}),
        ...(dbSnapshot.shop.requirePinOnStaffTap !== undefined
          ? { requirePinOnStaffTap: Boolean(dbSnapshot.shop.requirePinOnStaffTap) }
          : {}),
        ...(dbSnapshot.shop.hideQuickLoginOnLock !== undefined
          ? { hideQuickLoginOnLock: Boolean(dbSnapshot.shop.hideQuickLoginOnLock) }
          : {}),
        nextTokenNumber: Math.max(1, Number(dbSnapshot.nextTokenNumber) || 1),
        nextOrderSeq: Math.max(1, Number(dbSnapshot.nextOrderSeq) || 1),
        ...(dbSnapshot.shop.customBillQrValue
          ? { customBillQrValue: dbSnapshot.shop.customBillQrValue.slice(0, 240) }
          : {}),
        ...(dbSnapshot.shop.customBillQrLabel
          ? { customBillQrLabel: dbSnapshot.shop.customBillQrLabel.slice(0, 80) }
          : {}),
        ...(dbSnapshot.shop.openingTime ? { openingTime: dbSnapshot.shop.openingTime.slice(0, 10) } : {}),
        ...(dbSnapshot.shop.closingTime ? { closingTime: dbSnapshot.shop.closingTime.slice(0, 10) } : {}),
        ...(dbSnapshot.shop.kdsAutoServeMinutes !== undefined
          ? { kdsAutoServeMinutes: Math.max(0, Math.round(Number(dbSnapshot.shop.kdsAutoServeMinutes) || 0)) }
          : {}),
        ...(dbSnapshot.shop.defaultPackagingFee !== undefined
          ? { defaultPackagingFee: Math.max(0, roundMoney(dbSnapshot.shop.defaultPackagingFee)) }
          : {}),
        ...(dbSnapshot.shop.deliveryZones && dbSnapshot.shop.deliveryZones.length > 0
          ? { deliveryZones: dbSnapshot.shop.deliveryZones.slice(0, 20) }
          : {}),
      },
      summary: {
        totalRevenue: roundMoney(analytics.totalRevenue),
        settledCount: analytics.settledCount,
        totalExpenses,
        netProfit,
        ordersCount: dbSnapshot.orders.length,
        itemsCount: dbSnapshot.menuItems.length,
        tablesCount: dbSnapshot.tables.length,
        paymentSummary: {
          cash: roundMoney(analytics.byPaymentMethod.cash),
          card: roundMoney(analytics.byPaymentMethod.card),
          bank: roundMoney(analytics.byPaymentMethod.bank),
          online: roundMoney(analytics.byPaymentMethod.online),
        },
        channelSummary: {
          dine_in: roundMoney(
            settledOrders
              .filter((o) => o.orderType === 'dine_in')
              .reduce((s, o) => s + o.grandTotal, 0)
          ),
          takeaway: roundMoney(
            settledOrders
              .filter((o) => o.orderType === 'takeaway')
              .reduce((s, o) => s + o.grandTotal, 0)
          ),
          delivery: roundMoney(
            settledOrders
              .filter((o) => o.orderType === 'delivery')
              .reduce((s, o) => s + o.grandTotal, 0)
          ),
        },
      },
      categories: dbSnapshot.categories.slice(0, 40).map((c, idx) => ({
        id: sanitizeId(c.id),
        name: (c.name || 'Category').slice(0, 80),
        sortOrder: Number.isFinite(c.sortOrder) ? c.sortOrder : idx + 1,
        kotStation: (c.kotStation || 'hot_kitchen').slice(0, 32),
      })),
      menuItems: dbSnapshot.menuItems.slice(0, 120).map((m) => ({
        id: sanitizeId(m.id),
        categoryId: sanitizeId(m.categoryId || 'general'),
        name: (m.name || 'Item').slice(0, 120),
        sku: (m.sku || '').slice(0, 40),
        ...(m.barcode ? { barcode: m.barcode.slice(0, 48) } : {}),
        price: Math.max(0, roundMoney(m.price)),
        ...(m.costPrice !== undefined ? { costPrice: Math.max(0, roundMoney(m.costPrice)) } : {}),
        ...(m.unit ? { unit: m.unit.slice(0, 16) } : {}),
        ...(m.iconKey ? { iconKey: String(m.iconKey).slice(0, 40) } : {}),
        ...(m.isFavorite ? { isFavorite: true } : {}),
        trackStock: Boolean(m.trackStock),
        stockQty: Math.max(0, Number(m.stockQty) || 0),
        lowStockThreshold: Math.max(0, Number(m.lowStockThreshold) || 0),
        available: Boolean(m.available),
        ...(m.variants && m.variants.length > 0
          ? {
              variants: m.variants.slice(0, 8).map((v) => ({
                id: sanitizeId(v.id),
                name: (v.name || 'Regular').slice(0, 50),
                priceOverride: Math.max(0, roundMoney(v.priceOverride)),
              })),
            }
          : {}),
        ...(m.modifiers && m.modifiers.length > 0
          ? {
              modifiers: m.modifiers.slice(0, 8).map((mod) => ({
                id: sanitizeId(mod.id),
                name: (mod.name || 'Extra').slice(0, 50),
                priceDelta: roundMoney(mod.priceDelta),
              })),
            }
          : {}),
      })),
      tables: dbSnapshot.tables.slice(0, 60).map((t) => ({
        id: sanitizeId(t.id),
        name: (t.name || 'Table').slice(0, 40),
        zone: (t.zone || 'Main Hall').slice(0, 40),
        seats: Math.max(1, Math.min(30, Number(t.seats) || 4)),
        status: (t.status || 'available').slice(0, 24),
        ...(t.shape ? { shape: t.shape } : {}),
      })),
      recentOrders: dbSnapshot.orders.slice(0, 40).map((o) => ({
        id: sanitizeId(o.id),
        orderNumber: (o.orderNumber || '').slice(0, 64),
        tokenNumber: Number(o.tokenNumber) || 1,
        orderType: o.orderType,
        status: o.status,
        ...(o.tableId ? { tableId: sanitizeId(o.tableId) } : {}),
        ...(o.tableName ? { tableName: o.tableName.slice(0, 40) } : {}),
        ...(o.customerName ? { customerName: o.customerName.slice(0, 80) } : {}),
        ...(o.customerPhone ? { customerPhone: o.customerPhone.slice(0, 32) } : {}),
        ...(o.orderNote ? { orderNote: o.orderNote.slice(0, 180) } : {}),
        ...(o.deliveryInfo ? { deliveryInfo: o.deliveryInfo } : {}),
        cashierName: (o.settledByName || o.createdByName || 'Staff').slice(0, 80),
        subtotal: roundMoney(o.subtotal),
        discountTotal: roundMoney(o.discountTotal),
        taxTotal: roundMoney(o.taxTotal),
        ...(o.roundOffAmount !== undefined ? { roundOffAmount: roundMoney(o.roundOffAmount) } : {}),
        grandTotal: Math.max(0, roundMoney(o.grandTotal)),
        paidTotal: roundMoney(o.paidTotal),
        changeDue: roundMoney(o.changeDue),
        paymentMethods: Array.from(
          new Set(o.payments.map((p) => String(p.method).slice(0, 24)))
        ).slice(0, 5),
        payments: o.payments.slice(0, 5).map((p) => ({
          id: sanitizeId(p.id),
          method: String(p.method).slice(0, 24),
          amount: roundMoney(p.amount),
        })),
        items: o.items.slice(0, 20).map((it) => ({
          lineId: sanitizeId(it.lineId),
          menuItemId: sanitizeId(it.menuItemId),
          name: (it.name || 'Item').slice(0, 80),
          categoryId: sanitizeId(it.categoryId || 'general'),
          kotStation: (it.kotStation || 'hot_kitchen').slice(0, 24),
          quantity: Math.max(0.01, Number(it.quantity) || 1),
          unitPrice: Math.max(0, roundMoney(it.unitPrice)),
          ...(it.variantName ? { variantName: it.variantName.slice(0, 40) } : {}),
        })),
        createdAt: o.createdAt.slice(0, 64),
        ...(o.settledAt ? { settledAt: o.settledAt.slice(0, 64) } : {}),
      })),
      recentExpenses: dbSnapshot.expenses.slice(0, 40).map((ex) => ({
        id: sanitizeId(ex.id),
        category: (ex.category || 'Misc').slice(0, 40),
        description: (ex.description || 'Expense').slice(0, 180),
        amount: Math.max(0, roundMoney(ex.amount)),
        paidFromDrawer: Boolean(ex.paidFromDrawer),
        recordedBy: (ex.recordedBy || 'Staff').slice(0, 80),
        createdAt: ex.createdAt.slice(0, 64),
      })),
      recentShifts: dbSnapshot.shifts.slice(0, 15).map((sh) => ({
        id: sanitizeId(sh.id),
        openedByName: (sh.openedByName || 'Cashier').slice(0, 80),
        openedAt: sh.openedAt.slice(0, 64),
        ...(sh.closedAt ? { closedAt: sh.closedAt.slice(0, 64) } : {}),
        ...(sh.closedByName ? { closedByName: sh.closedByName.slice(0, 80) } : {}),
        ...(sh.businessDateKey ? { businessDateKey: sh.businessDateKey.slice(0, 16) } : {}),
        status: sh.status,
        openingFloat: Math.max(0, roundMoney(sh.openingFloat)),
        cashPayouts: Math.max(0, roundMoney(sh.cashPayouts || 0)),
        ...(sh.expectedCash !== undefined ? { expectedCash: roundMoney(sh.expectedCash) } : {}),
        ...(sh.countedCash !== undefined ? { countedCash: roundMoney(sh.countedCash) } : {}),
        ...(sh.variance !== undefined ? { variance: roundMoney(sh.variance) } : {}),
      })),
      ...(dbSnapshot.customers && dbSnapshot.customers.length > 0
        ? {
            customers: dbSnapshot.customers.slice(0, 80).map((cu) => ({
              id: sanitizeId(cu.id),
              name: (cu.name || 'Customer').slice(0, 80),
              phone: (cu.phone || '').slice(0, 32),
              loyaltyPoints: Math.max(0, Math.round(Number(cu.loyaltyPoints) || 0)),
              totalSpend: Math.max(0, roundMoney(cu.totalSpend || 0)),
              orderCount: Math.max(0, Math.round(Number(cu.orderCount) || 0)),
              lastVisitAt: (cu.lastVisitAt || new Date().toISOString()).slice(0, 64),
            })),
          }
        : {}),
    };

    // Guard against Firestore 1MB document limit by trimming heavy order line arrays or media if needed
    if (JSON.stringify(payload).length > 720000) {
      payload.recentOrders = payload.recentOrders.map(({ items: _omit, ...rest }) => rest);
    }
    if (JSON.stringify(payload).length > 720000) {
      delete payload.shopProfile.logoDataUrl;
      delete payload.shopProfile.customBillQrImageDataUrl;
    }
    if (JSON.stringify(payload).length > 720000) {
      payload.menuItems = payload.menuItems.map(
        ({ variants: _v, modifiers: _m, ...rest }) => rest
      );
    }

    await setDoc(doc(firestoreDb, 'shops', shopId, 'backups', backupId), {
      ...payload,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    // Also refresh license-key-scoped Zero-PII recovery vault so new-device license login restores catalog & branding
    if (dbSnapshot.shop.license?.keyHash && /^[a-f0-9]{64}$/.test(dbSnapshot.shop.license.keyHash)) {
      void upsertShopVaultSnapshot(dbSnapshot, user, options.checksum).catch(() => {});
    }

    return backupId;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function fetchCloudBackupSnapshots(shopId: string): Promise<CloudBackupRecord[]> {
  const cleanShopId = sanitizeId(shopId);
  const path = `shops/${cleanShopId}/backups`;
  try {
    const q = query(
      collection(firestoreDb, 'shops', cleanShopId, 'backups'),
      orderBy('createdAtMs', 'desc'),
      limit(25)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data() as CloudBackupRecord);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export function downloadCloudBackupJson(snapshot: CloudBackupRecord): void {
  const blob = new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const datePart = (snapshot.createdAtIso || new Date().toISOString()).slice(0, 10);
  a.href = url;
  a.download = `TrivoxPOS_GoogleCloud_${snapshot.shopId}_${datePart}_${snapshot.checksum}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function normalizeStation(raw?: string): KotStation {
  return raw === 'bar_cafe' || raw === 'dessert' ? raw : 'hot_kitchen';
}

function normalizeUnit(raw?: string): ProductUnit {
  if (raw === 'kg' || raw === 'g' || raw === 'ltr' || raw === 'pack' || raw === 'box') {
    return raw;
  }
  return 'pcs';
}

function normalizePaymentMethod(raw?: string): PaymentMethod {
  if (
    raw === 'card' ||
    raw === 'raast' ||
    raw === 'jazzcash' ||
    raw === 'easypaisa' ||
    raw === 'bank'
  ) {
    return raw;
  }
  return 'cash';
}

export function buildRestorableEnvelopeFromCloudBackup(
  snapshot: CloudBackupRecord,
  currentDb: ShopDatabase,
  options?: { preserveLocalCatalog?: boolean }
): BackupEnvelope {
  const preserveCatalog = Boolean(options?.preserveLocalCatalog);
  const existingItemMap = new Map(currentDb.menuItems.map((m) => [m.id, m]));
  const snapshotMenuItems: MenuItem[] =
    snapshot.menuItems && snapshot.menuItems.length > 0
      ? snapshot.menuItems.map((m) => {
          const prev = existingItemMap.get(m.id);
          return {
            id: m.id,
            categoryId: m.categoryId || prev?.categoryId || 'general',
            name: m.name,
            sku: m.sku || prev?.sku || m.id,
            barcode: m.barcode ?? prev?.barcode,
            price: roundMoney(m.price),
            costPrice: m.costPrice ?? prev?.costPrice,
            unit: m.unit ? normalizeUnit(m.unit) : prev?.unit || 'pcs',
            allowDecimalQty: prev?.allowDecimalQty,
            expiryDate: prev?.expiryDate,
            imageUrl: prev?.imageUrl,
            iconKey: (m.iconKey as MenuItem['iconKey']) ?? prev?.iconKey,
            isFavorite: m.isFavorite ?? prev?.isFavorite,
            trackStock: m.trackStock ?? prev?.trackStock ?? false,
            stockQty: m.stockQty ?? prev?.stockQty ?? 0,
            lowStockThreshold: m.lowStockThreshold ?? prev?.lowStockThreshold ?? 5,
            available: Boolean(m.available),
            variants:
              m.variants && m.variants.length > 0
                ? m.variants.map((v) => ({
                    id: v.id,
                    name: v.name,
                    priceOverride: roundMoney(v.priceOverride),
                  }))
                : prev?.variants || [],
            modifiers:
              m.modifiers && m.modifiers.length > 0
                ? m.modifiers.map((mod): MenuModifier => ({
                    id: mod.id,
                    name: mod.name,
                    priceDelta: roundMoney(mod.priceDelta),
                  }))
                : prev?.modifiers || [],
          };
        })
      : currentDb.menuItems;

  const restoredMenuItems: MenuItem[] = preserveCatalog
    ? [
        ...currentDb.menuItems,
        ...snapshotMenuItems.filter((sm) => !existingItemMap.has(sm.id)),
      ]
    : snapshotMenuItems;

  const existingOrderMap = new Map(currentDb.orders.map((o) => [o.id, o]));
  const statusRank: Record<OrderStatus, number> = {
    open: 1,
    held: 1,
    settled: 2,
    voided: 3,
    refunded: 3,
  };
  const snapshotOrders: Order[] = (snapshot.recentOrders || []).map((ro, idx) => {
    const prev = existingOrderMap.get(ro.id);
    const orderType: OrderType =
      ro.orderType === 'takeaway' || ro.orderType === 'delivery' ? ro.orderType : 'dine_in';
    const status: OrderStatus =
      ro.status === 'settled' ||
      ro.status === 'held' ||
      ro.status === 'voided' ||
      ro.status === 'refunded'
        ? ro.status
        : 'open';
    const items: OrderItem[] = (ro.items || []).map((it) => ({
      lineId: it.lineId,
      menuItemId: it.menuItemId,
      name: it.name,
      categoryId: it.categoryId,
      kotStation: normalizeStation(it.kotStation),
      quantity: it.quantity,
      unitPrice: roundMoney(it.unitPrice),
      variantName: it.variantName,
      modifiers: [],
    }));
    const payments =
      ro.payments && ro.payments.length > 0
        ? ro.payments.map((p) => ({
            id: p.id,
            method: normalizePaymentMethod(p.method),
            amount: roundMoney(p.amount),
          }))
        : (ro.paymentMethods || []).slice(0, 1).map((m, pIdx) => ({
            id: `pay_${ro.id}_${pIdx}`,
            method: normalizePaymentMethod(m),
            amount: roundMoney(ro.paidTotal ?? ro.grandTotal),
          }));

    if (prev && statusRank[prev.status] >= statusRank[status]) {
      return prev;
    }

    return {
      ...(prev || {}),
      id: ro.id,
      shop_id: snapshot.shopId || currentDb.shop.shop_id,
      orderNumber: ro.orderNumber || prev?.orderNumber || `ORD-${idx + 1}`,
      tokenNumber: ro.tokenNumber || prev?.tokenNumber || idx + 1,
      orderType,
      tableId: ro.tableId ?? prev?.tableId,
      tableName: ro.tableName ?? prev?.tableName,
      customerName: ro.customerName ?? prev?.customerName,
      customerPhone: ro.customerPhone ?? prev?.customerPhone,
      orderNote: ro.orderNote ?? prev?.orderNote,
      deliveryInfo: ro.deliveryInfo ?? prev?.deliveryInfo,
      status,
      sourceChannel: prev?.sourceChannel || 'pos',
      items: items.length > 0 ? items : prev?.items || [],
      subtotal: roundMoney(ro.subtotal ?? ro.grandTotal),
      discountTotal: roundMoney(ro.discountTotal ?? 0),
      taxTotal: roundMoney(ro.taxTotal ?? 0),
      roundOffAmount: ro.roundOffAmount ?? prev?.roundOffAmount,
      grandTotal: roundMoney(ro.grandTotal),
      payments: payments.length > 0 ? payments : prev?.payments || [],
      paidTotal: roundMoney(ro.paidTotal ?? ro.grandTotal),
      changeDue: roundMoney(ro.changeDue ?? 0),
      loyaltyPointsEarned: prev?.loyaltyPointsEarned ?? 0,
      loyaltyPointsRedeemed: prev?.loyaltyPointsRedeemed ?? 0,
      loyaltyDiscountAmount: prev?.loyaltyDiscountAmount ?? 0,
      createdByUserId: prev?.createdByUserId || currentDb.users[0]?.id || 'owner',
      createdByName: ro.cashierName || prev?.createdByName || 'Staff',
      settledByName: ro.cashierName || prev?.settledByName || undefined,
      createdAt: ro.createdAt || prev?.createdAt || new Date().toISOString(),
      settledAt: ro.settledAt ?? prev?.settledAt,
    };
  });

  const mergedOrdersMap = new Map<string, Order>();
  for (const ord of snapshotOrders) mergedOrdersMap.set(ord.id, ord);
  for (const ord of currentDb.orders) {
    if (!mergedOrdersMap.has(ord.id)) mergedOrdersMap.set(ord.id, ord);
  }
  const mergedOrders = Array.from(mergedOrdersMap.values()).sort(
    (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)
  );

  const existingExpenseMap = new Map(currentDb.expenses.map((e) => [e.id, e]));
  const snapshotExpenses: ExpenseEntry[] = (snapshot.recentExpenses || []).map((ex) => {
    const prev = existingExpenseMap.get(ex.id);
    if (prev) return prev;
    return {
      id: ex.id,
      category: (ex.category as ExpenseCategory) || 'Raw Materials',
      description: ex.description,
      amount: roundMoney(ex.amount),
      paidFromDrawer: ex.paidFromDrawer ?? true,
      recordedBy: ex.recordedBy || 'Staff',
      createdAt: ex.createdAt,
    };
  });
  const mergedExpensesMap = new Map<string, ExpenseEntry>();
  for (const ex of snapshotExpenses) mergedExpensesMap.set(ex.id, ex);
  for (const ex of currentDb.expenses) {
    if (!mergedExpensesMap.has(ex.id)) mergedExpensesMap.set(ex.id, ex);
  }
  const mergedExpenses = Array.from(mergedExpensesMap.values()).sort(
    (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)
  );

  const existingShiftMap = new Map(currentDb.shifts.map((s) => [s.id, s]));
  const snapshotShifts: ShiftSession[] = (snapshot.recentShifts || []).map((sh) => {
    const prev = existingShiftMap.get(sh.id);
    if (prev && (prev.status === 'closed' || sh.status !== 'closed')) return prev;
    return {
      ...(prev || {}),
      id: sh.id,
      openedByUserId: prev?.openedByUserId || currentDb.users[0]?.id || 'owner',
      openedByName: sh.openedByName,
      openedAt: sh.openedAt,
      closedAt: sh.closedAt ?? prev?.closedAt,
      closedByName: sh.closedByName ?? prev?.closedByName,
      businessDateKey: sh.businessDateKey ?? prev?.businessDateKey,
      openingFloat: roundMoney(sh.openingFloat),
      cashPayouts: roundMoney(sh.cashPayouts ?? prev?.cashPayouts ?? 0),
      expectedCash: sh.expectedCash ?? prev?.expectedCash,
      countedCash: sh.countedCash ?? prev?.countedCash,
      variance: sh.variance ?? prev?.variance,
      status: sh.status === 'open' ? 'open' : 'closed',
    };
  });
  const mergedShiftsMap = new Map<string, ShiftSession>();
  for (const sh of snapshotShifts) mergedShiftsMap.set(sh.id, sh);
  for (const sh of currentDb.shifts) {
    if (!mergedShiftsMap.has(sh.id)) mergedShiftsMap.set(sh.id, sh);
  }
  const mergedShifts = Array.from(mergedShiftsMap.values()).sort(
    (a, b) => Date.parse(b.openedAt) - Date.parse(a.openedAt)
  );

  const normalizeCustomerPhone = (p?: string) =>
    (p || '').replace(/[^0-9]/g, '') || (p || '').trim();
  const mergedCustomersMap = new Map(currentDb.customers.map((c) => [c.id, c]));
  for (const sc of snapshot.customers || []) {
    const existingById = mergedCustomersMap.get(sc.id);
    const scNorm = normalizeCustomerPhone(sc.phone);
    const existingByPhone = scNorm
      ? Array.from(mergedCustomersMap.values()).find(
          (c) => normalizeCustomerPhone(c.phone) === scNorm
        )
      : undefined;
    const prev = existingById || existingByPhone;
    if (!prev) {
      mergedCustomersMap.set(sc.id, sc);
    } else if (
      sc.orderCount > prev.orderCount ||
      sc.totalSpend > prev.totalSpend ||
      Date.parse(sc.lastVisitAt || '') > Date.parse(prev.lastVisitAt || '')
    ) {
      mergedCustomersMap.set(prev.id, {
        ...prev,
        ...sc,
        id: prev.id,
        loyaltyPoints: Math.max(prev.loyaltyPoints, sc.loyaltyPoints),
        orderCount: Math.max(prev.orderCount, sc.orderCount),
        totalSpend: Math.max(prev.totalSpend, sc.totalSpend),
      });
    }
  }
  const mergedCustomers = Array.from(mergedCustomersMap.values());

  const existingCategoryMap = new Map(currentDb.categories.map((c) => [c.id, c]));
  const snapshotCategories = snapshot.categories.map((c) => ({
    id: c.id,
    name: c.name,
    sortOrder: c.sortOrder,
    kotStation: normalizeStation(c.kotStation),
  }));
  const mergedCategories = preserveCatalog
    ? [
        ...currentDb.categories,
        ...snapshotCategories.filter((c) => !existingCategoryMap.has(c.id)),
      ]
    : snapshotCategories.length > 0
      ? snapshotCategories
      : currentDb.categories;

  const existingTableMap = new Map(currentDb.tables.map((t) => [t.id, t]));
  const snapshotTables = snapshot.tables.map((t) => {
    const prev = existingTableMap.get(t.id);
    return {
      id: t.id,
      name: t.name,
      zone: (
        ['Main Hall', 'Patio', 'VIP Lounge'].includes(t.zone) ? t.zone : 'Main Hall'
      ) as FloorTable['zone'],
      seats: t.seats,
      status: prev?.status || ('available' as const),
      shape: t.shape ?? prev?.shape,
      ...(prev?.activeOrderId ? { activeOrderId: prev.activeOrderId } : {}),
      ...(prev?.occupiedSince ? { occupiedSince: prev.occupiedSince } : {}),
      ...(prev?.currentGuests ? { currentGuests: prev.currentGuests } : {}),
      ...(prev?.assignedWaiterName ? { assignedWaiterName: prev.assignedWaiterName } : {}),
    };
  });
  const mergedTables = preserveCatalog
    ? [
        ...currentDb.tables,
        ...snapshotTables.filter((t) => !existingTableMap.has(t.id)),
      ]
    : snapshotTables.length > 0
      ? snapshotTables
      : currentDb.tables;

  const maxToken = mergedOrders.reduce(
    (mx, o) => Math.max(mx, Number(o.tokenNumber) || 0),
    currentDb.nextTokenNumber - 1
  );

  const restoredDb: ShopDatabase = {
    ...currentDb,
    shop: {
      ...currentDb.shop,
      name: snapshot.shopProfile.name || currentDb.shop.name,
      branch: snapshot.shopProfile.branch || currentDb.shop.branch,
      city: snapshot.shopProfile.city || currentDb.shop.city,
      currency: snapshot.shopProfile.currency || currentDb.shop.currency,
      taxRate: snapshot.shopProfile.taxRate ?? currentDb.shop.taxRate,
      taxMode: snapshot.shopProfile.taxMode || currentDb.shop.taxMode,
      businessType: snapshot.shopProfile.businessType || currentDb.shop.businessType,
      tagline: snapshot.shopProfile.tagline ?? currentDb.shop.tagline,
      phone: snapshot.shopProfile.phone ?? currentDb.shop.phone,
      address: snapshot.shopProfile.address ?? currentDb.shop.address,
      ntnTaxId: snapshot.shopProfile.ntnTaxId ?? currentDb.shop.ntnTaxId,
      receiptHeader: snapshot.shopProfile.receiptHeader ?? currentDb.shop.receiptHeader,
      receiptFooter: snapshot.shopProfile.receiptFooter ?? currentDb.shop.receiptFooter,
      serviceChargePercent:
        snapshot.shopProfile.serviceChargePercent ?? currentDb.shop.serviceChargePercent,
      deliveryFee: snapshot.shopProfile.deliveryFee ?? currentDb.shop.deliveryFee,
      autoLockMinutes: snapshot.shopProfile.autoLockMinutes ?? currentDb.shop.autoLockMinutes,
      loyaltyEarnRate: snapshot.shopProfile.loyaltyEarnRate ?? currentDb.shop.loyaltyEarnRate,
      loyaltyPointValue: snapshot.shopProfile.loyaltyPointValue ?? currentDb.shop.loyaltyPointValue,
      customBillQrValue:
        snapshot.shopProfile.customBillQrValue ?? currentDb.shop.customBillQrValue,
      customBillQrLabel:
        snapshot.shopProfile.customBillQrLabel ?? currentDb.shop.customBillQrLabel,
      logoDataUrl: snapshot.shopProfile.logoDataUrl ?? currentDb.shop.logoDataUrl,
      customBillQrImageDataUrl:
        snapshot.shopProfile.customBillQrImageDataUrl ??
        currentDb.shop.customBillQrImageDataUrl,
      showLogoOnReceipt:
        snapshot.shopProfile.showLogoOnReceipt ?? currentDb.shop.showLogoOnReceipt,
      websitePublished:
        snapshot.shopProfile.websitePublished ?? currentDb.shop.websitePublished,
      websiteSlug: snapshot.shopProfile.websiteSlug ?? currentDb.shop.websiteSlug,
      websiteCustomDomain:
        snapshot.shopProfile.websiteCustomDomain ?? currentDb.shop.websiteCustomDomain,
      billPartnerDomain:
        snapshot.shopProfile.billPartnerDomain ?? currentDb.shop.billPartnerDomain,
      requirePinOnStaffTap:
        snapshot.shopProfile.requirePinOnStaffTap ?? currentDb.shop.requirePinOnStaffTap,
      hideQuickLoginOnLock:
        snapshot.shopProfile.hideQuickLoginOnLock ?? currentDb.shop.hideQuickLoginOnLock,
      openingTime: snapshot.shopProfile.openingTime ?? currentDb.shop.openingTime,
      closingTime: snapshot.shopProfile.closingTime ?? currentDb.shop.closingTime,
      kdsAutoServeMinutes:
        snapshot.shopProfile.kdsAutoServeMinutes ?? currentDb.shop.kdsAutoServeMinutes,
      defaultPackagingFee:
        snapshot.shopProfile.defaultPackagingFee ?? currentDb.shop.defaultPackagingFee,
      deliveryZones: snapshot.shopProfile.deliveryZones ?? currentDb.shop.deliveryZones,
    },
    categories: mergedCategories,
    menuItems: restoredMenuItems,
    tables: mergedTables,
    orders: mergedOrders,
    expenses: mergedExpenses,
    shifts: mergedShifts,
    customers: mergedCustomers,
    autoBackup: {
      enabled: currentDb.autoBackup?.enabled ?? true,
      intervalMinutes: currentDb.autoBackup?.intervalMinutes ?? 1,
      backupOnSettlement: currentDb.autoBackup?.backupOnSettlement ?? true,
      backupOnShiftClose: currentDb.autoBackup?.backupOnShiftClose ?? true,
      maxLocalSnapshots: currentDb.autoBackup?.maxLocalSnapshots ?? 12,
      lastAutoBackupAt: snapshot.createdAtIso || currentDb.autoBackup?.lastAutoBackupAt,
      lastAutoBackupReason: 'restore_sync',
      lastAutoBackupChecksum:
        snapshot.checksum || currentDb.autoBackup?.lastAutoBackupChecksum,
    },
    nextTokenNumber: Math.max(
      currentDb.nextTokenNumber,
      snapshot.shopProfile.nextTokenNumber ?? 1,
      maxToken + 1
    ),
    nextOrderSeq: Math.max(
      currentDb.nextOrderSeq,
      snapshot.shopProfile.nextOrderSeq ?? 1,
      mergedOrders.length + 1
    ),
  };
  return createBackupEnvelope(restoredDb);
}

export function mergeBackupEnvelopeIntoDatabase(
  remoteEnvelope: BackupEnvelope,
  currentDb: ShopDatabase,
  options?: { preserveLocalCatalog?: boolean }
): ShopDatabase {
  const remoteData = remoteEnvelope.data;
  if (!remoteData || !remoteData.shop) return currentDb;

  const syntheticBackup: CloudBackupRecord = {
    backupId: `srv_${remoteEnvelope.checksum || Date.now()}`,
    shopId: remoteData.shop.shop_id || currentDb.shop.shop_id,
    ownerUid: 'server_sync',
    ownerEmail: remoteData.shop.cloudOwnerEmail || 'sync@trivoxpos.app',
    reason: 'server_sync',
    checksum: remoteEnvelope.checksum || 'srv',
    createdAtIso: remoteEnvelope.exported_at || new Date().toISOString(),
    createdAtMs: Date.parse(remoteEnvelope.exported_at || '') || Date.now(),
    shopProfile: {
      name: remoteData.shop.name,
      branch: remoteData.shop.branch,
      city: remoteData.shop.city,
      currency: remoteData.shop.currency,
      taxRate: remoteData.shop.taxRate,
      taxMode: remoteData.shop.taxMode,
      businessType: remoteData.shop.businessType || 'restaurant',
      tagline: remoteData.shop.tagline,
      phone: remoteData.shop.phone,
      address: remoteData.shop.address,
      ntnTaxId: remoteData.shop.ntnTaxId,
      logoDataUrl: remoteData.shop.logoDataUrl,
      customBillQrImageDataUrl: remoteData.shop.customBillQrImageDataUrl,
      showLogoOnReceipt: remoteData.shop.showLogoOnReceipt,
      websitePublished: remoteData.shop.websitePublished,
      websiteSlug: remoteData.shop.websiteSlug,
      websiteCustomDomain: remoteData.shop.websiteCustomDomain,
      billPartnerDomain: remoteData.shop.billPartnerDomain,
      requirePinOnStaffTap: remoteData.shop.requirePinOnStaffTap,
      hideQuickLoginOnLock: remoteData.shop.hideQuickLoginOnLock,
      nextTokenNumber: remoteData.nextTokenNumber,
      nextOrderSeq: remoteData.nextOrderSeq,
      receiptHeader: remoteData.shop.receiptHeader,
      receiptFooter: remoteData.shop.receiptFooter,
      serviceChargePercent: remoteData.shop.serviceChargePercent,
      deliveryFee: remoteData.shop.deliveryFee,
      autoLockMinutes: remoteData.shop.autoLockMinutes,
      loyaltyEarnRate: remoteData.shop.loyaltyEarnRate,
      loyaltyPointValue: remoteData.shop.loyaltyPointValue,
      customBillQrValue: remoteData.shop.customBillQrValue,
      customBillQrLabel: remoteData.shop.customBillQrLabel,
      openingTime: remoteData.shop.openingTime,
      closingTime: remoteData.shop.closingTime,
      kdsAutoServeMinutes: remoteData.shop.kdsAutoServeMinutes,
      defaultPackagingFee: remoteData.shop.defaultPackagingFee,
      deliveryZones: remoteData.shop.deliveryZones,
    },
    summary: {
      totalRevenue: 0,
      settledCount: 0,
      totalExpenses: 0,
      netProfit: 0,
      ordersCount: remoteData.orders?.length || 0,
      itemsCount: remoteData.menuItems?.length || 0,
      tablesCount: remoteData.tables?.length || 0,
      paymentSummary: {},
      channelSummary: {},
    },
    categories: (remoteData.categories || []).map((c) => ({
      id: c.id,
      name: c.name,
      sortOrder: c.sortOrder,
      kotStation: c.kotStation,
    })),
    menuItems: (remoteData.menuItems || []).map((m) => ({
      id: m.id,
      categoryId: m.categoryId,
      name: m.name,
      sku: m.sku,
      barcode: m.barcode,
      price: m.price,
      costPrice: m.costPrice,
      unit: m.unit,
      iconKey: m.iconKey ? String(m.iconKey) : undefined,
      isFavorite: m.isFavorite,
      trackStock: m.trackStock,
      stockQty: m.stockQty,
      lowStockThreshold: m.lowStockThreshold,
      available: m.available,
      variants: m.variants,
      modifiers: m.modifiers,
    })),
    tables: (remoteData.tables || []).map((t) => ({
      id: t.id,
      name: t.name,
      zone: t.zone,
      seats: t.seats,
      status: t.status,
      shape: t.shape,
    })),
    recentOrders: (remoteData.orders || []).map((o) => ({
      id: o.id,
      orderNumber: o.orderNumber,
      tokenNumber: o.tokenNumber,
      orderType: o.orderType,
      status: o.status,
      tableId: o.tableId,
      tableName: o.tableName,
      customerName: o.customerName,
      customerPhone: o.customerPhone,
      orderNote: o.orderNote,
      deliveryInfo: o.deliveryInfo,
      cashierName: o.settledByName || o.createdByName || 'Staff',
      subtotal: o.subtotal,
      discountTotal: o.discountTotal,
      taxTotal: o.taxTotal,
      roundOffAmount: o.roundOffAmount,
      grandTotal: o.grandTotal,
      paidTotal: o.paidTotal,
      changeDue: o.changeDue,
      paymentMethods: Array.from(new Set((o.payments || []).map((p) => String(p.method)))),
      payments: (o.payments || []).map((p) => ({
        id: p.id,
        method: String(p.method),
        amount: p.amount,
      })),
      items: (o.items || []).map((it) => ({
        lineId: it.lineId,
        menuItemId: it.menuItemId,
        name: it.name,
        categoryId: it.categoryId,
        kotStation: it.kotStation,
        quantity: it.quantity,
        unitPrice: it.unitPrice,
        variantName: it.variantName,
      })),
      createdAt: o.createdAt,
      settledAt: o.settledAt,
    })),
    recentExpenses: (remoteData.expenses || []).map((ex) => ({
      id: ex.id,
      category: ex.category,
      description: ex.description,
      amount: ex.amount,
      paidFromDrawer: ex.paidFromDrawer,
      recordedBy: ex.recordedBy,
      createdAt: ex.createdAt,
    })),
    recentShifts: (remoteData.shifts || []).map((sh) => ({
      id: sh.id,
      openedByName: sh.openedByName,
      openedAt: sh.openedAt,
      closedAt: sh.closedAt,
      closedByName: sh.closedByName,
      businessDateKey: sh.businessDateKey,
      status: sh.status,
      openingFloat: sh.openingFloat,
      cashPayouts: sh.cashPayouts,
      expectedCash: sh.expectedCash,
      countedCash: sh.countedCash,
      variance: sh.variance,
    })),
    customers: remoteData.customers || [],
  };

  const merged = buildRestorableEnvelopeFromCloudBackup(syntheticBackup, currentDb, options).data;

  // Also union-merge full staff list and richer order/KDS details when coming from Express BackupEnvelope
  const existingUsersById = new Map(currentDb.users.map((u) => [u.id, u]));
  const mergedUsers = [...currentDb.users];
  for (const ru of remoteData.users || []) {
    if (
      !existingUsersById.has(ru.id) &&
      !mergedUsers.some((u) => u.username.toLowerCase() === ru.username.toLowerCase())
    ) {
      mergedUsers.push(ru);
    }
  }

  // Prefer remote full order objects (including customerName/phone/deliveryInfo) when missing or progressed
  const remoteOrdersById = new Map((remoteData.orders || []).map((o) => [o.id, o]));
  const enrichedOrders = merged.orders.map((ord) => {
    const rOrd = remoteOrdersById.get(ord.id);
    if (!rOrd) return ord;
    return {
      ...ord,
      customerId: ord.customerId ?? rOrd.customerId,
      customerName: ord.customerName ?? rOrd.customerName,
      customerPhone: ord.customerPhone ?? rOrd.customerPhone,
      deliveryInfo: ord.deliveryInfo ?? rOrd.deliveryInfo,
      orderNote: ord.orderNote ?? rOrd.orderNote,
      refund: ord.refund ?? rOrd.refund,
      refundedAt: ord.refundedAt ?? rOrd.refundedAt,
      voidReason: ord.voidReason ?? rOrd.voidReason,
    };
  });

  // Merge item imageUrl when missing locally
  const remoteMenuById = new Map((remoteData.menuItems || []).map((m) => [m.id, m]));
  const enrichedMenu = merged.menuItems.map((m) => {
    const rm = remoteMenuById.get(m.id);
    if (!rm) return m;
    return {
      ...m,
      imageUrl: m.imageUrl ?? rm.imageUrl,
      allowDecimalQty: m.allowDecimalQty ?? rm.allowDecimalQty,
      expiryDate: m.expiryDate ?? rm.expiryDate,
    };
  });

  const existingTicketIds = new Set(currentDb.kdsTickets.map((k) => k.id));
  const mergedTickets = [
    ...currentDb.kdsTickets,
    ...(remoteData.kdsTickets || []).filter((k) => !existingTicketIds.has(k.id)),
  ].slice(0, 120);

  return {
    ...merged,
    users: mergedUsers.length > 0 ? mergedUsers : currentDb.users,
    orders: enrichedOrders,
    menuItems: enrichedMenu,
    kdsTickets: mergedTickets,
  };
}

export async function fetchCloudShopOrders(shopId: string): Promise<CloudOrderRecord[]> {
  const cleanShopId = sanitizeId(shopId);
  const path = `shops/${cleanShopId}/orders`;
  try {
    const q = query(
      collection(firestoreDb, 'shops', cleanShopId, 'orders'),
      orderBy('orderCreatedAt', 'desc'),
      limit(100)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data() as CloudOrderRecord);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function fetchCloudShopExpenses(shopId: string): Promise<CloudExpenseRecord[]> {
  const cleanShopId = sanitizeId(shopId);
  const path = `shops/${cleanShopId}/expenses`;
  try {
    const q = query(
      collection(firestoreDb, 'shops', cleanShopId, 'expenses'),
      orderBy('expenseCreatedAt', 'desc'),
      limit(100)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data() as CloudExpenseRecord);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function listPublishedStorefronts(): Promise<PublicStorefrontRecord[]> {
  const path = 'publicShops';
  try {
    const q = query(
      collection(firestoreDb, path),
      where('isPublished', '==', true),
      limit(30)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data() as PublicStorefrontRecord);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function resolvePublicStorefront(
  slugOrShopId: string
): Promise<PublicStorefrontRecord | null> {
  const raw = slugOrShopId.trim().toLowerCase();
  if (!raw) return null;
  const path = 'publicShops';
  try {
    const q = query(
      collection(firestoreDb, path),
      where('isPublished', '==', true),
      limit(30)
    );
    const snap = await getDocs(q);
    for (const d of snap.docs) {
      const rec = d.data() as PublicStorefrontRecord;
      if (
        rec.shopId.toLowerCase() === raw ||
        (rec.websiteSlug && rec.websiteSlug.toLowerCase() === raw)
      ) {
        return rec;
      }
    }
    return null;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function fetchPublicCatalog(shopId: string): Promise<PublicCatalogItemRecord[]> {
  const cleanShopId = sanitizeId(shopId);
  const path = `publicShops/${cleanShopId}/catalog`;
  try {
    const q = query(
      collection(firestoreDb, 'publicShops', cleanShopId, 'catalog'),
      limit(150)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data() as PublicCatalogItemRecord);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export function subscribeToLiveStorefront(
  shopId: string,
  onStorefront: (store: PublicStorefrontRecord | null) => void,
  onCatalog: (items: PublicCatalogItemRecord[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  const cleanShopId = sanitizeId(shopId);
  const storeRef = doc(firestoreDb, 'publicShops', cleanShopId);
  const catalogQuery = query(
    collection(firestoreDb, 'publicShops', cleanShopId, 'catalog'),
    limit(150)
  );

  const unsubStore = onSnapshot(
    storeRef,
    (snap) => {
      if (!snap.exists()) {
        onStorefront(null);
      } else {
        const rec = snap.data() as PublicStorefrontRecord;
        onStorefront(rec.isPublished ? rec : null);
      }
    },
    (err) => {
      if (onError) onError(err);
    }
  );

  const unsubCatalog = onSnapshot(
    catalogQuery,
    (snap) => {
      onCatalog(snap.docs.map((d) => d.data() as PublicCatalogItemRecord));
    },
    (err) => {
      if (onError) onError(err);
    }
  );

  return () => {
    unsubStore();
    unsubCatalog();
  };
}

export async function placeWebsiteOrder(params: {
  shopId: string;
  customer: User;
  customerName?: string;
  customerPhone?: string;
  deliveryAddress?: string;
  orderType: 'takeaway' | 'delivery';
  items: WebOrderItemPayload[];
  grandTotal: number;
  note?: string;
}): Promise<string> {
  const cleanShopId = sanitizeId(params.shopId);
  const orderId = sanitizeId(`web_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`);
  const path = `publicShops/${cleanShopId}/webOrders/${orderId}`;
  const cleanName = (
    params.customerName ||
    params.customer.displayName ||
    params.customer.email ||
    'Web Guest'
  )
    .trim()
    .slice(0, 120);
  const cleanPhone = (params.customerPhone || '').trim().slice(0, 32);
  const cleanAddress = (params.deliveryAddress || '').trim().slice(0, 240);

  try {
    await setDoc(doc(firestoreDb, 'publicShops', cleanShopId, 'webOrders', orderId), {
      orderId,
      shopId: cleanShopId,
      customerUid: params.customer.uid,
      customerName: cleanName || 'Web Guest',
      ...(cleanPhone ? { customerPhone: cleanPhone } : {}),
      ...(cleanAddress ? { deliveryAddress: cleanAddress } : {}),
      orderType: params.orderType,
      status: 'pending',
      items: params.items.slice(0, 50),
      grandTotal: roundMoney(params.grandTotal),
      ...(params.note?.trim() ? { note: params.note.trim().slice(0, 240) } : {}),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return orderId;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export function subscribeToShopWebOrders(
  shopId: string,
  user: User,
  onOrders: (orders: WebOrderRecord[]) => void
): Unsubscribe {
  const cleanShopId = sanitizeId(shopId);
  const path = `publicShops/${cleanShopId}/webOrders`;
  const q = query(
    collection(firestoreDb, 'publicShops', cleanShopId, 'webOrders'),
    limit(40)
  );
  return onSnapshot(
    q,
    (snap) => {
      const list = snap.docs
        .map((d) => {
          const data = d.data();
          return {
            orderId: data.orderId,
            shopId: data.shopId,
            customerUid: data.customerUid,
            customerName: data.customerName,
            customerPhone: data.customerPhone,
            deliveryAddress: data.deliveryAddress,
            orderType: data.orderType,
            status: data.status,
            items: (data.items || []) as WebOrderItemPayload[],
            grandTotal: Number(data.grandTotal || 0),
            note: data.note,
            createdAtMs:
              data.createdAt && typeof data.createdAt.toMillis === 'function'
                ? data.createdAt.toMillis()
                : Date.now(),
          } as WebOrderRecord;
        })
        .sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0));
      onOrders(list);
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, path);
    }
  );
}

export async function updateWebOrderStatus(
  shopId: string,
  orderId: string,
  status: 'accepted' | 'completed' | 'cancelled'
): Promise<void> {
  const cleanShopId = sanitizeId(shopId);
  const cleanOrderId = sanitizeId(orderId);
  const path = `publicShops/${cleanShopId}/webOrders/${cleanOrderId}`;
  try {
    await updateDoc(doc(firestoreDb, 'publicShops', cleanShopId, 'webOrders', cleanOrderId), {
      status,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export function buildPosOrderFromWebOrder(
  shopId: string,
  webOrder: WebOrderRecord,
  menuItems: MenuItem[],
  nextOrderSeq: number,
  nextTokenNumber: number,
  taxRate: number,
  taxMode: 'inclusive' | 'exclusive'
): Order {
  const orderItems = webOrder.items.map((wi, idx) => {
    const matched = menuItems.find(
      (m) => m.id === wi.itemId || m.name.toLowerCase() === wi.name.toLowerCase()
    );
    return {
      lineId: `webline-${Date.now()}-${idx}`,
      menuItemId: matched?.id || wi.itemId,
      categoryId: matched?.categoryId || 'web',
      kotStation: 'hot_kitchen' as const,
      name: wi.name,
      unitPrice: wi.unitPrice,
      quantity: wi.quantity,
      modifiers: [],
    };
  });
  const subtotal = roundMoney(
    orderItems.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0)
  );
  const taxTotal =
    taxMode === 'exclusive'
      ? roundMoney((subtotal * taxRate) / 100)
      : roundMoney(subtotal - subtotal / (1 + taxRate / 100));
  const grandTotal =
    taxMode === 'exclusive' ? roundMoney(subtotal + taxTotal) : subtotal;

  return {
    id: `ord-web-${Date.now()}`,
    shop_id: shopId,
    orderNumber: `WEB-${nextOrderSeq}`,
    tokenNumber: nextTokenNumber,
    orderType: webOrder.orderType,
    status: 'open',
    customerName: webOrder.customerName,
    customerPhone: webOrder.customerPhone,
    ...(webOrder.orderType === 'delivery' && webOrder.deliveryAddress
      ? {
          deliveryInfo: {
            customerName: webOrder.customerName,
            phone: webOrder.customerPhone || '',
            address: webOrder.deliveryAddress,
            riderName: 'Pending Rider',
          },
        }
      : {}),
    createdByUserId: 'web-portal',
    createdByName: `Web (${webOrder.customerName})`,
    orderNote: webOrder.note || `Online Website Order (${webOrder.orderId})`,
    items: orderItems,
    subtotal,
    discountTotal: 0,
    taxTotal,
    grandTotal,
    paidTotal: 0,
    changeDue: 0,
    loyaltyPointsEarned: 0,
    loyaltyPointsRedeemed: 0,
    loyaltyDiscountAmount: 0,
    payments: [],
    createdAt: new Date().toISOString(),
  };
}

export async function upsertShopVaultSnapshot(
  dbSnapshot: ShopDatabase,
  user: User,
  checksum: string
): Promise<void> {
  const keyHash = dbSnapshot.shop.license?.keyHash || '';
  if (!/^[a-f0-9]{64}$/.test(keyHash)) return;
  const shopId = sanitizeId(dbSnapshot.shop.shop_id);
  const ref = doc(firestoreDb, 'shopVaults', keyHash);
  const existing = await getDoc(ref);

  const analytics = computeSalesAnalytics(dbSnapshot.orders);
  const totalExpenses = roundMoney(
    dbSnapshot.expenses.reduce((sum, e) => sum + e.amount, 0)
  );
  const netProfit = roundMoney(analytics.totalRevenue - totalExpenses);
  const settledOrders = dbSnapshot.orders.filter((o) => o.status === 'settled');

  const logoSafe =
    dbSnapshot.shop.logoDataUrl && dbSnapshot.shop.logoDataUrl.length <= 36000
      ? dbSnapshot.shop.logoDataUrl
      : undefined;
  const customQrSafe =
    dbSnapshot.shop.customBillQrImageDataUrl &&
    dbSnapshot.shop.customBillQrImageDataUrl.length <= 36000
      ? dbSnapshot.shop.customBillQrImageDataUrl
      : undefined;

  const vaultPayload: Omit<ShopVaultRecord, 'createdAt' | 'updatedAt'> = {
    keyHash,
    shopId,
    ownerUid: user.uid,
    checksum: (checksum || 'vault').slice(0, 32),
    backupTimestampIso: new Date().toISOString(),
    backupTimestampMs: Date.now(),
    shopProfile: {
      name: (dbSnapshot.shop.name || 'Shop').slice(0, 120),
      branch: (dbSnapshot.shop.branch || 'Main').slice(0, 120),
      city: (dbSnapshot.shop.city || 'Lahore').slice(0, 80),
      currency: (dbSnapshot.shop.currency || 'PKR').slice(0, 8),
      taxRate: Math.min(50, Math.max(0, Number(dbSnapshot.shop.taxRate) || 0)),
      taxMode: dbSnapshot.shop.taxMode,
      businessType: dbSnapshot.shop.businessType || 'restaurant',
      ...(dbSnapshot.shop.tagline ? { tagline: dbSnapshot.shop.tagline.slice(0, 180) } : {}),
      ...(dbSnapshot.shop.receiptHeader
        ? { receiptHeader: dbSnapshot.shop.receiptHeader.slice(0, 240) }
        : {}),
      ...(dbSnapshot.shop.receiptFooter
        ? { receiptFooter: dbSnapshot.shop.receiptFooter.slice(0, 240) }
        : {}),
      ...(dbSnapshot.shop.serviceChargePercent !== undefined
        ? { serviceChargePercent: Math.max(0, Number(dbSnapshot.shop.serviceChargePercent) || 0) }
        : {}),
      ...(dbSnapshot.shop.deliveryFee !== undefined
        ? { deliveryFee: Math.max(0, Number(dbSnapshot.shop.deliveryFee) || 0) }
        : {}),
      ...(dbSnapshot.shop.autoLockMinutes !== undefined
        ? { autoLockMinutes: Math.max(1, Number(dbSnapshot.shop.autoLockMinutes) || 15) }
        : {}),
      ...(dbSnapshot.shop.loyaltyEarnRate !== undefined
        ? { loyaltyEarnRate: Math.max(0, Number(dbSnapshot.shop.loyaltyEarnRate) || 0) }
        : {}),
      ...(dbSnapshot.shop.loyaltyPointValue !== undefined
        ? { loyaltyPointValue: Math.max(0, Number(dbSnapshot.shop.loyaltyPointValue) || 0) }
        : {}),
      ...(dbSnapshot.shop.billPartnerDomain
        ? { billPartnerDomain: dbSnapshot.shop.billPartnerDomain.slice(0, 120) }
        : {}),
      ...(dbSnapshot.shop.websiteSlug
        ? { websiteSlug: dbSnapshot.shop.websiteSlug.slice(0, 80) }
        : {}),
      ...(dbSnapshot.shop.websitePublished !== undefined
        ? { websitePublished: Boolean(dbSnapshot.shop.websitePublished) }
        : {}),
      ...(dbSnapshot.shop.showLogoOnReceipt !== undefined
        ? { showLogoOnReceipt: Boolean(dbSnapshot.shop.showLogoOnReceipt) }
        : {}),
      ...(dbSnapshot.shop.requirePinOnStaffTap !== undefined
        ? { requirePinOnStaffTap: Boolean(dbSnapshot.shop.requirePinOnStaffTap) }
        : {}),
      ...(dbSnapshot.shop.hideQuickLoginOnLock !== undefined
        ? { hideQuickLoginOnLock: Boolean(dbSnapshot.shop.hideQuickLoginOnLock) }
        : {}),
      nextTokenNumber: Math.max(1, Number(dbSnapshot.nextTokenNumber) || 1),
      nextOrderSeq: Math.max(1, Number(dbSnapshot.nextOrderSeq) || 1),
      ...(logoSafe ? { logoDataUrl: logoSafe } : {}),
      ...(customQrSafe ? { customBillQrImageDataUrl: customQrSafe } : {}),
      ...(dbSnapshot.shop.customBillQrValue
        ? { customBillQrValue: dbSnapshot.shop.customBillQrValue.slice(0, 240) }
        : {}),
      ...(dbSnapshot.shop.customBillQrLabel
        ? { customBillQrLabel: dbSnapshot.shop.customBillQrLabel.slice(0, 80) }
        : {}),
      ...(dbSnapshot.shop.openingTime ? { openingTime: dbSnapshot.shop.openingTime.slice(0, 10) } : {}),
      ...(dbSnapshot.shop.closingTime ? { closingTime: dbSnapshot.shop.closingTime.slice(0, 10) } : {}),
      ...(dbSnapshot.shop.kdsAutoServeMinutes !== undefined
        ? { kdsAutoServeMinutes: Math.max(0, Math.round(Number(dbSnapshot.shop.kdsAutoServeMinutes) || 0)) }
        : {}),
      ...(dbSnapshot.shop.defaultPackagingFee !== undefined
        ? { defaultPackagingFee: Math.max(0, roundMoney(dbSnapshot.shop.defaultPackagingFee)) }
        : {}),
      ...(dbSnapshot.shop.deliveryZones && dbSnapshot.shop.deliveryZones.length > 0
        ? { deliveryZones: dbSnapshot.shop.deliveryZones.slice(0, 20) }
        : {}),
    },
    summary: {
      totalRevenue: roundMoney(analytics.totalRevenue),
      settledCount: analytics.settledCount,
      totalExpenses,
      netProfit,
      ordersCount: dbSnapshot.orders.length,
      itemsCount: dbSnapshot.menuItems.length,
      tablesCount: dbSnapshot.tables.length,
      paymentSummary: {
        cash: roundMoney(analytics.byPaymentMethod.cash),
        card: roundMoney(analytics.byPaymentMethod.card),
        bank: roundMoney(analytics.byPaymentMethod.bank),
        online: roundMoney(analytics.byPaymentMethod.online),
      },
      channelSummary: {
        dine_in: roundMoney(
          settledOrders
            .filter((o) => o.orderType === 'dine_in')
            .reduce((s, o) => s + o.grandTotal, 0)
        ),
        takeaway: roundMoney(
          settledOrders
            .filter((o) => o.orderType === 'takeaway')
            .reduce((s, o) => s + o.grandTotal, 0)
        ),
        delivery: roundMoney(
          settledOrders
            .filter((o) => o.orderType === 'delivery')
            .reduce((s, o) => s + o.grandTotal, 0)
        ),
      },
    },
    categories: dbSnapshot.categories.slice(0, 40).map((c, idx) => ({
      id: sanitizeId(c.id),
      name: (c.name || 'Category').slice(0, 80),
      sortOrder: Number.isFinite(c.sortOrder) ? c.sortOrder : idx + 1,
      kotStation: (c.kotStation || 'hot_kitchen').slice(0, 32),
    })),
    menuItems: dbSnapshot.menuItems.slice(0, 120).map((m) => ({
      id: sanitizeId(m.id),
      categoryId: sanitizeId(m.categoryId || 'general'),
      name: (m.name || 'Item').slice(0, 120),
      sku: (m.sku || '').slice(0, 40),
      ...(m.barcode ? { barcode: m.barcode.slice(0, 48) } : {}),
      price: Math.max(0, roundMoney(m.price)),
      ...(m.costPrice !== undefined ? { costPrice: Math.max(0, roundMoney(m.costPrice)) } : {}),
      ...(m.unit ? { unit: m.unit.slice(0, 16) } : {}),
      ...(m.iconKey ? { iconKey: String(m.iconKey).slice(0, 40) } : {}),
      ...(m.isFavorite ? { isFavorite: true } : {}),
      trackStock: Boolean(m.trackStock),
      stockQty: Math.max(0, Number(m.stockQty) || 0),
      lowStockThreshold: Math.max(0, Number(m.lowStockThreshold) || 0),
      available: Boolean(m.available),
      ...(m.variants && m.variants.length > 0
        ? {
            variants: m.variants.slice(0, 8).map((v) => ({
              id: sanitizeId(v.id),
              name: (v.name || 'Regular').slice(0, 50),
              priceOverride: Math.max(0, roundMoney(v.priceOverride)),
            })),
          }
        : {}),
      ...(m.modifiers && m.modifiers.length > 0
        ? {
            modifiers: m.modifiers.slice(0, 8).map((mod) => ({
              id: sanitizeId(mod.id),
              name: (mod.name || 'Extra').slice(0, 50),
              priceDelta: roundMoney(mod.priceDelta),
            })),
          }
        : {}),
    })),
    tables: dbSnapshot.tables.slice(0, 60).map((t) => ({
      id: sanitizeId(t.id),
      name: (t.name || 'Table').slice(0, 40),
      zone: (t.zone || 'Main Hall').slice(0, 40),
      seats: Math.max(1, Math.min(30, Number(t.seats) || 4)),
      status: (t.status || 'available').slice(0, 24),
      ...(t.shape ? { shape: t.shape } : {}),
    })),
    // Strictly zero-PII recent orders (no customerName, customerPhone, or deliveryAddress)
    recentOrders: dbSnapshot.orders.slice(0, 40).map((o) => ({
      id: sanitizeId(o.id),
      orderNumber: (o.orderNumber || '').slice(0, 64),
      tokenNumber: Number(o.tokenNumber) || 1,
      orderType: o.orderType,
      status: o.status,
      ...(o.tableId ? { tableId: sanitizeId(o.tableId) } : {}),
      ...(o.tableName ? { tableName: o.tableName.slice(0, 40) } : {}),
      cashierName: (o.settledByName || o.createdByName || 'Staff').slice(0, 80),
      subtotal: roundMoney(o.subtotal),
      discountTotal: roundMoney(o.discountTotal),
      taxTotal: roundMoney(o.taxTotal),
      ...(o.roundOffAmount !== undefined ? { roundOffAmount: roundMoney(o.roundOffAmount) } : {}),
      grandTotal: Math.max(0, roundMoney(o.grandTotal)),
      paidTotal: roundMoney(o.paidTotal),
      changeDue: roundMoney(o.changeDue),
      paymentMethods: Array.from(
        new Set(o.payments.map((p) => String(p.method).slice(0, 24)))
      ).slice(0, 5),
      payments: o.payments.slice(0, 5).map((p) => ({
        id: sanitizeId(p.id),
        method: String(p.method).slice(0, 24),
        amount: roundMoney(p.amount),
      })),
      items: o.items.slice(0, 20).map((it) => ({
        lineId: sanitizeId(it.lineId),
        menuItemId: sanitizeId(it.menuItemId),
        name: (it.name || 'Item').slice(0, 80),
        categoryId: sanitizeId(it.categoryId || 'general'),
        kotStation: (it.kotStation || 'hot_kitchen').slice(0, 24),
        quantity: Math.max(0.01, Number(it.quantity) || 1),
        unitPrice: Math.max(0, roundMoney(it.unitPrice)),
        ...(it.variantName ? { variantName: it.variantName.slice(0, 40) } : {}),
      })),
      createdAt: o.createdAt.slice(0, 64),
      ...(o.settledAt ? { settledAt: o.settledAt.slice(0, 64) } : {}),
    })),
    recentExpenses: dbSnapshot.expenses.slice(0, 40).map((ex) => ({
      id: sanitizeId(ex.id),
      category: (ex.category || 'Misc').slice(0, 40),
      description: (ex.description || 'Expense').slice(0, 180),
      amount: Math.max(0, roundMoney(ex.amount)),
      paidFromDrawer: Boolean(ex.paidFromDrawer),
      recordedBy: (ex.recordedBy || 'Staff').slice(0, 80),
      createdAt: ex.createdAt.slice(0, 64),
    })),
    recentShifts: dbSnapshot.shifts.slice(0, 15).map((sh) => ({
      id: sanitizeId(sh.id),
      openedByName: (sh.openedByName || 'Cashier').slice(0, 80),
      openedAt: sh.openedAt.slice(0, 64),
      ...(sh.closedAt ? { closedAt: sh.closedAt.slice(0, 64) } : {}),
      ...(sh.closedByName ? { closedByName: sh.closedByName.slice(0, 80) } : {}),
      ...(sh.businessDateKey ? { businessDateKey: sh.businessDateKey.slice(0, 16) } : {}),
      status: sh.status,
      openingFloat: Math.max(0, roundMoney(sh.openingFloat)),
      cashPayouts: Math.max(0, roundMoney(sh.cashPayouts || 0)),
      ...(sh.expectedCash !== undefined ? { expectedCash: roundMoney(sh.expectedCash) } : {}),
      ...(sh.countedCash !== undefined ? { countedCash: roundMoney(sh.countedCash) } : {}),
      ...(sh.variance !== undefined ? { variance: roundMoney(sh.variance) } : {}),
    })),
  };

  if (JSON.stringify(vaultPayload).length > 720000 && vaultPayload.recentOrders) {
    vaultPayload.recentOrders = vaultPayload.recentOrders.map(
      ({ items: _omit, ...rest }) => rest
    );
  }
  if (JSON.stringify(vaultPayload).length > 720000) {
    delete vaultPayload.shopProfile.logoDataUrl;
    delete vaultPayload.shopProfile.customBillQrImageDataUrl;
  }

  if (!existing.exists()) {
    await setDoc(ref, {
      ...vaultPayload,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } else {
    const existingData = existing.data();
    await updateDoc(ref, {
      ...vaultPayload,
      ownerUid: existingData.ownerUid || user.uid,
      shopId: existingData.shopId || shopId,
      createdAt: existingData.createdAt,
      updatedAt: serverTimestamp(),
    });
  }
}

export async function fetchShopVaultByKeyHash(keyHash: string): Promise<ShopVaultRecord | null> {
  const clean = keyHash.trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(clean)) return null;
  try {
    const snap = await getDoc(doc(firestoreDb, 'shopVaults', clean));
    if (!snap.exists()) return null;
    return snap.data() as ShopVaultRecord;
  } catch {
    return null;
  }
}

export function applyShopVaultToDatabase(
  vault: ShopVaultRecord,
  currentDb: ShopDatabase,
  options?: { preserveLocalCatalog?: boolean }
): ShopDatabase {
  const createdAtIso = vault.backupTimestampIso || new Date().toISOString();
  const createdAtMs = vault.backupTimestampMs || Date.now();
  const syntheticBackup: CloudBackupRecord = {
    backupId: 'vault_restore',
    shopId: vault.shopId || currentDb.shop.shop_id,
    ownerUid: vault.ownerUid || 'vault',
    ownerEmail: 'vault@trivoxpos.app',
    reason: 'license_vault',
    checksum: vault.checksum || 'vault',
    createdAtIso,
    createdAtMs,
    shopProfile: vault.shopProfile,
    summary: vault.summary || {
      totalRevenue: 0,
      settledCount: 0,
      totalExpenses: 0,
      netProfit: 0,
      ordersCount: vault.recentOrders?.length ?? currentDb.orders.length,
      itemsCount: vault.menuItems.length,
      tablesCount: vault.tables.length,
      paymentSummary: {},
      channelSummary: {},
    },
    categories: vault.categories || [],
    menuItems: vault.menuItems || [],
    tables: vault.tables || [],
    recentOrders: vault.recentOrders || [],
    recentExpenses: vault.recentExpenses || [],
    recentShifts: vault.recentShifts || [],
  };
  return buildRestorableEnvelopeFromCloudBackup(syntheticBackup, currentDb, options).data;
}

export async function fetchLatestAndroidRelease(): Promise<AndroidReleaseManifest | null> {
  try {
    const snap = await getDoc(doc(firestoreDb, 'appConfig', 'androidRelease'));
    if (!snap.exists()) return null;
    const d = snap.data();
    return {
      releaseId: d.releaseId || 'androidRelease',
      versionCode: Number(d.versionCode || 1),
      versionName: String(d.versionName || '1.0'),
      apkUrl: String(d.apkUrl || ''),
      releaseNotes: String(d.releaseNotes || ''),
      mandatory: Boolean(d.mandatory),
      updatedByUid: String(d.updatedByUid || ''),
      updatedAtMs:
        d.updatedAt && typeof d.updatedAt.toMillis === 'function'
          ? d.updatedAt.toMillis()
          : undefined,
    };
  } catch {
    return null;
  }
}

export async function publishAndroidRelease(
  params: {
    versionCode: number;
    versionName: string;
    apkUrl: string;
    releaseNotes: string;
    mandatory: boolean;
  },
  user: User
): Promise<void> {
  const cleanUrl = params.apkUrl.trim();
  if (!cleanUrl.startsWith('https://')) {
    throw new Error('APK download link must start with https://');
  }
  const ref = doc(firestoreDb, 'appConfig', 'androidRelease');
  const existing = await getDoc(ref);
  const payload = {
    releaseId: 'androidRelease',
    versionCode: Math.max(1, Math.min(100000, Math.round(Number(params.versionCode) || 1))),
    versionName: (params.versionName.trim() || '1.0.0').slice(0, 32),
    apkUrl: cleanUrl.slice(0, 500),
    releaseNotes: params.releaseNotes.trim().slice(0, 500),
    mandatory: Boolean(params.mandatory),
    updatedByUid: user.uid,
  };
  if (!existing.exists()) {
    await setDoc(ref, {
      ...payload,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } else {
    await updateDoc(ref, {
      ...payload,
      createdAt: existing.data().createdAt,
      updatedAt: serverTimestamp(),
    });
  }
}

export function subscribeOwnerCloudShops(
  user: User,
  onShops: (shops: CloudShopSummary[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  const q = query(
    collection(firestoreDb, 'shops'),
    where('ownerUid', '==', user.uid),
    limit(25)
  );
  return onSnapshot(
    q,
    (snap) => {
      const list: CloudShopSummary[] = snap.docs.map((d) => {
        const data = d.data();
        return {
          shopId: data.shopId,
          ownerUid: data.ownerUid,
          ownerEmail: data.ownerEmail,
          name: data.name,
          branch: data.branch,
          city: data.city,
          currency: data.currency,
          taxRate: data.taxRate,
          taxMode: data.taxMode,
          businessType: data.businessType,
          websitePublished: Boolean(data.websitePublished),
          websiteSlug: data.websiteSlug,
          websiteCustomDomain: data.websiteCustomDomain,
          openingTime: data.openingTime,
          closingTime: data.closingTime,
          kdsAutoServeMinutes:
            data.kdsAutoServeMinutes !== undefined ? Number(data.kdsAutoServeMinutes) : undefined,
          totalRevenue: Number(data.totalRevenue || 0),
          settledCount: Number(data.settledCount || 0),
          avgTicket: Number(data.avgTicket || 0),
          totalExpenses: Number(data.totalExpenses || 0),
          netProfit: Number(data.netProfit || 0),
          openShiftCount: Number(data.openShiftCount || 0),
          activeStaffCount: Number(data.activeStaffCount || 0),
          lowStockCount: Number(data.lowStockCount || 0),
          paymentSummary: (data.paymentSummary || {}) as Record<string, number>,
          channelSummary: (data.channelSummary || {}) as Record<string, number>,
          topItems: (data.topItems || []) as Array<{ name: string; qty: number; revenue: number }>,
          updatedAtMs:
            data.updatedAt && typeof data.updatedAt.toMillis === 'function'
              ? data.updatedAt.toMillis()
              : undefined,
        };
      });
      onShops(list);
    },
    (err) => {
      if (onError) onError(err);
    }
  );
}

export function subscribeLiveShopCloudOrders(
  shopId: string,
  user: User,
  onOrders: (orders: CloudOrderRecord[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  const cleanShopId = sanitizeId(shopId);
  const q = query(
    collection(firestoreDb, 'shops', cleanShopId, 'orders'),
    where('ownerUid', '==', user.uid),
    limit(120)
  );
  return onSnapshot(
    q,
    (snap) => {
      const list = snap.docs
        .map((d) => d.data() as CloudOrderRecord)
        .sort((a, b) => Date.parse(b.orderCreatedAt || '') - Date.parse(a.orderCreatedAt || ''));
      onOrders(list);
    },
    (err) => {
      if (onError) onError(err);
    }
  );
}

export function subscribeLatestShopCloudBackup(
  shopId: string,
  user: User,
  onBackup: (snapshot: CloudBackupRecord) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  const cleanShopId = sanitizeId(shopId);
  const q = query(
    collection(firestoreDb, 'shops', cleanShopId, 'backups'),
    where('ownerUid', '==', user.uid),
    limit(12)
  );
  return onSnapshot(
    q,
    (snap) => {
      if (snap.empty) return;
      const docs = snap.docs
        .map((d) => d.data() as CloudBackupRecord)
        .sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0));
      if (docs[0]) {
        onBackup(docs[0]);
      }
    },
    (err) => {
      if (onError) onError(err);
    }
  );
}

function buildCompactOrderSnapshotJson(order?: Order): string | undefined {
  if (!order) return undefined;
  const compact: Order = {
    ...order,
    items: (order.items || []).slice(0, 45),
    payments: (order.payments || []).slice(0, 8),
  };
  let serialized = JSON.stringify(compact);
  if (serialized.length > 31500) {
    serialized = JSON.stringify({
      ...compact,
      items: compact.items.map((it) => ({
        lineId: it.lineId,
        menuItemId: it.menuItemId,
        categoryId: it.categoryId,
        kotStation: it.kotStation,
        name: it.name.slice(0, 60),
        unitPrice: it.unitPrice,
        quantity: it.quantity,
        variantName: it.variantName,
        modifiers: [],
      })),
    });
  }
  return serialized.length <= 32768 ? serialized : undefined;
}

export async function enqueueRemotePrintJob(params: {
  shopId: string;
  user: User;
  sourceDeviceId: string;
  sourceDeviceName: string;
  jobType: RemotePrintJobType;
  targetPrinter: 'customer' | 'kot';
  order?: Order;
  textPayload: string;
  copies?: number;
}): Promise<string> {
  const cleanShopId = sanitizeId(params.shopId);
  const jobId = sanitizeId(`prt_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`);
  const path = `shops/${cleanShopId}/printJobs/${jobId}`;
  const cleanPayload = (params.textPayload || 'RECEIPT').slice(0, 16384);
  const cleanSourceId = sanitizeId(params.sourceDeviceId || 'mobile_dev').slice(0, 128);
  const cleanSourceName = (params.sourceDeviceName || 'Mobile Terminal').trim().slice(0, 120) || 'Mobile Terminal';
  const orderSnapshotJson = buildCompactOrderSnapshotJson(params.order);
  const copies = Math.min(5, Math.max(1, Math.round(Number(params.copies) || 1)));

  try {
    await setDoc(doc(firestoreDb, 'shops', cleanShopId, 'printJobs', jobId), {
      jobId,
      shopId: cleanShopId,
      ownerUid: params.user.uid,
      sourceDeviceId: cleanSourceId,
      sourceDeviceName: cleanSourceName,
      jobType: params.jobType,
      targetPrinter: params.targetPrinter,
      status: 'pending',
      ...(params.order?.orderNumber ? { orderNumber: params.order.orderNumber.slice(0, 64) } : {}),
      ...(params.order?.tokenNumber !== undefined
        ? { tokenNumber: Math.max(0, Math.round(Number(params.order.tokenNumber) || 0)) }
        : {}),
      copies,
      ...(orderSnapshotJson ? { orderSnapshotJson } : {}),
      textPayload: cleanPayload,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return jobId;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export function subscribePendingRemotePrintJobs(
  shopId: string,
  user: User,
  onJobs: (jobs: RemotePrintJob[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  const cleanShopId = sanitizeId(shopId);
  const q = query(
    collection(firestoreDb, 'shops', cleanShopId, 'printJobs'),
    where('ownerUid', '==', user.uid),
    where('status', '==', 'pending'),
    limit(20)
  );
  return onSnapshot(
    q,
    (snap) => {
      const list: RemotePrintJob[] = snap.docs
        .map((d) => {
          const data = d.data();
          const createdAtMs =
            data.createdAt && typeof data.createdAt.toMillis === 'function'
              ? data.createdAt.toMillis()
              : Date.now();
          return {
            jobId: data.jobId,
            shopId: data.shopId,
            ownerUid: data.ownerUid,
            sourceDeviceId: data.sourceDeviceId,
            sourceDeviceName: data.sourceDeviceName,
            jobType: data.jobType as RemotePrintJobType,
            targetPrinter: (data.targetPrinter === 'kot' ? 'kot' : 'customer') as 'customer' | 'kot',
            status: data.status as RemotePrintJobStatus,
            orderNumber: data.orderNumber,
            tokenNumber: data.tokenNumber !== undefined ? Number(data.tokenNumber) : undefined,
            copies: data.copies !== undefined ? Number(data.copies) : 1,
            orderSnapshotJson: data.orderSnapshotJson,
            textPayload: data.textPayload,
            errorMessage: data.errorMessage,
            printedByDevice: data.printedByDevice,
            printedAtIso: data.printedAtIso,
            createdAtMs,
          };
        })
        .sort((a, b) => (a.createdAtMs || 0) - (b.createdAtMs || 0));
      onJobs(list);
    },
    (err) => {
      if (onError) onError(err);
    }
  );
}

export function subscribeRecentRemotePrintJobs(
  shopId: string,
  user: User,
  onJobs: (jobs: RemotePrintJob[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  const cleanShopId = sanitizeId(shopId);
  const q = query(
    collection(firestoreDb, 'shops', cleanShopId, 'printJobs'),
    where('ownerUid', '==', user.uid),
    limit(15)
  );
  return onSnapshot(
    q,
    (snap) => {
      const list: RemotePrintJob[] = snap.docs
        .map((d) => {
          const data = d.data();
          const createdAtMs =
            data.createdAt && typeof data.createdAt.toMillis === 'function'
              ? data.createdAt.toMillis()
              : Date.now();
          return {
            jobId: data.jobId,
            shopId: data.shopId,
            ownerUid: data.ownerUid,
            sourceDeviceId: data.sourceDeviceId,
            sourceDeviceName: data.sourceDeviceName,
            jobType: data.jobType as RemotePrintJobType,
            targetPrinter: (data.targetPrinter === 'kot' ? 'kot' : 'customer') as 'customer' | 'kot',
            status: data.status as RemotePrintJobStatus,
            orderNumber: data.orderNumber,
            tokenNumber: data.tokenNumber !== undefined ? Number(data.tokenNumber) : undefined,
            copies: data.copies !== undefined ? Number(data.copies) : 1,
            orderSnapshotJson: data.orderSnapshotJson,
            textPayload: data.textPayload,
            errorMessage: data.errorMessage,
            printedByDevice: data.printedByDevice,
            printedAtIso: data.printedAtIso,
            createdAtMs,
          };
        })
        .sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0));
      onJobs(list);
    },
    (err) => {
      if (onError) onError(err);
    }
  );
}

export async function updateRemotePrintJobStatus(
  shopId: string,
  jobId: string,
  patch: {
    status: RemotePrintJobStatus;
    printedByDevice?: string;
    printedAtIso?: string;
    errorMessage?: string;
  }
): Promise<void> {
  const cleanShopId = sanitizeId(shopId);
  const cleanJobId = sanitizeId(jobId);
  const path = `shops/${cleanShopId}/printJobs/${cleanJobId}`;
  try {
    await updateDoc(doc(firestoreDb, 'shops', cleanShopId, 'printJobs', cleanJobId), {
      status: patch.status,
      ...(patch.printedByDevice ? { printedByDevice: patch.printedByDevice.slice(0, 120) } : {}),
      ...(patch.printedAtIso ? { printedAtIso: patch.printedAtIso.slice(0, 64) } : {}),
      ...(patch.errorMessage ? { errorMessage: patch.errorMessage.slice(0, 300) } : {}),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

/**
 * Atomically claim a pending print job (pending → printing) so two counter
 * devices or a page reload can never print the same job twice.
 * Returns false when the job is no longer pending (someone else claimed it).
 * On any cloud/transaction failure it returns true so the local print still runs —
 * printing locally always takes priority over relay bookkeeping.
 */
export async function claimRemotePrintJob(
  shopId: string,
  jobId: string,
  deviceName: string
): Promise<boolean> {
  const cleanShopId = sanitizeId(shopId);
  const cleanJobId = sanitizeId(jobId);
  const jobRef = doc(firestoreDb, 'shops', cleanShopId, 'printJobs', cleanJobId);
  try {
    return await runTransaction(firestoreDb, async (tx) => {
      const snap = await tx.get(jobRef);
      if (!snap.exists()) return false;
      const status = snap.data()?.status;
      if (status !== 'pending') return false;
      tx.update(jobRef, {
        status: 'printing',
        printedByDevice: (deviceName || 'Counter Tablet').slice(0, 120),
        updatedAt: serverTimestamp(),
      });
      return true;
    });
  } catch (error) {
    console.warn('Remote print job claim failed (printing locally anyway):', error);
    return true;
  }
}

