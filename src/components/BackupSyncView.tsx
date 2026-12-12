import type { User } from 'firebase/auth';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertOctagon,
  BarChart3,
  Check,
  Clock,
  Cloud,
  Copy,
  Database,
  Download,
  FolderSync,
  Globe,
  HardDrive,
  History,
  LogIn,
  LogOut,
  RefreshCw,
  RotateCcw,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Trash2,
  Upload,
  UploadCloud,
} from 'lucide-react';
import type {
  AutoBackupSettings,
  AutoBackupSnapshotRecord,
  BackupEnvelope,
  CloudSyncConfig,
  DiskAutoBackupStatus,
  ShopDatabase,
  StaffUser,
} from '../types/pos';
import { formatMoney, hasPermission, validateRestoreEnvelope } from '../core/posEngine';
import {
  downloadBackupEnvelope,
  downloadBackupFile,
  pullSnapshotFromCloud,
  pushSnapshotToCloud,
  type AutoBackupCycleResult,
} from '../services/backupService';
import {
  DEFAULT_AUTO_BACKUP_SETTINGS,
  deleteAutoBackupSnapshot,
  listAutoBackupSnapshots,
} from '../services/storageService';
import { signInWithGooglePopup, signOutCloud } from '../firebase';
import {
  buildRestorableEnvelopeFromCloudBackup,
  downloadCloudBackupJson,
  fetchCloudBackupSnapshots,
  pushCloudBackupSnapshotToFirestore,
  syncShopToFirestore,
  type CloudBackupRecord,
} from '../services/firebaseSyncService';
import { playPosBeep } from '../services/soundService';

interface BackupSyncViewProps {
  db: ShopDatabase;
  currentUser: StaffUser;
  cloudUser: User | null;
  diskStatus: DiskAutoBackupStatus;
  onLinkDiskFolder: () => void;
  onExportLogged: (envelope: BackupEnvelope) => void;
  onApplyRestore: (envelope: BackupEnvelope, crossShopMigration: boolean) => void;
  onSaveCloudConfig: (next: CloudSyncConfig) => void;
  onSaveAutoBackupSettings: (next: AutoBackupSettings) => void;
  onRunBackupAllLayers: () => Promise<AutoBackupCycleResult>;
  onRecordCloudSync: (direction: 'push' | 'pull', syncedAt: string) => void;
  onToggleWebsitePublished: (published: boolean, ownerEmail?: string) => void;
  onOpenRemoteAnalytics: () => void;
  onOpenWebsite: () => void;
  onOpenWebsiteSetup: () => void;
}

const SQL_SCHEMA_SNIPPET = `-- Trivox POS Multi-Tenant PostgreSQL / Supabase Schema
create table if not exists public.shops (
  shop_id text primary key,
  name text not null,
  branch text not null,
  city text not null,
  currency text not null default 'PKR',
  tax_rate numeric(5,2) not null default 16.00,
  tax_mode text not null default 'exclusive',
  created_at timestamptz not null default now()
);

create table if not exists public.shop_snapshots (
  shop_id text primary key references public.shops(shop_id) on delete cascade,
  schema_version text not null,
  checksum text not null,
  payload jsonb not null,
  updated_at timestamptz not null default now()
);

create table if not exists public.orders (
  id text not null,
  shop_id text not null references public.shops(shop_id) on delete cascade,
  order_number text not null,
  order_type text not null,
  status text not null,
  grand_total numeric(12,2) not null,
  payload jsonb not null,
  created_at timestamptz not null default now(),
  primary key (shop_id, id)
);

alter table public.shops enable row level security;
alter table public.shop_snapshots enable row level security;
alter table public.orders enable row level security;`;

