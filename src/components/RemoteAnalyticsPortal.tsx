import React, { useEffect, useMemo, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  ArrowLeft,
  BarChart3,
  Cloud,
  CreditCard,
  DollarSign,
  Download,
  HardDrive,
  Landmark,
  LogIn,
  LogOut,
  PackageCheck,
  ReceiptText,
  RefreshCw,
  ShoppingBag,
  Smartphone,
  Store,
  TrendingUp,
  UploadCloud,
} from 'lucide-react';
import {
  checkOriginReachable,
  formatCloudAuthError,
  getMobileAuthBridgeOrigin,
  isNativeMobileShell,
  setMobileAuthBridgeOrigin,
  signInWithGooglePopup,
  signOutCloud,
} from '../firebase';
import { AuthDomainFixHint } from './AuthDomainFixHint';
import {
  downloadCloudBackupJson,
  fetchCloudBackupSnapshots,
  fetchCloudShopExpenses,
  fetchCloudShopOrders,
  fetchOwnerCloudShops,
  pushCloudBackupSnapshotToFirestore,
  subscribeLatestShopCloudBackup,
  subscribeLiveShopCloudOrders,
  subscribeOwnerCloudShops,
  syncShopToFirestore,
  type CloudBackupRecord,
  type CloudExpenseRecord,
  type CloudOrderRecord,
  type CloudShopSummary,
} from '../services/firebaseSyncService';
import {
  formatMoney,
  getBusinessDateKey,
  getBusinessDayWindowLabel,
  getPreviousBusinessDateKey,
  parseBusinessDateBounds,
} from '../core/posEngine';
import type { ShopConfig, ShopDatabase } from '../types/pos';
import { playPosBeep } from '../services/soundService';

interface RemoteAnalyticsPortalProps {
  cloudUser: User | null;
  authReady: boolean;
  localDb?: ShopDatabase;
  onClose: () => void;
}

