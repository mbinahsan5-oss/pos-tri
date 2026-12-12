import React, { useEffect, useMemo, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  Ban,
  Check,
  Copy,
  KeyRound,
  LogIn,
  LogOut,
  Plus,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Unlink,
  X,
} from 'lucide-react';
import { signInWithGooglePopup, signOutCloud } from '../firebase';
import {
  deleteIssuedLicense,
  extendLicenseExpiry,
  fetchAllIssuedLicenses,
  isMasterLicenseProvider,
  issueShopLicenseKey,
  unbindLicenseShop,
  updateLicenseStatus,
  type IssuedLicenseAdminView,
} from '../services/licenseService';
import type { ShopLicensePlan } from '../types/pos';
import { playPosBeep } from '../services/soundService';

interface MasterLicensePortalProps {
  cloudUser: User | null;
  currentShopId?: string;
  currentShopName?: string;
  onQuickActivateLocalKey?: (rawKey: string) => Promise<void>;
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
  onQuickActivateLocalKey,
  onClose,
}) => {
  const isProvider = isMasterLicenseProvider(cloudUser);

  const [licenses, setLicenses] = useState<IssuedLicenseAdminView[]>([]);
  const [loading, setLoading] = useState(false);
  const [issuing, setIssuing] = useState(false);
  const [busyHash, setBusyHash] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [statusMsg, setStatusMsg] = useState('');
  const [newlyIssuedKey, setNewlyIssuedKey] = useState<{
    licenseKey: string;
    assignedShopId: string;
    expiresAt: string;
    plan: ShopLicensePlan;
  } | null>(null);
  const [copiedId, setCopiedId] = useState('');
  const [filterText, setFilterText] = useState('');

  // Form state
  const [bindMode, setBindMode] = useState<'any' | 'specific'>('any');
  const [assignedShopId, setAssignedShopId] = useState(currentShopId || '');
  const [shopLabel, setShopLabel] = useState(currentShopName || '');
  const [plan, setPlan] = useState<ShopLicensePlan>('pro_website');
  const [durationPreset, setDurationPreset] = useState<'30d' | '90d' | '365d' | 'lifetime' | 'custom'>('365d');
  const [customExpiry, setCustomExpiry] = useState(addDaysIso(365));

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
    } else {
      setLicenses([]);
    }
  }, [cloudUser?.uid, isProvider]);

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

    setIssuing(true);
    try {
      const targetShop = bindMode === 'specific' ? assignedShopId.trim().toUpperCase() : '*';
      const created = await issueShopLicenseKey({
        adminUser: cloudUser,
        assignedShopId: targetShop,
        shopLabel,
        plan,
        expiresAt: computedExpiry,
      });
      playPosBeep('settle');
      setNewlyIssuedKey({
        licenseKey: created.licenseKey,
        assignedShopId: targetShop,
        expiresAt: computedExpiry,
        plan,
      });
      setStatusMsg(`Issued new license key ${created.licenseKey}`);
      await loadKeys();
    } catch (err) {
      playPosBeep('error');
      setErrorMsg(err instanceof Error ? err.message : 'Failed to issue license key.');
    } finally {
      setIssuing(false);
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
                Master Shop License Key Issuer · trivoxsolutions.online
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                Only the Master Provider Admin account can create, revoke, or unbind shop license keys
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
                onClick={() => void signInWithGooglePopup()}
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
                onClick={() => void signInWithGooglePopup()}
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
              {errorMsg && (
                <div className="rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/50 px-4 py-3 text-xs font-semibold text-rose-700 dark:text-rose-300">
                  {errorMsg}
                </div>
              )}
              {statusMsg && (
                <div className="rounded-xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/50 px-4 py-3 text-xs font-semibold text-emerald-800 dark:text-emerald-300">
                  {statusMsg}
                </div>
              )}

              {/* Newly Generated Key Highlight Card */}
              {newlyIssuedKey && (
                <div className="rounded-2xl border-2 border-emerald-500 bg-emerald-50/80 dark:bg-emerald-950/30 p-4 flex flex-wrap items-center justify-between gap-4">
                  <div className="space-y-1">
                    <div className="text-[11px] font-extrabold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
                      New License Key Ready to Provide
                    </div>
                    <div className="font-mono text-lg sm:text-xl font-black text-slate-900 dark:text-white tracking-wider">
                      {newlyIssuedKey.licenseKey}
                    </div>
                    <div className="text-[11px] text-slate-600 dark:text-slate-300">
                      {PLAN_LABELS[newlyIssuedKey.plan]} · Target:{' '}
                      <strong>
                        {newlyIssuedKey.assignedShopId === '*'
                          ? 'First Activated Shop (Locks Automatically)'
                          : newlyIssuedKey.assignedShopId}
                      </strong>{' '}
                      · Valid until <strong>{newlyIssuedKey.expiresAt}</strong>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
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
                      <span>{copiedId === 'new-key' ? 'Copied Key' : 'Copy License Key'}</span>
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
                    Every key is single-shop locked on activation
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  <div>
                    <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                      Shop Binding
                    </label>
                    <select
                      value={bindMode}
                      onChange={(e) => setBindMode(e.target.value as 'any' | 'specific')}
                      className="w-full h-10 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs font-semibold text-slate-900 dark:text-white"
                    >
                      <option value="any">Auto-Lock to First Activated Shop</option>
                      <option value="specific">Lock to Specific Shop ID</option>
                    </select>
                  </div>

                  {bindMode === 'specific' ? (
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
                  ) : (
                    <div>
                      <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                        Client / Shop Note
                      </label>
                      <input
                        type="text"
                        value={shopLabel}
                        onChange={(e) => setShopLabel(e.target.value)}
                        placeholder="e.g. Ali Grocery Lahore"
                        maxLength={120}
                        className="w-full h-10 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs text-slate-900 dark:text-white"
                      />
                    </div>
                  )}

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

                {bindMode === 'specific' && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <input
                      type="text"
                      value={shopLabel}
                      onChange={(e) => setShopLabel(e.target.value)}
                      placeholder="Optional Client / Shop Name Note"
                      maxLength={120}
                      className="h-10 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs text-slate-900 dark:text-white"
                    />
                    {durationPreset === 'custom' && (
                      <input
                        type="date"
                        value={customExpiry}
                        onChange={(e) => setCustomExpiry(e.target.value)}
                        className="h-10 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 font-mono text-xs text-slate-900 dark:text-white"
                      />
                    )}
                  </div>
                )}

                {bindMode !== 'specific' && durationPreset === 'custom' && (
                  <input
                    type="date"
                    value={customExpiry}
                    onChange={(e) => setCustomExpiry(e.target.value)}
                    className="h-10 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 font-mono text-xs text-slate-900 dark:text-white"
                  />
                )}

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
                              <span className="font-mono">Expires: {lic.expiresAt}</span>
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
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
                              <span>{copiedId === lic.keyHash ? 'Copied' : 'Copy'}</span>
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
        </div>
      </div>
    </div>
  );
};
