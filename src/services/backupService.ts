import type { User } from 'firebase/auth';
import { createBackupEnvelope, roundMoney } from '../core/posEngine';
import type {
  AutoBackupSnapshotRecord,
  AutoBackupTriggerReason,
  BackupEnvelope,
  CloudSyncConfig,
  DiskAutoBackupStatus,
  Order,
  ShopDatabase,
} from '../types/pos';
import {
  DEFAULT_AUTO_BACKUP_SETTINGS,
  getDirectoryHandleFromIdb,
  listAutoBackupSnapshots,
  saveAutoBackupSnapshot,
  saveDirectoryHandleToIdb,
} from './storageService';
import {
  pushCloudBackupSnapshotToFirestore,
  syncShopToFirestore,
} from './firebaseSyncService';
import {
  getInMemoryGmailToken,
  getInMemoryGmailTokenEmail,
  isNativeMobileShell,
} from '../firebase';
import { sendBackupToConnectedEmail } from './gmailBackupService';

interface TrivoxAndroidBackupBridge {
  getBackupStatus?: (shopId: string) => string;
  pickBackupDirectory?: (shopId: string) => void;
  writeBackupFiles?: (
    shopId: string,
    snapshotName: string,
    snapshotJson: string,
    jsonlName: string,
    jsonlLine: string
  ) => string;
  shareBackupFile?: (filename: string, jsonContent: string) => string;
  exportBinaryFile?: (
    filename: string,
    mimeType: string,
    base64Data: string,
    openViewer: boolean
  ) => string;
}

declare global {
  interface Window {
    showDirectoryPicker?: (options?: { mode?: 'read' | 'readwrite' }) => Promise<FileSystemDirectoryHandle>;
    TrivoxAndroidBackup?: TrivoxAndroidBackupBridge;
    __trivoxAndroidBackupFolderResult?: (res: {
      ok?: boolean;
      linked?: boolean;
      folderName?: string;
      cancelled?: boolean;
      error?: string;
    }) => void;
  }
  interface FileSystemDirectoryHandle {
    queryPermission?: (desc?: { mode?: 'read' | 'readwrite' }) => Promise<'granted' | 'denied' | 'prompt'>;
    requestPermission?: (desc?: { mode?: 'read' | 'readwrite' }) => Promise<'granted' | 'denied' | 'prompt'>;
  }
}

export function isAndroidBackupBridgeAvailable(): boolean {
  return typeof window !== 'undefined' && Boolean(window.TrivoxAndroidBackup);
}

export function isAndroidBackupShareSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.TrivoxAndroidBackup?.shareBackupFile === 'function'
  );
}

export function isFileSystemBackupSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    (typeof window.showDirectoryPicker === 'function' || isAndroidBackupBridgeAvailable())
  );
}

export async function linkBackupDirectory(shopId: string): Promise<DiskAutoBackupStatus> {
  const androidBridge = typeof window !== 'undefined' ? window.TrivoxAndroidBackup : undefined;
  const pickDir = androidBridge?.pickBackupDirectory;
  if (androidBridge && pickDir) {
    return new Promise<DiskAutoBackupStatus>((resolve, reject) => {
      let settled = false;
      const timer = window.setTimeout(() => {
        if (settled) return;
        settled = true;
        window.__trivoxAndroidBackupFolderResult = undefined;
        reject(new Error('Folder selection timed out.'));
      }, 120000);

      window.__trivoxAndroidBackupFolderResult = (res) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        window.__trivoxAndroidBackupFolderResult = undefined;
        if (res?.ok && res.linked) {
          resolve({
            linked: true,
            supported: true,
            folderName: res.folderName || 'Android Backup Drive',
            lastFiles: [],
          });
        } else if (res?.cancelled) {
          void getLinkedBackupStatus(shopId).then(resolve).catch(() =>
            resolve({ linked: false, supported: true, lastFiles: [] })
          );
        } else {
          reject(new Error(res?.error || 'Could not link Android backup folder.'));
        }
      };

      try {
        pickDir.call(androidBridge, shopId);
      } catch (err) {
        settled = true;
        window.clearTimeout(timer);
        window.__trivoxAndroidBackupFolderResult = undefined;
        reject(err instanceof Error ? err : new Error('Failed opening Android folder picker.'));
      }
    });
  }

  if (!window.showDirectoryPicker) {
    return {
      linked: false,
      supported: false,
      lastFiles: [],
    };
  }
  const handle = await window.showDirectoryPicker({ mode: 'readwrite' });
  await saveDirectoryHandleToIdb(shopId, handle);
  return {
    linked: true,
    supported: true,
    folderName: handle.name,
    lastFiles: [],
  };
}

