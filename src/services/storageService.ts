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
  emailBackupConnectedEmail?: string;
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
const TERMINAL_CONNECTED_SHOP_KEY = 'butterpos__terminal_connected_shop';
const MART_SEEDED_KEY = 'butterpos__mart_seeded_v1';

export const DEFAULT_AUTO_BACKUP_SETTINGS: AutoBackupSettings = {
  enabled: true,
  intervalMinutes: 1,
  backupOnSettlement: true,
  backupOnShiftOpen: true,
  backupOnShiftClose: true,
  backupOnCatalogChange: true,
  backupOnAppHide: true,
  autoRetryOnReconnect: true,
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
    emailBackupConnectedEmail: db.shop.emailBackup?.connectedEmail || db.shop.cloudOwnerEmail,
    createdAt: db.shop.createdAt,
  };
}

interface TrivoxAndroidMirrorBridge {
  saveTerminalMirror?: (shopId: string, json: string) => string;
  readTerminalMirror?: (shopId: string) => string;
  saveRegistryMirror?: (json: string) => string;
  readRegistryMirror?: () => string;
}

function getAndroidMirrorBridge(): TrivoxAndroidMirrorBridge | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { TrivoxAndroidBackup?: TrivoxAndroidMirrorBridge };
  return w.TrivoxAndroidBackup || null;
}

function syncRegistryToNativeMirror(list: ShopRegistryEntry[]): void {
  try {
    getAndroidMirrorBridge()?.saveRegistryMirror?.(JSON.stringify(list));
  } catch {
    // ignore native mirror error
  }
}

export function hydrateRegistryFromNativeMirror(): ShopRegistryEntry[] | null {
  try {
    const raw = getAndroidMirrorBridge()?.readRegistryMirror?.();
    if (!raw || raw.length < 3) return null;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length === 0) return null;
    const existingRaw = localStorage.getItem(REGISTRY_KEY);
    if (!existingRaw) {
      localStorage.setItem(REGISTRY_KEY, JSON.stringify(parsed));
    }
    return parsed as ShopRegistryEntry[];
  } catch {
    return null;
  }
}

export function hydrateShopFromNativeMirror(shopId: string): ShopDatabase | null {
  try {
    const raw = getAndroidMirrorBridge()?.readTerminalMirror?.(shopId);
    if (!raw || raw.length < 20) return null;
    const parsed = JSON.parse(raw) as ShopDatabase;
    if (!parsed?.shop?.shop_id) return null;
    for (const col of COLLECTIONS) {
      const val = col === 'autoBackup' ? parsed.autoBackup ?? DEFAULT_AUTO_BACKUP_SETTINGS : parsed[col];
      localStorage.setItem(storageKey(parsed.shop.shop_id, col), JSON.stringify(val));
    }
    return parsed;
  } catch {
    return null;
  }
}

