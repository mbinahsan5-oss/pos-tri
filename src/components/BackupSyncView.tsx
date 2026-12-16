import type { User } from 'firebase/auth';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertOctagon,
  BarChart3,
  Check,
  Clock,
  Cloud,
  CloudDownload,
  Copy,
  Database,
  Download,
  FolderSync,
  HardDrive,
  History,
  LogIn,
  LogOut,
  Mail,
  RefreshCw,
  RotateCcw,
  Send,
  Share2,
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
  EmailBackupConfig,
  ShopDatabase,
  StaffUser,
} from '../types/pos';
import {
  createBackupEnvelope,
  formatMoney,
  hasPermission,
  validateRestoreEnvelope,
} from '../core/posEngine';
import {
  downloadBackupEnvelope,
  downloadBackupFile,
  isAndroidBackupBridgeAvailable,
  isAndroidBackupShareSupported,
  pullSnapshotFromCloud,
  pushSnapshotToCloud,
  shareBackupEnvelope,
  type AutoBackupCycleResult,
} from '../services/backupService';
import {
  DEFAULT_AUTO_BACKUP_SETTINGS,
  deleteAutoBackupSnapshot,
  getRegisteredShops,
  listAutoBackupSnapshots,
} from '../services/storageService';
import {
  checkOriginReachable,
  ensureGmailAccessToken,
  formatCloudAuthError,
  getInMemoryGmailToken,
  getInMemoryGmailTokenEmail,
  getMobileAuthBridgeOrigin,
  isNativeMobileShell,
  setMobileAuthBridgeOrigin,
  signInWithGooglePopup,
  signOutCloud,
} from '../firebase';
import { AuthDomainFixHint } from './AuthDomainFixHint';
import {
  fetchAndParseEmailBackup,
  fetchGmailProfileEmail,
  findNewestValidGmailBackupForShop,
  listEmailBackupsForShop,
  sendBackupToConnectedEmail,
  type GmailBackupSummaryItem,
} from '../services/gmailBackupService';
import {
  buildRestorableEnvelopeFromCloudBackup,
  downloadCloudBackupJson,
  fetchCloudBackupSnapshots,
  fetchLatestAndroidRelease,
  pushCloudBackupSnapshotToFirestore,
  syncShopToFirestore,
  type AndroidReleaseManifest,
  type CloudBackupRecord,
} from '../services/firebaseSyncService';
import {
  ANDROID_APPLICATION_ID,
  CURRENT_POS_APK_VERSION_CODE,
  CURRENT_POS_APK_VERSION_NAME,
} from '../config/appVersion';
import {
  validateAndNormalizeApkUrl,
  verifyRemoteApkBinary,
} from '../services/apkValidationService';
import { playPosBeep } from '../services/soundService';

interface BackupSyncViewProps {
  db: ShopDatabase;
  currentUser: StaffUser;
  cloudUser: User | null;
  diskStatus: DiskAutoBackupStatus;
  latestAndroidRelease?: AndroidReleaseManifest | null;
  onRefreshAndroidRelease?: () => Promise<AndroidReleaseManifest | null>;
  onLinkDiskFolder: () => void;
  onExportLogged: (envelope: BackupEnvelope) => void;
  onApplyRestore: (envelope: BackupEnvelope, crossShopMigration: boolean) => void;
  onSaveCloudConfig: (next: CloudSyncConfig) => void;
  onSaveAutoBackupSettings: (next: AutoBackupSettings) => void;
  onSaveEmailBackupConfig?: (next: EmailBackupConfig, auditDetails?: string) => void;
  onRunBackupAllLayers: () => Promise<AutoBackupCycleResult>;
  onRecordCloudSync: (direction: 'push' | 'pull', syncedAt: string) => void;
  onPullLatestCloudData?: () => Promise<{ ok: boolean; message: string }>;
  onOpenRemoteAnalytics: () => void;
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
  latestAndroidRelease,
  onRefreshAndroidRelease,
  onLinkDiskFolder,
  onExportLogged,
  onApplyRestore,
  onSaveCloudConfig,
  onSaveAutoBackupSettings,
  onSaveEmailBackupConfig,
  onRunBackupAllLayers,
  onRecordCloudSync,
  onPullLatestCloudData,
  onOpenRemoteAnalytics,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [cloudDraft, setCloudDraft] = useState<CloudSyncConfig>(db.cloudSync);
  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [busySync, setBusySync] = useState(false);
  const [busyFirebaseSync, setBusyFirebaseSync] = useState(false);
  const [busyCloudPull, setBusyCloudPull] = useState(false);
  const [busyAllLayers, setBusyAllLayers] = useState(false);
  const [copiedSql, setCopiedSql] = useState(false);
  const [autoSnapshots, setAutoSnapshots] = useState<AutoBackupSnapshotRecord[]>([]);
  const [cloudBackups, setCloudBackups] = useState<CloudBackupRecord[]>([]);
  const [loadingCloudBackups, setLoadingCloudBackups] = useState(false);
  const [emailBackups, setEmailBackups] = useState<GmailBackupSummaryItem[]>([]);
  const [busyGmailAction, setBusyGmailAction] = useState(false);
  const [gmailTokenPresent, setGmailTokenPresent] = useState(() => Boolean(getInMemoryGmailToken()));
  const [pendingEmailConfirm, setPendingEmailConfirm] = useState<
    | { type: 'enable_auto' }
    | { type: 'send_now' }
    | { type: 'restore_msg'; item: GmailBackupSummaryItem }
    | null
  >(null);
  const nativeAndroid = isNativeMobileShell();
  const androidDriveBridge = isAndroidBackupBridgeAvailable();
  const androidShareSupported = isAndroidBackupShareSupported();
  const [authOriginDraft, setAuthOriginDraft] = useState(() => getMobileAuthBridgeOrigin());
  const [testingAuthOrigin, setTestingAuthOrigin] = useState(false);
  const [remoteRelease, setRemoteRelease] = useState<AndroidReleaseManifest | null>(
    latestAndroidRelease ?? null
  );
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [preparingApkDownload, setPreparingApkDownload] = useState(false);