export async function getLinkedBackupStatus(shopId: string): Promise<DiskAutoBackupStatus> {
  const androidBridge = typeof window !== 'undefined' ? window.TrivoxAndroidBackup : undefined;
  if (androidBridge?.getBackupStatus) {
    try {
      const parsed = JSON.parse(androidBridge.getBackupStatus(shopId)) as {
        supported?: boolean;
        linked?: boolean;
        folderName?: string;
      };
      return {
        linked: Boolean(parsed.linked),
        supported: parsed.supported !== false,
        folderName: parsed.folderName || undefined,
        lastFiles: [],
      };
    } catch {
      return { linked: false, supported: true, lastFiles: [] };
    }
  }

  const supported = isFileSystemBackupSupported();
  const handle = await getDirectoryHandleFromIdb(shopId);
  if (!handle) {
    return { linked: false, supported, lastFiles: [] };
  }
  return {
    linked: true,
    supported,
    folderName: handle.name,
    lastFiles: [],
  };
}

export async function writeSilentDiskBackup(
  db: ShopDatabase,
  latestOrderEvent?: { event: string; order: Order }
): Promise<{ written: boolean; files: string[]; error?: string }> {
  const shopId = db.shop.shop_id;
  const androidBridge = typeof window !== 'undefined' ? window.TrivoxAndroidBackup : undefined;

  if (androidBridge?.writeBackupFiles) {
    try {
      const snapshotName = `TrivoxPOS_${shopId}_Live_Backup.json`;
      const envelope = createBackupEnvelope(db);
      const snapshotJson = JSON.stringify(envelope, null, 2);

      let jsonlName = '';
      let jsonlLine = '';
      if (latestOrderEvent) {
        const dateStr = new Date().toISOString().slice(0, 10);
        jsonlName = `Orders_${shopId}_${dateStr}.jsonl`;
        jsonlLine = JSON.stringify({
          recorded_at: new Date().toISOString(),
          shop_id: shopId,
          event: latestOrderEvent.event,
          order_number: latestOrderEvent.order.orderNumber,
          grand_total: latestOrderEvent.order.grandTotal,
          order: latestOrderEvent.order,
        });
      }

      const parsed = JSON.parse(
        androidBridge.writeBackupFiles(shopId, snapshotName, snapshotJson, jsonlName, jsonlLine)
      ) as { ok?: boolean; written?: boolean; files?: string[]; error?: string };

      return {
        written: Boolean(parsed.written ?? parsed.ok),
        files: Array.isArray(parsed.files) ? parsed.files : [snapshotName],
        error: parsed.error,
      };
    } catch (err) {
      return {
        written: false,
        files: [],
        error: err instanceof Error ? err.message : 'Failed writing Android backup drive',
      };
    }
  }

  const handle = await getDirectoryHandleFromIdb(shopId);
  if (!handle) {
    return { written: false, files: [] };
  }

  try {
    if (handle.queryPermission) {
      const perm = await handle.queryPermission({ mode: 'readwrite' });
      if (perm !== 'granted' && handle.requestPermission) {
        const req = await handle.requestPermission({ mode: 'readwrite' });
        if (req !== 'granted') {
          return { written: false, files: [], error: 'Folder write permission denied' };
        }
      }
    }

    const writtenFiles: string[] = [];

    // 1. Complete atomic snapshot
    const snapshotName = `TrivoxPOS_${shopId}_Live_Backup.json`;
    const envelope = createBackupEnvelope(db);
    const snapFile = await handle.getFileHandle(snapshotName, { create: true });
    const snapWritable = await snapFile.createWritable();
    await snapWritable.write(JSON.stringify(envelope, null, 2));
    await snapWritable.close();
    writtenFiles.push(snapshotName);

    // 2. Append-only daily JSONL order audit file
    if (latestOrderEvent) {
      const dateStr = new Date().toISOString().slice(0, 10);
      const jsonlName = `Orders_${shopId}_${dateStr}.jsonl`;
      const jsonlHandle = await handle.getFileHandle(jsonlName, { create: true });
      const existingFile = await jsonlHandle.getFile();
      const existingText = await existingFile.text();
      const line = JSON.stringify({
        recorded_at: new Date().toISOString(),
        shop_id: shopId,
        event: latestOrderEvent.event,
        order_number: latestOrderEvent.order.orderNumber,
        grand_total: latestOrderEvent.order.grandTotal,
        order: latestOrderEvent.order,
      });
      const writable = await jsonlHandle.createWritable();
      await writable.write(existingText ? `${existingText.trimEnd()}\n${line}\n` : `${line}\n`);
      await writable.close();
      writtenFiles.push(jsonlName);
    }

    return { written: true, files: writtenFiles };
  } catch (err) {
    return {
      written: false,
      files: [],
      error: err instanceof Error ? err.message : 'Failed writing local disk backup',
    };
  }
}

