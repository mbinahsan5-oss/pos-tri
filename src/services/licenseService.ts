import type { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import { firestoreDb, handleFirestoreError, OperationType } from '../firebase';
import type { ShopConfig, ShopLicensePlan, ShopLicenseState } from '../types/pos';

export const MASTER_PROVIDER_EMAIL = 'onlychaudhry564@gmail.com';

const LICENSE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

export interface CloudLicenseRecord {
  keyHash: string;
  keyPreview: string;
  issuedByUid: string;
  assignedShopId: string;
  activatedShopId: string;
  activatedByUid: string;
  shopLabel?: string;
  plan: ShopLicensePlan;
  status: 'active' | 'revoked' | 'suspended';
  expiresAt: string;
  activatedAtMs?: number;
}

export interface IssuedLicenseAdminView extends CloudLicenseRecord {
  licenseKey: string;
  createdAtMs?: number;
}

export function isMasterLicenseProvider(user: User | null | undefined): boolean {
  return Boolean(
    user &&
      user.emailVerified &&
      user.email &&
      user.email.trim().toLowerCase() === MASTER_PROVIDER_EMAIL
  );
}

export function normalizeLicenseKey(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '')
    .replace(/[^A-Z0-9-]/g, '');
}

export function generateSecureLicenseKeyCode(): string {
  const bytes = new Uint8Array(15);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  const pick = (offset: number, count: number) => {
    let out = '';
    for (let i = 0; i < count; i++) {
      out += LICENSE_ALPHABET[bytes[offset + i] % LICENSE_ALPHABET.length];
    }
    return out;
  };
  return `TRVX-${pick(0, 5)}-${pick(5, 5)}-${pick(10, 5)}`;
}

export function maskLicenseKey(fullKey: string): string {
  const norm = normalizeLicenseKey(fullKey);
  const parts = norm.split('-');
  if (parts.length >= 4) {
    return `${parts[0]}-${parts[1]}-•••••-${parts[parts.length - 1]}`;
  }
  if (norm.length <= 8) return norm;
  return `${norm.slice(0, 4)}-••••-${norm.slice(-4)}`;
}

export async function hashLicenseKey(rawKey: string): Promise<string> {
  const normalized = normalizeLicenseKey(rawKey);
  const data = new TextEncoder().encode(normalized);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(hashBuffer))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function isShopLicenseValid(shop: ShopConfig): { valid: boolean; reason?: string } {
  const lic = shop.license;
  if (!lic) {
    return {
      valid: false,
      reason: 'No license key is activated for this shop. Contact your provider for a key.',
    };
  }
  if (!/^[a-f0-9]{64}$/.test(lic.keyHash)) {
    return { valid: false, reason: 'Shop license signature is invalid.' };
  }
  if (lic.shopId !== shop.shop_id) {
    return {
      valid: false,
      reason: `License is bound to Shop ID "${lic.shopId}", not "${shop.shop_id}".`,
    };
  }
  if (lic.status === 'revoked') {
    return {
      valid: false,
      reason: 'This shop license key has been revoked by the provider.',
    };
  }
  if (lic.status === 'suspended') {
    return {
      valid: false,
      reason: 'This shop license key is temporarily suspended by the provider.',
    };
  }
  const today = new Date().toISOString().slice(0, 10);
  if (lic.expiresAt && lic.expiresAt < today) {
    return {
      valid: false,
      reason: `This shop license expired on ${lic.expiresAt}. Request a renewal key.`,
    };
  }
  return { valid: true };
}