  const emailCfg: EmailBackupConfig = db.shop.emailBackup ?? {
    enabled: false,
    connectedEmail: undefined,
    backupOnSettlement: true,
    backupOnShiftClose: true,
    intervalMinutes: 15,
  };

  useEffect(() => {
    if (latestAndroidRelease) {
      setRemoteRelease(latestAndroidRelease);
    }
  }, [latestAndroidRelease]);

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
        res.emailSent ? 'Gmail Sent' : null,
      ].filter(Boolean);
      setStatusMsg(`Auto-Backup complete (${res.checksum}): ${parts.join(' · ')}`);
    } catch (err) {
      playPosBeep('error');
      setErrorMsg(formatCloudAuthError(err) || 'Auto-backup cycle failed.');
    } finally {
      setBusyAllLayers(false);
    }
  };

  const handleConnectGmail = async (switchAccount = false) => {
    playPosBeep('tap');
    setErrorMsg('');
    setStatusMsg('');
    setBusyGmailAction(true);
    try {
      const hint = switchAccount ? undefined : emailCfg.connectedEmail;
      const { user, accessToken } = await ensureGmailAccessToken(true, hint);
      setGmailTokenPresent(true);
      const email = (
        await fetchGmailProfileEmail(accessToken).catch(
          () => user.email || emailCfg.connectedEmail || ''
        )
      )
        .trim()
        .toLowerCase();

      if (email) {
        const duplicateShop = getRegisteredShops().find(
          (s) =>
            s.shop_id !== db.shop.shop_id &&
            (s.emailBackupConnectedEmail || '').trim().toLowerCase() === email
        );
        if (duplicateShop) {
          throw new Error(
            `Email "${email}" is already connected to "${duplicateShop.name}" (${duplicateShop.shop_id}). Each shop must use its own separate Gmail account so backups never mix.`
          );
        }
      }

      // WhatsApp-style: scan & auto-restore newest verified Gmail backup for this shop on connect
      const newest = await findNewestValidGmailBackupForShop(
        db.shop.shop_id,
        db.shop.name,
        accessToken
      ).catch(() => null);

      if (newest) {
        setEmailBackups(newest.allFound);
      } else {
        const list = await listEmailBackupsForShop(db.shop.shop_id, accessToken).catch(() => []);
        setEmailBackups(list);
      }

      const nextCfg: EmailBackupConfig = {
        ...emailCfg,
        enabled: true,
        backupOnSettlement: emailCfg.backupOnSettlement ?? true,
        backupOnShiftClose: emailCfg.backupOnShiftClose ?? true,
        intervalMinutes: emailCfg.intervalMinutes || 15,
        connectedEmail: email || emailCfg.connectedEmail,
        lastError: undefined,
      };

      const localChecksum = createBackupEnvelope(db).checksum;
      const remoteNewerOrRicher =
        newest &&
        canRestore &&
        newest.envelope.checksum !== localChecksum &&
        (db.orders.length === 0 ||
          newest.envelope.data.orders.length >= db.orders.length ||
          new Date(newest.item.dateIso).getTime() >
            new Date(db.autoBackup?.lastAutoBackupAt || 0).getTime());

      if (newest && remoteNewerOrRicher) {
        const patchedEnv = {
          ...newest.envelope,
          data: {
            ...newest.envelope.data,
            shop: {
              ...newest.envelope.data.shop,
              emailBackup: nextCfg,
            },
          },
        };
        onApplyRestore(patchedEnv, newest.matchedBy !== 'shop_id');
        playPosBeep('settle');
        setStatusMsg(
          `Gmail connected (${email}) & WhatsApp-style auto-restored ${newest.envelope.data.orders.length} orders, ${newest.envelope.data.menuItems.length} items, ${newest.envelope.data.shifts.length} shifts from ${new Date(
            newest.item.dateIso
          ).toLocaleString()} (#${newest.envelope.checksum}).`
        );
      } else {
        onSaveEmailBackupConfig?.(
          nextCfg,
          `Connected per-shop Gmail (${email || 'authorized'}) with WhatsApp-style auto-backup ON`
        );
        playPosBeep('settle');
        setStatusMsg(
          newest
            ? `Gmail connected (${email}). Found ${newest.allFound.length} backup(s); local data is already up to date (#${newest.envelope.checksum}).`
            : `Gmail connected (${email}) for ${db.shop.name}. Auto-backup is now ON — future sales & shift closes will auto-save to ${email}.`
        );
      }
    } catch (err) {
      playPosBeep('error');
      setErrorMsg(formatCloudAuthError(err));
    } finally {
      setBusyGmailAction(false);
    }
  };

  const handleScanGmailBackups = async () => {
    playPosBeep('tap');
    setErrorMsg('');
    setStatusMsg('');
    setBusyGmailAction(true);
    try {
      const { accessToken } = await ensureGmailAccessToken(false, emailCfg.connectedEmail);
      setGmailTokenPresent(true);
      const newest = await findNewestValidGmailBackupForShop(
        db.shop.shop_id,
        db.shop.name,
        accessToken
      );
      if (newest) {
        setEmailBackups(newest.allFound);
        playPosBeep('settle');
        setStatusMsg(
          `Found ${newest.allFound.length} Gmail backup(s) for ${db.shop.name}. Latest: ${new Date(
            newest.item.dateIso
          ).toLocaleString()} (#${newest.envelope.checksum}).`
        );
      } else {
        const list = await listEmailBackupsForShop(db.shop.shop_id, accessToken);
        setEmailBackups(list);
        playPosBeep('settle');
        setStatusMsg(
          list.length > 0
            ? `Found ${list.length} Gmail backup(s) for ${db.shop.name}.`
            : `No Gmail backups found yet for ${db.shop.name} (${db.shop.shop_id}).`
        );
      }
    } catch (err) {
      playPosBeep('error');
      setErrorMsg(formatCloudAuthError(err) || 'Could not scan Gmail backups.');
    } finally {
      setBusyGmailAction(false);
    }
  };

  const executeConfirmedGmailAction = async () => {
    const action = pendingEmailConfirm;
    if (!action) return;
    setPendingEmailConfirm(null);
    setErrorMsg('');
    setStatusMsg('');
    setBusyGmailAction(true);

    try {
      const { user, accessToken } = await ensureGmailAccessToken(false, emailCfg.connectedEmail);
      setGmailTokenPresent(true);

      if (action.type === 'enable_auto') {
        const email =
          emailCfg.connectedEmail ||
          user.email ||
          (await fetchGmailProfileEmail(accessToken).catch(() => ''));
        onSaveEmailBackupConfig?.(
          {
            ...emailCfg,
            enabled: true,
            connectedEmail: email || undefined,
          },
          `Enabled WhatsApp-style Gmail Auto-Backup (${email || 'connected account'})`
        );
        playPosBeep('settle');
        setStatusMsg(
          `Gmail Auto-Backup enabled for ${email || 'your Google account'}. Backups will email as JSON snapshots.`
        );
      } else if (action.type === 'send_now') {
        const sent = await sendBackupToConnectedEmail(
          db,
          accessToken,
          emailCfg.connectedEmail || user.email || undefined
        );
        onSaveEmailBackupConfig?.(
          {
            ...emailCfg,
            connectedEmail: sent.email,
            lastEmailBackupAt: sent.sentAt,
            lastEmailChecksum: sent.checksum,
          },
          `Sent signed backup email to ${sent.email} (#${sent.checksum})`
        );
        const list = await listEmailBackupsForShop(db.shop.shop_id, accessToken).catch(() => []);
        setEmailBackups(list);
        playPosBeep('settle');
        setStatusMsg(`Backup emailed to ${sent.email} (#${sent.checksum}).`);
      } else if (action.type === 'restore_msg') {
        const envelope = await fetchAndParseEmailBackup(
          action.item.messageId,
          action.item.attachmentId,
          accessToken
        );
        const check = validateRestoreEnvelope(envelope, db.shop.shop_id);
        if (!check.validFormat || !check.checksumMatch) {
          throw new Error(check.error || 'Gmail backup verification failed.');
        }
        onApplyRestore(envelope, !check.sameShop);
        playPosBeep('settle');
        setStatusMsg(
          `Restored full shop backup from Gmail (${new Date(action.item.dateIso).toLocaleString()} · #${envelope.checksum}).`
        );
      }
    } catch (err) {
      playPosBeep('error');
      setErrorMsg(formatCloudAuthError(err) || 'Gmail backup action failed.');
    } finally {
      setBusyGmailAction(false);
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

  const handleSaveAndTestAuthOrigin = async () => {
    playPosBeep('tap');
    setErrorMsg('');
    setStatusMsg('');
    if (!authOriginDraft.trim()) {
      setMobileAuthBridgeOrigin('');
      playPosBeep('settle');
      setStatusMsg(
        'Cleared custom URL. Android will automatically use its built-in Google Sign-In bridge.'
      );
      return;
    }
    const saved = setMobileAuthBridgeOrigin(authOriginDraft);
    if (!saved) {
      setErrorMsg('Enter a valid https:// POS Web URL (example: https://your-pos.web.app) or leave blank for Auto.');
      return;
    }
    setAuthOriginDraft(saved);
    setTestingAuthOrigin(true);
    const ok = await checkOriginReachable(saved);
    setTestingAuthOrigin(false);
    if (ok) {
      playPosBeep('settle');
      setStatusMsg(`Verified ${saved} is reachable (HTTP 200) for Google Sign-In.`);
    } else {
      playPosBeep('error');
      setErrorMsg(
        `Could not reach ${saved} (returned Page Not Found or offline). Clear the box to use the built-in Android Google Sign-In bridge automatically.`
      );
    }
  };

  const handleShareToGoogleDrive = () => {
    playPosBeep('add');
    setErrorMsg('');
    const env = createBackupEnvelope(db);
    const res = shareBackupEnvelope(env);
    onExportLogged(env);
    if (!res.ok) {
      playPosBeep('error');
      setErrorMsg(res.error || 'Could not open Share / Google Drive sheet.');
      return;
    }
    setStatusMsg(
      res.sharedNatively
        ? `Opened Android Share / Save to Google Drive for ${env.checksum}.`
        : `Downloaded signed snapshot ${env.checksum}. Upload it to Google Drive or keep on USB.`
    );
  };

  const handleFirebaseSyncNow = async () => {
    playPosBeep('tap');
    setErrorMsg('');
    setStatusMsg('');
    if (nativeAndroid) {
      setMobileAuthBridgeOrigin(authOriginDraft);
    }
    setBusyFirebaseSync(true);
    try {
      let activeUser = cloudUser;
      if (!activeUser) {
        activeUser = await signInWithGooglePopup();
      }
      const res = await syncShopToFirestore(db, activeUser);
      await pushCloudBackupSnapshotToFirestore(db, activeUser, {
        reason: 'manual_cloud',
        checksum: autoCfg.lastAutoBackupChecksum || `sync_${Date.now().toString(16)}`,
        ensureShopSummary: false,
      });
      await refreshCloudBackups();
      onRecordCloudSync('push', res.syncedAt);
      playPosBeep('settle');
      setStatusMsg(
        `Google Cloud Sync & Backup complete (${res.ordersSynced} orders synced). Log in from mobile anytime to view analytics & backups!`
      );
    } catch (err) {
      playPosBeep('error');
      setErrorMsg(formatCloudAuthError(err));
    } finally {
      setBusyFirebaseSync(false);
    }
  };

  const handleCheckApkUpdates = async () => {
    playPosBeep('tap');
    setCheckingUpdate(true);
    setErrorMsg('');
    try {
      const next = onRefreshAndroidRelease
        ? await onRefreshAndroidRelease()
        : await fetchLatestAndroidRelease();
      if (next) {
        setRemoteRelease(next);
        if (next.versionCode > CURRENT_POS_APK_VERSION_CODE) {
          playPosBeep('settle');
          setStatusMsg(`POS APK update v${next.versionName} is ready to install safely without data loss.`);
        } else {
          setStatusMsg(
            `You are running the latest Trivox POS v${CURRENT_POS_APK_VERSION_NAME} (Code ${CURRENT_POS_APK_VERSION_CODE}).`
          );
        }
      } else {
        setStatusMsg(
          `Running v${CURRENT_POS_APK_VERSION_NAME} (${ANDROID_APPLICATION_ID}). No newer APK release is published yet.`
        );
      }
    } catch {
      setErrorMsg('Unable to check APK release manifest right now. Verify internet connection.');
    } finally {
      setCheckingUpdate(false);
    }
  };

  const handleBackupAndDownloadApk = async () => {
    if (!remoteRelease?.apkUrl) return;
    playPosBeep('tap');
    setPreparingApkDownload(true);
    setErrorMsg('');
    try {
      const urlCheck = validateAndNormalizeApkUrl(remoteRelease.apkUrl);
      if (!urlCheck.valid) {
        throw new Error(urlCheck.error || 'Published APK link is not a valid direct .apk URL.');
      }
      const binaryCheck = await verifyRemoteApkBinary(urlCheck.normalizedUrl);
      if (!binaryCheck.ok) {
        throw new Error(
          binaryCheck.error ||
            'Published APK file failed integrity verification (would show Corrupt File on Android).'
        );
      }

      const safeApkUrl = binaryCheck.normalizedUrl || urlCheck.normalizedUrl;
      await onRunBackupAllLayers();
      await refreshAutoSnapshots();
      playPosBeep('settle');
      setStatusMsg(
        `Pre-update safety backup completed${
          binaryCheck.isValidApkZip ? ' & APK signature header verified' : ''
        }. Installing v${remoteRelease.versionName} over ${ANDROID_APPLICATION_ID} keeps all menu, orders, logo & backups intact.`
      );
      if (typeof window !== 'undefined' && window.TrivoxAndroidAuth?.openAuthUrl) {
        window.TrivoxAndroidAuth.openAuthUrl(safeApkUrl);
      } else if (typeof document !== 'undefined') {
        const a = document.createElement('a');
        a.href = safeApkUrl;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
      }
    } catch (err) {
      playPosBeep('error');
      setErrorMsg(err instanceof Error ? err.message : 'Unable to prepare APK update.');
    } finally {
      setPreparingApkDownload(false);
    }
  };

  return (
    <div className="flex-1 min-h-0 overflow-y-auto pos-scroll p-3 sm:p-5 space-y-4 sm:space-y-5">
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
            onClick={handleShareToGoogleDrive}
            className="h-11 px-4 rounded-full btn-3d-primary text-xs font-bold flex items-center gap-1.5"
          >
            <Share2 className="h-4 w-4" />
            <span>{androidShareSupported ? 'Save to Google Drive' : 'Share / Drive'}</span>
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
          <AuthDomainFixHint message={errorMsg} />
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

        {/* Extended Auto-Protection Triggers & 5-Layer Live Health */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 text-xs">
          <label className="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/75 dark:bg-slate-900/60 p-3 flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={autoCfg.backupOnShiftOpen !== false}
              disabled={!autoCfg.enabled}
              onChange={(e) => {
                playPosBeep('tap');
                onSaveAutoBackupSettings({ ...autoCfg, backupOnShiftOpen: e.target.checked });
              }}
              className="h-4 w-4 rounded accent-blue-600 shrink-0"
            />
            <span className="font-semibold text-slate-700 dark:text-slate-200">
              Auto-backup on Shift Open
            </span>
          </label>

          <label className="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/75 dark:bg-slate-900/60 p-3 flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={autoCfg.backupOnCatalogChange !== false}
              disabled={!autoCfg.enabled}
              onChange={(e) => {
                playPosBeep('tap');
                onSaveAutoBackupSettings({ ...autoCfg, backupOnCatalogChange: e.target.checked });
              }}
              className="h-4 w-4 rounded accent-blue-600 shrink-0"
            />
            <span className="font-semibold text-slate-700 dark:text-slate-200">
              Auto-backup on Menu / Settings
            </span>
          </label>

          <label className="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/75 dark:bg-slate-900/60 p-3 flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={autoCfg.backupOnAppHide !== false}
              disabled={!autoCfg.enabled}
              onChange={(e) => {
                playPosBeep('tap');
                onSaveAutoBackupSettings({ ...autoCfg, backupOnAppHide: e.target.checked });
              }}
              className="h-4 w-4 rounded accent-blue-600 shrink-0"
            />
            <span className="font-semibold text-slate-700 dark:text-slate-200">
              Safety flush on App Hide
            </span>
          </label>

          <label className="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/75 dark:bg-slate-900/60 p-3 flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={autoCfg.autoRetryOnReconnect !== false}
              disabled={!autoCfg.enabled}
              onChange={(e) => {
                playPosBeep('tap');
                onSaveAutoBackupSettings({ ...autoCfg, autoRetryOnReconnect: e.target.checked });
              }}
              className="h-4 w-4 rounded accent-emerald-600 shrink-0"
            />
            <span className="font-semibold text-slate-700 dark:text-slate-200">
              Auto-sync on Reconnect
            </span>
          </label>
        </div>

        {/* 5-Layer Auto-Backup Protection Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2 text-[11px]">
          <div className="rounded-xl border border-emerald-200/80 dark:border-emerald-900/70 bg-emerald-50/60 dark:bg-emerald-950/30 px-3 py-2">
            <div className="font-bold text-slate-800 dark:text-slate-200">1. Local + Native Vault</div>
            <div className="text-emerald-700 dark:text-emerald-400 font-semibold mt-0.5">
              Active · {db.orders.length} orders
            </div>
          </div>
          <div className="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/60 px-3 py-2">
            <div className="font-bold text-slate-800 dark:text-slate-200">2. Recovery Vault</div>
            <div className="font-mono text-blue-700 dark:text-blue-400 font-semibold mt-0.5 tabular-nums">
              {autoSnapshots.length} / {autoCfg.maxLocalSnapshots} points
            </div>
          </div>
          <div className="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/60 px-3 py-2">
            <div className="font-bold text-slate-800 dark:text-slate-200">3. Disk / Android Folder</div>
            <div className="text-slate-600 dark:text-slate-300 font-semibold mt-0.5 truncate">
              {autoCfg.lastDiskBackupAt
                ? `Saved ${new Date(autoCfg.lastDiskBackupAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
                : diskStatus.linked || androidDriveBridge
                ? 'Ready (Auto Write)'
                : 'Link Folder Below'}
            </div>
          </div>
          <div className="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/60 px-3 py-2">
            <div className="font-bold text-slate-800 dark:text-slate-200">4. Google / Cloud Sync</div>
            <div
              className={`font-semibold mt-0.5 truncate ${
                autoCfg.pendingCloudRetry
                  ? 'text-amber-700 dark:text-amber-400'
                  : cloudUser
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              {autoCfg.pendingCloudRetry
                ? 'Pending Online Retry'
                : autoCfg.lastFirebaseBackupAt
                ? `Synced ${new Date(autoCfg.lastFirebaseBackupAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
                : cloudUser
                ? 'Connected · Ready'
                : 'Sign In Below'}
            </div>
          </div>
          <div className="col-span-2 sm:col-span-1 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/60 px-3 py-2">
            <div className="font-bold text-slate-800 dark:text-slate-200">5. Per-Shop Gmail</div>
            <div
              className={`font-semibold mt-0.5 truncate ${
                autoCfg.pendingEmailRetry
                  ? 'text-amber-700 dark:text-amber-400'
                  : emailCfg.enabled
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              {autoCfg.pendingEmailRetry
                ? 'Pending Email Retry'
                : emailCfg.enabled
                ? emailCfg.connectedEmail || 'Enabled'
                : 'Manual / Off'}
            </div>
          </div>
        </div>

        {(autoCfg.pendingCloudRetry || autoCfg.pendingEmailRetry) && (
          <div className="rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50/90 dark:bg-amber-950/40 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-semibold text-amber-900 dark:text-amber-200">
              Offline changes waiting to sync ({autoCfg.pendingCloudRetry ? 'Cloud ' : ''}
              {autoCfg.pendingEmailRetry ? 'Gmail' : ''}) — will retry automatically when online or tap Sync Now.
            </span>
            <button
              type="button"
              disabled={busyAllLayers}
              onClick={() => void handleBackupAllNow()}
              className="h-8 px-3.5 rounded-full btn-3d-amber text-[11px] font-bold flex items-center gap-1.5 shrink-0"
            >
              <RefreshCw className={`h-3 w-3 ${busyAllLayers ? 'animate-spin' : ''}`} />
              <span>Sync Pending Now</span>
            </button>
          </div>
        )}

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
                  Live Multi-Device Cloud Analytics &amp; Google Backups
                </h2>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  {cloudUser
                    ? 'Cloud Sync Active · Auto-mirrors data & backups across logged-in devices'
                    : 'Connect Google sync so any new device logging in gets all orders, shifts, menu & backups while keeping existing devices logged in'}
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

            {onPullLatestCloudData && (
              <button
                type="button"
                disabled={busyCloudPull}
                onClick={() => {
                  playPosBeep('tap');
                  setErrorMsg('');
                  setStatusMsg('');
                  setBusyCloudPull(true);
                  onPullLatestCloudData()
                    .then(async (res) => {
                      await refreshAutoSnapshots();
                      await refreshCloudBackups();
                      playPosBeep(res.ok ? 'settle' : 'error');
                      if (res.ok) setStatusMsg(res.message);
                      else setErrorMsg(res.message);
                    })
                    .catch((err) => {
                      playPosBeep('error');
                      setErrorMsg(
                        err instanceof Error ? err.message : 'Unable to pull multi-device data.'
                      );
                    })
                    .finally(() => setBusyCloudPull(false));
                }}
                className="h-10 px-4 rounded-full btn-3d-emerald text-xs font-bold flex items-center gap-1.5"
              >
                <CloudDownload className="h-4 w-4" />
                <span>{busyCloudPull ? 'Merging...' : 'Pull & Merge Latest Data'}</span>
              </button>
            )}

              <button
                type="button"
                onClick={onOpenRemoteAnalytics}
                className="h-10 px-4 rounded-full btn-3d-surface text-xs font-bold flex items-center gap-1.5"
              >
                <BarChart3 className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                <span>Open Remote Analytics</span>
              </button>
            </div>

          {nativeAndroid && !cloudUser && (
            <div className="pt-3 border-t border-slate-200/70 dark:border-slate-800 space-y-2">
              <div className="text-xs font-extrabold text-slate-800 dark:text-slate-200">
                Android Google Sign-In Bridge (Built-in Auto)
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Leave blank to use Android&apos;s built-in local Chrome sign-in bridge automatically (works without an external website). Or enter your own live HTTPS POS URL below.
              </p>
              <div className="flex flex-wrap gap-2">
                <input
                  type="url"
                  aria-label="Android Cloud Web URL"
                  value={authOriginDraft}
                  onChange={(e) => setAuthOriginDraft(e.target.value)}
                  placeholder="Auto (Built-in APK Bridge) or https://your-pos.web.app"
                  className="flex-1 min-w-[200px] h-9 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs font-mono text-slate-900 dark:text-white"
                />
                <button
                  type="button"
                  disabled={testingAuthOrigin}
                  onClick={() => void handleSaveAndTestAuthOrigin()}
                  className="h-9 px-3.5 rounded-xl btn-3d-surface text-xs font-bold shrink-0"
                >
                  {testingAuthOrigin ? 'Testing...' : 'Save & Test'}
                </button>
              </div>
            </div>
          )}

          {/* Google Account Cloud Backups History */}
          <div className="pt-3 border-t border-slate-200/70 dark:border-slate-800 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div>
                <div className="text-xs font-extrabold text-slate-800 dark:text-slate-200">
                  Google Account Cloud Backups ({cloudBackups.length})
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  {cloudUser?.email
                    ? `Connected Branch Account: ${cloudUser.email} · Saves Logo, Custom QR, Menu, Orders, Shifts & Customers`
                    : 'Connect Google account above to save full branch backups (Logo, QR, Menu, Orders & Customers) for any new device'}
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
                              `Restored full branch (logo, QR, menu, orders, shifts & customers) from ${new Date(
                                cb.createdAtMs || cb.createdAtIso
                              ).toLocaleString()}.`
                            );
                          }}
                          className="h-7 px-2.5 rounded-full btn-3d-emerald text-[10px] font-bold"
                        >
                          Restore Full Shop
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* WhatsApp-Style Gmail Auto-Backup & Email Restore */}
          <div className="pt-3 border-t border-slate-200/70 dark:border-slate-800 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <div className="h-8 w-8 rounded-xl btn-3d-emerald flex items-center justify-center shrink-0">
                  <Mail className="h-4 w-4" />
                </div>
                <div>
                  <div className="text-xs font-extrabold text-slate-900 dark:text-white">
                    Per-Shop Gmail Auto-Backup &amp; Restore (WhatsApp-Style)
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    {(() => {
                      const activeMail = (getInMemoryGmailTokenEmail() || cloudUser?.email || '')
                        .trim()
                        .toLowerCase();
                      const boundMail = (emailCfg.connectedEmail || '').trim().toLowerCase();
                      if (boundMail && activeMail && gmailTokenPresent && activeMail !== boundMail) {
                        return (
                          <span className="text-amber-700 dark:text-amber-300 font-semibold">
                            Assigned: {boundMail} · Active Google session is {activeMail} (tap Connect Shop Gmail to switch)
                          </span>
                        );
                      }
                      if (emailCfg.connectedEmail) {
                        return `Shop "${db.shop.name}" → ${emailCfg.connectedEmail} · ${
                          gmailTokenPresent ? 'Session Ready' : 'Tap Connect to Sync & Auto-Restore'
                        }`;
                      }
                      return `Bind a dedicated Gmail for "${db.shop.name}" (unique per shop) — auto-saves & auto-restores on connect`;
                    })()}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  disabled={busyGmailAction}
                  onClick={() => void handleConnectGmail(false)}
                  className="h-8 px-3 rounded-full btn-3d-surface text-[11px] font-bold flex items-center gap-1"
                >
                  <Mail className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
                  <span>{gmailTokenPresent ? 'Sync & Auto-Restore Gmail' : 'Connect Shop Gmail'}</span>
                </button>
                {emailCfg.connectedEmail && (
                  <button
                    type="button"
                    disabled={busyGmailAction}
                    onClick={() => void handleConnectGmail(true)}
                    className="h-8 px-3 rounded-full btn-3d-surface text-[11px] font-bold"
                    title="Bind a different Gmail account exclusively to this shop"
                  >
                    Switch Gmail
                  </button>
                )}
                <button
                  type="button"
                  disabled={busyGmailAction}
                  onClick={() => {
                    playPosBeep('tap');
                    if (emailCfg.enabled) {
                      onSaveEmailBackupConfig?.(
                        { ...emailCfg, enabled: false },
                        'Disabled Gmail Auto-Backup'
                      );
                    } else {
                      setPendingEmailConfirm({ type: 'enable_auto' });
                    }
                  }}
                  className={`h-8 px-3 rounded-full text-[11px] font-bold ${
                    emailCfg.enabled ? 'btn-3d-emerald' : 'btn-3d-surface'
                  }`}
                >
                  {emailCfg.enabled ? 'Auto-Backup: ON' : 'Enable Auto-Backup'}
                </button>
              </div>
            </div>

            {onSaveEmailBackupConfig && (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px]">
                <label className="flex items-center gap-2 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/75 dark:bg-slate-900/60 px-3 py-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={emailCfg.backupOnSettlement}
                    onChange={(e) =>
                      onSaveEmailBackupConfig({
                        ...emailCfg,
                        backupOnSettlement: e.target.checked,
                      })
                    }
                    className="h-3.5 w-3.5 rounded accent-emerald-600"
                  />
                  <span className="font-semibold text-slate-700 dark:text-slate-200">
                    Auto-email on Sale
                  </span>
                </label>

                <label className="flex items-center gap-2 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/75 dark:bg-slate-900/60 px-3 py-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={emailCfg.backupOnShiftClose}
                    onChange={(e) =>
                      onSaveEmailBackupConfig({
                        ...emailCfg,
                        backupOnShiftClose: e.target.checked,
                      })
                    }
                    className="h-3.5 w-3.5 rounded accent-emerald-600"
                  />
                  <span className="font-semibold text-slate-700 dark:text-slate-200">
                    Auto-email on Shift Close
                  </span>
                </label>

                <label className="flex items-center justify-between gap-2 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/75 dark:bg-slate-900/60 px-3 py-1.5">
                  <span className="font-semibold text-slate-600 dark:text-slate-300">Schedule</span>
                  <select
                    aria-label="Gmail backup interval"
                    value={emailCfg.intervalMinutes}
                    onChange={(e) =>
                      onSaveEmailBackupConfig({
                        ...emailCfg,
                        intervalMinutes: Number(e.target.value) as EmailBackupConfig['intervalMinutes'],
                      })
                    }
                    className="h-7 px-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-bold text-slate-800 dark:text-slate-100"
                  >
                    <option value={0}>Manual / Events</option>
                    <option value={5}>Every 5 min</option>
                    <option value={15}>Every 15 min</option>
                    <option value={30}>Every 30 min</option>
                    <option value={60}>Every 60 min</option>
                  </select>
                </label>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={busyGmailAction}
                  onClick={() => {
                    playPosBeep('tap');
                    setPendingEmailConfirm({ type: 'send_now' });
                  }}
                  className="h-9 px-3.5 rounded-full btn-3d-primary text-xs font-bold flex items-center gap-1.5"
                >
                  <Send className="h-3.5 w-3.5" />
                  <span>{busyGmailAction ? 'Working...' : 'Send Backup to Gmail Now'}</span>
                </button>
                <button
                  type="button"
                  disabled={busyGmailAction}
                  onClick={() => void handleScanGmailBackups()}
                  className="h-9 px-3.5 rounded-full btn-3d-surface text-xs font-bold flex items-center gap-1.5"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${busyGmailAction ? 'animate-spin' : ''}`} />
                  <span>Scan &amp; Restore from Gmail</span>
                </button>
              </div>

              {emailCfg.lastEmailBackupAt && (
                <span className="text-[10.5px] font-mono text-slate-500 dark:text-slate-400">
                  Last Email: {new Date(emailCfg.lastEmailBackupAt).toLocaleTimeString()}
                  {emailCfg.lastEmailChecksum ? ` · #${emailCfg.lastEmailChecksum}` : ''}
                </span>
              )}
            </div>

            {emailBackups.length > 0 && (
              <div className="max-h-40 overflow-y-auto pos-scroll rounded-xl border border-slate-200/80 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800 bg-white/70 dark:bg-slate-900/50">
                {emailBackups.map((item) => (
                  <div
                    key={item.messageId}
                    className="px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px]"
                  >
                    <div className="min-w-0">
                      <div className="font-bold text-slate-900 dark:text-white truncate">
                        {new Date(item.dateIso).toLocaleString()} ·{' '}
                        <span className="font-mono text-emerald-700 dark:text-emerald-400">
                          {item.checksum || item.shopId}
                        </span>
                      </div>
                      <div className="text-slate-500 dark:text-slate-400 truncate">
                        {item.filename || item.snippet}
                      </div>
                    </div>
                    {canRestore && (
                      <button
                        type="button"
                        onClick={() => {
                          playPosBeep('tap');
                          setPendingEmailConfirm({ type: 'restore_msg', item });
                        }}
                        className="h-7 px-3 rounded-full btn-3d-emerald text-[10px] font-bold shrink-0"
                      >
                        Restore Email Backup
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>

        <section className="lg:col-span-5 glass-bubble-panel rounded-[24px] p-5 flex flex-col justify-between space-y-4">
          <div className="space-y-3">
            <div className="flex items-center gap-2.5 border-b border-slate-200/70 dark:border-slate-800 pb-3">
              <div className="h-9 w-9 rounded-xl btn-3d-emerald flex items-center justify-center shrink-0">
                <FolderSync className="h-4 w-4" />
              </div>
              <div>
                <h2 className="text-sm font-extrabold text-slate-900 dark:text-white">
                  Google Drive &amp; Android Offline Backup
                </h2>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Direct Android folder mirror + 1-tap Share to Google Drive without browser login
                </p>
              </div>
            </div>
            <div className="text-xs text-slate-600 dark:text-slate-300 space-y-2 leading-relaxed">
              <div>
                <strong>1. Android Backup Drive:</strong> Tap <em>Link Android / Drive Folder</em> below to pick Internal Storage, USB OTG, or a Google Drive-synced folder. Every sale writes silently in the background.
              </div>
              <div>
                <strong>2. Direct Google Drive Upload:</strong> Tap <em>Save to Google Drive</em> to open the Android Drive &amp; Files share sheet immediately with your full signed JSON backup.
              </div>
            </div>

            <button
              type="button"
              onClick={handleShareToGoogleDrive}
              className="h-11 w-full rounded-full btn-3d-primary text-xs font-bold flex items-center justify-center gap-2"
            >
              <Share2 className="h-4 w-4" />
              <span>{androidShareSupported ? 'Send Full Backup to Google Drive' : 'Export & Share Full Backup'}</span>
            </button>
          </div>

          {/* Data-Safe Android APK Updater */}
          <div className="pt-3 border-t border-slate-200/70 dark:border-slate-800 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Smartphone className="h-4 w-4 text-blue-600 dark:text-blue-400 shrink-0" />
                <div>
                  <div className="text-xs font-extrabold text-slate-900 dark:text-white">
                    POS APK Updates (Data-Safe)
                  </div>
                  <div className="text-[10.5px] font-mono text-slate-500 dark:text-slate-400">
                    Installed: v{CURRENT_POS_APK_VERSION_NAME} (Code {CURRENT_POS_APK_VERSION_CODE}) · {ANDROID_APPLICATION_ID}
                  </div>
                </div>
              </div>
              <button
                type="button"
                disabled={checkingUpdate}
                onClick={() => void handleCheckApkUpdates()}
                className="h-8 px-3 rounded-full btn-3d-surface text-[11px] font-bold flex items-center gap-1 shrink-0"
              >
                <RefreshCw className={`h-3 w-3 ${checkingUpdate ? 'animate-spin' : ''}`} />
                <span>{checkingUpdate ? 'Checking...' : 'Check'}</span>
              </button>
            </div>

            {remoteRelease && remoteRelease.versionCode > CURRENT_POS_APK_VERSION_CODE ? (
              <div className="rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50/85 dark:bg-amber-950/40 p-3 space-y-2">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-extrabold text-amber-900 dark:text-amber-200">
                    New Update: v{remoteRelease.versionName} (Code {remoteRelease.versionCode})
                  </span>
                  {remoteRelease.mandatory && (
                    <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-rose-600 text-white">
                      Required
                    </span>
                  )}
                </div>
                {remoteRelease.releaseNotes && (
                  <p className="text-[11px] text-amber-800 dark:text-amber-300 leading-relaxed">
                    {remoteRelease.releaseNotes}
                  </p>
                )}
                <button
                  type="button"
                  disabled={preparingApkDownload}
                  onClick={() => void handleBackupAndDownloadApk()}
                  className="h-10 w-full rounded-full btn-3d-emerald text-xs font-bold flex items-center justify-center gap-1.5"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>
                    {preparingApkDownload
                      ? 'Saving Safety Backup...'
                      : `Backup Data & Download v${remoteRelease.versionName} APK`}
                  </span>
                </button>
              </div>
            ) : (
              <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                Updates install directly over <code className="font-mono">{ANDROID_APPLICATION_ID}</code> and mirror to Android <code className="font-mono">trivox_terminal_vault</code> so shop menu, logo, QR &amp; orders are never lost.
              </p>
            )}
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
              {androidDriveBridge
                ? 'Link an Android Storage / Drive / USB folder (Documents mirror also writes automatically). Two files update silently on every settlement, void, or shift close:'
                : 'Link a local folder (synced with Google Drive for Desktop or MEGAsync). On every settlement, void, or shift close, two files write silently without popups:'}
            </p>
            <ul className="text-[11px] font-mono text-slate-700 dark:text-slate-300 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3 space-y-1">
              <li>1. TrivoxPOS_{db.shop.shop_id}_Live_Backup.json</li>
              <li>2. Orders_{db.shop.shop_id}_{new Date().toISOString().slice(0, 10)}.jsonl</li>
            </ul>
            {(diskStatus.linked || androidDriveBridge) && diskStatus.folderName && (
              <div className="p-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-xs text-emerald-800 dark:text-emerald-300">
                {diskStatus.linked ? 'Linked Folder: ' : 'Auto App Folder: '}
                <strong>{diskStatus.folderName}</strong>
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
                ? 'Requires Chromium / Android Storage'
                : diskStatus.linked
                ? 'Change Linked Backup Folder'
                : androidDriveBridge
                ? 'Link Android / Drive Folder'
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

              {cloudDraft.provider === 'builtin_server' ? (
                <>
                  <input
                    type="url"
                    aria-label="LAN or Cloud Express Server Base URL"
                    placeholder="LAN / Live Express Server URL (e.g. http://192.168.1.50:3000)"
                    value={cloudDraft.endpointUrl}
                    onChange={(e) => setCloudDraft({ ...cloudDraft, endpointUrl: e.target.value })}
                    className="w-full h-10 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs font-mono text-slate-900 dark:text-white"
                  />
                  {nativeAndroid &&
                    (!cloudDraft.endpointUrl.trim() || cloudDraft.endpointUrl.trim() === '/api/sync') && (
                      <p className="text-[10.5px] text-amber-700 dark:text-amber-300 leading-relaxed">
                        On Android APK, enter your PC&apos;s LAN Express URL above (e.g.{' '}
                        <code className="font-mono">http://192.168.1.50:3000</code>), or use Google Cloud Sync above.
                      </p>
                    )}
                </>
              ) : (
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

      {/* Gmail Auto-Backup / Send / Restore Confirmation Modal */}
      {pendingEmailConfirm && (
        <div className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-md flex items-center justify-center p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Confirm Gmail Backup Action"
            className="glass-bubble-panel rounded-[28px] max-w-md w-full p-6 shadow-2xl space-y-4"
          >
            <div className="flex items-center gap-3">
              <div className="h-10 w-10 rounded-xl btn-3d-emerald flex items-center justify-center shrink-0">
                <Mail className="h-5 w-5" />
              </div>
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white">
                  {pendingEmailConfirm.type === 'enable_auto'
                    ? 'Enable WhatsApp-Style Gmail Auto-Backup?'
                    : pendingEmailConfirm.type === 'send_now'
                    ? 'Send Full Backup Email to Gmail?'
                    : 'Restore Shop Data from Gmail Backup?'}
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {emailCfg.connectedEmail || cloudUser?.email || 'Connected Google Account'}
                </p>
              </div>
            </div>

            <div className="rounded-xl bg-slate-50 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 p-3 text-xs text-slate-700 dark:text-slate-300 space-y-1">
              {pendingEmailConfirm.type === 'enable_auto' && (
                <p>
                  Trivox POS will automatically send a signed JSON backup attachment to your connected Gmail inbox for <strong>{db.shop.name}</strong> ({db.shop.shop_id}) on the selected schedule and events.
                </p>
              )}
              {pendingEmailConfirm.type === 'send_now' && (
                <p>
                  This sends an email to your Gmail containing the full signed backup snapshot (menu, logo, QR, orders, shifts, customers, and inventory) for <strong>{db.shop.name}</strong>.
                </p>
              )}
              {pendingEmailConfirm.type === 'restore_msg' && (
                <>
                  <p>
                    Restore <strong>{db.shop.name}</strong> from backup emailed on{' '}
                    <strong>{new Date(pendingEmailConfirm.item.dateIso).toLocaleString()}</strong>?
                  </p>
                  <p className="font-mono text-[11px] text-emerald-700 dark:text-emerald-400">
                    Checksum: {pendingEmailConfirm.item.checksum || pendingEmailConfirm.item.shopId}
                  </p>
                </>
              )}
            </div>

            <div className="flex flex-wrap justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setPendingEmailConfirm(null)}
                className="h-10 px-4 rounded-full btn-3d-surface text-xs font-bold"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void executeConfirmedGmailAction()}
                className="h-10 px-5 rounded-full btn-3d-emerald text-xs font-bold"
              >
                {pendingEmailConfirm.type === 'enable_auto'
                  ? 'Confirm & Enable'
                  : pendingEmailConfirm.type === 'send_now'
                  ? 'Confirm & Send Email'
                  : 'Confirm & Restore'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
