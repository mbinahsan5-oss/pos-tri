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

declare global {
  interface Window {
    showDirectoryPicker?: (options?: { mode?: 'read' | 'readwrite' }) => Promise<FileSystemDirectoryHandle>;
  }
  interface FileSystemDirectoryHandle {
    queryPermission?: (desc?: { mode?: 'read' | 'readwrite' }) => Promise<'granted' | 'denied' | 'prompt'>;
    requestPermission?: (desc?: { mode?: 'read' | 'readwrite' }) => Promise<'granted' | 'denied' | 'prompt'>;
  }
}

export function isFileSystemBackupSupported(): boolean {
  return typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function';
}

export async function linkBackupDirectory(shopId: string): Promise<DiskAutoBackupStatus> {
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

export function downloadBackupFile(db: ShopDatabase): BackupEnvelope {
  const envelope = createBackupEnvelope(db);
  const blob = new Blob([JSON.stringify(envelope, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const datePart = new Date().toISOString().slice(0, 10);
  a.href = url;
  a.download = `TrivoxPOS_${db.shop.shop_id}_${datePart}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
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
  if (reason === 'shift_close') return 'Auto · Shift Z-Close';
  if (reason === 'scheduled') return 'Auto · Timed Schedule';
  if (reason === 'pre_restore') return 'Safety · Pre-Restore Point';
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
  const nowIso = new Date().toISOString();
  const envelope = createBackupEnvelope(db);
  const settings = db.autoBackup ?? DEFAULT_AUTO_BACKUP_SETTINGS;
  const maxKeep = settings.maxLocalSnapshots || 12;

  let idbSaved = false;
  let snapshotsCount = 0;

  try {
    const existing = await listAutoBackupSnapshots(db.shop.shop_id);
    snapshotsCount = existing.length;
    const latest = existing[0];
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
  if (options.forceCloud || db.cloudSync.autoSyncOnSettlement) {
    const pushRes = await pushSnapshotToCloud(db, db.cloudSync);
    cloudSynced = pushRes.ok;
  }

  let firebaseSynced = false;
  if (options.cloudUser && options.cloudUser.emailVerified) {
    const unchangedScheduled =
      options.reason === 'scheduled' &&
      !options.forceCloud &&
      settings.lastAutoBackupChecksum === envelope.checksum;

    if (!unchangedScheduled) {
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

    const endpoint =
      config.provider === 'builtin_server'
        ? `/api/sync/${encodeURIComponent(shopId)}/push`
        : `${config.endpointUrl.replace(/\/+$/, '')}/${encodeURIComponent(shopId)}/push`;

    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (config.apiKey) headers.Authorization = `Bearer ${config.apiKey}`;

    const resp = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(envelope),
    });
    const json = await resp.json();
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

    const endpoint =
      config.provider === 'builtin_server'
        ? `/api/sync/${encodeURIComponent(shopId)}/pull`
        : `${config.endpointUrl.replace(/\/+$/, '')}/${encodeURIComponent(shopId)}/pull`;

    const headers: Record<string, string> = {};
    if (config.apiKey) headers.Authorization = `Bearer ${config.apiKey}`;

    const resp = await fetch(endpoint, { headers });
    const json = await resp.json();
    if (!resp.ok || !json.ok || !json.snapshot) {
      return { ok: false, error: json.error || `No snapshot found (${resp.status})` };
    }
    return { ok: true, envelope: json.snapshot as BackupEnvelope };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Network error during cloud pull' };
  }
}
