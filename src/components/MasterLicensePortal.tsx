import React, { useEffect, useMemo, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  Ban,
  Check,
  Code2,
  Copy,
  Globe,
  KeyRound,
  Link2,
  LogIn,
  LogOut,
  Mail,
  MessageCircle,
  Plus,
  RefreshCw,
  Send,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Trash2,
  Unlink,
  UploadCloud,
  X,
} from 'lucide-react';
import { ensureGmailAccessToken, formatCloudAuthError, signInWithGooglePopup, signOutCloud } from '../firebase';
import { AuthDomainFixHint } from './AuthDomainFixHint';
import {
  deleteIssuedLicense,
  extendLicenseExpiry,
  fetchAllIssuedLicenses,
  isMasterLicenseProvider,
  issueShopLicenseKey,
  unbindLicenseShop,
  updateLicenseAssignedEmail,
  updateLicenseStatus,
  type IssuedLicenseAdminView,
} from '../services/licenseService';
import {
  fetchLatestAndroidRelease,
  publishAndroidRelease,
  type AndroidReleaseManifest,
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
import { fetchGmailProfileEmail } from '../services/gmailBackupService';
import type { ShopRegistryEntry } from '../services/storageService';
import type { ShopConfig, ShopLicensePlan } from '../types/pos';
import { playPosBeep } from '../services/soundService';

interface MasterLicensePortalProps {
  cloudUser: User | null;
  currentShopId?: string;
  currentShopName?: string;
  currentShop?: ShopConfig;
  shops?: ShopRegistryEntry[];
  latestAndroidRelease?: AndroidReleaseManifest | null;
  onAndroidReleasePublished?: (release: AndroidReleaseManifest) => void;
  onQuickActivateLocalKey?: (rawKey: string) => Promise<void>;
  onUpdateShopIntegration?: (patch: Partial<ShopConfig>) => void;
  onBindShopEmail?: (shopId: string, email: string) => void;
  onOpenWebsiteSetup?: () => void;
  onClose: () => void;
}

function addDaysIso(days: number): string {
  const dt = new Date(Date.now() + days * 86400000);
  return dt.toISOString().slice(0, 10);
}

const PLAN_LABELS: Record<ShopLicensePlan, string> = {
  standard: 'POS Standard',
  pro_website: 'POS + Live Website Pro',
  enterprise: 'Enterprise Multi-Branch',
};

export const MasterLicensePortal: React.FC<MasterLicensePortalProps> = ({
  cloudUser,
  currentShopId,
  currentShopName,
  currentShop,
  shops = [],
  latestAndroidRelease,
  onAndroidReleasePublished,
  onQuickActivateLocalKey,
  onUpdateShopIntegration,
  onBindShopEmail,
  onOpenWebsiteSetup,
  onClose,
}) => {
  const isProvider = isMasterLicenseProvider(cloudUser);

  const [portalTab, setPortalTab] = useState<'licenses' | 'integrations' | 'updates' | 'shop_mail'>(
    'licenses'
  );
  const [licenses, setLicenses] = useState<IssuedLicenseAdminView[]>([]);
  const [loading, setLoading] = useState(false);
  const [issuing, setIssuing] = useState(false);
  const [busyHash, setBusyHash] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [statusMsg, setStatusMsg] = useState('');
  const [newlyIssuedKey, setNewlyIssuedKey] = useState<{
    licenseKey: string;
    shopLabel: string;
    assignedShopId: string;
    assignedEmail?: string;
    expiresAt: string;
    plan: ShopLicensePlan;
  } | null>(null);
  const [copiedId, setCopiedId] = useState('');
  const [filterText, setFilterText] = useState('');

  // Form state
  const [bindMode, setBindMode] = useState<'any' | 'specific'>('any');
  const [assignedShopId, setAssignedShopId] = useState(currentShopId || '');
  const [shopLabel, setShopLabel] = useState(currentShopName || '');
  const [newKeyEmail, setNewKeyEmail] = useState('');
  const [plan, setPlan] = useState<ShopLicensePlan>('pro_website');
  const [durationPreset, setDurationPreset] = useState<'30d' | '90d' | '365d' | 'lifetime' | 'custom'>('365d');
  const [customExpiry, setCustomExpiry] = useState(addDaysIso(365));

  // Per-shop email draft map (keyed by license keyHash or local shop_id)
  const [shopMailDrafts, setShopMailDrafts] = useState<Record<string, string>>({});
  const [savingMailKey, setSavingMailKey] = useState('');
  const [verifyingApk, setVerifyingApk] = useState(false);
  const [apkVerifyNote, setApkVerifyNote] = useState('');

  // Website & WhatsApp auto-order provider config state
  const [websiteAddress, setWebsiteAddress] = useState(
    currentShop?.websiteAddress || currentShop?.websiteCustomDomain || currentShop?.website || ''
  );
  const [whatsappNumber, setWhatsappNumber] = useState(
    currentShop?.whatsappBusinessNumber || currentShop?.websiteWhatsapp || currentShop?.phone || ''
  );
  const [whatsappPhoneId, setWhatsappPhoneId] = useState(currentShop?.whatsappPhoneNumberId || '');
  const [whatsappVerifyToken, setWhatsappVerifyToken] = useState(
    currentShop?.whatsappVerifyToken || ''
  );
  const [autoLandOrders, setAutoLandOrders] = useState(currentShop?.autoLandOnlineOrders !== false);
  const [integrationInfo, setIntegrationInfo] = useState<{
    shopKey: string;
    webhookUrl: string;
    whatsappWebhookUrl: string;
    publicMenuUrl: string;
    embedSnippet: string;
  } | null>(null);
  const [savingIntegration, setSavingIntegration] = useState(false);
  const [waTestText, setWaTestText] = useState(
    '2x Classic Burger\nName: Test Customer\nPhone: 03001234567\nAddress: Model Town, Lahore\nType: delivery'
  );
  const [testingWa, setTestingWa] = useState(false);

  // Android APK update publisher state
  const [relVersionCode, setRelVersionCode] = useState<string>(
    String((latestAndroidRelease?.versionCode || CURRENT_POS_APK_VERSION_CODE) + 1)
  );
  const [relVersionName, setRelVersionName] = useState<string>(
    latestAndroidRelease?.versionName || '1.2.0'
  );
  const [relApkUrl, setRelApkUrl] = useState<string>(latestAndroidRelease?.apkUrl || '');
  const [relNotes, setRelNotes] = useState<string>(
    latestAndroidRelease?.releaseNotes ||
      'Bug fixes, improved dark-fill logo thermal printing & zero-data-loss backup sync.'
  );
  const [relMandatory, setRelMandatory] = useState<boolean>(
    Boolean(latestAndroidRelease?.mandatory)
  );
  const [publishingRelease, setPublishingRelease] = useState(false);
  const [liveRelease, setLiveRelease] = useState<AndroidReleaseManifest | null>(
    latestAndroidRelease ?? null
  );

  const computedExpiry = useMemo(() => {
    if (durationPreset === '30d') return addDaysIso(30);
    if (durationPreset === '90d') return addDaysIso(90);
    if (durationPreset === '365d') return addDaysIso(365);
    if (durationPreset === 'lifetime') return '2099-12-31';
    return customExpiry;
  }, [durationPreset, customExpiry]);

  const loadKeys = async () => {
    if (!cloudUser || !isProvider) return;
    setLoading(true);
    setErrorMsg('');
    try {
      const list = await fetchAllIssuedLicenses(cloudUser);
      setLicenses(list);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load license registry.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (cloudUser && isProvider) {
      void loadKeys();
      void fetchLatestAndroidRelease().then((rel) => {
        if (rel) {
          setLiveRelease(rel);
          setRelVersionCode(String(Math.max(rel.versionCode + 1, CURRENT_POS_APK_VERSION_CODE + 1)));
          setRelVersionName(rel.versionName);
          setRelApkUrl(rel.apkUrl);
          setRelNotes(rel.releaseNotes || '');
          setRelMandatory(rel.mandatory);
        }
      });
    } else {
      setLicenses([]);
    }
  }, [cloudUser?.uid, isProvider]);

  useEffect(() => {
    if (!isProvider || !currentShopId) return;
    setWebsiteAddress(
      currentShop?.websiteAddress || currentShop?.websiteCustomDomain || currentShop?.website || ''
    );
    setWhatsappNumber(
      currentShop?.whatsappBusinessNumber || currentShop?.websiteWhatsapp || currentShop?.phone || ''
    );
    setWhatsappPhoneId(currentShop?.whatsappPhoneNumberId || '');
    setWhatsappVerifyToken(currentShop?.whatsappVerifyToken || '');
    setAutoLandOrders(currentShop?.autoLandOnlineOrders !== false);

    fetch(`/api/integrations/shop-config/${encodeURIComponent(currentShopId)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data?.ok) {
          setIntegrationInfo({
            shopKey: data.shopKey || currentShop?.websiteWebhookToken || '',
            webhookUrl: data.webhookUrl || '',
            whatsappWebhookUrl: data.whatsappWebhookUrl || '',
            publicMenuUrl: data.publicMenuUrl || '',
            embedSnippet: data.embedSnippet || '',
          });
        }
      })
      .catch(() => {
        // Ignore offline/static hosting environments
      });
  }, [isProvider, currentShopId, currentShop]);

  const handleSaveProviderIntegration = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isProvider || !currentShopId) return;
    setSavingIntegration(true);
    setErrorMsg('');
    setStatusMsg('');
    try {
      const cleanAddress = websiteAddress.trim();
      const res = await fetch('/api/integrations/register-shop', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          shopId: currentShopId,
          shopName: currentShopName || currentShop?.name || currentShopId,
          websiteSlug: currentShop?.websiteSlug,
          websiteAddress: cleanAddress,
          websiteCustomDomain: cleanAddress.replace(/^https?:\/\//i, '').replace(/\/+$/, ''),
          websiteWebhookToken: currentShop?.websiteWebhookToken,
          whatsappBusinessNumber: whatsappNumber.trim(),
          whatsappPhoneNumberId: whatsappPhoneId.trim(),
          whatsappVerifyToken: whatsappVerifyToken.trim(),
          autoLandOnlineOrders: autoLandOrders,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || 'Failed to register shop website integration.');
      }
      setIntegrationInfo({
        shopKey: data.shopKey,
        webhookUrl: data.webhookUrl,
        whatsappWebhookUrl: data.whatsappWebhookUrl,
        publicMenuUrl: data.publicMenuUrl,
        embedSnippet: data.embedSnippet || '',
      });
      onUpdateShopIntegration?.({
        websiteAddress: cleanAddress || undefined,
        websiteCustomDomain: cleanAddress
          ? cleanAddress.replace(/^https?:\/\//i, '').replace(/\/+$/, '')
          : undefined,
        website: cleanAddress || currentShop?.website,
        websiteWebhookToken: data.shopKey,
        whatsappBusinessNumber: whatsappNumber.trim() || undefined,
        websiteWhatsapp: whatsappNumber.trim() || currentShop?.websiteWhatsapp,
        whatsappPhoneNumberId: whatsappPhoneId.trim() || undefined,
        whatsappVerifyToken: whatsappVerifyToken.trim() || undefined,
        autoLandOnlineOrders: autoLandOrders,
      });
      playPosBeep('settle');
      setStatusMsg(
        `Connected "${currentShopName || currentShopId}" website address & WhatsApp auto-orders directly to POS.`
      );
    } catch (err) {
      playPosBeep('error');
      setErrorMsg(err instanceof Error ? err.message : 'Unable to save website integration.');
    } finally {
      setSavingIntegration(false);
    }
  };

  const handleSimulateWhatsAppOrder = async () => {
    if (!isProvider || !currentShopId || !waTestText.trim()) return;
    setTestingWa(true);
    setErrorMsg('');
    setStatusMsg('');
    try {
      const res = await fetch('/api/integrations/whatsapp/simulate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          shopId: currentShopId,
          message: waTestText.trim(),
          customerPhone: whatsappNumber.trim() || '+923001234567',
        }),
      });
      const data = await res.json();
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || 'Could not simulate WhatsApp order.');
      }
      playPosBeep('web_order');
      setStatusMsg(
        `WhatsApp order queued (${data.order?.items?.length || 0} item(s)) — auto-landing into POS & Kitchen now!`
      );
    } catch (err) {
      playPosBeep('error');
      setErrorMsg(err instanceof Error ? err.message : 'WhatsApp order simulation failed.');
    } finally {
      setTestingWa(false);
    }
  };

  const handleCopy = (id: string, value: string) => {
    if (!navigator.clipboard) return;
    playPosBeep('tap');
    void navigator.clipboard.writeText(value);
    setCopiedId(id);
    setTimeout(() => setCopiedId(''), 2000);
  };

  const handleIssueKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cloudUser || !isProvider) return;
    setErrorMsg('');
    setStatusMsg('');
    if (bindMode === 'specific' && !assignedShopId.trim()) {
      setErrorMsg('Enter a Shop ID (e.g. SHOP-LHR-01) or switch binding to Any 1 Shop.');
      return;
    }
    if (!shopLabel.trim()) {
      setErrorMsg('Enter the client Shop Name so the customer can sign in with Shop Name + Key.');
      return;
    }
    const cleanNewEmail = newKeyEmail.trim().toLowerCase();
    if (cleanNewEmail) {
      const conflictLic = licenses.find(
        (l) => (l.assignedEmail || '').trim().toLowerCase() === cleanNewEmail
      );
      const conflictShop = shops.find(
        (s) =>
          s.shop_id !== assignedShopId.trim().toUpperCase() &&
          (s.emailBackupConnectedEmail || '').trim().toLowerCase() === cleanNewEmail
      );
      if (conflictLic || conflictShop) {
        setErrorMsg(
          `Email "${cleanNewEmail}" is already used by "${
            conflictLic?.shopLabel || conflictLic?.assignedShopId || conflictShop?.name
          }". Every shop must have a different Gmail account.`
        );
        return;
      }
    }

    setIssuing(true);
    try {
      const targetShop = bindMode === 'specific' ? assignedShopId.trim().toUpperCase() : '*';
      const created = await issueShopLicenseKey({
        adminUser: cloudUser,
        assignedShopId: targetShop,
        shopLabel: shopLabel.trim(),
        assignedEmail: cleanNewEmail || undefined,
        plan,
        expiresAt: computedExpiry,
      });
      if (cleanNewEmail && targetShop !== '*' && onBindShopEmail) {
        onBindShopEmail(targetShop, cleanNewEmail);
      }
      playPosBeep('settle');
      setNewlyIssuedKey({
        licenseKey: created.licenseKey,
        shopLabel: shopLabel.trim(),
        assignedShopId: targetShop,
        assignedEmail: cleanNewEmail || undefined,
        expiresAt: computedExpiry,
        plan,
      });
      setNewKeyEmail('');
      setStatusMsg(
        `Issued new license key ${created.licenseKey} for "${shopLabel.trim()}"${
          cleanNewEmail ? ` · Backup Email: ${cleanNewEmail}` : ''
        }`
      );
      await loadKeys();
    } catch (err) {
      playPosBeep('error');
      setErrorMsg(err instanceof Error ? err.message : 'Failed to issue license key.');
    } finally {
      setIssuing(false);
    }
  };

  const checkShopEmailConflict = (
    email: string,
    ignoreKeyHash?: string,
    ignoreShopId?: string
  ): string | null => {
    const clean = email.trim().toLowerCase();
    if (!clean) return null;
    const licDup = licenses.find(
      (l) =>
        l.keyHash !== ignoreKeyHash &&
        (!ignoreShopId ||
          (l.activatedShopId !== ignoreShopId && l.assignedShopId !== ignoreShopId)) &&
        (l.assignedEmail || '').trim().toLowerCase() === clean
    );
    if (licDup) {
      return `"${clean}" is already assigned to "${licDup.shopLabel || licDup.activatedShopId || licDup.assignedShopId}".`;
    }
    const localDup = shops.find(
      (s) =>
        s.shop_id !== ignoreShopId &&
        (s.emailBackupConnectedEmail || '').trim().toLowerCase() === clean
    );
    if (localDup) {
      return `"${clean}" is already connected to "${localDup.name}" (${localDup.shop_id}).`;
    }
    return null;
  };

  const handleSaveShopMail = async (params: {
    rowKey: string;
    email: string;
    keyHash?: string;
    shopId?: string;
    shopTitle: string;
  }) => {
    if (!cloudUser || !isProvider) return;
    const clean = params.email.trim().toLowerCase();
    if (clean && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) {
      playPosBeep('error');
      setErrorMsg('Enter a valid Gmail / email address (example: shop1@gmail.com).');
      return;
    }
    const conflict = checkShopEmailConflict(clean, params.keyHash, params.shopId);
    if (conflict) {
      playPosBeep('error');
      setErrorMsg(`Duplicate Email Blocked: ${conflict} Every shop needs a different Gmail.`);
      return;
    }

    setSavingMailKey(params.rowKey);
    setErrorMsg('');
    setStatusMsg('');
    try {
      if (params.keyHash) {
        await updateLicenseAssignedEmail(cloudUser, params.keyHash, clean);
        await loadKeys();
      }
      if (params.shopId && onBindShopEmail) {
        onBindShopEmail(params.shopId, clean);
      }
      playPosBeep('settle');
      setStatusMsg(
        clean
          ? `Bound dedicated backup Gmail "${clean}" to "${params.shopTitle}".`
          : `Cleared backup Gmail assignment for "${params.shopTitle}".`
      );
    } catch (err) {
      playPosBeep('error');
      setErrorMsg(err instanceof Error ? err.message : 'Unable to save per-shop email.');
    } finally {
      setSavingMailKey('');
    }
  };

  const handleAuthorizeLocalShopMail = async (shop: ShopRegistryEntry, hintEmail?: string) => {
    const cleanHint = (hintEmail || shop.emailBackupConnectedEmail || '').trim().toLowerCase();
    setSavingMailKey(`auth_${shop.shop_id}`);
    setErrorMsg('');
    setStatusMsg('');
    try {
      const { user, accessToken } = await ensureGmailAccessToken(true, cleanHint || undefined);
      const verifiedEmail = (
        await fetchGmailProfileEmail(accessToken).catch(() => user.email || cleanHint)
      )
        .trim()
        .toLowerCase();
      if (!verifiedEmail) {
        throw new Error('Could not read Gmail address from Google authorization.');
      }
      const conflict = checkShopEmailConflict(verifiedEmail, undefined, shop.shop_id);
      if (conflict) {
        throw new Error(
          `Duplicate Email Blocked: ${conflict} Choose a separate Gmail account for "${shop.name}".`
        );
      }
      onBindShopEmail?.(shop.shop_id, verifiedEmail);
      setShopMailDrafts((prev) => ({ ...prev, [`shop_${shop.shop_id}`]: verifiedEmail }));
      playPosBeep('settle');
      setStatusMsg(
        `Authorized & connected "${verifiedEmail}" for "${shop.name}" (${shop.shop_id}). Note: if your active Google session switched away from Master Provider, sign back in as ${cloudUser?.email || 'Master Provider'} when issuing more keys.`
      );
    } catch (err) {
      playPosBeep('error');
      setErrorMsg(err instanceof Error ? err.message : 'Gmail authorization failed.');
    } finally {
      setSavingMailKey('');
    }
  };

  const handleToggleStatus = async (lic: IssuedLicenseAdminView) => {
    if (!cloudUser || !isProvider) return;
    setBusyHash(lic.keyHash);
    setErrorMsg('');
    try {
      const next = lic.status === 'active' ? 'revoked' : 'active';
      await updateLicenseStatus(cloudUser, lic.keyHash, next);
      playPosBeep('tap');
      await loadKeys();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed updating license status.');
    } finally {
      setBusyHash('');
    }
  };

  const handleUnbind = async (lic: IssuedLicenseAdminView) => {
    if (!cloudUser || !isProvider) return;
    setBusyHash(lic.keyHash);
    setErrorMsg('');
    try {
      await unbindLicenseShop(cloudUser, lic.keyHash);
      playPosBeep('tap');
      setStatusMsg(`Unbound ${lic.licenseKey} so it can be activated on a new shop.`);
      await loadKeys();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed unbinding license.');
    } finally {
      setBusyHash('');
    }
  };

  const handleExtendOneYear = async (lic: IssuedLicenseAdminView) => {
    if (!cloudUser || !isProvider) return;
    setBusyHash(lic.keyHash);
    setErrorMsg('');
    try {
      const nextExp = addDaysIso(365);
      await extendLicenseExpiry(cloudUser, lic.keyHash, nextExp);
      playPosBeep('add');
      setStatusMsg(`Extended ${lic.licenseKey} through ${nextExp}.`);
      await loadKeys();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed extending license.');
    } finally {
      setBusyHash('');
    }
  };

  const handleDelete = async (lic: IssuedLicenseAdminView) => {
    if (!cloudUser || !isProvider) return;
    setBusyHash(lic.keyHash);
    setErrorMsg('');
    try {
      await deleteIssuedLicense(cloudUser, lic.keyHash);
      playPosBeep('error');
      await loadKeys();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed deleting license.');
    } finally {
      setBusyHash('');
    }
  };

  const filtered = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    if (!q) return licenses;
    return licenses.filter(
      (l) =>
        l.licenseKey.toLowerCase().includes(q) ||
        (l.shopLabel && l.shopLabel.toLowerCase().includes(q)) ||
        l.assignedShopId.toLowerCase().includes(q) ||
        l.activatedShopId.toLowerCase().includes(q)
    );
  }, [licenses, filterText]);

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-md flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Master Provider License Portal"
    >
      <div className="w-full max-w-5xl max-h-[92vh] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-[26px] shadow-2xl flex flex-col overflow-hidden">
        {/* Top Header */}
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="h-10 w-10 rounded-xl bg-slate-900 dark:bg-blue-600 text-white flex items-center justify-center shrink-0">
              <KeyRound className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h2 className="text-base font-extrabold text-slate-900 dark:text-white truncate">
                Master Provider Admin · trivoxsolutions.online
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                Only the Master Provider Admin can issue license keys, bind client website addresses, and configure WhatsApp auto-orders
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {cloudUser ? (
              <button
                type="button"
                onClick={() => void signOutCloud()}
                className="h-9 px-3.5 rounded-full border border-slate-300 dark:border-slate-700 text-xs font-bold text-slate-700 dark:text-slate-200 flex items-center gap-1.5"
              >
                <LogOut className="h-3.5 w-3.5" />
                <span>{isProvider ? 'Provider Admin · Sign Out' : 'Switch Account'}</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setErrorMsg('');
                  void signInWithGooglePopup().catch((err) => {
                    playPosBeep('error');
                    setErrorMsg(formatCloudAuthError(err));
                  });
                }}
                className="h-9 px-4 rounded-full bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold flex items-center gap-1.5"
              >
                <LogIn className="h-3.5 w-3.5" />
                <span>Provider Admin Login</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                playPosBeep('tap');
                onClose();
              }}
              aria-label="Close License Portal"
              className="h-9 w-9 rounded-full border border-slate-200 dark:border-slate-700 flex items-center justify-center text-slate-600 dark:text-slate-300"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto pos-scroll p-6 space-y-5">
          {!cloudUser ? (
            <div className="rounded-2xl border border-slate-200 dark:border-slate-800 p-8 text-center space-y-4 max-w-lg mx-auto my-6">
              <ShieldCheck className="h-10 w-10 text-blue-600 mx-auto" />
              <h3 className="text-lg font-extrabold text-slate-900 dark:text-white">
                Master Provider Admin Login
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                Login with the Master Provider Admin email to issue new shop license keys, lock keys to a specific Shop ID, or revoke access remotely.
              </p>
              <button
                type="button"
                onClick={() => {
                  setErrorMsg('');
                  void signInWithGooglePopup().catch((err) => {
                    playPosBeep('error');
                    setErrorMsg(formatCloudAuthError(err));
                  });
                }}
                className="h-11 px-6 rounded-full bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold inline-flex items-center gap-2"
              >
                <LogIn className="h-4 w-4" />
                <span>Login with Master Provider Email</span>
              </button>
            </div>
          ) : !isProvider ? (
            <div className="rounded-2xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 p-8 text-center space-y-3 max-w-lg mx-auto my-6">
              <ShieldAlert className="h-10 w-10 text-rose-600 mx-auto" />
              <h3 className="text-base font-extrabold text-rose-800 dark:text-rose-200">
                Master Provider Admin Access Only
              </h3>
              <p className="text-xs text-rose-700 dark:text-rose-300 leading-relaxed">
                The current account is not authorized as Master Provider Admin. Sign out and log in with the Master Provider Admin email to mint or revoke shop license keys.
              </p>
              <button
                type="button"
                onClick={() => void signOutCloud()}
                className="h-10 px-5 rounded-full bg-rose-600 text-white text-xs font-bold"
              >
                Sign Out &amp; Login with Provider Email
              </button>
            </div>
          ) : (
            <>
              {isProvider && (
                <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 dark:border-slate-800 pb-3">
                  <button
                    type="button"
                    onClick={() => {
                      playPosBeep('tap');
                      setPortalTab('licenses');
                    }}
                    className={`h-9 px-4 rounded-full text-xs font-bold flex items-center gap-1.5 ${
                      portalTab === 'licenses'
                        ? 'bg-blue-600 text-white'
                        : 'border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                    }`}
                  >
                    <KeyRound className="h-3.5 w-3.5" />
                    <span>1. License Keys</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      playPosBeep('tap');
                      setPortalTab('integrations');
                    }}
                    className={`h-9 px-4 rounded-full text-xs font-bold flex items-center gap-1.5 ${
                      portalTab === 'integrations'
                        ? 'bg-blue-600 text-white'
                        : 'border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                    }`}
                  >
                    <Globe className="h-3.5 w-3.5" />
                    <span>2. Website Address &amp; WhatsApp Auto-Orders</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      playPosBeep('tap');
                      setPortalTab('updates');
                    }}
                    className={`h-9 px-4 rounded-full text-xs font-bold flex items-center gap-1.5 ${
                      portalTab === 'updates'
                        ? 'bg-blue-600 text-white'
                        : 'border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                    }`}
                  >
                    <Smartphone className="h-3.5 w-3.5" />
                    <span>3. POS APK Updates</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      playPosBeep('tap');
                      setPortalTab('shop_mail');
                    }}
                    className={`h-9 px-4 rounded-full text-xs font-bold flex items-center gap-1.5 ${
                      portalTab === 'shop_mail'
                        ? 'bg-blue-600 text-white'
                        : 'border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                    }`}
                  >
                    <Mail className="h-3.5 w-3.5" />
                    <span>4. Shop Mail (Per-Shop Gmail)</span>
                  </button>
                  {onOpenWebsiteSetup && (
                    <button
                      type="button"
                      onClick={() => {
                        playPosBeep('tap');
                        onClose();
                        onOpenWebsiteSetup();
                      }}
                      className="h-9 px-4 rounded-full border border-emerald-300 dark:border-emerald-700 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 text-xs font-bold flex items-center gap-1.5 ml-auto"
                    >
                      <Link2 className="h-3.5 w-3.5" />
                      <span>Storefront &amp; QR Designer</span>
                    </button>
                  )}
                </div>
              )}

              {errorMsg && (
                <div className="rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/50 px-4 py-3 text-xs font-semibold text-rose-700 dark:text-rose-300">
                  {errorMsg}
                  <AuthDomainFixHint message={errorMsg} />
                </div>
              )}
              {statusMsg && (
                <div className="rounded-xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/50 px-4 py-3 text-xs font-semibold text-emerald-800 dark:text-emerald-300">
                  {statusMsg}
                </div>
              )}

              {portalTab === 'shop_mail' ? (
                <div className="space-y-4">
                  <div className="rounded-2xl border border-blue-200 dark:border-blue-800 bg-blue-50/70 dark:bg-blue-950/35 p-4 space-y-1">
                    <div className="text-xs font-extrabold uppercase tracking-wider text-blue-900 dark:text-blue-200 flex items-center gap-2">
                      <Mail className="h-4 w-4" />
                      <span>Per-Shop Dedicated Gmail Backup Binding</span>
                    </div>
                    <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">
                      Every shop uses a <strong>unique, separate Gmail account</strong> for WhatsApp-style auto-backups and cross-device restores. Duplicate emails across shops are automatically blocked so Shop A backups never mix with Shop B.
                    </p>
                  </div>

                  {/* Cloud Issued Shop Licenses */}
                  <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950/40 p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-xs font-extrabold text-slate-800 dark:text-slate-100">
                        Cloud Licensed Shops ({licenses.length})
                      </h3>
                      <button
                        type="button"
                        onClick={() => void loadKeys()}
                        className="h-8 px-3 rounded-full border border-slate-300 dark:border-slate-700 text-[11px] font-bold flex items-center gap-1"
                      >
                        <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
                        <span>Refresh</span>
                      </button>
                    </div>

                    {licenses.length === 0 ? (
                      <div className="py-5 text-center text-xs text-slate-500">
                        No cloud shop license keys issued yet.
                      </div>
                    ) : (
                      <div className="space-y-2.5">
                        {licenses.map((lic) => {
                          const rowKey = `lic_${lic.keyHash}`;
                          const linkedShopId =
                            lic.activatedShopId ||
                            (lic.assignedShopId !== '*' ? lic.assignedShopId : '');
                          const localMatch = linkedShopId
                            ? shops.find((s) => s.shop_id === linkedShopId)
                            : undefined;
                          const effectiveEmail =
                            lic.assignedEmail || localMatch?.emailBackupConnectedEmail || '';
                          const draftVal =
                            shopMailDrafts[rowKey] !== undefined
                              ? shopMailDrafts[rowKey]
                              : effectiveEmail;

                          return (
                            <div
                              key={lic.keyHash}
                              className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/75 dark:bg-slate-900/60 p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                            >
                              <div className="min-w-0 space-y-0.5">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="text-xs font-extrabold text-slate-900 dark:text-white">
                                    {lic.shopLabel || linkedShopId || 'Unnamed Shop'}
                                  </span>
                                  <span className="font-mono text-[10.5px] text-slate-500">
                                    {lic.keyPreview}
                                  </span>
                                  {linkedShopId && (
                                    <span className="font-mono text-[10.5px] text-blue-600 dark:text-blue-400">
                                      · {linkedShopId}
                                    </span>
                                  )}
                                </div>
                                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                                  {effectiveEmail ? (
                                    <span className="text-emerald-700 dark:text-emerald-400 font-semibold">
                                      Bound Mail: {effectiveEmail}
                                    </span>
                                  ) : (
                                    <span>No backup Gmail bound yet</span>
                                  )}
                                </div>
                              </div>

                              <div className="flex flex-wrap items-center gap-2 shrink-0">
                                <input
                                  type="email"
                                  value={draftVal}
                                  onChange={(e) =>
                                    setShopMailDrafts((prev) => ({
                                      ...prev,
                                      [rowKey]: e.target.value,
                                    }))
                                  }
                                  placeholder="shopname@gmail.com"
                                  className="h-9 w-56 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-xs font-mono text-slate-900 dark:text-white"
                                />
                                <button
                                  type="button"
                                  disabled={savingMailKey === rowKey}
                                  onClick={() =>
                                    void handleSaveShopMail({
                                      rowKey,
                                      email: draftVal,
                                      keyHash: lic.keyHash,
                                      shopId: linkedShopId || undefined,
                                      shopTitle: lic.shopLabel || linkedShopId || lic.keyPreview,
                                    })
                                  }
                                  className="h-9 px-3.5 rounded-full bg-blue-600 hover:bg-blue-700 text-white text-[11px] font-bold whitespace-nowrap disabled:opacity-60"
                                >
                                  {savingMailKey === rowKey ? 'Saving...' : 'Bind Shop Mail'}
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {/* Local Terminal Shops (Direct OAuth Authorize + Sync) */}
                  <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950/40 p-4 space-y-3">
                    <div>
                      <h3 className="text-xs font-extrabold text-slate-800 dark:text-slate-100">
                        Shops on This Terminal ({shops.length})
                      </h3>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        Bind or directly authorize each shop&apos;s own Google account on this device.
                      </p>
                    </div>
                    <div className="space-y-2.5">
                      {shops.map((s) => {
                        const rowKey = `shop_${s.shop_id}`;
                        const draftVal =
                          shopMailDrafts[rowKey] !== undefined
                            ? shopMailDrafts[rowKey]
                            : s.emailBackupConnectedEmail || '';
                        return (
                          <div
                            key={s.shop_id}
                            className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/75 dark:bg-slate-900/60 p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                          >
                            <div className="min-w-0 space-y-0.5">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-xs font-extrabold text-slate-900 dark:text-white">
                                  {s.name}
                                </span>
                                <span className="font-mono text-[10.5px] text-slate-500">
                                  {s.shop_id}
                                </span>
                                {s.shop_id === currentShopId && (
                                  <span className="text-[10px] font-bold uppercase text-blue-600 dark:text-blue-400">
                                    Active Shop
                                  </span>
                                )}
                              </div>
                              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                                {s.emailBackupConnectedEmail ? (
                                  <span className="text-emerald-700 dark:text-emerald-400 font-semibold">
                                    Connected: {s.emailBackupConnectedEmail}
                                  </span>
                                ) : (
                                  <span>No shop Gmail connected yet</span>
                                )}
                              </div>
                            </div>

                            <div className="flex flex-wrap items-center gap-2 shrink-0">
                              <input
                                type="email"
                                value={draftVal}
                                onChange={(e) =>
                                  setShopMailDrafts((prev) => ({
                                    ...prev,
                                    [rowKey]: e.target.value,
                                  }))
                                }
                                placeholder="dedicated.shop@gmail.com"
                                className="h-9 w-52 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-xs font-mono text-slate-900 dark:text-white"
                              />
                              <button
                                type="button"
                                disabled={savingMailKey === rowKey}
                                onClick={() =>
                                  void handleSaveShopMail({
                                    rowKey,
                                    email: draftVal,
                                    shopId: s.shop_id,
                                    shopTitle: s.name,
                                  })
                                }
                                className="h-9 px-3 rounded-full border border-slate-300 dark:border-slate-700 text-[11px] font-bold"
                              >
                                Save Email
                              </button>
                              <button
                                type="button"
                                disabled={savingMailKey === `auth_${s.shop_id}`}
                                onClick={() => void handleAuthorizeLocalShopMail(s, draftVal)}
                                className="h-9 px-3.5 rounded-full bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold flex items-center gap-1 whitespace-nowrap disabled:opacity-60"
                              >
                                <Mail className="h-3 w-3" />
                                <span>
                                  {savingMailKey === `auth_${s.shop_id}`
                                    ? 'Authorizing...'
                                    : 'Connect Google'}
                                </span>
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>
              ) : portalTab === 'updates' ? (
                <div className="space-y-4">
                  <form
                    onSubmit={async (e) => {
                      e.preventDefault();
                      if (!cloudUser || !isProvider) return;
                      setPublishingRelease(true);
                      setErrorMsg('');
                      setStatusMsg('');
                      setApkVerifyNote('');
                      try {
                        const urlCheck = validateAndNormalizeApkUrl(relApkUrl);
                        if (!urlCheck.valid) {
                          throw new Error(urlCheck.error || 'Enter a valid direct .apk URL.');
                        }
                        const binCheck = await verifyRemoteApkBinary(urlCheck.normalizedUrl);
                        if (!binCheck.ok) {
                          throw new Error(
                            binCheck.error ||
                              'APK download URL failed binary check (would cause Corrupt File error on Android).'
                          );
                        }
                        const cleanApkUrl = binCheck.normalizedUrl || urlCheck.normalizedUrl;
                        setRelApkUrl(cleanApkUrl);
                        const codeNum = Math.max(1, Math.round(Number(relVersionCode) || 1));
                        await publishAndroidRelease(
                          {
                            versionCode: codeNum,
                            versionName: relVersionName.trim() || '1.0.0',
                            apkUrl: cleanApkUrl,
                            releaseNotes: relNotes.trim(),
                            mandatory: relMandatory,
                          },
                          cloudUser
                        );
                        const published: AndroidReleaseManifest = {
                          releaseId: 'androidRelease',
                          versionCode: codeNum,
                          versionName: relVersionName.trim() || '1.0.0',
                          apkUrl: cleanApkUrl,
                          releaseNotes: relNotes.trim(),
                          mandatory: relMandatory,
                          updatedByUid: cloudUser.uid,
                          updatedAtMs: Date.now(),
                        };
                        setLiveRelease(published);
                        onAndroidReleasePublished?.(published);
                        playPosBeep('settle');
                        setStatusMsg(
                          `Published POS APK v${published.versionName} (Code ${published.versionCode})${
                            binCheck.isValidApkZip ? ' · Verified valid signed .apk binary' : ''
                          }. All connected terminals can update over ${ANDROID_APPLICATION_ID} with zero data loss.`
                        );
                      } catch (err) {
                        playPosBeep('error');
                        setErrorMsg(
                          err instanceof Error ? err.message : 'Unable to publish Android APK release.'
                        );
                      } finally {
                        setPublishingRelease(false);
                      }
                    }}
                    className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-4 space-y-4"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-800 dark:text-slate-100">
                          Publish Data-Safe POS APK Update ({ANDROID_APPLICATION_ID})
                        </h3>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">
                          Current bundled terminal build: v{CURRENT_POS_APK_VERSION_NAME} (Code {CURRENT_POS_APK_VERSION_CODE}). Uses direct signed .apk verification so Android never gets a corrupt .zip or HTML page.
                        </p>
                      </div>
                      {liveRelease && (
                        <span className="font-mono text-[11px] px-2.5 py-1 rounded-full bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 font-bold">
                          Live: v{liveRelease.versionName} (Code {liveRelease.versionCode})
                        </span>
                      )}
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                      <div>
                        <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                          Version Code (Integer) *
                        </label>
                        <input
                          type="number"
                          min={1}
                          required
                          value={relVersionCode}
                          onChange={(e) => setRelVersionCode(e.target.value)}
                          className="w-full h-10 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs font-mono text-slate-900 dark:text-white"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                          Version Name *
                        </label>
                        <input
                          type="text"
                          required
                          value={relVersionName}
                          onChange={(e) => setRelVersionName(e.target.value)}
                          placeholder="1.2.0"
                          className="w-full h-10 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs font-mono text-slate-900 dark:text-white"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                          Direct Signed APK URL (HTTPS .apk) *
                        </label>
                        <div className="flex gap-1.5">
                          <input
                            type="url"
                            required
                            value={relApkUrl}
                            onChange={(e) => {
                              setRelApkUrl(e.target.value);
                              setApkVerifyNote('');
                            }}
                            placeholder="https://github.com/.../releases/latest/download/TrivoxPOS-signed.apk"
                            className="flex-1 h-10 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs font-mono text-slate-900 dark:text-white"
                          />
                          <button
                            type="button"
                            disabled={verifyingApk || !relApkUrl.trim()}
                            onClick={async () => {
                              setVerifyingApk(true);
                              setErrorMsg('');
                              setApkVerifyNote('');
                              const res = await verifyRemoteApkBinary(relApkUrl);
                              setVerifyingApk(false);
                              if (!res.ok) {
                                playPosBeep('error');
                                setErrorMsg(res.error || 'APK URL failed integrity check.');
                                return;
                              }
                              setRelApkUrl(res.normalizedUrl);
                              playPosBeep('add');
                              setApkVerifyNote(
                                res.isValidApkZip
                                  ? `Verified genuine .apk binary header${
                                      res.contentLength
                                        ? ` (${(res.contentLength / (1024 * 1024)).toFixed(1)} MB)`
                                        : ''
                                    }.`
                                  : res.warning || 'URL format valid (https .apk).'
                              );
                            }}
                            className="h-10 px-3 rounded-xl border border-slate-300 dark:border-slate-700 text-[11px] font-bold whitespace-nowrap"
                          >
                            {verifyingApk ? 'Checking...' : 'Verify .apk'}
                          </button>
                        </div>
                      </div>
                    </div>

                    {apkVerifyNote && (
                      <div className="rounded-xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 px-3 py-2 text-[11px] font-semibold text-emerald-800 dark:text-emerald-300">
                        {apkVerifyNote}
                      </div>
                    )}

                    <div>
                      <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                        What&apos;s New (Release Notes)
                      </label>
                      <textarea
                        rows={3}
                        value={relNotes}
                        onChange={(e) => setRelNotes(e.target.value)}
                        className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 p-3 text-xs text-slate-900 dark:text-white"
                      />
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <label className="flex items-center gap-2 text-xs font-bold text-slate-700 dark:text-slate-200 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={relMandatory}
                          onChange={(e) => setRelMandatory(e.target.checked)}
                          className="h-4 w-4 rounded border-slate-300"
                        />
                        <span>Mark as Important / Required POS Update</span>
                      </label>

                      <button
                        type="submit"
                        disabled={publishingRelease}
                        className="h-10 px-5 rounded-full bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold flex items-center gap-1.5 disabled:opacity-60"
                      >
                        <UploadCloud className="h-4 w-4" />
                        <span>{publishingRelease ? 'Publishing...' : 'Publish POS APK Update'}</span>
                      </button>
                    </div>
                  </form>
                </div>
              ) : portalTab === 'integrations' ? (
                <div className="space-y-5">
                  <form
                    onSubmit={handleSaveProviderIntegration}
                    className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-4 space-y-4"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-800 dark:text-slate-100">
                          Bind External Website Address &amp; WhatsApp to {currentShopName || currentShopId}
                        </h3>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">
                          Hidden from regular POS staff. Orders placed on the bound website address or WhatsApp auto-land directly in POS &amp; Kitchen KDS.
                        </p>
                      </div>
                      <span className="font-mono text-[11px] px-2.5 py-1 rounded-full bg-slate-200 dark:bg-slate-800 font-bold">
                        {currentShopId || 'No Active Shop'}
                      </span>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                          Client Website Address (URL) *
                        </label>
                        <input
                          type="text"
                          value={websiteAddress}
                          onChange={(e) => setWebsiteAddress(e.target.value)}
                          placeholder="https://orders.clientbakery.com"
                          className="w-full h-10 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs font-mono text-slate-900 dark:text-white"
                        />
                      </div>

                      <div>
                        <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                          WhatsApp Business Number
                        </label>
                        <input
                          type="text"
                          value={whatsappNumber}
                          onChange={(e) => setWhatsappNumber(e.target.value)}
                          placeholder="+923001234567"
                          className="w-full h-10 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs font-mono text-slate-900 dark:text-white"
                        />
                      </div>

                      <div>
                        <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                          Meta WhatsApp Phone Number ID (Cloud API)
                        </label>
                        <input
                          type="text"
                          value={whatsappPhoneId}
                          onChange={(e) => setWhatsappPhoneId(e.target.value)}
                          placeholder="e.g. 412987654321098"
                          className="w-full h-10 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs font-mono text-slate-900 dark:text-white"
                        />
                      </div>

                      <div>
                        <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                          WhatsApp Webhook Verify Token
                        </label>
                        <input
                          type="text"
                          value={whatsappVerifyToken}
                          onChange={(e) => setWhatsappVerifyToken(e.target.value)}
                          placeholder="Matches WHATSAPP_VERIFY_TOKEN or per-shop token"
                          className="w-full h-10 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs font-mono text-slate-900 dark:text-white"
                        />
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                      <label className="flex items-center gap-2 text-xs font-bold text-slate-700 dark:text-slate-200 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={autoLandOrders}
                          onChange={(e) => setAutoLandOrders(e.target.checked)}
                          className="h-4 w-4 rounded border-slate-300"
                        />
                        <span>Auto-land incoming Website &amp; WhatsApp orders directly into POS &amp; Kitchen KOT</span>
                      </label>

                      <button
                        type="submit"
                        disabled={savingIntegration || !currentShopId}
                        className="h-10 px-5 rounded-full bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold flex items-center gap-1.5 disabled:opacity-60"
                      >
                        <Globe className="h-4 w-4" />
                        <span>{savingIntegration ? 'Connecting...' : 'Save & Connect Address + WhatsApp'}</span>
                      </button>
                    </div>
                  </form>

                  {integrationInfo && (
                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-3 bg-white dark:bg-slate-950/40">
                        <div className="flex items-center gap-2 text-xs font-extrabold text-slate-900 dark:text-white">
                          <Code2 className="h-4 w-4 text-blue-600" />
                          <span>Generated Website Webhook &amp; Key</span>
                        </div>

                        {[
                          { id: 'wh-url', label: 'Website Order Webhook (POST)', val: integrationInfo.webhookUrl },
                          { id: 'wh-key', label: 'Shop API Key (X-Trivox-Shop-Key)', val: integrationInfo.shopKey },
                          { id: 'wh-menu', label: 'Public Menu JSON (GET)', val: integrationInfo.publicMenuUrl },
                          { id: 'wa-cb', label: 'Meta WhatsApp Webhook Callback', val: integrationInfo.whatsappWebhookUrl },
                        ].map((row) => (
                          <div key={row.id} className="space-y-1">
                            <div className="text-[11px] font-bold text-slate-500">{row.label}</div>
                            <div className="flex items-center gap-1.5">
                              <input
                                type="text"
                                readOnly
                                value={row.val}
                                className="flex-1 h-9 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-2.5 text-[11px] font-mono"
                              />
                              <button
                                type="button"
                                onClick={() => handleCopy(row.id, row.val)}
                                className="h-9 px-3 rounded-lg border border-slate-300 dark:border-slate-700 text-[11px] font-bold flex items-center gap-1"
                              >
                                {copiedId === row.id ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
                                <span>{copiedId === row.id ? 'Copied' : 'Copy'}</span>
                              </button>
                            </div>
                          </div>
                        ))}

                        {integrationInfo.embedSnippet && (
                          <div className="space-y-1 pt-1">
                            <div className="flex items-center justify-between">
                              <span className="text-[11px] font-bold text-slate-500">Website Checkout JS Connector</span>
                              <button
                                type="button"
                                onClick={() => handleCopy('embed-js', integrationInfo.embedSnippet)}
                                className="text-[11px] font-bold text-blue-600 hover:underline flex items-center gap-1"
                              >
                                <Copy className="h-3 w-3" />
                                <span>{copiedId === 'embed-js' ? 'Copied Snippet' : 'Copy Snippet'}</span>
                              </button>
                            </div>
                            <pre className="rounded-xl bg-slate-950 text-slate-100 p-2.5 text-[10px] font-mono overflow-x-auto max-h-36">
                              {integrationInfo.embedSnippet}
                            </pre>
                          </div>
                        )}
                      </div>

                      <div className="rounded-2xl border border-emerald-200 dark:border-emerald-800/70 p-4 space-y-3 bg-emerald-50/40 dark:bg-emerald-950/20">
                        <div className="flex items-center gap-2 text-xs font-extrabold text-emerald-900 dark:text-emerald-200">
                          <MessageCircle className="h-4 w-4 text-emerald-600" />
                          <span>Test WhatsApp Auto-Order Landing</span>
                        </div>
                        <p className="text-[11px] text-slate-600 dark:text-slate-300">
                          Paste a sample customer WhatsApp message matching items in <strong>{currentShopName || currentShopId}</strong>. Submitting pushes it through the live webhook parser straight into POS &amp; Kitchen KDS.
                        </p>
                        <textarea
                          rows={5}
                          value={waTestText}
                          onChange={(e) => setWaTestText(e.target.value)}
                          className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 p-2.5 text-xs font-mono text-slate-900 dark:text-white"
                        />
                        <button
                          type="button"
                          disabled={testingWa || !currentShopId}
                          onClick={() => void handleSimulateWhatsAppOrder()}
                          className="h-10 px-4 rounded-full bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center gap-1.5 disabled:opacity-60"
                        >
                          <Send className="h-3.5 w-3.5" />
                          <span>{testingWa ? 'Sending to POS...' : 'Simulate WhatsApp Customer Order'}</span>
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              ) : (
              <>

              {/* Newly Generated Key Highlight Card */}
              {newlyIssuedKey && (
                <div className="rounded-2xl border-2 border-emerald-500 bg-emerald-50/80 dark:bg-emerald-950/30 p-4 flex flex-wrap items-center justify-between gap-4">
                  <div className="space-y-1">
                    <div className="text-[11px] font-extrabold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
                      Client Login Details Ready ({newlyIssuedKey.shopLabel})
                    </div>
                    <div className="font-mono text-lg sm:text-xl font-black text-slate-900 dark:text-white tracking-wider">
                      {newlyIssuedKey.licenseKey}
                    </div>
                    <div className="text-[11px] text-slate-600 dark:text-slate-300">
                      Shop Name: <strong>{newlyIssuedKey.shopLabel}</strong> · {PLAN_LABELS[newlyIssuedKey.plan]} · Valid until{' '}
                      <strong>{newlyIssuedKey.expiresAt}</strong>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        handleCopy(
                          'new-bundle',
                          `Shop Name: ${newlyIssuedKey.shopLabel}\nLicense Key: ${newlyIssuedKey.licenseKey}`
                        )
                      }
                      className="h-10 px-4 rounded-full bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold flex items-center gap-1.5"
                    >
                      {copiedId === 'new-bundle' ? (
                        <Check className="h-3.5 w-3.5" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                      <span>{copiedId === 'new-bundle' ? 'Copied Login Info' : 'Copy Shop + Key'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleCopy('new-key', newlyIssuedKey.licenseKey)}
                      className="h-10 px-4 rounded-full bg-slate-900 dark:bg-white text-white dark:text-slate-900 text-xs font-bold flex items-center gap-1.5"
                    >
                      {copiedId === 'new-key' ? (
                        <Check className="h-3.5 w-3.5 text-emerald-500" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                      <span>{copiedId === 'new-key' ? 'Copied Key' : 'Copy Key Only'}</span>
                    </button>
                    {onQuickActivateLocalKey && currentShopId && (
                      <button
                        type="button"
                        onClick={() => void onQuickActivateLocalKey(newlyIssuedKey.licenseKey)}
                        className="h-10 px-4 rounded-full bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold"
                      >
                        Activate on {currentShopId} Now
                      </button>
                    )}
                  </div>
                </div>
              )}

              {/* Create New License Key Form */}
              <form
                onSubmit={handleIssueKey}
                className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-4 space-y-4"
              >
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-700 dark:text-slate-200">
                    Issue New Shop License Key
                  </h3>
                  <span className="text-[11px] text-slate-500 dark:text-slate-400">
                    Client signs in using exact Shop Name + License Key
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  <div>
                    <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                      Shop Name (For Client Login) *
                    </label>
                    <input
                      type="text"
                      required
                      value={shopLabel}
                      onChange={(e) => setShopLabel(e.target.value)}
                      placeholder="e.g. Lahore Fried Chicken"
                      maxLength={120}
                      className="w-full h-10 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs font-semibold text-slate-900 dark:text-white"
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                      Shop Binding
                    </label>
                    <select
                      value={bindMode}
                      onChange={(e) => setBindMode(e.target.value as 'any' | 'specific')}
                      className="w-full h-10 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs font-semibold text-slate-900 dark:text-white"
                    >
                      <option value="any">Auto-Lock to This Shop on First Login</option>
                      <option value="specific">Lock to Specific Shop ID</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                      License Tier
                    </label>
                    <select
                      value={plan}
                      onChange={(e) => setPlan(e.target.value as ShopLicensePlan)}
                      className="w-full h-10 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs font-semibold text-slate-900 dark:text-white"
                    >
                      <option value="pro_website">POS + Live Website Pro</option>
                      <option value="standard">POS Counter Standard</option>
                      <option value="enterprise">Enterprise Multi-Branch</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                      Validity ({computedExpiry})
                    </label>
                    <select
                      value={durationPreset}
                      onChange={(e) =>
                        setDurationPreset(
                          e.target.value as '30d' | '90d' | '365d' | 'lifetime' | 'custom'
                        )
                      }
                      className="w-full h-10 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs font-semibold text-slate-900 dark:text-white"
                    >
                      <option value="30d">1 Month (30 Days)</option>
                      <option value="90d">3 Months (90 Days)</option>
                      <option value="365d">1 Year (365 Days)</option>
                      <option value="lifetime">Lifetime (2099)</option>
                      <option value="custom">Custom Expiry Date</option>
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                      Dedicated Shop Backup Gmail (Unique per Shop)
                    </label>
                    <input
                      type="email"
                      value={newKeyEmail}
                      onChange={(e) => setNewKeyEmail(e.target.value)}
                      placeholder="e.g. lahorefriedchicken@gmail.com"
                      maxLength={160}
                      className="w-full h-10 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs font-mono text-slate-900 dark:text-white"
                    />
                  </div>
                  {bindMode === 'specific' && (
                    <div>
                      <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                        Target Shop ID *
                      </label>
                      <input
                        type="text"
                        required
                        value={assignedShopId}
                        onChange={(e) => setAssignedShopId(e.target.value.toUpperCase())}
                        placeholder="e.g. SHOP-LHR-01"
                        className="w-full h-10 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 font-mono text-xs text-slate-900 dark:text-white"
                      />
                    </div>
                  )}
                  {durationPreset === 'custom' && (
                    <div>
                      <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                        Custom Expiry Date
                      </label>
                      <input
                        type="date"
                        value={customExpiry}
                        onChange={(e) => setCustomExpiry(e.target.value)}
                        className="w-full h-10 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 font-mono text-xs text-slate-900 dark:text-white"
                      />
                    </div>
                  )}
                </div>

                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={issuing}
                    className="h-10 px-5 rounded-full bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold flex items-center gap-1.5 disabled:opacity-60"
                  >
                    <Plus className="h-4 w-4" />
                    <span>{issuing ? 'Generating Key...' : 'Generate Shop License Key'}</span>
                  </button>
                </div>
              </form>

              {/* Issued Keys Registry */}
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-xs font-extrabold text-slate-800 dark:text-slate-200">
                    Issued License Keys ({licenses.length})
                  </h3>
                  <div className="flex items-center gap-2">
                    <input
                      type="search"
                      value={filterText}
                      onChange={(e) => setFilterText(e.target.value)}
                      placeholder="Filter key, shop ID, or client..."
                      className="h-9 rounded-full border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 text-xs w-60"
                    />
                    <button
                      type="button"
                      onClick={() => void loadKeys()}
                      className="h-9 px-3 rounded-full border border-slate-300 dark:border-slate-700 text-xs font-bold flex items-center gap-1"
                    >
                      <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
                      <span>Refresh</span>
                    </button>
                  </div>
                </div>

                {loading && licenses.length === 0 ? (
                  <div className="py-8 text-center text-xs text-slate-500">
                    Loading issued license keys...
                  </div>
                ) : filtered.length === 0 ? (
                  <div className="py-8 text-center text-xs text-slate-500 rounded-2xl border border-dashed border-slate-200 dark:border-slate-800">
                    No license keys generated yet. Create your first shop license key above.
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {filtered.map((lic) => {
                      const isRevoked = lic.status !== 'active';
                      const canQuickActivate =
                        Boolean(onQuickActivateLocalKey && currentShopId) &&
                        !isRevoked &&
                        (lic.assignedShopId === '*' || lic.assignedShopId === currentShopId) &&
                        (!lic.activatedShopId || lic.activatedShopId === currentShopId);

                      return (
                        <div
                          key={lic.keyHash}
                          className={`rounded-2xl border p-3.5 flex flex-wrap items-center justify-between gap-3 ${
                            isRevoked
                              ? 'border-rose-200 dark:border-rose-900/60 bg-rose-50/40 dark:bg-rose-950/20'
                              : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950/40'
                          }`}
                        >
                          <div className="space-y-1 min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-mono text-sm font-extrabold text-slate-900 dark:text-white">
                                {lic.licenseKey}
                              </span>
                              <span
                                className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-full ${
                                  lic.status === 'active'
                                    ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
                                    : 'bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300'
                                }`}
                              >
                                {lic.status}
                              </span>
                              <span className="text-[11px] font-semibold text-blue-600 dark:text-blue-400">
                                {PLAN_LABELS[lic.plan]}
                              </span>
                            </div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-x-3 gap-y-0.5">
                              {lic.shopLabel && (
                                <strong className="text-slate-700 dark:text-slate-200">
                                  {lic.shopLabel}
                                </strong>
                              )}
                              <span>
                                Allowed:{' '}
                                <code className="font-mono">
                                  {lic.assignedShopId === '*' ? 'Any 1 Shop' : lic.assignedShopId}
                                </code>
                              </span>
                              <span>
                                Activated Shop:{' '}
                                <strong className="font-mono text-slate-800 dark:text-slate-200">
                                  {lic.activatedShopId || 'Unclaimed'}
                                </strong>
                              </span>
                              {lic.assignedEmail && (
                                <span className="font-mono text-emerald-700 dark:text-emerald-400">
                                  Mail: {lic.assignedEmail}
                                </span>
                              )}
                              <span className="font-mono">Expires: {lic.expiresAt}</span>
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                            {lic.shopLabel && (
                              <button
                                type="button"
                                onClick={() =>
                                  handleCopy(
                                    `${lic.keyHash}-bundle`,
                                    `Shop Name: ${lic.shopLabel}\nLicense Key: ${lic.licenseKey}`
                                  )
                                }
                                className="h-8 px-3 rounded-lg bg-blue-50 dark:bg-blue-950/60 border border-blue-200 dark:border-blue-800 text-blue-700 dark:text-blue-300 text-[11px] font-bold flex items-center gap-1"
                              >
                                {copiedId === `${lic.keyHash}-bundle` ? (
                                  <Check className="h-3 w-3 text-emerald-600" />
                                ) : (
                                  <Copy className="h-3 w-3" />
                                )}
                                <span>
                                  {copiedId === `${lic.keyHash}-bundle` ? 'Copied' : 'Shop + Key'}
                                </span>
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => handleCopy(lic.keyHash, lic.licenseKey)}
                              className="h-8 px-3 rounded-lg border border-slate-300 dark:border-slate-700 text-[11px] font-bold flex items-center gap-1"
                            >
                              {copiedId === lic.keyHash ? (
                                <Check className="h-3 w-3 text-emerald-600" />
                              ) : (
                                <Copy className="h-3 w-3" />
                              )}
                              <span>{copiedId === lic.keyHash ? 'Copied' : 'Copy Key'}</span>
                            </button>

                            {canQuickActivate && onQuickActivateLocalKey && (
                              <button
                                type="button"
                                onClick={() => void onQuickActivateLocalKey(lic.licenseKey)}
                                className="h-8 px-3 rounded-lg bg-emerald-600 text-white text-[11px] font-bold"
                              >
                                Use on {currentShopId}
                              </button>
                            )}

                            <button
                              type="button"
                              disabled={busyHash === lic.keyHash}
                              onClick={() => void handleExtendOneYear(lic)}
                              className="h-8 px-3 rounded-lg border border-slate-300 dark:border-slate-700 text-[11px] font-bold"
                            >
                              +1 Year
                            </button>

                            {lic.activatedShopId && (
                              <button
                                type="button"
                                disabled={busyHash === lic.keyHash}
                                onClick={() => void handleUnbind(lic)}
                                title="Release from current shop so key can be used on another shop"
                                className="h-8 px-3 rounded-lg border border-amber-300 dark:border-amber-800 text-amber-700 dark:text-amber-300 text-[11px] font-bold flex items-center gap-1"
                              >
                                <Unlink className="h-3 w-3" />
                                <span>Unbind</span>
                              </button>
                            )}

                            <button
                              type="button"
                              disabled={busyHash === lic.keyHash}
                              onClick={() => void handleToggleStatus(lic)}
                              className={`h-8 px-3 rounded-lg text-[11px] font-bold flex items-center gap-1 ${
                                lic.status === 'active'
                                  ? 'bg-rose-600 text-white'
                                  : 'bg-emerald-600 text-white'
                              }`}
                            >
                              <Ban className="h-3 w-3" />
                              <span>{lic.status === 'active' ? 'Revoke' : 'Restore'}</span>
                            </button>

                            <button
                              type="button"
                              disabled={busyHash === lic.keyHash}
                              onClick={() => void handleDelete(lic)}
                              aria-label={`Delete key ${lic.licenseKey}`}
                              className="h-8 w-8 rounded-lg border border-rose-200 dark:border-rose-800 text-rose-600 flex items-center justify-center"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
              </>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};
