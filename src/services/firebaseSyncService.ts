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
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type Unsubscribe,
} from 'firebase/firestore';
import { firestoreDb, handleFirestoreError, OperationType } from '../firebase';
import { computeSalesAnalytics, createBackupEnvelope, roundMoney } from '../core/posEngine';
import type {
  BackupEnvelope,
  FloorTable,
  KotStation,
  MenuItem,
  MenuVariant,
  Order,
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
  status: 'open' | 'settled' | 'held' | 'voided';
  cashierName: string;
  subtotal?: number;
  discountTotal?: number;
  taxTotal?: number;
  grandTotal: number;
  paidTotal?: number;
  itemCount?: number;
  paymentMethods?: string[];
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
    customBillQrValue?: string;
    customBillQrLabel?: string;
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
    price: number;
    stockQty: number;
    available: boolean;
  }>;
  tables: Array<{ id: string; name: string; zone: string; seats: number; status: string }>;
  recentOrders: Array<{
    id: string;
    orderNumber: string;
    orderType: string;
    status: string;
    grandTotal: number;
    paymentMethods: string[];
    createdAt: string;
  }>;
  recentExpenses: Array<{
    id: string;
    category: string;
    description: string;
    amount: number;
    createdAt: string;
  }>;
  recentShifts: Array<{
    id: string;
    openedByName: string;
    openedAt: string;
    status: string;
    openingFloat: number;
    expectedCash?: number;
    countedCash?: number;
  }>;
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
        ...(dbSnapshot.shop.customBillQrValue
          ? { customBillQrValue: dbSnapshot.shop.customBillQrValue.slice(0, 240) }
          : {}),
        ...(dbSnapshot.shop.customBillQrLabel
          ? { customBillQrLabel: dbSnapshot.shop.customBillQrLabel.slice(0, 80) }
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
        price: Math.max(0, roundMoney(m.price)),
        stockQty: Math.max(0, Number(m.stockQty) || 0),
        available: Boolean(m.available),
      })),
      tables: dbSnapshot.tables.slice(0, 60).map((t) => ({
        id: sanitizeId(t.id),
        name: (t.name || 'Table').slice(0, 40),
        zone: (t.zone || 'Main Hall').slice(0, 40),
        seats: Math.max(1, Math.min(30, Number(t.seats) || 4)),
        status: (t.status || 'available').slice(0, 24),
      })),
      recentOrders: dbSnapshot.orders.slice(0, 40).map((o) => ({
        id: sanitizeId(o.id),
        orderNumber: (o.orderNumber || '').slice(0, 64),
        orderType: o.orderType,
        status: o.status,
        grandTotal: Math.max(0, roundMoney(o.grandTotal)),
        paymentMethods: Array.from(
          new Set(o.payments.map((p) => String(p.method).slice(0, 24)))
        ).slice(0, 5),
        createdAt: o.createdAt.slice(0, 64),
      })),
      recentExpenses: dbSnapshot.expenses.slice(0, 40).map((ex) => ({
        id: sanitizeId(ex.id),
        category: (ex.category || 'Misc').slice(0, 40),
        description: (ex.description || 'Expense').slice(0, 180),
        amount: Math.max(0, roundMoney(ex.amount)),
        createdAt: ex.createdAt.slice(0, 64),
      })),
      recentShifts: dbSnapshot.shifts.slice(0, 15).map((sh) => ({
        id: sanitizeId(sh.id),
        openedByName: (sh.openedByName || 'Cashier').slice(0, 80),
        openedAt: sh.openedAt.slice(0, 64),
        status: sh.status,
        openingFloat: Math.max(0, roundMoney(sh.openingFloat)),
        ...(sh.expectedCash !== undefined ? { expectedCash: roundMoney(sh.expectedCash) } : {}),
        ...(sh.countedCash !== undefined ? { countedCash: roundMoney(sh.countedCash) } : {}),
      })),
    };

    await setDoc(doc(firestoreDb, 'shops', shopId, 'backups', backupId), {
      ...payload,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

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

export function buildRestorableEnvelopeFromCloudBackup(
  snapshot: CloudBackupRecord,
  currentDb: ShopDatabase
): BackupEnvelope {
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
      customBillQrValue:
        snapshot.shopProfile.customBillQrValue ?? currentDb.shop.customBillQrValue,
      customBillQrLabel:
        snapshot.shopProfile.customBillQrLabel ?? currentDb.shop.customBillQrLabel,
    },
    categories:
      snapshot.categories.length > 0
        ? snapshot.categories.map((c) => ({
            id: c.id,
            name: c.name,
            sortOrder: c.sortOrder,
            kotStation: (
              ['hot_kitchen', 'bar_cafe', 'dessert'].includes(c.kotStation)
                ? c.kotStation
                : 'hot_kitchen'
            ) as KotStation,
          }))
        : currentDb.categories,
    tables:
      snapshot.tables.length > 0
        ? snapshot.tables.map((t) => ({
            id: t.id,
            name: t.name,
            zone: (
              ['Main Hall', 'Patio', 'VIP Lounge'].includes(t.zone)
                ? t.zone
                : 'Main Hall'
            ) as FloorTable['zone'],
            seats: t.seats,
            status: 'available' as const,
          }))
        : currentDb.tables,
  };
  return createBackupEnvelope(restoredDb);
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