export function downloadBackupEnvelope(envelope: BackupEnvelope): void {
  const json = JSON.stringify(envelope, null, 2);
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const datePart = (envelope.exported_at || new Date().toISOString()).slice(0, 10);
  a.href = url;
  a.download = `TrivoxPOS_${envelope.shop_id}_${datePart}_${envelope.checksum}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function shareBackupEnvelope(envelope: BackupEnvelope): { ok: boolean; sharedNatively: boolean; error?: string } {
  const androidBridge = typeof window !== 'undefined' ? window.TrivoxAndroidBackup : undefined;
  const datePart = (envelope.exported_at || new Date().toISOString()).slice(0, 10);
  const filename = `TrivoxPOS_${envelope.shop_id}_${datePart}_${envelope.checksum}.json`;
  const json = JSON.stringify(envelope, null, 2);

  if (androidBridge?.shareBackupFile) {
    try {
      const parsed = JSON.parse(androidBridge.shareBackupFile(filename, json)) as {
        ok?: boolean;
        error?: string;
      };
      if (!parsed.ok) {
        return { ok: false, sharedNatively: true, error: parsed.error || 'Failed sharing backup.' };
      }
      return { ok: true, sharedNatively: true };
    } catch (err) {
      return {
        ok: false,
        sharedNatively: true,
        error: err instanceof Error ? err.message : 'Failed opening Google Drive / Share sheet.',
      };
    }
  }

  downloadBackupEnvelope(envelope);
  return { ok: true, sharedNatively: false };
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function exportBinaryFileWithAndroidSupport(
  bytes: Uint8Array,
  filename: string,
  mimeType: string,
  openViewer = true
): { ok: boolean; savedNatively: boolean; path?: string; error?: string } {
  const androidBridge = typeof window !== 'undefined' ? window.TrivoxAndroidBackup : undefined;
  if (androidBridge?.exportBinaryFile) {
    try {
      const parsed = JSON.parse(
        androidBridge.exportBinaryFile(filename, mimeType, uint8ToBase64(bytes), openViewer)
      ) as { ok?: boolean; path?: string; error?: string };
      if (!parsed.ok) {
        return {
          ok: false,
          savedNatively: true,
          error: parsed.error || 'Android file export failed.',
        };
      }
      return { ok: true, savedNatively: true, path: parsed.path };
    } catch (err) {
      return {
        ok: false,
        savedNatively: true,
        error: err instanceof Error ? err.message : 'Android file export failed.',
      };
    }
  }

  const normalizedBytes = new Uint8Array(bytes.byteLength);
  normalizedBytes.set(bytes);
  const blob = new Blob([normalizedBytes.buffer], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  return { ok: true, savedNatively: false };
}

export function exportTextFileWithAndroidSupport(
  content: string,
  filename: string,
  mimeType = 'text/csv;charset=utf-8;'
): { ok: boolean; savedNatively: boolean; path?: string; error?: string } {
  const androidBridge = typeof window !== 'undefined' ? window.TrivoxAndroidBackup : undefined;
  if (androidBridge?.exportBinaryFile) {
    const bytes = new TextEncoder().encode(content);
    return exportBinaryFileWithAndroidSupport(bytes, filename, mimeType, true);
  }
  if (androidBridge?.shareBackupFile) {
    try {
      const parsed = JSON.parse(androidBridge.shareBackupFile(filename, content)) as {
        ok?: boolean;
        error?: string;
      };
      if (parsed.ok) return { ok: true, savedNatively: true };
    } catch {
      // Fallback to browser download below
    }
  }
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  return { ok: true, savedNatively: false };
}

export function downloadBackupFile(db: ShopDatabase): BackupEnvelope {
  const envelope = createBackupEnvelope(db);
  const json = JSON.stringify(envelope, null, 2);
  const datePart = new Date().toISOString().slice(0, 10);
  const filename = `TrivoxPOS_${db.shop.shop_id}_${datePart}.json`;
  exportTextFileWithAndroidSupport(json, filename, 'application/json');
  return envelope;
}

export interface AutoBackupCycleResult {
  at: string;
  checksum: string;
  idbSaved: boolean;
  snapshotsCount: number;
  diskWritten: boolean;
  diskFiles: string[];
  cloudSynced: boolean;
  firebaseSynced: boolean;
  emailSent?: boolean;
  emailAt?: string;
  emailChecksum?: string;
  emailError?: string;
  skippedUnchanged?: boolean;
  cloudAttempted?: boolean;
  firebaseAttempted?: boolean;
  emailAttempted?: boolean;
}

const shopBackupQueues = new Map<string, Promise<unknown>>();

export function enqueueShopBackup<T>(shopId: string, task: () => Promise<T>): Promise<T> {
  const prev = shopBackupQueues.get(shopId) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(() => task());
  const tracked = next.finally(() => {
    if (shopBackupQueues.get(shopId) === tracked) {
      shopBackupQueues.delete(shopId);
    }
  });
  shopBackupQueues.set(shopId, tracked);
  return next;
}

function buildTriggerLabel(
  reason: AutoBackupTriggerReason,
  orderEvent?: { event: string; order: Order }
): string {
  if (reason === 'settlement') {
    return orderEvent?.order?.orderNumber
      ? `Auto · Bill ${orderEvent.order.orderNumber}`
      : 'Auto · Order Settlement';
  }
  if (reason === 'shift_open') return 'Auto · Shift Opened';
  if (reason === 'shift_close') return 'Auto · Shift Z-Close';
  if (reason === 'void_refund') {
    return orderEvent?.order?.orderNumber
      ? `Auto · Void/Refund ${orderEvent.order.orderNumber}`
      : 'Auto · Void / Refund';
  }
  if (reason === 'catalog_change') return 'Auto · Catalog / Settings';
  if (reason === 'app_hide') return 'Auto · Background Flush';
  if (reason === 'online_retry') return 'Auto · Online Reconnect Sync';
  if (reason === 'scheduled') return 'Auto · Timed Schedule';
  if (reason === 'pre_restore') return 'Safety · Pre-Restore Point';
  if (reason === 'restore_sync') return 'Restored · Multi-Device Sync';
  return 'Manual · Backup All Layers';
}

export async function runAutomaticBackupCycle(
  db: ShopDatabase,
  options: {
    reason: AutoBackupTriggerReason;
    orderEvent?: { event: string; order: Order };
    cloudUser?: User | null;
    forceSnapshot?: boolean;
    forceCloud?: boolean;
  }
): Promise<AutoBackupCycleResult> {
  return enqueueShopBackup(db.shop.shop_id, async () => {
    const nowIso = new Date().toISOString();
    const envelope = createBackupEnvelope(db);
    const settings = db.autoBackup ?? DEFAULT_AUTO_BACKUP_SETTINGS;
    const maxKeep = settings.maxLocalSnapshots || 12;

    let idbSaved = false;
    let snapshotsCount = 0;
    let latestSnapshotChecksum: string | undefined;

    try {
      const existing = await listAutoBackupSnapshots(db.shop.shop_id);
      snapshotsCount = existing.length;
      const latest = existing[0];
      latestSnapshotChecksum = latest?.checksum;

      const isSilentDuplicateSweep =
        (options.reason === 'scheduled' ||
          options.reason === 'catalog_change' ||
          options.reason === 'app_hide') &&
        !options.forceSnapshot &&
        !options.forceCloud &&
        !settings.pendingCloudRetry &&
        !settings.pendingEmailRetry &&
        latest?.checksum === envelope.checksum &&
        settings.lastAutoBackupChecksum === envelope.checksum;

      if (isSilentDuplicateSweep) {
        return {
          at: nowIso,
          checksum: envelope.checksum,
          idbSaved: false,
          snapshotsCount,
          diskWritten: false,
          diskFiles: [],
          cloudSynced: false,
          firebaseSynced: false,
          skippedUnchanged: true,
          cloudAttempted: false,
          firebaseAttempted: false,
          emailAttempted: false,
        };
      }

      const shouldWriteIdb =
        Boolean(options.forceSnapshot) ||
        options.reason === 'manual' ||
        options.reason === 'pre_restore' ||
        !latest ||
        latest.checksum !== envelope.checksum;

      if (shouldWriteIdb) {
        const jsonStr = JSON.stringify(envelope);
        const settledRevenue = roundMoney(
          db.orders.filter((o) => o.status === 'settled').reduce((s, o) => s + o.grandTotal, 0)
        );
        const record: AutoBackupSnapshotRecord = {
          id: `${db.shop.shop_id}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          shopId: db.shop.shop_id,
          createdAt: nowIso,
          reason: options.reason,
          label: buildTriggerLabel(options.reason, options.orderEvent),
          ordersCount: db.orders.length,
          settledRevenue,
          checksum: envelope.checksum,
          sizeBytes: jsonStr.length,
          envelope,
        };
        const updated = await saveAutoBackupSnapshot(record, maxKeep);
        snapshotsCount = updated.length;
        idbSaved = true;
      }
    } catch {
      // Do not block POS flow if IndexedDB fails in strict private mode
    }

    const diskRes = await writeSilentDiskBackup(db, options.orderEvent);

    let cloudSynced = false;
    const hasCustomServer =
      db.cloudSync.provider !== 'builtin_server'
        ? Boolean(db.cloudSync.endpointUrl)
        : Boolean((db.cloudSync.endpointUrl || '').trim());
    const cloudAttempted = Boolean(
      options.forceCloud || (db.cloudSync.autoSyncOnSettlement && hasCustomServer)
    );
    if (cloudAttempted) {
      const pushRes = await pushSnapshotToCloud(db, db.cloudSync);
      cloudSynced = pushRes.ok;
    }

    let firebaseSynced = false;
    const firebaseEligible = Boolean(options.cloudUser && options.cloudUser.emailVerified);
    const unchangedScheduled =
      options.reason === 'scheduled' &&
      !options.forceCloud &&
      !settings.pendingCloudRetry &&
      latestSnapshotChecksum === envelope.checksum &&
      settings.lastAutoBackupChecksum === envelope.checksum;
    const firebaseAttempted = firebaseEligible && !unchangedScheduled;

    if (firebaseAttempted && options.cloudUser) {
      try {
        await syncShopToFirestore(db, options.cloudUser);
        await pushCloudBackupSnapshotToFirestore(db, options.cloudUser, {
          reason: options.reason,
          checksum: envelope.checksum,
          ensureShopSummary: false,
        });
        firebaseSynced = true;
      } catch {
        firebaseSynced = false;
      }
    }

    let emailSent = false;
    let emailAt: string | undefined;
    let emailChecksum: string | undefined;
    let emailError: string | undefined;
    let emailAttempted = false;

    const emailCfg = db.shop.emailBackup;
    const gmailToken = getInMemoryGmailToken();
    const gmailTokenEmail = (
      getInMemoryGmailTokenEmail() ||
      options.cloudUser?.email ||
      ''
    )
      .trim()
      .toLowerCase();
    const boundShopEmail = (emailCfg?.connectedEmail || '').trim().toLowerCase();

    if (emailCfg?.enabled && gmailToken) {
      if (boundShopEmail && gmailTokenEmail && boundShopEmail !== gmailTokenEmail) {
        emailError = `Active Google session (${gmailTokenEmail}) does not match "${db.shop.name}" backup email (${boundShopEmail}). Tap Connect Shop Gmail for this shop.`;
      } else {
        const isTriggerMatch =
          options.reason === 'manual' ||
          (options.reason === 'online_retry' && Boolean(settings.pendingEmailRetry)) ||
          (options.reason === 'settlement' && emailCfg.backupOnSettlement) ||
          (options.reason === 'shift_close' && emailCfg.backupOnShiftClose) ||
          (options.reason === 'scheduled' &&
            emailCfg.intervalMinutes > 0 &&
            emailCfg.lastEmailChecksum !== envelope.checksum &&
            (!emailCfg.lastEmailBackupAt ||
              Date.now() - new Date(emailCfg.lastEmailBackupAt).getTime() >=
                emailCfg.intervalMinutes * 60000));

        if (isTriggerMatch) {
          emailAttempted = true;
          try {
            const mailRes = await sendBackupToConnectedEmail(
              db,
              gmailToken,
              emailCfg.connectedEmail || options.cloudUser?.email || undefined
            );
            emailSent = true;
            emailAt = mailRes.sentAt;
            emailChecksum = mailRes.checksum;
          } catch (err) {
            emailError = err instanceof Error ? err.message : 'Email auto-backup failed.';
          }
        }
      }
    }

    return {
      at: nowIso,
      checksum: envelope.checksum,
      idbSaved,
      snapshotsCount,
      diskWritten: diskRes.written,
      diskFiles: diskRes.files,
      cloudSynced,
      firebaseSynced,
      emailSent,
      emailAt,
      emailChecksum,
      emailError,
      cloudAttempted,
      firebaseAttempted,
      emailAttempted,
    };
  });
}