export const BackupSyncView: React.FC<BackupSyncViewProps> = ({
  db,
  currentUser,
  cloudUser,
  diskStatus,
  onLinkDiskFolder,
  onExportLogged,
  onApplyRestore,
  onSaveCloudConfig,
  onSaveAutoBackupSettings,
  onRunBackupAllLayers,
  onRecordCloudSync,
  onToggleWebsitePublished,
  onOpenRemoteAnalytics,
  onOpenWebsite,
  onOpenWebsiteSetup,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [cloudDraft, setCloudDraft] = useState<CloudSyncConfig>(db.cloudSync);
  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [busySync, setBusySync] = useState(false);
  const [busyFirebaseSync, setBusyFirebaseSync] = useState(false);
  const [busyAllLayers, setBusyAllLayers] = useState(false);
  const [copiedSql, setCopiedSql] = useState(false);
  const [autoSnapshots, setAutoSnapshots] = useState<AutoBackupSnapshotRecord[]>([]);
  const [cloudBackups, setCloudBackups] = useState<CloudBackupRecord[]>([]);
  const [loadingCloudBackups, setLoadingCloudBackups] = useState(false);

  const autoCfg: AutoBackupSettings = db.autoBackup ?? DEFAULT_AUTO_BACKUP_SETTINGS;

  const refreshAutoSnapshots = useCallback(async () => {
    const list = await listAutoBackupSnapshots(db.shop.shop_id);
    setAutoSnapshots(list);
  }, [db.shop.shop_id]);

  const refreshCloudBackups = useCallback(async () => {
    if (!cloudUser || !cloudUser.emailVerified) {
      setCloudBackups([]);
      return;
    }
    setLoadingCloudBackups(true);
    try {
      const list = await fetchCloudBackupSnapshots(db.shop.shop_id);
      setCloudBackups(list);
    } catch {
      // Ignore transient network errors when offline
    } finally {
      setLoadingCloudBackups(false);
    }
  }, [cloudUser, db.shop.shop_id]);

  useEffect(() => {
    void refreshAutoSnapshots();
    void refreshCloudBackups();
  }, [refreshAutoSnapshots, refreshCloudBackups, autoCfg.lastAutoBackupAt]);

  // Cross-shop restore guard state
  const [pendingRestore, setPendingRestore] = useState<{
    envelope: BackupEnvelope;
    checksumMatch: boolean;
  } | null>(null);

  const canRestore = hasPermission(currentUser.role, 'backup_restore');

  const handleBackupAllNow = async () => {
    playPosBeep('tap');
    setBusyAllLayers(true);
    setErrorMsg('');
    setStatusMsg('');
    try {
      const res = await onRunBackupAllLayers();
      await refreshAutoSnapshots();
      playPosBeep('settle');
      const parts = [
        `Vault (${res.snapshotsCount} snapshots)`,
        res.diskWritten ? `Disk (${res.diskFiles.join(', ')})` : null,
        res.cloudSynced ? 'Server Sync' : null,
        res.firebaseSynced ? 'Firebase Cloud' : null,
      ].filter(Boolean);
      setStatusMsg(`Auto-Backup complete (${res.checksum}): ${parts.join(' · ')}`);
    } catch (err) {
      playPosBeep('error');
      setErrorMsg(err instanceof Error ? err.message : 'Auto-backup cycle failed.');
    } finally {
      setBusyAllLayers(false);
    }
  };

  const handleRestoreSnapshotRecord = (snap: AutoBackupSnapshotRecord) => {
    if (!canRestore) return;
    playPosBeep('tap');
    const check = validateRestoreEnvelope(snap.envelope, db.shop.shop_id);
    if (!check.validFormat || !check.checksumMatch) {
      setErrorMsg(check.error || 'Snapshot checksum mismatch.');
      return;
    }
    if (check.requiresCrossShopConfirm) {
      setPendingRestore({ envelope: snap.envelope, checksumMatch: check.checksumMatch });
      return;
    }
    onApplyRestore(snap.envelope, false);
    playPosBeep('settle');
    setStatusMsg(`Restored recovery point from ${new Date(snap.createdAt).toLocaleString()} (${snap.checksum}).`);
  };

  const handleDeleteSnapshotRecord = async (snapshotId: string) => {
    playPosBeep('tap');
    await deleteAutoBackupSnapshot(snapshotId);
    await refreshAutoSnapshots();
  };

  const handleExport = () => {
    playPosBeep('add');
    const env = downloadBackupFile(db);
    onExportLogged(env);
    setErrorMsg('');
    setStatusMsg(`Exported signed snapshot ${env.checksum} for ${db.shop.shop_id}.`);
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setErrorMsg('');
    setStatusMsg('');
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as BackupEnvelope;
      const check = validateRestoreEnvelope(parsed, db.shop.shop_id);
      if (!check.validFormat) {
        setErrorMsg(check.error || 'Invalid backup file.');
        return;
      }
      if (!check.checksumMatch) {
        setErrorMsg(check.error || 'Backup checksum verification failed.');
        return;
      }
      if (check.requiresCrossShopConfirm) {
        setPendingRestore({ envelope: parsed, checksumMatch: check.checksumMatch });
        return;
      }
      onApplyRestore(parsed, false);
      setStatusMsg(`Restored ${parsed.shop_id} snapshot (${parsed.exported_at}).`);
    } catch {
      setErrorMsg('Unable to parse JSON backup file.');
    } finally {
      e.target.value = '';
    }
  };

  const handleCloudPush = async () => {
    playPosBeep('tap');
    setBusySync(true);
    setErrorMsg('');
    setStatusMsg('');
    onSaveCloudConfig(cloudDraft);
    const res = await pushSnapshotToCloud(db, cloudDraft);
    setBusySync(false);
    if (!res.ok) {
      setErrorMsg(res.error || 'Cloud push failed.');
      return;
    }
    const ts = res.syncedAt || new Date().toISOString();
    onRecordCloudSync('push', ts);
    setCloudDraft((c) => ({ ...c, lastSyncedAt: ts }));
    setStatusMsg(`Pushed ${db.shop.shop_id} snapshot to cloud successfully.`);
  };

  const handleCloudPull = async () => {
    playPosBeep('tap');
    setBusySync(true);
    setErrorMsg('');
    setStatusMsg('');
    onSaveCloudConfig(cloudDraft);
    const res = await pullSnapshotFromCloud(db.shop.shop_id, cloudDraft);
    setBusySync(false);
    if (!res.ok || !res.envelope) {
      setErrorMsg(res.error || 'Cloud pull failed.');
      return;
    }
    const check = validateRestoreEnvelope(res.envelope, db.shop.shop_id);
    if (!check.validFormat) {
      setErrorMsg(check.error || 'Invalid cloud snapshot.');
      return;
    }
    if (check.requiresCrossShopConfirm) {
      setPendingRestore({ envelope: res.envelope, checksumMatch: check.checksumMatch });
      return;
    }
    onApplyRestore(res.envelope, false);
    onRecordCloudSync('pull', new Date().toISOString());
    setStatusMsg(`Pulled and restored cloud snapshot for ${db.shop.shop_id}.`);
  };

  const handleCopySchema = async () => {
    playPosBeep('add');
    await navigator.clipboard.writeText(SQL_SCHEMA_SNIPPET);
    setCopiedSql(true);
    setTimeout(() => setCopiedSql(false), 2000);
  };

  const handleFirebaseSyncNow = async (publishSite?: boolean) => {
    playPosBeep('tap');
    setErrorMsg('');
    setStatusMsg('');
    setBusyFirebaseSync(true);
    try {
      let activeUser = cloudUser;
      if (!activeUser) {
        activeUser = await signInWithGooglePopup();
      }
      const nextPublish =
        publishSite !== undefined ? publishSite : Boolean(db.shop.websitePublished);
      const res = await syncShopToFirestore(db, activeUser, {
        websitePublished: nextPublish,
      });
      await pushCloudBackupSnapshotToFirestore(db, activeUser, {
        reason: 'manual_cloud',
        checksum: autoCfg.lastAutoBackupChecksum || `sync_${Date.now().toString(16)}`,
        ensureShopSummary: false,
      });
      await refreshCloudBackups();
      if (publishSite !== undefined) {
        onToggleWebsitePublished(publishSite, activeUser.email || undefined);
      }
      onRecordCloudSync('push', res.syncedAt);
      playPosBeep('settle');
      setStatusMsg(
        `Google Cloud Sync & Backup complete (${res.ordersSynced} orders${
          nextPublish ? `, ${res.catalogSynced} website products published` : ''
        }). Log in from mobile anytime to view analytics & backups!`
      );
    } catch (err) {
      playPosBeep('error');
      setErrorMsg(
        err instanceof Error ? err.message : 'Firebase sync failed. Check popup permissions.'
      );
    } finally {
      setBusyFirebaseSync(false);
    }
  };

  return (
    <div className="flex-1 min-h-0 overflow-y-auto pos-scroll p-5 space-y-5">
      <div className="glass-bubble-panel rounded-[22px] p-4 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-lg font-extrabold text-slate-900 dark:text-white">
            Three-Layer Instant Backup &amp; Cloud Sync
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Tenant Namespace: <span className="font-mono font-semibold">{db.shop.shop_id}</span> · Cross-Shop Restore Guard Active
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busyAllLayers}
            onClick={() => void handleBackupAllNow()}
            className="h-11 px-4 rounded-full btn-3d-emerald text-xs font-bold flex items-center gap-1.5"
          >
            <RefreshCw className={`h-4 w-4 ${busyAllLayers ? 'animate-spin' : ''}`} />
            <span>{busyAllLayers ? 'Backing Up...' : 'Backup All Layers Now'}</span>
          </button>

          <button
            type="button"
            onClick={handleExport}
            className="h-11 px-4 rounded-full btn-3d-surface text-xs font-bold flex items-center gap-1.5"
          >
            <Download className="h-4 w-4 text-blue-600 dark:text-blue-400" />
            Export JSON Snapshot
          </button>

          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            onChange={handleFileChange}
            className="hidden"
          />
          <button
            type="button"
            disabled={!canRestore}
            onClick={() => fileInputRef.current?.click()}
            className="h-11 px-4 rounded-full btn-3d-dark text-xs font-bold flex items-center gap-1.5"
          >
            <Upload className="h-4 w-4" />
            Restore Backup File
          </button>
        </div>
      </div>

      {statusMsg && (
        <div className="rounded-2xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50/90 dark:bg-emerald-950/50 px-4 py-3 text-xs font-semibold text-emerald-800 dark:text-emerald-300">
          {statusMsg}
        </div>
      )}
      {errorMsg && (
        <div className="rounded-2xl border border-rose-200 dark:border-rose-800 bg-rose-50/90 dark:bg-rose-950/50 px-4 py-3 text-xs font-semibold text-rose-800 dark:text-rose-300">
          {errorMsg}
        </div>
      )}

      {/* Automatic Rolling Backup Vault & Scheduler */}
      <section className="glass-bubble-panel rounded-[24px] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200/70 dark:border-slate-800 pb-3">
          <div className="flex items-center gap-2.5">
            <div className="h-9 w-9 rounded-xl btn-3d-emerald flex items-center justify-center shrink-0">
              <ShieldCheck className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-extrabold text-slate-900 dark:text-white">
                Automatic Backup Vault &amp; Point-in-Time Recovery
              </h2>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                {autoCfg.lastAutoBackupAt
                  ? `Last auto-backup: ${new Date(autoCfg.lastAutoBackupAt).toLocaleString()} (${autoCfg.lastAutoBackupReason || 'auto'}) · Checksum ${autoCfg.lastAutoBackupChecksum || '—'}`
                  : 'Automatically saves checksum-verified recovery points on every sale, shift close, and timed interval'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <span className="font-mono text-xs font-bold text-slate-700 dark:text-slate-200">
              {autoSnapshots.length} / {autoCfg.maxLocalSnapshots} Recovery Points
            </span>
            <label className="inline-flex items-center gap-2 text-xs font-bold text-slate-700 dark:text-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={autoCfg.enabled}
                onChange={(e) => {
                  playPosBeep('tap');
                  onSaveAutoBackupSettings({ ...autoCfg, enabled: e.target.checked });
                }}
                className="h-4 w-4 rounded accent-emerald-600"
              />
              <span>Auto-Backup Active</span>
            </label>
          </div>
        </div>

        {/* Auto-Backup Schedule & Trigger Controls */}
        <div className="grid grid-cols-1 md:grid-cols-4 gap-3 text-xs">
          <div className="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/75 dark:bg-slate-900/60 p-3 space-y-1.5">
            <label
              htmlFor="auto-backup-interval"
              className="flex items-center gap-1.5 font-bold text-slate-700 dark:text-slate-200"
            >
              <Clock className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
              <span>Timed Schedule</span>
            </label>
            <select
              id="auto-backup-interval"
              value={autoCfg.intervalMinutes}
              disabled={!autoCfg.enabled}
              onChange={(e) => {
                playPosBeep('tap');
                onSaveAutoBackupSettings({
                  ...autoCfg,
                  intervalMinutes: Number(e.target.value) as AutoBackupSettings['intervalMinutes'],
                });
              }}
              className="w-full h-9 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 text-xs font-semibold"
            >
              <option value={0}>Events Only (No Timer)</option>
              <option value={1}>Every 1 Minute (Recommended)</option>
              <option value={5}>Every 5 Minutes</option>
              <option value={15}>Every 15 Minutes</option>
              <option value={30}>Every 30 Minutes</option>
              <option value={60}>Every 60 Minutes</option>
            </select>
          </div>

          <div className="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/75 dark:bg-slate-900/60 p-3 flex flex-col justify-between gap-2">
            <span className="font-bold text-slate-700 dark:text-slate-200">On Bill Settlement</span>
            <label className="flex items-center gap-2 text-slate-600 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={autoCfg.backupOnSettlement}
                disabled={!autoCfg.enabled}
                onChange={(e) => {
                  playPosBeep('tap');
                  onSaveAutoBackupSettings({ ...autoCfg, backupOnSettlement: e.target.checked });
                }}
                className="h-4 w-4 rounded accent-blue-600"
              />
              <span>Auto-snapshot after every sale</span>
            </label>
          </div>

          <div className="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/75 dark:bg-slate-900/60 p-3 flex flex-col justify-between gap-2">
            <span className="font-bold text-slate-700 dark:text-slate-200">On Shift Z-Close</span>
            <label className="flex items-center gap-2 text-slate-600 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={autoCfg.backupOnShiftClose}
                disabled={!autoCfg.enabled}
                onChange={(e) => {
                  playPosBeep('tap');
                  onSaveAutoBackupSettings({ ...autoCfg, backupOnShiftClose: e.target.checked });
                }}
                className="h-4 w-4 rounded accent-blue-600"
              />
              <span>Auto-snapshot when closing drawer</span>
            </label>
          </div>

          <div className="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/75 dark:bg-slate-900/60 p-3 space-y-1.5">
            <label
              htmlFor="auto-backup-retention"
              className="flex items-center gap-1.5 font-bold text-slate-700 dark:text-slate-200"
            >
              <History className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
              <span>Retention Vault</span>
            </label>
            <select
              id="auto-backup-retention"
              value={autoCfg.maxLocalSnapshots}
              onChange={(e) => {
                playPosBeep('tap');
                onSaveAutoBackupSettings({
                  ...autoCfg,
                  maxLocalSnapshots: Number(e.target.value),
                });
              }}
              className="w-full h-9 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 text-xs font-semibold"
            >
              <option value={6}>Keep Last 6 Snapshots</option>
              <option value={12}>Keep Last 12 Snapshots</option>
              <option value={24}>Keep Last 24 Snapshots</option>
            </select>
          </div>
        </div>

        {/* Rolling Auto-Backup History Table */}
        <div className="border border-slate-200/80 dark:border-slate-800 rounded-2xl overflow-hidden">
          <div className="px-4 py-2.5 bg-slate-50/90 dark:bg-slate-900/80 border-b border-slate-200/80 dark:border-slate-800 flex items-center justify-between">
            <span className="text-xs font-bold text-slate-800 dark:text-slate-200">
              Saved Auto-Backup Recovery Points (Offline IndexedDB Vault)
            </span>
            <button
              type="button"
              onClick={() => void refreshAutoSnapshots()}
              className="text-[11px] font-bold text-blue-600 dark:text-blue-400 hover:underline"
            >
              Refresh List
            </button>
          </div>
          {autoSnapshots.length === 0 ? (
            <div className="py-6 px-4 text-center text-xs text-slate-500 dark:text-slate-400">
              No recovery snapshots recorded yet. Click <strong>Backup All Layers Now</strong> or settle an order to create your first automatic recovery point.
            </div>
          ) : (
            <div className="max-h-60 overflow-y-auto pos-scroll divide-y divide-slate-100 dark:divide-slate-800">
              {autoSnapshots.map((snap) => (
                <div
                  key={snap.id}
                  className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs hover:bg-slate-50/60 dark:hover:bg-slate-900/40"
                >
                  <div className="min-w-0">
                    <div className="font-bold text-slate-900 dark:text-white flex items-center gap-2">
                      <span>{snap.label}</span>
                      <span className="font-mono text-[10px] text-slate-500 dark:text-slate-400">
                        {snap.checksum}
                      </span>
                    </div>
                    <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                      {new Date(snap.createdAt).toLocaleString()} · {snap.ordersCount} orders ·{' '}
                      {formatMoney(snap.settledRevenue, db.shop.currency)} ·{' '}
                      {(snap.sizeBytes / 1024).toFixed(1)} KB
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        playPosBeep('add');
                        downloadBackupEnvelope(snap.envelope);
                      }}
                      className="h-8 px-3 rounded-full btn-3d-surface text-[11px] font-bold flex items-center gap-1"
                      title="Download this recovery point as JSON"
                    >
                      <Download className="h-3 w-3 text-blue-600 dark:text-blue-400" />
                      <span>Download</span>
                    </button>
                    {canRestore && (
                      <button
                        type="button"
                        onClick={() => handleRestoreSnapshotRecord(snap)}
                        className="h-8 px-3 rounded-full btn-3d-emerald text-[11px] font-bold flex items-center gap-1"
                        title="Restore terminal data to this exact point in time"
                      >
                        <RotateCcw className="h-3 w-3" />
                        <span>Restore</span>
                      </button>
                    )}
                    <button
                      type="button"
                      aria-label={`Delete snapshot ${snap.checksum}`}
                      onClick={() => void handleDeleteSnapshotRecord(snap.id)}
                      className="h-8 w-8 rounded-full btn-3d-surface flex items-center justify-center text-slate-500 hover:text-rose-600"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* Multi-Device Cloud, Website Connection & Android/BlissOS APK Hub */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <section className="lg:col-span-7 glass-bubble-panel rounded-[24px] p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200/70 dark:border-slate-800 pb-3">
            <div className="flex items-center gap-2.5">
              <div className="h-9 w-9 rounded-xl btn-3d-primary flex items-center justify-center shrink-0">
                <Cloud className="h-4 w-4" />
              </div>
              <div>
                <h2 className="text-sm font-extrabold text-slate-900 dark:text-white">
                  Live Multi-Device Cloud Analytics &amp; Website Connection
                </h2>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  {cloudUser
                    ? 'Cloud Sync Active · Syncs orders, profit & website storefront'
                    : 'Connect cloud sync to view live analytics from any device & publish your online storefront'}
                </p>
              </div>
            </div>

            {cloudUser ? (
              <button
                type="button"
                onClick={() => signOutCloud()}
                className="h-9 px-3.5 rounded-full btn-3d-surface text-xs font-bold flex items-center gap-1.5"
              >
                <LogOut className="h-3.5 w-3.5" />
                <span>Disconnect Cloud</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void handleFirebaseSyncNow()}
                className="h-9 px-4 rounded-full btn-3d-primary text-xs font-bold flex items-center gap-1.5"
              >
                <LogIn className="h-3.5 w-3.5" />
                <span>Connect Cloud Sync</span>
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              disabled={busyFirebaseSync}
              onClick={() => void handleFirebaseSyncNow()}
              className="h-10 px-4 rounded-full btn-3d-primary text-xs font-bold flex items-center gap-1.5"
            >
              <UploadCloud className="h-4 w-4" />
              <span>{busyFirebaseSync ? 'Syncing...' : 'Sync POS to Cloud Now'}</span>
            </button>

            <button
              type="button"
              disabled={busyFirebaseSync}
              onClick={() => void handleFirebaseSyncNow(!db.shop.websitePublished)}
              className={`h-10 px-4 rounded-full text-xs font-bold flex items-center gap-1.5 ${
                db.shop.websitePublished ? 'btn-3d-emerald' : 'btn-3d-surface'
              }`}
            >
              <Globe className="h-4 w-4" />
              <span>
                {db.shop.websitePublished ? 'Website Live (Click to Unpublish)' : 'Publish Online Website'}
              </span>
            </button>

            <button
              type="button"
              onClick={onOpenRemoteAnalytics}
              className="h-10 px-4 rounded-full btn-3d-surface text-xs font-bold flex items-center gap-1.5"
            >
              <BarChart3 className="h-4 w-4 text-blue-600 dark:text-blue-400" />
              <span>Open Remote Analytics</span>
            </button>

            <button
              type="button"
              onClick={onOpenWebsiteSetup}
              className="h-10 px-4 rounded-full btn-3d-surface text-xs font-bold flex items-center gap-1.5"
            >
              <Settings2 className="h-4 w-4 text-blue-600 dark:text-blue-400" />
              <span>Website &amp; Domain Setup</span>
            </button>

            <button
              type="button"
              onClick={onOpenWebsite}
              className="h-10 px-4 rounded-full btn-3d-surface text-xs font-bold flex items-center gap-1.5"
            >
              <Globe className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
              <span>Open Storefront Website</span>
            </button>
          </div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            Dedicated Storefront Link for <strong className="text-slate-700 dark:text-slate-200">{db.shop.name}</strong>:{' '}
            <code className="font-mono bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 rounded">
              /?website={db.shop.websiteSlug || db.shop.shop_id}
            </code>
          </p>

          {/* Google Account Cloud Backups History */}
          <div className="pt-3 border-t border-slate-200/70 dark:border-slate-800 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div>
                <div className="text-xs font-extrabold text-slate-800 dark:text-slate-200">
                  Google Account Cloud Backups ({cloudBackups.length})
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  {cloudUser?.email
                    ? `Connected Branch Account: ${cloudUser.email} · Synced every 1 min & on every bill`
                    : 'Connect Google account above to auto-save branch backups & analytics to the cloud'}
                </div>
              </div>
              {cloudUser && (
                <button
                  type="button"
                  onClick={() => void refreshCloudBackups()}
                  className="text-[11px] font-bold text-blue-600 dark:text-blue-400 hover:underline shrink-0"
                >
                  {loadingCloudBackups ? 'Loading...' : 'Refresh Cloud'}
                </button>
              )}
            </div>

            {cloudUser && cloudBackups.length > 0 && (
              <div className="max-h-44 overflow-y-auto pos-scroll rounded-xl border border-slate-200/80 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800 bg-white/70 dark:bg-slate-900/50">
                {cloudBackups.slice(0, 8).map((cb) => (
                  <div
                    key={cb.backupId}
                    className="px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px]"
                  >
                    <div className="min-w-0">
                      <div className="font-bold text-slate-900 dark:text-white truncate">
                        {new Date(cb.createdAtMs || cb.createdAtIso).toLocaleString()} ·{' '}
                        <span className="uppercase text-blue-600 dark:text-blue-400">{cb.reason}</span>
                      </div>
                      <div className="font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                        {cb.summary.ordersCount} orders ·{' '}
                        {formatMoney(cb.summary.totalRevenue, cb.shopProfile.currency)} · #{cb.checksum}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          playPosBeep('add');
                          downloadCloudBackupJson(cb);
                        }}
                        className="h-7 px-2.5 rounded-full btn-3d-surface text-[10px] font-bold"
                      >
                        JSON
                      </button>
                      {canRestore && (
                        <button
                          type="button"
                          onClick={() => {
                            playPosBeep('settle');
                            const env = buildRestorableEnvelopeFromCloudBackup(cb, db);
                            onApplyRestore(env, false);
                            setStatusMsg(
                              `Restored Google Cloud branch setup & catalog from ${new Date(
                                cb.createdAtMs || cb.createdAtIso
                              ).toLocaleString()}.`
                            );
                          }}
                          className="h-7 px-2.5 rounded-full btn-3d-emerald text-[10px] font-bold"
                        >
                          Restore Branch
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>

        <section className="lg:col-span-5 glass-bubble-panel rounded-[24px] p-5 space-y-3">
          <div className="flex items-center gap-2.5 border-b border-slate-200/70 dark:border-slate-800 pb-3">
            <div className="h-9 w-9 rounded-xl btn-3d-dark flex items-center justify-center shrink-0">
              <Smartphone className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-extrabold text-slate-900 dark:text-white">
                Android, BlissOS &amp; PrimeOS APK Ready
              </h2>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Supports x86_64 PCs (BlissOS / PrimeOS) &amp; ARM64 Android tablets
              </p>
            </div>
          </div>
          <div className="text-xs text-slate-600 dark:text-slate-300 space-y-1.5 leading-relaxed">
            <div>
              <strong>Option 1 (Instant Install):</strong> Open this URL in Chrome on BlissOS / PrimeOS / Android and click <em>Install App</em>.
            </div>
            <div>
              <strong>Option 2 (Build Universal .APK):</strong> Run{' '}
              <code className="font-mono text-[11px] bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 rounded">
                npm run android:sync
              </code>{' '}
              or push to GitHub Actions to auto-build signed APK files for both ARM64 and x86_64.
            </div>
          </div>
        </section>
      </div>

      {/* Three Layers Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        {/* Layer 1: Offline-First Local Storage */}
        <section className="glass-bubble-panel rounded-[24px] p-5 flex flex-col justify-between space-y-4">
          <div className="space-y-3">
            <div className="flex items-center gap-2 text-blue-600 dark:text-blue-400">
              <Database className="h-5 w-5" />
              <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                Layer 1 · Offline Local Storage
              </h2>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              Every transaction writes synchronously to isolated{' '}
              <code className="font-mono text-[11px] bg-slate-100 dark:bg-slate-800 px-1 rounded">
                butterpos_{db.shop.shop_id}_*
              </code>{' '}
              keys and mirrors asynchronously to IndexedDB so billing never stalls offline.
            </p>
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-1 text-xs">
              <div className="flex justify-between">
                <span className="text-slate-500 dark:text-slate-400">Orders Stored</span>
                <span className="font-mono font-bold text-slate-900 dark:text-white">
                  {db.orders.length}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500 dark:text-slate-400">Menu SKUs</span>
                <span className="font-mono font-bold text-slate-900 dark:text-white">
                  {db.menuItems.length}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500 dark:text-slate-400">Audit Events</span>
                <span className="font-mono font-bold text-slate-900 dark:text-white">
                  {db.auditLogs.length}
                </span>
              </div>
            </div>
          </div>
          <div className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-400">
            Active · Zero-latency local persistence
          </div>
        </section>

        {/* Layer 2: Instant Hard Drive / Network Server Auto-Backup */}
        <section className="glass-bubble-panel rounded-[24px] p-5 flex flex-col justify-between space-y-4">
          <div className="space-y-3">
            <div className="flex items-center gap-2 text-emerald-600 dark:text-emerald-400">
              <HardDrive className="h-5 w-5" />
              <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                Layer 2 · Disk / Google Drive / MEGA Mirror
              </h2>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              Link a local Windows folder (e.g. synced with Google Drive for Desktop or MEGAsync).
              On every settlement, void, or shift close, two files write silently without popups:
            </p>
            <ul className="text-[11px] font-mono text-slate-700 dark:text-slate-300 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3 space-y-1">
              <li>1. TrivoxPOS_{db.shop.shop_id}_Live_Backup.json</li>
              <li>2. Orders_{db.shop.shop_id}_{new Date().toISOString().slice(0, 10)}.jsonl</li>
            </ul>
            {diskStatus.linked && (
              <div className="p-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-xs text-emerald-800 dark:text-emerald-300">
                Linked Folder: <strong>{diskStatus.folderName}</strong>
                {diskStatus.lastWrittenAt && (
                  <div className="text-[11px] mt-0.5">
                    Last silent write: {new Date(diskStatus.lastWrittenAt).toLocaleTimeString()}
                  </div>
                )}
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={onLinkDiskFolder}
            disabled={!diskStatus.supported}
            className="h-11 w-full rounded-full btn-3d-emerald text-xs font-bold flex items-center justify-center gap-2"
          >
            <FolderSync className="h-4 w-4" />
            <span>
              {!diskStatus.supported
                ? 'Requires Chromium File System API'
                : diskStatus.linked
                ? 'Change Linked Backup Folder'
                : 'Link Local / Drive Folder'}
            </span>
          </button>
        </section>

        {/* Layer 3: Central Cloud Database Connector */}
        <section className="glass-bubble-panel rounded-[24px] p-5 flex flex-col justify-between space-y-4">
          <div className="space-y-3">
            <div className="flex items-center gap-2 text-violet-600 dark:text-violet-400">
              <Cloud className="h-5 w-5" />
              <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                Layer 3 · Cloud Server / Supabase Sync
              </h2>
            </div>

            <div className="space-y-2.5">
              <select
                aria-label="Cloud Provider"
                value={cloudDraft.provider}
                onChange={(e) =>
                  setCloudDraft({
                    ...cloudDraft,
                    provider: e.target.value as CloudSyncConfig['provider'],
                  })
                }
                className="w-full h-10 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs font-semibold text-slate-900 dark:text-white"
              >
                <option value="builtin_server">Built-in Node.js Express Sync (/api/sync)</option>
                <option value="supabase">Supabase PostgreSQL REST API</option>
                <option value="custom_rest">Custom Node.js / PHP REST API</option>
              </select>

              {cloudDraft.provider !== 'builtin_server' && (
                <>
                  <input
                    type="url"
                    placeholder={
                      cloudDraft.provider === 'supabase'
                        ? 'https://xyz.supabase.co'
                        : 'https://api.yourserver.com/sync'
                    }
                    value={cloudDraft.endpointUrl}
                    onChange={(e) => setCloudDraft({ ...cloudDraft, endpointUrl: e.target.value })}
                    className="w-full h-10 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs font-mono text-slate-900 dark:text-white"
                  />
                  <input
                    type="password"
                    placeholder="API / Service Key"
                    value={cloudDraft.apiKey}
                    onChange={(e) => setCloudDraft({ ...cloudDraft, apiKey: e.target.value })}
                    className="w-full h-10 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs font-mono text-slate-900 dark:text-white"
                  />
                </>
              )}

              <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={cloudDraft.autoSyncOnSettlement}
                  onChange={(e) =>
                    setCloudDraft({ ...cloudDraft, autoSyncOnSettlement: e.target.checked })
                  }
                  className="h-4 w-4 rounded"
                />
                <span>Auto-push snapshot after every bill settlement</span>
              </label>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              disabled={busySync}
              onClick={handleCloudPush}
              className="h-11 rounded-full btn-3d-primary text-xs font-bold flex items-center justify-center gap-1.5"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${busySync ? 'animate-spin' : ''}`} />
              Push All
            </button>
            <button
              type="button"
              disabled={busySync || !canRestore}
              onClick={handleCloudPull}
              className="h-11 rounded-full btn-3d-surface text-xs font-bold flex items-center justify-center gap-1.5"
            >
              <Download className="h-3.5 w-3.5" />
              Pull &amp; Restore
            </button>
          </div>
        </section>
      </div>

      {/* 1-Click Copyable PostgreSQL Schema */}
      <section className="glass-bubble-panel rounded-[24px] p-5 space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-sm font-bold text-slate-900 dark:text-white">
              Multi-Tenant PostgreSQL / Supabase Schema (Isolated by shop_id)
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Run this DDL in your Supabase SQL Editor or PostgreSQL cluster for multi-branch cloud sync
            </p>
          </div>
          <button
            type="button"
            onClick={handleCopySchema}
            className="h-10 px-4 rounded-full btn-3d-surface text-xs font-bold flex items-center gap-1.5"
          >
            {copiedSql ? (
              <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
            ) : (
              <Copy className="h-3.5 w-3.5" />
            )}
            {copiedSql ? 'Copied Schema' : 'Copy PostgreSQL Schema'}
          </button>
        </div>
        <pre className="p-4 rounded-xl bg-slate-900 text-slate-100 font-mono text-[11px] overflow-x-auto max-h-56 pos-scroll">
          {SQL_SCHEMA_SNIPPET}
        </pre>
      </section>

      {/* Cross-Shop Restore Guard Warning Modal */}
      {pendingRestore && (
        <div className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-md flex items-center justify-center p-4">
          <div
            role="alertdialog"
            aria-modal="true"
            aria-label="Cross-Shop Restore Security Warning"
            className="glass-bubble-panel rounded-[28px] border-2 border-rose-500 max-w-md w-full p-6 shadow-2xl space-y-4"
          >
            <div className="flex items-center gap-3 text-rose-600 dark:text-rose-400">
              <ShieldAlert className="h-7 w-7 shrink-0" />
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white">
                  Cross-Shop Restore Blocked
                </h3>
                <p className="text-xs text-rose-700 dark:text-rose-400 font-semibold">
                  Tenant Mismatch Security Warning
                </p>
              </div>
            </div>

            <div className="rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 p-3 text-xs text-slate-800 dark:text-slate-200 space-y-1">
              <div>
                Backup File Shop ID:{' '}
                <strong className="font-mono">{pendingRestore.envelope.shop_id}</strong> (
                {pendingRestore.envelope.shop_name})
              </div>
              <div>
                Current Active Shop ID:{' '}
                <strong className="font-mono">{db.shop.shop_id}</strong> ({db.shop.name})
              </div>
            </div>

            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              Restoring a backup from a different shop will overwrite this terminal&apos;s menu, orders,
              and financial records. Only proceed if you are intentionally migrating data across branches.
            </p>

            <div className="flex flex-wrap justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setPendingRestore(null)}
                className="h-10 px-4 rounded-full btn-3d-surface text-xs font-bold"
              >
                Cancel &amp; Protect Data
              </button>
              <button
                type="button"
                onClick={() => {
                  onApplyRestore(pendingRestore.envelope, true);
                  setStatusMsg(
                    `Cross-shop migration applied from ${pendingRestore.envelope.shop_id}.`
                  );
                  setPendingRestore(null);
                }}
                className="h-10 px-4 rounded-full btn-3d-rose text-xs font-bold flex items-center gap-1.5"
              >
                <AlertOctagon className="h-4 w-4" />
                Confirm Cross-Shop Migration
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
