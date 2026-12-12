import type {
  AutoBackupSettings,
  AutoBackupSnapshotRecord,
  ShopDatabase,
} from '../types/pos';
import {
  createSampleGroceryDatabase,
  createSampleShopDatabase,
  DEFAULT_SHOP_ID,
  GROCERY_SHOP_ID,
} from './seedData';

export interface ShopRegistryEntry {
  shop_id: string;
  name: string;
  branch: string;
  city: string;
  currency: string;
  businessType?: 'restaurant' | 'mart_grocery';
  websiteSlug?: string;
  websitePublished?: boolean;
  websiteCustomDomain?: string;
  createdAt: string;
}

export function deriveShopWebsiteSlug(name: string, shopId: string): string {
  const clean = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return clean || shopId.toLowerCase().replace(/[^a-z0-9_-]/g, '-');
}

const REGISTRY_KEY = 'butterpos__registry_shops';
const ACTIVE_SHOP_KEY = 'butterpos__active_shop_id';
const MART_SEEDED_KEY = 'butterpos__mart_seeded_v1';

export const DEFAULT_AUTO_BACKUP_SETTINGS: AutoBackupSettings = {
  enabled: true,
  intervalMinutes: 1,
  backupOnSettlement: true,
  backupOnShiftClose: true,
  maxLocalSnapshots: 12,
};

const COLLECTIONS: Array<keyof ShopDatabase> = [
  'shop',
  'users',
  'categories',
  'menuItems',
  'tables',
  'orders',
  'kdsTickets',
  'shifts',
  'expenses',
  'customers',
  'printers',
  'auditLogs',
  'cloudSync',
  'autoBackup',
  'nextTokenNumber',
  'nextOrderSeq',
];

export function storageKey(shopId: string, collection: string): string {
  return `butterpos_${shopId}_${collection}`;
}

function toRegistryEntry(db: ShopDatabase): ShopRegistryEntry {
  return {
    shop_id: db.shop.shop_id,
    name: db.shop.name,
    branch: db.shop.branch,
    city: db.shop.city,
    currency: db.shop.currency,
    businessType: db.shop.businessType,
    websiteSlug: db.shop.websiteSlug || deriveShopWebsiteSlug(db.shop.name, db.shop.shop_id),
    websitePublished: Boolean(db.shop.websitePublished),
    websiteCustomDomain: db.shop.websiteCustomDomain,
    createdAt: db.shop.createdAt,
  };
}

export function getRegisteredShops(): ShopRegistryEntry[] {
  try {
    const raw = localStorage.getItem(REGISTRY_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        const list = parsed as ShopRegistryEntry[];
        if (!localStorage.getItem(MART_SEEDED_KEY) && !list.some((s) => s.shop_id === GROCERY_SHOP_ID)) {
          const martDb = createSampleGroceryDatabase();
          saveShopDatabase(martDb);
          const nextList = [...list, toRegistryEntry(martDb)];
          localStorage.setItem(REGISTRY_KEY, JSON.stringify(nextList));
          localStorage.setItem(MART_SEEDED_KEY, '1');
          return nextList;
        }
        return list;
      }
    }
  } catch {
    // ignore corrupt registry
  }
  const sample = createSampleShopDatabase();
  const martSample = createSampleGroceryDatabase();
  saveShopDatabase(sample);
  saveShopDatabase(martSample);
  const entries: ShopRegistryEntry[] = [toRegistryEntry(sample), toRegistryEntry(martSample)];
  localStorage.setItem(REGISTRY_KEY, JSON.stringify(entries));
  localStorage.setItem(ACTIVE_SHOP_KEY, sample.shop.shop_id);
  localStorage.setItem(MART_SEEDED_KEY, '1');
  return entries;
}

export function registerShopEntry(entry: ShopRegistryEntry): ShopRegistryEntry[] {
  const list = getRegisteredShops();
  const idx = list.findIndex((s) => s.shop_id === entry.shop_id);
  const updated = idx >= 0 ? list.map((s) => (s.shop_id === entry.shop_id ? entry : s)) : [...list, entry];
  localStorage.setItem(REGISTRY_KEY, JSON.stringify(updated));
  return updated;
}

export function getActiveShopId(): string {
  const shops = getRegisteredShops();
  const stored = localStorage.getItem(ACTIVE_SHOP_KEY);
  if (stored && shops.some((s) => s.shop_id === stored)) {
    return stored;
  }
  const fallback = shops[0]?.shop_id || DEFAULT_SHOP_ID;
  localStorage.setItem(ACTIVE_SHOP_KEY, fallback);
  return fallback;
}

export function setActiveShopId(shopId: string): void {
  localStorage.setItem(ACTIVE_SHOP_KEY, shopId);
}