async function parseSyncJsonResponse(
  resp: Response,
  provider: CloudSyncConfig['provider']
): Promise<{
  ok?: boolean;
  error?: string;
  synced_at?: string;
  snapshot?: BackupEnvelope;
}> {
  const rawText = await resp.text();
  const trimmed = rawText.trim();
  const contentType = (resp.headers.get('content-type') || '').toLowerCase();
  const looksHtml =
    contentType.includes('text/html') ||
    trimmed.startsWith('<!doctype') ||
    trimmed.startsWith('<html') ||
    trimmed.startsWith('<');

  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as {
        ok?: boolean;
        error?: string;
        synced_at?: string;
        snapshot?: BackupEnvelope;
      };
      return parsed;
    } catch {
      // Fall through to invalid response handler below
    }
  }

  if (looksHtml || resp.status === 404) {
    if (provider === 'builtin_server') {
      return {
        ok: false,
        error:
          'Express /api/sync endpoint not found (404) on this host. Enter your running LAN/Cloud Express Server URL (e.g. http://192.168.1.50:3000) or use "Live Multi-Device Cloud Analytics & Google Backups" above.',
      };
    }
    return {
      ok: false,
      error: `Cloud sync endpoint returned HTTP ${resp.status} (Page Not Found). Check your Endpoint URL.`,
    };
  }

  if (!trimmed) {
    return { ok: resp.ok, error: resp.ok ? undefined : `Empty server response (${resp.status})` };
  }

  return {
    ok: false,
    error: `Unexpected non-JSON response (${resp.status}) from cloud sync endpoint.`,
  };
}