export const RemoteAnalyticsPortal: React.FC<RemoteAnalyticsPortalProps> = ({
  cloudUser,
  authReady,
  localDb,
  onClose,
}) => {
  const [shops, setShops] = useState<CloudShopSummary[]>([]);
  const [selectedShopId, setSelectedShopId] = useState<string>('');
  const [shopOnlyScope, setShopOnlyScope] = useState<boolean>(Boolean(localDb));
  const [orders, setOrders] = useState<CloudOrderRecord[]>([]);
  const [expenses, setExpenses] = useState<CloudExpenseRecord[]>([]);
  const [backups, setBackups] = useState<CloudBackupRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [syncingLocal, setSyncingLocal] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [statusMsg, setStatusMsg] = useState('');
  const [dateFilter, setDateFilter] = useState<'today' | 'all' | '7d' | '30d'>('today');
  const [portalTab, setPortalTab] = useState<'overview' | 'orders' | 'backups'>('overview');
  const [channelFilter, setChannelFilter] = useState<'all' | 'dine_in' | 'takeaway' | 'delivery'>('all');
  const [paymentFilter, setPaymentFilter] = useState<'all' | 'cash' | 'card' | 'bank' | 'online'>('all');
  const nativeAndroid = useMemo(() => isNativeMobileShell(), []);
  const [authBridgeUrlDraft, setAuthBridgeUrlDraft] = useState(() =>
    getMobileAuthBridgeOrigin()
  );
  const [testingBridgeUrl, setTestingBridgeUrl] = useState(false);

  const loadShopDetails = async (shopId: string) => {
    const [ordList, expList, bkpList] = await Promise.all([
      fetchCloudShopOrders(shopId),
      fetchCloudShopExpenses(shopId),
      fetchCloudBackupSnapshots(shopId).catch(() => [] as CloudBackupRecord[]),
    ]);
    setOrders(ordList);
    setExpenses(expList);
    setBackups(bkpList);
  };

  const loadCloudData = async (user: User, preferShopId?: string) => {
    setLoading(true);
    setErrorMsg('');
    try {
      const list = await fetchOwnerCloudShops(user);
      setShops(list);
      const nextId =
        preferShopId && list.some((s) => s.shopId === preferShopId)
          ? preferShopId
          : list[0]?.shopId || '';
      setSelectedShopId(nextId);
      if (nextId) {
        await loadShopDetails(nextId);
      } else {
        setOrders([]);
        setExpenses([]);
        setBackups([]);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not load cloud analytics.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!authReady || !cloudUser) return;
    setLoading(true);
    setErrorMsg('');
    const unsubShops = subscribeOwnerCloudShops(
      cloudUser,
      (list) => {
        setShops(list);
        setLoading(false);
        setSelectedShopId((prev) => {
          if (prev && list.some((s) => s.shopId === prev)) return prev;
          if (localDb?.shop.shop_id && list.some((s) => s.shopId === localDb.shop.shop_id)) {
            return localDb.shop.shop_id;
          }
          return list[0]?.shopId || '';
        });
      },
      (err) => {
        setLoading(false);
        setErrorMsg(err instanceof Error ? err.message : 'Could not subscribe to cloud shops.');
      }
    );
    return unsubShops;
  }, [authReady, cloudUser, localDb?.shop.shop_id]);

  // Live orders, expenses & newest backup listener for the active cloud branch
  useEffect(() => {
    if (!authReady || !cloudUser || !selectedShopId) return;
    const unsubOrders = subscribeLiveShopCloudOrders(
      selectedShopId,
      cloudUser,
      (liveOrders) => setOrders(liveOrders),
      (err) => setErrorMsg(err instanceof Error ? err.message : 'Could not stream live orders.')
    );
    const unsubBackup = subscribeLatestShopCloudBackup(selectedShopId, cloudUser, (latestBkp) => {
      setBackups((prev) => {
        const rest = prev.filter((b) => b.backupId !== latestBkp.backupId);
        return [latestBkp, ...rest].sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0));
      });
    });
    void fetchCloudShopExpenses(selectedShopId)
      .then((expList) => setExpenses(expList))
      .catch(() => {});
    void fetchCloudBackupSnapshots(selectedShopId)
      .then((bkpList) => setBackups(bkpList))
      .catch(() => {});

    return () => {
      unsubOrders();
      unsubBackup();
    };
  }, [authReady, cloudUser, selectedShopId]);

  const handleSelectShop = async (shopId: string) => {
    setSelectedShopId(shopId);
    setErrorMsg('');
  };

  const handleGoogleSignIn = async () => {
    playPosBeep('tap');
    setErrorMsg('');
    setStatusMsg('');
    if (nativeAndroid) {
      setMobileAuthBridgeOrigin(authBridgeUrlDraft);
    }
    try {
      await signInWithGooglePopup();
    } catch (err) {
      setErrorMsg(formatCloudAuthError(err));
    }
  };

  const handleSaveAndTestAuthOrigin = async () => {
    playPosBeep('tap');
    setErrorMsg('');
    setStatusMsg('');
    if (!authBridgeUrlDraft.trim()) {
      setMobileAuthBridgeOrigin('');
      playPosBeep('settle');
      setStatusMsg(
        'Cleared custom URL. Android will automatically use its built-in Google Sign-In bridge.'
      );
      return;
    }
    const saved = setMobileAuthBridgeOrigin(authBridgeUrlDraft);
    if (!saved) {
      setErrorMsg(
        'Enter a valid https:// POS Web URL first (example: https://your-pos-site.web.app) or leave blank for Auto.'
      );
      return;
    }
    setAuthBridgeUrlDraft(saved);
    setTestingBridgeUrl(true);
    const ok = await checkOriginReachable(saved);
    setTestingBridgeUrl(false);
    if (ok) {
      playPosBeep('settle');
      setStatusMsg(`Verified! ${saved} is reachable (HTTP 200) for Google Sign-In.`);
    } else {
      playPosBeep('error');
      setErrorMsg(
        `Could not reach ${saved} (Page Not Found or offline). Clear the box to use the built-in Android Google Sign-In bridge automatically.`
      );
    }
  };

  const handlePushCurrentDeviceNow = async () => {
    if (!cloudUser || !localDb) return;
    playPosBeep('tap');
    setSyncingLocal(true);
    setErrorMsg('');
    setStatusMsg('');
    try {
      const res = await syncShopToFirestore(localDb, cloudUser);
      await pushCloudBackupSnapshotToFirestore(localDb, cloudUser, {
        reason: 'manual_sync',
        checksum: localDb.autoBackup?.lastAutoBackupChecksum || `sync_${Date.now().toString(16)}`,
        ensureShopSummary: false,
      });
      setStatusMsg(
        `Synced ${localDb.shop.name} (${res.ordersSynced} orders & Google Cloud Backup) successfully.`
      );
      await loadCloudData(cloudUser, localDb.shop.shop_id);
      playPosBeep('settle');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed pushing shop data to cloud.');
    } finally {
      setSyncingLocal(false);
    }
  };

  const visibleShops = useMemo(() => {
    if (shopOnlyScope && localDb) {
      const match = shops.filter((s) => s.shopId === localDb.shop.shop_id);
      if (match.length > 0) return match;
    }
    return shops;
  }, [shops, shopOnlyScope, localDb]);

  useEffect(() => {
    if (shopOnlyScope && localDb && cloudUser && selectedShopId !== localDb.shop.shop_id) {
      const hasCurrentShop = shops.some((s) => s.shopId === localDb.shop.shop_id);
      if (hasCurrentShop) {
        void handleSelectShop(localDb.shop.shop_id);
      }
    }
  }, [shopOnlyScope, localDb, cloudUser, shops, selectedShopId]);

  const selectedShop = useMemo(
    () => visibleShops.find((s) => s.shopId === selectedShopId) || visibleShops[0] || null,
    [visibleShops, selectedShopId]
  );

  const selectedShopHoursConfig = useMemo<Pick<ShopConfig, 'openingTime' | 'closingTime'> | undefined>(() => {
    if (!selectedShop) return localDb?.shop;
    return {
      openingTime: selectedShop.openingTime || localDb?.shop.openingTime,
      closingTime: selectedShop.closingTime || localDb?.shop.closingTime,
    };
  }, [selectedShop, localDb?.shop.openingTime, localDb?.shop.closingTime]);

  const businessDayWindowLabel = useMemo(
    () => getBusinessDayWindowLabel(selectedShopHoursConfig),
    [selectedShopHoursConfig]
  );

  const todayBusinessBounds = useMemo(() => {
    const todayKey = getBusinessDateKey(new Date(), selectedShopHoursConfig);
    const { startMs, endMs } = parseBusinessDateBounds(todayKey, todayKey, selectedShopHoursConfig);
    const prevKey = getPreviousBusinessDateKey(todayKey);
    const yestBounds = parseBusinessDateBounds(prevKey, prevKey, selectedShopHoursConfig);
    return {
      todayKey,
      startMs,
      endMs,
      yesterdayStartMs: yestBounds.startMs,
      yesterdayEndMs: yestBounds.endMs,
    };
  }, [selectedShopHoursConfig]);

  const filteredOrdersByDate = useMemo(() => {
    if (dateFilter === 'all') return orders;
    const now = Date.now();
    if (dateFilter === 'today') {
      const startMs = todayBusinessBounds.startMs ?? 0;
      const endMs = todayBusinessBounds.endMs ?? Number.MAX_SAFE_INTEGER;
      return orders.filter((o) => {
        if (o.businessDateKey && o.businessDateKey === todayBusinessBounds.todayKey) return true;
        const ms = Date.parse(o.orderCreatedAt);
        return !Number.isNaN(ms) && ms >= startMs && ms <= endMs;
      });
    }
    const cutoff = dateFilter === '7d' ? now - 7 * 86400000 : now - 30 * 86400000;
    return orders.filter((o) => {
      const ms = Date.parse(o.orderCreatedAt);
      return !Number.isNaN(ms) && ms >= cutoff;
    });
  }, [orders, dateFilter, todayBusinessBounds]);

  const filteredOrders = useMemo(() => {
    return filteredOrdersByDate.filter((o) => {
      if (channelFilter !== 'all' && o.orderType !== channelFilter) return false;
      if (paymentFilter !== 'all') {
        const methods = o.paymentMethods || [];
        if (paymentFilter === 'online') {
          if (!methods.includes('online') && !methods.includes('raast')) return false;
        } else if (!methods.includes(paymentFilter)) {
          return false;
        }
      }
      return true;
    });
  }, [filteredOrdersByDate, channelFilter, paymentFilter]);

  const computedRangeMetrics = useMemo(() => {
    const settled = filteredOrdersByDate.filter((o) => o.status === 'settled');
    const rev = settled.reduce((s, o) => s + Number(o.grandTotal || 0), 0);
    const avg = settled.length > 0 ? rev / settled.length : 0;
    const cutoffMs =
      dateFilter === 'today'
        ? todayBusinessBounds.startMs ?? 0
        : dateFilter === '7d'
        ? Date.now() - 7 * 86400000
        : dateFilter === '30d'
        ? Date.now() - 30 * 86400000
        : 0;
    const expSum =
      dateFilter === 'all'
        ? expenses.reduce((s, e) => s + Number(e.amount || 0), 0)
        : expenses
            .filter((e) => {
              const ms = Date.parse(e.expenseCreatedAt);
              return !Number.isNaN(ms) && ms >= cutoffMs;
            })
            .reduce((s, e) => s + Number(e.amount || 0), 0);

    const yStart = todayBusinessBounds.yesterdayStartMs ?? 0;
    const yEnd = todayBusinessBounds.yesterdayEndMs ?? -1;
    const yesterdayRev = orders
      .filter((o) => {
        if (o.status !== 'settled') return false;
        const ms = Date.parse(o.orderCreatedAt);
        return !Number.isNaN(ms) && ms >= yStart && ms <= yEnd;
      })
      .reduce((s, o) => s + Number(o.grandTotal || 0), 0);

    const channelTotals = {
      dine_in: settled
        .filter((o) => o.orderType === 'dine_in')
        .reduce((s, o) => s + Number(o.grandTotal || 0), 0),
      takeaway: settled
        .filter((o) => o.orderType === 'takeaway')
        .reduce((s, o) => s + Number(o.grandTotal || 0), 0),
      delivery: settled
        .filter((o) => o.orderType === 'delivery')
        .reduce((s, o) => s + Number(o.grandTotal || 0), 0),
    };

    const channelCounts = {
      dine_in: settled.filter((o) => o.orderType === 'dine_in').length,
      takeaway: settled.filter((o) => o.orderType === 'takeaway').length,
      delivery: settled.filter((o) => o.orderType === 'delivery').length,
    };

    return {
      settledCount: settled.length,
      revenue: rev,
      avgTicket: avg,
      expenses: expSum,
      netProfit: rev - expSum,
      yesterdayRev,
      channelTotals,
      channelCounts,
    };
  }, [filteredOrdersByDate, expenses, orders, dateFilter, todayBusinessBounds]);

  return (
    <div className="min-h-dvh w-full flex flex-col">
      {/* Mobile-Ready Top Portal Header */}
      <header className="min-h-16 glass-bubble-panel border-x-0 border-t-0 px-4 sm:px-5 py-2 flex flex-wrap items-center justify-between gap-2 shrink-0 z-10">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={() => {
              playPosBeep('tap');
              onClose();
            }}
            className="h-9 px-3 rounded-full btn-3d-surface text-xs font-bold flex items-center gap-1.5 shrink-0"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Back</span>
          </button>
          <div className="flex items-center gap-2 min-w-0">
            <div className="h-9 w-9 rounded-[12px] btn-3d-primary flex items-center justify-center shrink-0">
              <Smartphone className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <h1 className="text-sm sm:text-base font-extrabold text-slate-900 dark:text-white truncate">
                Trivox POS · Mobile &amp; Cloud Analytics
              </h1>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                {cloudUser?.email
                  ? `Signed in: ${cloudUser.email}`
                  : 'Sign in with your branch Google account from phone or laptop'}
              </p>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {cloudUser && localDb && (
            <button
              type="button"
              disabled={syncingLocal}
              onClick={handlePushCurrentDeviceNow}
              className="h-9 px-3.5 rounded-full btn-3d-emerald text-xs font-bold flex items-center gap-1.5"
            >
              <UploadCloud className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">
                {syncingLocal ? 'Syncing...' : 'Sync Terminal'}
              </span>
              <span className="sm:hidden">{syncingLocal ? '...' : 'Sync'}</span>
            </button>
          )}
          {cloudUser ? (
            <button
              type="button"
              onClick={() => signOutCloud()}
              className="h-9 px-3.5 rounded-full btn-3d-surface text-xs font-bold flex items-center gap-1.5"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>Sign Out</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={handleGoogleSignIn}
              className="h-9 px-4 rounded-full btn-3d-primary text-xs font-bold flex items-center gap-1.5"
            >
              <LogIn className="h-3.5 w-3.5" />
              <span>Google Sign In</span>
            </button>
          )}
        </div>
      </header>

      <main className="flex-1 overflow-y-auto pos-scroll p-4 sm:p-6 max-w-6xl w-full mx-auto space-y-4">
        {errorMsg && (
          <div className="rounded-2xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/60 px-4 py-3 text-xs font-semibold text-rose-700 dark:text-rose-300">
            {errorMsg}
            <AuthDomainFixHint message={errorMsg} />
          </div>
        )}
        {statusMsg && (
          <div className="rounded-2xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/60 px-4 py-3 text-xs font-semibold text-emerald-800 dark:text-emerald-300">
            {statusMsg}
          </div>
        )}

        {!cloudUser ? (
          <div className="glass-bubble-panel rounded-[28px] p-7 sm:p-12 text-center max-w-xl mx-auto mt-6 space-y-4">
            <div className="h-14 w-14 rounded-2xl btn-3d-primary flex items-center justify-center mx-auto">
              <Cloud className="h-7 w-7" />
            </div>
            <h2 className="text-xl font-extrabold text-slate-900 dark:text-white">
              Owner Mobile Login &amp; Live Branch Monitor
            </h2>
            <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
              Log in with the same Google account connected to your branch to monitor real-time Dine-In &amp; Delivery sales, Bank / Card / Cash payments, and download 1-minute automatic branch backups from your phone.
            </p>
            <button
              type="button"
              onClick={handleGoogleSignIn}
              className="h-12 px-6 rounded-full btn-3d-primary text-sm font-bold inline-flex items-center gap-2"
            >
              <LogIn className="h-4 w-4" />
              <span>Continue with Google Account</span>
            </button>

            {nativeAndroid && (
              <div className="mt-4 pt-4 border-t border-slate-200/70 dark:border-slate-800 text-left space-y-2.5">
                <div className="text-xs font-extrabold text-slate-800 dark:text-slate-200">
                  Android App · Google Sign-In Bridge (Built-in Auto)
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                  Leave blank to use Android&apos;s built-in Chrome sign-in bridge automatically (zero external website needed). Optional: enter your own live HTTPS POS URL below.
                </p>
                <div className="flex flex-wrap gap-2">
                  <input
                    type="url"
                    aria-label="Hosted POS Web URL"
                    value={authBridgeUrlDraft}
                    onChange={(e) => setAuthBridgeUrlDraft(e.target.value)}
                    placeholder="Auto (Built-in APK Bridge) or https://your-pos.web.app"
                    className="flex-1 min-w-[200px] h-10 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs font-mono text-slate-900 dark:text-white"
                  />
                  <button
                    type="button"
                    disabled={testingBridgeUrl}
                    onClick={() => void handleSaveAndTestAuthOrigin()}
                    className="h-10 px-4 rounded-xl btn-3d-surface text-xs font-bold shrink-0"
                  >
                    {testingBridgeUrl ? 'Checking...' : 'Save & Test URL'}
                  </button>
                </div>
              </div>
            )}
          </div>
        ) : shops.length === 0 && !loading ? (
          <div className="glass-bubble-panel rounded-[28px] p-8 text-center max-w-xl mx-auto mt-6 space-y-4">
            <div className="h-12 w-12 rounded-2xl btn-3d-surface flex items-center justify-center mx-auto">
              <Store className="h-6 w-6 text-blue-600" />
            </div>
            <h2 className="text-lg font-extrabold text-slate-900 dark:text-white">
              No Cloud Branches Synced Yet
            </h2>
            <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-400">
              Sync your active POS register once with this Google account so live orders, profit, and 1-minute backups appear here automatically.
            </p>
            {localDb && (
              <button
                type="button"
                disabled={syncingLocal}
                onClick={handlePushCurrentDeviceNow}
                className="h-11 px-6 rounded-full btn-3d-primary text-xs font-bold inline-flex items-center gap-2"
              >
                <UploadCloud className="h-4 w-4" />
                <span>{syncingLocal ? 'Syncing...' : `Sync "${localDb.shop.name}" Now`}</span>
              </button>
            )}
          </div>
        ) : (
          <>
            {/* Shop Switcher, Mobile Tabs & Date Range Bar */}
            <div className="glass-bubble-panel rounded-[24px] p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2 min-w-0">
                  <select
                    aria-label="Select Cloud Branch"
                    disabled={shopOnlyScope && Boolean(localDb)}
                    value={selectedShopId}
                    onChange={(e) => void handleSelectShop(e.target.value)}
                    className="h-10 rounded-full border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-4 text-xs sm:text-sm font-bold text-slate-900 dark:text-white max-w-full disabled:opacity-90"
                  >
                    {visibleShops.map((s) => (
                      <option key={s.shopId} value={s.shopId}>
                        {s.name} ({s.branch} · {s.shopId})
                      </option>
                    ))}
                  </select>
                  {localDb && (
                    <button
                      type="button"
                      onClick={() => {
                        playPosBeep('tap');
                        setShopOnlyScope((prev) => !prev);
                      }}
                      className={`h-9 px-3 rounded-full text-[11px] font-bold border transition-all ${
                        shopOnlyScope
                          ? 'bg-emerald-50 dark:bg-emerald-950/60 border-emerald-300 dark:border-emerald-700 text-emerald-700 dark:text-emerald-300'
                          : 'btn-3d-surface text-slate-700 dark:text-slate-200'
                      }`}
                    >
                      {shopOnlyScope ? 'Isolated: This Shop Only' : `Viewing All Branches (${shops.length})`}
                    </button>
                  )}
                  {selectedShop?.updatedAtMs && (
                    <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                      Synced {new Date(selectedShop.updatedAtMs).toLocaleTimeString()}
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <div className="flex items-center gap-1 p-1 bubble-dock rounded-full">
                    {(
                      [
                        { id: 'overview', label: 'Overview' },
                        { id: 'orders', label: `Orders (${filteredOrdersByDate.length})` },
                        { id: 'backups', label: `Backups (${backups.length})` },
                      ] as const
                    ).map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => {
                          playPosBeep('tap');
                          setPortalTab(t.id);
                        }}
                        className={`h-8 px-3 rounded-full text-xs font-bold transition-all whitespace-nowrap ${
                          portalTab === t.id
                            ? 'btn-3d-primary'
                            : 'text-slate-600 dark:text-slate-400'
                        }`}
                      >
                        {t.label}
                      </button>
                    ))}
                  </div>

                  <button
                    type="button"
                    onClick={() => cloudUser && void loadCloudData(cloudUser, selectedShopId)}
                    aria-label="Refresh cloud analytics"
                    className="h-10 w-10 rounded-full btn-3d-surface flex items-center justify-center shrink-0"
                  >
                    <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
                  </button>
                </div>
              </div>

              {portalTab !== 'backups' && (
                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200/60 dark:border-slate-800">
                  <div className="flex items-center gap-1 p-1 bubble-dock rounded-full">
                    {(
                      [
                        { id: 'today', label: 'Today' },
                        { id: '7d', label: '7 Days' },
                        { id: '30d', label: '30 Days' },
                        { id: 'all', label: 'All Synced' },
                      ] as const
                    ).map((rng) => (
                      <button
                        key={rng.id}
                        type="button"
                        onClick={() => setDateFilter(rng.id)}
                        className={`h-7 px-3 rounded-full text-[11px] font-bold transition-all ${
                          dateFilter === rng.id
                            ? 'btn-3d-dark'
                            : 'text-slate-600 dark:text-slate-400'
                        }`}
                      >
                        {rng.label}
                      </button>
                    ))}
                  </div>
                  <span className="text-[11px] text-slate-500 dark:text-slate-400">
                    Day Hours: <strong className="text-slate-700 dark:text-slate-200">{businessDayWindowLabel}</strong> · Live auto-sync active
                  </span>
                </div>
              )}
            </div>

            {selectedShop && portalTab === 'overview' && (
              <>
                {/* KPI Cards */}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
                  {[
                    {
                      label:
                        dateFilter === 'today'
                          ? "Today's Cloud Sales"
                          : dateFilter === 'all'
                          ? 'Cloud Total Revenue'
                          : 'Filtered Sales Revenue',
                      value: formatMoney(
                        dateFilter === 'all'
                          ? selectedShop.totalRevenue
                          : computedRangeMetrics.revenue,
                        selectedShop.currency
                      ),
                      sub:
                        dateFilter === 'today'
                          ? `${computedRangeMetrics.settledCount} orders · Yest ${formatMoney(computedRangeMetrics.yesterdayRev, selectedShop.currency)}`
                          : `${
                              dateFilter === 'all'
                                ? selectedShop.settledCount
                                : computedRangeMetrics.settledCount
                            } settled orders`,
                      Icon: DollarSign,
                      accent: 'text-blue-600 dark:text-blue-400',
                    },
                    {
                      label: 'Net Profit (After Expenses)',
                      value: formatMoney(
                        dateFilter === 'all'
                          ? selectedShop.netProfit
                          : computedRangeMetrics.netProfit,
                        selectedShop.currency
                      ),
                      sub: `Expenses: ${formatMoney(
                        dateFilter === 'all'
                          ? selectedShop.totalExpenses
                          : computedRangeMetrics.expenses,
                        selectedShop.currency
                      )}`,
                      Icon: TrendingUp,
                      accent: 'text-emerald-600 dark:text-emerald-400',
                    },
                    {
                      label: 'Average Ticket Size',
                      value: formatMoney(
                        dateFilter === 'all'
                          ? selectedShop.avgTicket
                          : computedRangeMetrics.avgTicket,
                        selectedShop.currency
                      ),
                      sub: `${selectedShop.taxRate}% ${selectedShop.taxMode} tax`,
                      Icon: ReceiptText,
                      accent: 'text-slate-900 dark:text-white',
                    },
                    {
                      label: 'Live Store Health',
                      value: `${selectedShop.activeStaffCount ?? 0} Staff`,
                      sub: `${selectedShop.openShiftCount ?? 0} open shift · ${selectedShop.lowStockCount ?? 0} low stock`,
                      Icon: PackageCheck,
                      accent: 'text-amber-600 dark:text-amber-400',
                    },
                  ].map((kpi) => (
                    <div key={kpi.label} className="glass-bubble-panel rounded-[22px] p-4 space-y-1.5">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                          {kpi.label}
                        </span>
                        <kpi.Icon className="h-4 w-4 text-slate-400" />
                      </div>
                      <div className={`text-xl font-extrabold font-mono tabular-nums ${kpi.accent}`}>
                        {kpi.value}
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">{kpi.sub}</div>
                    </div>
                  ))}
                </div>

                {/* Dine-In / Takeaway / Delivery + Payment Methods */}
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                  <section className="lg:col-span-6 glass-bubble-panel rounded-[24px] p-5 space-y-3">
                    <div className="flex items-center justify-between border-b border-slate-200/70 dark:border-slate-800 pb-3">
                      <h3 className="text-sm font-extrabold text-slate-900 dark:text-white flex items-center gap-2">
                        <BarChart3 className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                        <span>Order Channels (Dine-In · Takeaway · Delivery)</span>
                      </h3>
                    </div>
                    <div className="grid grid-cols-3 gap-2.5">
                      {(
                        [
                          {
                            id: 'dine_in',
                            label: 'Dine-In',
                            rev:
                              dateFilter === 'all' && selectedShop.channelSummary?.dine_in !== undefined
                                ? selectedShop.channelSummary.dine_in
                                : computedRangeMetrics.channelTotals.dine_in,
                            cnt: computedRangeMetrics.channelCounts.dine_in,
                          },
                          {
                            id: 'takeaway',
                            label: 'Takeaway',
                            rev:
                              dateFilter === 'all' && selectedShop.channelSummary?.takeaway !== undefined
                                ? selectedShop.channelSummary.takeaway
                                : computedRangeMetrics.channelTotals.takeaway,
                            cnt: computedRangeMetrics.channelCounts.takeaway,
                          },
                          {
                            id: 'delivery',
                            label: 'Delivery',
                            rev:
                              dateFilter === 'all' && selectedShop.channelSummary?.delivery !== undefined
                                ? selectedShop.channelSummary.delivery
                                : computedRangeMetrics.channelTotals.delivery,
                            cnt: computedRangeMetrics.channelCounts.delivery,
                          },
                        ] as const
                      ).map((ch) => (
                        <div
                          key={ch.id}
                          className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/75 dark:bg-slate-900/60 p-3 space-y-1"
                        >
                          <div className="text-[11px] font-bold text-slate-500 dark:text-slate-400">
                            {ch.label}
                          </div>
                          <div className="font-mono text-sm font-extrabold text-slate-900 dark:text-white tabular-nums">
                            {formatMoney(ch.rev, selectedShop.currency)}
                          </div>
                          <div className="text-[10px] text-slate-500 dark:text-slate-400">
                            {ch.cnt} settled orders
                          </div>
                        </div>
                      ))}
                    </div>
                  </section>

                  <section className="lg:col-span-6 glass-bubble-panel rounded-[24px] p-5 space-y-3">
                    <h3 className="text-sm font-extrabold text-slate-900 dark:text-white border-b border-slate-200/70 dark:border-slate-800 pb-3 flex items-center gap-2">
                      <CreditCard className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                      <span>Payment Breakdown (Cash · Card · Bank · Online)</span>
                    </h3>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
                      {(['cash', 'card', 'bank', 'online'] as const).map((method) => (
                        <div
                          key={method}
                          className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/75 dark:bg-slate-900/60 p-3 space-y-1"
                        >
                          <div className="text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400 flex items-center gap-1">
                            {method === 'bank' && <Landmark className="h-3 w-3 text-blue-600" />}
                            <span>{method === 'online' ? 'Raast/Online' : method}</span>
                          </div>
                          <div className="font-mono text-sm font-extrabold text-slate-900 dark:text-white tabular-nums">
                            {formatMoney(selectedShop.paymentSummary?.[method] || 0, selectedShop.currency)}
                          </div>
                        </div>
                      ))}
                    </div>
                  </section>
                </div>

                {/* Top Selling Items */}
                <section className="glass-bubble-panel rounded-[24px] p-5 space-y-3">
                  <div className="flex items-center justify-between border-b border-slate-200/70 dark:border-slate-800 pb-3">
                    <div className="flex items-center gap-2">
                      <ShoppingBag className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                      <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">
                        Top Selling Products (Cloud Snapshot)
                      </h3>
                    </div>
                  </div>
                  <div className="divide-y divide-slate-100 dark:divide-slate-800">
                    {(selectedShop.topItems || []).map((item) => (
                      <div
                        key={item.name}
                        className="py-2.5 flex items-center justify-between text-xs"
                      >
                        <span className="font-semibold text-slate-800 dark:text-slate-200">
                          {item.name}
                        </span>
                        <div className="flex items-center gap-4 font-mono tabular-nums">
                          <span className="text-slate-500 dark:text-slate-400">{item.qty} sold</span>
                          <span className="font-bold text-slate-900 dark:text-white">
                            {formatMoney(item.revenue, selectedShop.currency)}
                          </span>
                        </div>
                      </div>
                    ))}
                    {(selectedShop.topItems || []).length === 0 && (
                      <p className="py-6 text-center text-xs text-slate-500">
                        No settled item sales synced yet.
                      </p>
                    )}
                  </div>
                </section>
              </>
            )}

            {selectedShop && portalTab === 'orders' && (
              <section className="glass-bubble-panel rounded-[24px] p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">
                    Synced Orders ({filteredOrders.length})
                  </h3>
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      aria-label="Filter order channel"
                      value={channelFilter}
                      onChange={(e) =>
                        setChannelFilter(e.target.value as 'all' | 'dine_in' | 'takeaway' | 'delivery')
                      }
                      className="h-9 rounded-full border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs font-bold"
                    >
                      <option value="all">All Channels</option>
                      <option value="dine_in">Dine-In</option>
                      <option value="takeaway">Takeaway</option>
                      <option value="delivery">Delivery</option>
                    </select>
                    <select
                      aria-label="Filter payment method"
                      value={paymentFilter}
                      onChange={(e) =>
                        setPaymentFilter(
                          e.target.value as 'all' | 'cash' | 'card' | 'bank' | 'online'
                        )
                      }
                      className="h-9 rounded-full border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs font-bold"
                    >
                      <option value="all">All Payments</option>
                      <option value="cash">Cash</option>
                      <option value="card">Card</option>
                      <option value="bank">Bank Transfer</option>
                      <option value="online">Raast / Online</option>
                    </select>
                  </div>
                </div>

                {/* Mobile Card List + Desktop Table */}
                <div className="md:hidden space-y-2.5">
                  {filteredOrders.map((ord) => (
                    <div
                      key={ord.orderId}
                      className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white/80 dark:bg-slate-900/60 p-3.5 space-y-1.5"
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-mono text-xs font-extrabold text-slate-900 dark:text-white">
                          {ord.orderNumber}
                        </span>
                        <span className="font-mono text-sm font-extrabold text-emerald-600 dark:text-emerald-400 tabular-nums">
                          {formatMoney(ord.grandTotal, selectedShop.currency)}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                        <span className="capitalize">
                          {ord.orderType.replace('_', ' ')} ·{' '}
                          {(ord.paymentMethods || []).join(', ').toUpperCase() || '—'}
                        </span>
                        <span className="uppercase font-bold">{ord.status}</span>
                      </div>
                      <div className="text-[10px] font-mono text-slate-400">
                        {new Date(ord.orderCreatedAt).toLocaleString()} · {ord.cashierName}
                      </div>
                    </div>
                  ))}
                </div>

                <div className="hidden md:block max-h-96 overflow-y-auto pos-scroll border border-slate-200 dark:border-slate-800 rounded-2xl">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead className="bg-slate-50 dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 sticky top-0 text-slate-500 dark:text-slate-400 font-bold">
                      <tr>
                        <th className="py-2.5 px-3">Order #</th>
                        <th className="py-2.5 px-3">Date &amp; Time</th>
                        <th className="py-2.5 px-3">Channel</th>
                        <th className="py-2.5 px-3">Payment</th>
                        <th className="py-2.5 px-3">Staff</th>
                        <th className="py-2.5 px-3">Status</th>
                        <th className="py-2.5 px-3 text-right">Total</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {filteredOrders.map((ord) => (
                        <tr key={ord.orderId}>
                          <td className="py-2.5 px-3 font-mono font-bold text-slate-900 dark:text-white">
                            {ord.orderNumber}
                          </td>
                          <td className="py-2.5 px-3 font-mono text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                            {new Date(ord.orderCreatedAt).toLocaleString()}
                          </td>
                          <td className="py-2.5 px-3 capitalize text-slate-700 dark:text-slate-300">
                            {ord.orderType.replace('_', ' ')}
                          </td>
                          <td className="py-2.5 px-3 uppercase font-mono text-[11px] font-bold text-slate-700 dark:text-slate-300">
                            {(ord.paymentMethods || []).join(', ') || '—'}
                          </td>
                          <td className="py-2.5 px-3 text-slate-700 dark:text-slate-300">
                            {ord.cashierName}
                          </td>
                          <td className="py-2.5 px-3 font-bold uppercase text-[11px]">
                            <span
                              className={
                                ord.status === 'settled'
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : ord.status === 'voided'
                                  ? 'text-rose-600 dark:text-rose-400'
                                  : 'text-amber-600 dark:text-amber-400'
                              }
                            >
                              {ord.status}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono font-extrabold text-slate-900 dark:text-white tabular-nums">
                            {formatMoney(ord.grandTotal, selectedShop.currency)}
                          </td>
                        </tr>
                      ))}
                      {filteredOrders.length === 0 && (
                        <tr>
                          <td colSpan={7} className="py-8 text-center text-xs text-slate-500">
                            No orders match this filter.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </section>
            )}

            {selectedShop && portalTab === 'backups' && (
              <section className="glass-bubble-panel rounded-[24px] p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/70 dark:border-slate-800 pb-3">
                  <div>
                    <h3 className="text-sm font-extrabold text-slate-900 dark:text-white flex items-center gap-2">
                      <HardDrive className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                      <span>Google Account Branch Backups ({backups.length})</span>
                    </h3>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      Automatic 1-minute &amp; per-bill snapshots saved securely under your Google account ({cloudUser.email})
                    </p>
                  </div>
                </div>

                {backups.length === 0 ? (
                  <p className="py-8 text-center text-xs text-slate-500">
                    No cloud backups recorded for {selectedShop.name} yet. Click Sync Terminal above or wait 1 minute on an active POS register.
                  </p>
                ) : (
                  <div className="space-y-2.5">
                    {backups.map((bkp) => (
                      <div
                        key={bkp.backupId}
                        className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white/80 dark:bg-slate-900/60 p-4 flex flex-wrap items-center justify-between gap-3"
                      >
                        <div className="space-y-1 min-w-0">
                          <div className="text-xs font-extrabold text-slate-900 dark:text-white flex flex-wrap items-center gap-2">
                            <span>{new Date(bkp.createdAtMs || bkp.createdAtIso).toLocaleString()}</span>
                            <span className="uppercase text-[10px] font-bold text-blue-600 dark:text-blue-400">
                              {bkp.reason}
                            </span>
                            <span className="font-mono text-[10px] text-slate-400">
                              #{bkp.checksum}
                            </span>
                          </div>
                          <div className="text-[11px] font-mono text-slate-600 dark:text-slate-300 tabular-nums">
                            {bkp.summary.ordersCount} orders ·{' '}
                            {formatMoney(bkp.summary.totalRevenue, bkp.shopProfile.currency)} · Bank{' '}
                            {formatMoney(bkp.summary.paymentSummary?.bank || 0, bkp.shopProfile.currency)} · Cash{' '}
                            {formatMoney(bkp.summary.paymentSummary?.cash || 0, bkp.shopProfile.currency)}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            playPosBeep('add');
                            downloadCloudBackupJson(bkp);
                          }}
                          className="h-9 px-3.5 rounded-full btn-3d-surface text-xs font-bold flex items-center gap-1.5 shrink-0"
                        >
                          <Download className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                          <span>Download JSON</span>
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            )}
          </>
        )}
      </main>
    </div>
  );
};