export function loadShopDatabase(shopId: string): ShopDatabase {
  const fallback =
    shopId === GROCERY_SHOP_ID ? createSampleGroceryDatabase() : createSampleShopDatabase();
  const rawShop = localStorage.getItem(storageKey(shopId, 'shop'));
  if (!rawShop) {
    if (shopId === DEFAULT_SHOP_ID || shopId === GROCERY_SHOP_ID) {
      saveShopDatabase(fallback);
      return fallback;
    }
    throw new Error(`Shop database not found for ${shopId}`);
  }

  const db: Record<string, unknown> = {};
  for (const col of COLLECTIONS) {
    const raw = localStorage.getItem(storageKey(shopId, col));
    if (raw !== null) {
      try {
        db[col] = JSON.parse(raw);
      } catch {
        db[col] = col === 'autoBackup' ? { ...DEFAULT_AUTO_BACKUP_SETTINGS } : fallback[col];
      }
    } else {
      db[col] = col === 'autoBackup' ? { ...DEFAULT_AUTO_BACKUP_SETTINGS } : fallback[col];
    }
  }

  return db as unknown as ShopDatabase;
}

export function saveShopDatabase(db: ShopDatabase): void {
  const shopId = db.shop.shop_id;
  for (const col of COLLECTIONS) {
    const val = col === 'autoBackup' ? db.autoBackup ?? DEFAULT_AUTO_BACKUP_SETTINGS : db[col];
    localStorage.setItem(storageKey(shopId, col), JSON.stringify(val));
  }
  mirrorToIndexedDb(shopId, db).catch(() => {});
}

export function saveShopCollection<K extends keyof ShopDatabase>(
  shopId: string,
  collection: K,
  value: ShopDatabase[K]
): void {
  localStorage.setItem(storageKey(shopId, String(collection)), JSON.stringify(value));
}

// IndexedDB mirror for offline resilience, rolling auto-backup vault & handle storage
const IDB_NAME = 'butterpos_offline_db';
const IDB_VERSION = 2;

function openOfflineIdb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(IDB_NAME, IDB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('shop_snapshots')) {
        db.createObjectStore('shop_snapshots');
      }
      if (!db.objectStoreNames.contains('fs_handles')) {
        db.createObjectStore('fs_handles');
      }
      if (!db.objectStoreNames.contains('auto_backups')) {
        const store = db.createObjectStore('auto_backups', { keyPath: 'id' });
        store.createIndex('by_shop', 'shopId', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function mirrorToIndexedDb(shopId: string, data: ShopDatabase): Promise<void> {
  const idb = await openOfflineIdb();
  return new Promise((resolve, reject) => {
    const tx = idb.transaction('shop_snapshots', 'readwrite');
    tx.objectStore('shop_snapshots').put(data, storageKey(shopId, 'snapshot'));
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function saveDirectoryHandleToIdb(shopId: string, handle: FileSystemDirectoryHandle): Promise<void> {
  const idb = await openOfflineIdb();
  return new Promise((resolve, reject) => {
    const tx = idb.transaction('fs_handles', 'readwrite');
    tx.objectStore('fs_handles').put(handle, `dir_${shopId}`);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getDirectoryHandleFromIdb(shopId: string): Promise<FileSystemDirectoryHandle | null> {
  try {
    const idb = await openOfflineIdb();
    return new Promise((resolve) => {
      const tx = idb.transaction('fs_handles', 'readonly');
      const req = tx.objectStore('fs_handles').get(`dir_${shopId}`);
      req.onsuccess = () => resolve((req.result as FileSystemDirectoryHandle) || null);
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

export async function listAutoBackupSnapshots(shopId: string): Promise<AutoBackupSnapshotRecord[]> {
  try {
    const idb = await openOfflineIdb();
    return new Promise((resolve) => {
      const tx = idb.transaction('auto_backups', 'readonly');
      const idx = tx.objectStore('auto_backups').index('by_shop');
      const req = idx.getAll(shopId);
      req.onsuccess = () => {
        const list = ((req.result as AutoBackupSnapshotRecord[]) || []).sort((a, b) =>
          b.createdAt.localeCompare(a.createdAt)
        );
        resolve(list);
      };
      req.onerror = () => resolve([]);
    });
  } catch {
    return [];
  }
}

export async function saveAutoBackupSnapshot(
  record: AutoBackupSnapshotRecord,
  maxKeep = 12
): Promise<AutoBackupSnapshotRecord[]> {
  const idb = await openOfflineIdb();
  await new Promise<void>((resolve, reject) => {
    const tx = idb.transaction('auto_backups', 'readwrite');
    tx.objectStore('auto_backups').put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });

  const existing = await listAutoBackupSnapshots(record.shopId);
  const limit = Math.max(3, Math.min(30, maxKeep));
  if (existing.length > limit) {
    const toRemove = existing.slice(limit);
    await new Promise<void>((resolve) => {
      const tx = idb.transaction('auto_backups', 'readwrite');
      const store = tx.objectStore('auto_backups');
      for (const old of toRemove) {
        store.delete(old.id);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
    return existing.slice(0, limit);
  }
  return existing;
}

export async function deleteAutoBackupSnapshot(snapshotId: string): Promise<void> {
  try {
    const idb = await openOfflineIdb();
    await new Promise<void>((resolve) => {
      const tx = idb.transaction('auto_backups', 'readwrite');
      tx.objectStore('auto_backups').delete(snapshotId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // ignore IDB errors
  }
}