export async function pushSnapshotToCloud(
  db: ShopDatabase,
  config: CloudSyncConfig
): Promise<{ ok: boolean; syncedAt?: string; error?: string }> {
  const envelope = createBackupEnvelope(db);
  const shopId = db.shop.shop_id;

  try {
    if (config.provider === 'supabase') {
      if (!config.endpointUrl || !config.apiKey) {
        return { ok: false, error: 'Supabase Project URL and Anon/Service Key are required.' };
      }
      const base = config.endpointUrl.replace(/\/+$/, '');
      const resp = await fetch(`${base}/rest/v1/shop_snapshots`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: config.apiKey,
          Authorization: `Bearer ${config.apiKey}`,
          Prefer: 'resolution=merge-duplicates',
        },
        body: JSON.stringify({
          shop_id: shopId,
          schema_version: envelope.schema_version,
          checksum: envelope.checksum,
          payload: envelope,
          updated_at: new Date().toISOString(),
        }),
      });
      if (!resp.ok) {
        const msg = await resp.text();
        return { ok: false, error: `Supabase error (${resp.status}): ${msg}` };
      }
      return { ok: true, syncedAt: new Date().toISOString() };
    }

    const cleanBuiltinBase = (config.endpointUrl || '')
      .trim()
      .replace(/\/api\/sync\/?$/i, '')
      .replace(/\/+$/, '');
    if (config.provider === 'builtin_server' && !cleanBuiltinBase && isNativeMobileShell()) {
      return { ok: false, error: 'Built-in Express /api/sync requires a LAN or HTTPS server URL in Android APK.' };
    }
    const endpoint =
      config.provider === 'builtin_server'
        ? `${cleanBuiltinBase}/api/sync/${encodeURIComponent(shopId)}/push`
        : `${config.endpointUrl.replace(/\/+$/, '')}/${encodeURIComponent(shopId)}/push`;

    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (config.apiKey) headers.Authorization = `Bearer ${config.apiKey}`;

    const resp = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(envelope),
    });
    const json = await parseSyncJsonResponse(resp, config.provider);
    if (!resp.ok || !json.ok) {
      return { ok: false, error: json.error || `Sync failed (${resp.status})` };
    }
    return { ok: true, syncedAt: json.synced_at || new Date().toISOString() };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Network error during cloud push' };
  }
}