export function getRegisteredShops(): ShopRegistryEntry[] {
  try {
    let raw = localStorage.getItem(REGISTRY_KEY);
    if (!raw) {
      const nativeRecovered = hydrateRegistryFromNativeMirror();
      if (nativeRecovered && nativeRecovered.length > 0) {
        return nativeRecovered;
      }
      raw = localStorage.getItem(REGISTRY_KEY);
    }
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
          syncRegistryToNativeMirror(nextList);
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
  syncRegistryToNativeMirror(entries);
  return entries;
}

export function registerShopEntry(entry: ShopRegistryEntry): ShopRegistryEntry[] {
  const list = getRegisteredShops();
  const idx = list.findIndex((s) => s.shop_id === entry.shop_id);
  const updated = idx >= 0 ? list.map((s) => (s.shop_id === entry.shop_id ? entry : s)) : [...list, entry];
  localStorage.setItem(REGISTRY_KEY, JSON.stringify(updated));
  syncRegistryToNativeMirror(updated);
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

export function getConnectedTerminalShopId(): string | null {
  try {
    const raw = localStorage.getItem(TERMINAL_CONNECTED_SHOP_KEY);
    const trimmed = raw ? raw.trim() : '';
    return trimmed.length > 0 ? trimmed : null;
  } catch {
    return null;
  }
}

export function setConnectedTerminalShopId(shopId: string | null): void {
  try {
    if (!shopId || !shopId.trim()) {
      localStorage.removeItem(TERMINAL_CONNECTED_SHOP_KEY);
    } else {
      localStorage.setItem(TERMINAL_CONNECTED_SHOP_KEY, shopId.trim());
    }
  } catch {
    // ignore storage quota errors
  }
}

export function hasLocalShopDatabase(shopId: string): boolean {
  try {
    if (localStorage.getItem(storageKey(shopId, 'shop'))) return true;
    return Boolean(hydrateShopFromNativeMirror(shopId));
  } catch {
    return false;
  }
}

export function loadShopDatabase(shopId: string): ShopDatabase {
  const fallback =
    shopId === GROCERY_SHOP_ID ? createSampleGroceryDatabase() : createSampleShopDatabase();
  let rawShop = localStorage.getItem(storageKey(shopId, 'shop'));
  if (!rawShop) {
    const recovered = hydrateShopFromNativeMirror(shopId);
    if (recovered) {
      return recovered;
    }
    rawShop = localStorage.getItem(storageKey(shopId, 'shop'));
  }
  if (!rawShop) {
    if (shopId === DEFAULT_SHOP_ID || shopId === GROCERY_SHOP_ID) {
      saveShopDatabase(fallback);
      return fallback;
    }
    // Never crash the app when localStorage lost this shop (private browsing,
    // quota pressure or cleared site data). Return an in-memory fallback
    // WITHOUT persisting it — the IndexedDB mirror recovery in App restores
    // the real data, and saving here would overwrite that snapshot.
    return fallback;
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
  const failedCols: string[] = [];
  for (const col of COLLECTIONS) {
    const val = col === 'autoBackup' ? db.autoBackup ?? DEFAULT_AUTO_BACKUP_SETTINGS : db[col];
    try {
      localStorage.setItem(storageKey(shopId, col), JSON.stringify(val));
    } catch (err) {
      // Quota exceeded or storage blocked: keep going — the IndexedDB mirror
      // below still receives the full database, and the app must not crash.
      failedCols.push(col);
      console.warn(`Trivox POS: could not persist "${col}" to local storage:`, err);
    }
  }
  if (failedCols.length > 0 && typeof window !== 'undefined') {
    try {
      window.dispatchEvent(
        new CustomEvent('trivox:storage-partial-failure', { detail: { collections: failedCols } })
      );
    } catch {
      // ignore — event dispatch unavailable
    }
  }
  mirrorToIndexedDb(shopId, db).catch(() => {});
  try {
    getAndroidMirrorBridge()?.saveTerminalMirror?.(shopId, JSON.stringify(db));
  } catch {
    // ignore native mirror errors
  }
}

export function saveShopCollection<K extends keyof ShopDatabase>(
  shopId: string,
  collection: K,
  value: ShopDatabase[K]
): void {
  try {
    localStorage.setItem(storageKey(shopId, String(collection)), JSON.stringify(value));
  } catch (err) {
    console.warn(`Trivox POS: could not persist "${String(collection)}" to local storage:`, err);
    if (typeof window !== 'undefined') {
      try {
        window.dispatchEvent(
          new CustomEvent('trivox:storage-partial-failure', {
            detail: { collections: [String(collection)] },
          })
        );
      } catch {
        // ignore
      }
    }
  }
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

/**
 * Read the IndexedDB shop snapshot written by saveShopDatabase.
 * Used to recover a shop when localStorage lost it (quota pressure,
 * private browsing, or cleared site data) — the mirror is the offline safety net.
 */
export async function loadShopDatabaseFromIdb(shopId: string): Promise<ShopDatabase | null> {
  try {
    const idb = await openOfflineIdb();
    return await new Promise<ShopDatabase | null>((resolve) => {
      const tx = idb.transaction('shop_snapshots', 'readonly');
      const req = tx.objectStore('shop_snapshots').get(storageKey(shopId, 'snapshot'));
      req.onsuccess = () => {
        const val = req.result as ShopDatabase | undefined;
        resolve(val && val.shop?.shop_id ? val : null);
      };
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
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