export async function issueShopLicenseKey(params: {
  adminUser: User;
  assignedShopId: string;
  shopLabel?: string;
  plan: ShopLicensePlan;
  expiresAt: string;
}): Promise<{ licenseKey: string; keyHash: string; keyPreview: string }> {
  if (!isMasterLicenseProvider(params.adminUser)) {
    throw new Error('Only the Master Provider Admin can issue license keys.');
  }

  const cleanAssigned =
    params.assignedShopId.trim() === '' || params.assignedShopId.trim() === '*'
      ? '*'
      : params.assignedShopId.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 64);

  if (!/^\d{4}-\d{2}-\d{2}$/.test(params.expiresAt)) {
    throw new Error('Expiry date must use YYYY-MM-DD format.');
  }

  const licenseKey = generateSecureLicenseKeyCode();
  const keyHash = await hashLicenseKey(licenseKey);
  const keyPreview = maskLicenseKey(licenseKey);
  const cleanLabel = (params.shopLabel || '').trim().slice(0, 120);

  const publicPath = `licenseKeys/${keyHash}`;
  try {
    const batch = writeBatch(firestoreDb);

    batch.set(doc(firestoreDb, 'licenseKeys', keyHash), {
      keyHash,
      keyPreview,
      issuedByUid: params.adminUser.uid,
      assignedShopId: cleanAssigned || '*',
      activatedShopId: '',
      activatedByUid: '',
      ...(cleanLabel ? { shopLabel: cleanLabel } : {}),
      plan: params.plan,
      status: 'active',
      expiresAt: params.expiresAt,
      activatedAtMs: 0,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    batch.set(doc(firestoreDb, 'adminLicenses', keyHash), {
      keyHash,
      licenseKey,
      issuedByUid: params.adminUser.uid,
      assignedShopId: cleanAssigned || '*',
      ...(cleanLabel ? { shopLabel: cleanLabel } : {}),
      plan: params.plan,
      expiresAt: params.expiresAt,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    await batch.commit();
    return { licenseKey, keyHash, keyPreview };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, publicPath);
  }
}

export async function fetchAllIssuedLicenses(
  adminUser: User
): Promise<IssuedLicenseAdminView[]> {
  if (!isMasterLicenseProvider(adminUser)) {
    throw new Error('Only the master provider can view issued license keys.');
  }

  try {
    const [adminSnap, keySnap] = await Promise.all([
      getDocs(query(collection(firestoreDb, 'adminLicenses'), limit(150))),
      getDocs(query(collection(firestoreDb, 'licenseKeys'), limit(150))),
    ]);

    const keyMap = new Map<string, CloudLicenseRecord>();
    for (const d of keySnap.docs) {
      const data = d.data();
      keyMap.set(d.id, {
        keyHash: data.keyHash,
        keyPreview: data.keyPreview,
        issuedByUid: data.issuedByUid,
        assignedShopId: data.assignedShopId,
        activatedShopId: data.activatedShopId || '',
        activatedByUid: data.activatedByUid || '',
        shopLabel: data.shopLabel,
        plan: data.plan,
        status: data.status,
        expiresAt: data.expiresAt,
        activatedAtMs: Number(data.activatedAtMs || 0),
      });
    }

    const list: IssuedLicenseAdminView[] = adminSnap.docs.map((d) => {
      const adminData = d.data();
      const live = keyMap.get(d.id);
      return {
        keyHash: d.id,
        licenseKey: adminData.licenseKey,
        keyPreview: live?.keyPreview || maskLicenseKey(adminData.licenseKey || ''),
        issuedByUid: adminData.issuedByUid,
        assignedShopId: live?.assignedShopId || adminData.assignedShopId || '*',
        activatedShopId: live?.activatedShopId || '',
        activatedByUid: live?.activatedByUid || '',
        shopLabel: live?.shopLabel || adminData.shopLabel || '',
        plan: live?.plan || adminData.plan || 'pro_website',
        status: live?.status || 'active',
        expiresAt: live?.expiresAt || adminData.expiresAt,
        activatedAtMs: live?.activatedAtMs || 0,
        createdAtMs:
          adminData.createdAt && typeof adminData.createdAt.toMillis === 'function'
            ? adminData.createdAt.toMillis()
            : 0,
      };
    });

    return list.sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'adminLicenses');
  }
}

export async function updateLicenseStatus(
  adminUser: User,
  keyHash: string,
  status: 'active' | 'revoked' | 'suspended'
): Promise<void> {
  if (!isMasterLicenseProvider(adminUser)) {
    throw new Error('Only the master provider can change license status.');
  }
  const path = `licenseKeys/${keyHash}`;
  try {
    await updateDoc(doc(firestoreDb, 'licenseKeys', keyHash), {
      status,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function unbindLicenseShop(adminUser: User, keyHash: string): Promise<void> {
  if (!isMasterLicenseProvider(adminUser)) {
    throw new Error('Only the master provider can unbind a license from a shop.');
  }
  const path = `licenseKeys/${keyHash}`;
  try {
    await updateDoc(doc(firestoreDb, 'licenseKeys', keyHash), {
      activatedShopId: '',
      activatedByUid: '',
      activatedAtMs: 0,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function extendLicenseExpiry(
  adminUser: User,
  keyHash: string,
  expiresAt: string
): Promise<void> {
  if (!isMasterLicenseProvider(adminUser)) {
    throw new Error('Only the master provider can extend license expiry.');
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(expiresAt)) {
    throw new Error('Expiry date must use YYYY-MM-DD format.');
  }
  const path = `licenseKeys/${keyHash}`;
  try {
    const batch = writeBatch(firestoreDb);
    batch.update(doc(firestoreDb, 'licenseKeys', keyHash), {
      expiresAt,
      status: 'active',
      updatedAt: serverTimestamp(),
    });
    batch.update(doc(firestoreDb, 'adminLicenses', keyHash), {
      expiresAt,
      updatedAt: serverTimestamp(),
    });
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteIssuedLicense(adminUser: User, keyHash: string): Promise<void> {
  if (!isMasterLicenseProvider(adminUser)) {
    throw new Error('Only the master provider can delete license keys.');
  }
  const path = `licenseKeys/${keyHash}`;
  try {
    await Promise.all([
      deleteDoc(doc(firestoreDb, 'licenseKeys', keyHash)),
      deleteDoc(doc(firestoreDb, 'adminLicenses', keyHash)),
    ]);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function activateShopLicense(params: {
  rawKey: string;
  shopId: string;
  user?: User | null;
}): Promise<ShopLicenseState> {
  const cleanKey = normalizeLicenseKey(params.rawKey);
  if (cleanKey.length < 12) {
    throw new Error('Please enter a complete License Key (e.g. TRVX-XXXXX-XXXXX-XXXXX).');
  }

  const cleanShopId = params.shopId
    .trim()
    .replace(/[^A-Za-z0-9_-]/g, '')
    .slice(0, 64);
  if (cleanShopId.length < 2) {
    throw new Error('Invalid Shop ID for license activation.');
  }

  const activatedByUid =
    params.user && params.user.emailVerified
      ? params.user.uid
      : `terminal_${cleanShopId}`;

  const keyHash = await hashLicenseKey(cleanKey);
  const path = `licenseKeys/${keyHash}`;
  const keyRef = doc(firestoreDb, 'licenseKeys', keyHash);

  let snap;
  try {
    snap = await getDoc(keyRef);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }

  if (!snap.exists()) {
    throw new Error(
      'Invalid License Key. Only license keys issued by the system owner are valid.'
    );
  }

  const data = snap.data() as CloudLicenseRecord;
  if (data.status !== 'active') {
    throw new Error(`This License Key is ${data.status} and cannot be used.`);
  }

  const today = new Date().toISOString().slice(0, 10);
  if (data.expiresAt < today) {
    throw new Error(`This License Key expired on ${data.expiresAt}.`);
  }

  if (data.assignedShopId !== '*' && data.assignedShopId !== cleanShopId) {
    throw new Error(
      `This License Key is reserved for Shop ID "${data.assignedShopId}", not "${cleanShopId}".`
    );
  }

  if (data.activatedShopId && data.activatedShopId !== cleanShopId) {
    throw new Error(
      `This License Key is already activated on another shop (${data.activatedShopId}). Request a fresh key or ask your provider to unbind it.`
    );
  }

  if (!data.activatedShopId) {
    try {
      await updateDoc(keyRef, {
        activatedShopId: cleanShopId,
        activatedByUid,
        activatedAtMs: Date.now(),
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, path);
    }
  }

  const nowIso = new Date().toISOString();
  return {
    keyHash,
    keyPreview: data.keyPreview,
    shopId: cleanShopId,
    plan: data.plan,
    status: 'active',
    expiresAt: data.expiresAt,
    activatedAt: nowIso,
    lastCheckedAt: nowIso,
  };
}

export async function verifyExistingShopLicenseInCloud(
  shop: ShopConfig,
  _user?: User | null
): Promise<ShopLicenseState | null> {
  if (!shop.license) return null;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return null;
  const keyHash = shop.license.keyHash;
  if (!/^[a-f0-9]{64}$/.test(keyHash)) return null;

  try {
    const snap = await getDoc(doc(firestoreDb, 'licenseKeys', keyHash));
    if (snap.metadata?.fromCache) {
      return null;
    }
    const nowIso = new Date().toISOString();
    if (!snap.exists()) {
      return {
        ...shop.license,
        status: 'revoked',
        lastCheckedAt: nowIso,
      };
    }
    const data = snap.data() as CloudLicenseRecord;
    const unboundOrMismatch =
      Boolean(data.activatedShopId) && data.activatedShopId !== shop.shop_id;
    const nextStatus =
      unboundOrMismatch || data.activatedShopId === ''
        ? 'revoked'
        : data.status;

    return {
      ...shop.license,
      plan: data.plan,
      status: nextStatus,
      expiresAt: data.expiresAt,
      lastCheckedAt: nowIso,
    };
  } catch {
    return null;
  }
}