export async function pullSnapshotFromCloud(
  shopId: string,
  config: CloudSyncConfig
): Promise<{ ok: boolean; envelope?: BackupEnvelope; error?: string }> {
  try {
    if (config.provider === 'supabase') {
      if (!config.endpointUrl || !config.apiKey) {
        return { ok: false, error: 'Supabase Project URL and Key are required.' };
      }
      const base = config.endpointUrl.replace(/\/+$/, '');
      const resp = await fetch(
        `${base}/rest/v1/shop_snapshots?shop_id=eq.${encodeURIComponent(shopId)}&select=payload`,
        {
          headers: {
            apikey: config.apiKey,
            Authorization: `Bearer ${config.apiKey}`,
          },
        }
      );
      if (!resp.ok) {
        return { ok: false, error: `Supabase pull failed (${resp.status})` };
      }
      const rows = await resp.json();
      if (!Array.isArray(rows) || rows.length === 0 || !rows[0].payload) {
        return { ok: false, error: `No snapshot found in Supabase for ${shopId}` };
      }
      return { ok: true, envelope: rows[0].payload as BackupEnvelope };
    }

    const cleanBuiltinBase = (config.endpointUrl || '')
      .trim()
      .replace(/\/api\/sync\/?$/i, '')
      .replace(/\/+$/, '');
    if (config.provider === 'builtin_server' && !cleanBuiltinBase && isNativeMobileShell()) {
      return { ok: false, error: 'Built-in Express /api/sync requires a LAN or HTTPS server URL in Android APK.' };
    }
    const endpoint =
      config.provider === 'builtin_server'
        ? `${cleanBuiltinBase}/api/sync/${encodeURIComponent(shopId)}/pull`
        : `${config.endpointUrl.replace(/\/+$/, '')}/${encodeURIComponent(shopId)}/pull`;

    const headers: Record<string, string> = {};
    if (config.apiKey) headers.Authorization = `Bearer ${config.apiKey}`;

    const resp = await fetch(endpoint, { headers });
    const json = await parseSyncJsonResponse(resp, config.provider);
    if (!resp.ok || !json.ok || !json.snapshot) {
      return { ok: false, error: json.error || `No snapshot found (${resp.status})` };
    }
    return { ok: true, envelope: json.snapshot as BackupEnvelope };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Network error during cloud pull' };
  }
}
