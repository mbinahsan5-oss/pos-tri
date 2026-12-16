import React, { useState } from 'react';
import {
  ArrowLeftRight,
  BarChart3,
  Building2,
  CheckCircle2,
  CloudDownload,
  Delete,
  Globe,
  KeyRound,
  Lock,
  Moon,
  Plus,
  ShieldCheck,
  Store,
  Sun,
  UserCheck,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import type { ShopBusinessType, ShopConfig, ShopDatabase, StaffRole, StaffUser, TaxMode } from '../types/pos';
import type { ShopRegistryEntry } from '../services/storageService';
import { createNewShopDatabase } from '../services/seedData';
import { playPosBeep } from '../services/soundService';
import { isMasterLicenseProvider, isShopLicenseValid, normalizeLicenseKey } from '../services/licenseService';
import { formatCloudAuthError, formatFirestoreUserError, getAuthDomainBlockedHost } from '../firebase';
import { AuthDomainFixHint } from './AuthDomainFixHint';

export interface ConnectedShopHint {
  shopName: string;
  shopId: string;
  defaultPin: string;
  defaultUsername: string;
  defaultPassword: string;
  restoredFrom?: 'vault' | 'server' | 'cloud' | null;
  restoredCounts?: {
    items: number;
    orders: number;
    expenses: number;
    shifts: number;
    customers: number;
  };
}

interface AuthEntryScreenProps {
  shops: ShopRegistryEntry[];
  activeShopId: string;
  currentDb: ShopDatabase;
  isTerminalConnected: boolean;
  justConnectedHint?: ConnectedShopHint | null;
  onDismissConnectedHint?: () => void;
  cloudUser?: User | null;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  onConnectShopByNameAndKey: (shopName: string, licenseKey: string) => Promise<void>;
  onRestoreCloudBackup?: () => Promise<{ ok: boolean; message: string }>;
  onDisconnectShop: () => void;
  onCreateShop: (newDb: ShopDatabase, adminUser: StaffUser) => void;
  onLoginSuccess: (user: StaffUser) => void;
  onOpenRemoteAnalytics: () => void;
  onOpenWebsite: () => void;
  onOpenLicensePortal: () => void;
}

const ROLE_LABELS: Record<StaffRole, string> = {
  owner: 'Owner / Admin',
  cashier: 'Cashier',
  waiter: 'Waiter / Server',
  kitchen: 'Kitchen Staff',
};

const ROLE_AVATAR_CLASS: Record<StaffRole, string> = {
  owner: 'btn-3d-primary',
  cashier: 'btn-3d-emerald',
  waiter: 'btn-3d-amber',
  kitchen: 'btn-3d-dark',
};

const PIN_KEYPAD_KEYS: Array<{ digit: string; sub: string }> = [
  { digit: '1', sub: '' },
  { digit: '2', sub: 'ABC' },
  { digit: '3', sub: 'DEF' },
  { digit: '4', sub: 'GHI' },
  { digit: '5', sub: 'JKL' },
  { digit: '6', sub: 'MNO' },
  { digit: '7', sub: 'PQRS' },
  { digit: '8', sub: 'TUV' },
  { digit: '9', sub: 'WXYZ' },
];

export const AuthEntryScreen: React.FC<AuthEntryScreenProps> = ({
  shops,
  activeShopId: _activeShopId,
  currentDb,
  isTerminalConnected,
  justConnectedHint,
  onDismissConnectedHint,
  cloudUser,
  theme,
  onToggleTheme,
  onConnectShopByNameAndKey,
  onRestoreCloudBackup,
  onDisconnectShop,
  onCreateShop,
  onLoginSuccess,
  onOpenRemoteAnalytics,
  onOpenWebsite,
  onOpenLicensePortal,
}) => {
  const shopLicense = isShopLicenseValid(currentDb.shop);
  const canCreateBranch = isMasterLicenseProvider(cloudUser);
  const [authTab, setAuthTab] = useState<'pin' | 'password'>('pin');
  const [pinInput, setPinInput] = useState('');
  const [selectedStaffForPin, setSelectedStaffForPin] = useState<StaffUser | null>(null);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [showOnboarding, setShowOnboarding] = useState(false);

  // Isolated Shop Name + License Key entry state
  const [connectShopName, setConnectShopName] = useState('');
  const [connectLicenseKey, setConnectLicenseKey] = useState('');
  const [connectBusy, setConnectBusy] = useState(false);
  const [connectError, setConnectError] = useState('');
  const [cloudRestoreBusy, setCloudRestoreBusy] = useState(false);
  const [cloudRestoreFeedback, setCloudRestoreFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  // Onboarding wizard state
  const [wizShopId, setWizShopId] = useState(`SHOP-BR-${Math.floor(10 + Math.random() * 89)}`);
  const [wizName, setWizName] = useState('');
  const [wizBranch, setWizBranch] = useState('');
  const [wizCity, setWizCity] = useState('Lahore');
  const [wizAddress, setWizAddress] = useState('');
  const [wizPhone, setWizPhone] = useState('');
  const [wizCurrency, setWizCurrency] = useState('PKR');
  const [wizTaxRate, setWizTaxRate] = useState('16');
  const [wizTaxMode, setWizTaxMode] = useState<TaxMode>('exclusive');
  const [wizHeader, setWizHeader] = useState('Welcome to our kitchen');
  const [wizFooter, setWizFooter] = useState('Thank you for your business!');
  const [wizAdminName, setWizAdminName] = useState('');
  const [wizAdminUsername, setWizAdminUsername] = useState('admin');
  const [wizAdminPassword, setWizAdminPassword] = useState('admin123');
  const [wizAdminPin, setWizAdminPin] = useState('1234');
  const [wizTemplate, setWizTemplate] = useState<'restaurant' | 'mart_grocery' | 'blank'>('restaurant');
  const [wizError, setWizError] = useState('');

  const handleConnectSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setConnectError('');
    setConnectBusy(true);
    try {
      await onConnectShopByNameAndKey(connectShopName, connectLicenseKey);
      playPosBeep('settle');
      setPinInput('');
      setSelectedStaffForPin(null);
      setErrorMsg('');
    } catch (err) {
      playPosBeep('error');
      setConnectError(
        formatFirestoreUserError(err, 'Could not verify Shop Name and License Key.')
      );
    } finally {
      setConnectBusy(false);
    }
  };

  const handlePinDigit = (digit: string) => {
    setErrorMsg('');
    if (pinInput.length >= 4) return;
    playPosBeep('tap');
    const next = pinInput + digit;
    setPinInput(next);
    if (next.length === 4) {
      const matched = selectedStaffForPin
        ? selectedStaffForPin.active && selectedStaffForPin.pin === next
          ? selectedStaffForPin
          : undefined
        : currentDb.users.find((u) => u.active && u.pin === next);
      if (matched) {
        playPosBeep('settle');
        setSelectedStaffForPin(null);
        onLoginSuccess(matched);
      } else {
        playPosBeep('error');
        setErrorMsg(
          selectedStaffForPin
            ? `Incorrect 4-digit PIN for ${selectedStaffForPin.name}.`
            : 'Invalid 4-digit staff PIN for this shop.'
        );
        setTimeout(() => setPinInput(''), 350);
      }
    }
  };

  const handlePasswordSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    const matched = currentDb.users.find(
      (u) =>
        u.active &&
        u.username.toLowerCase() === username.trim().toLowerCase() &&
        u.password === password
    );
    if (!matched) {
      playPosBeep('error');
      setErrorMsg('Invalid username or password for this shop.');
      return;
    }
    playPosBeep('settle');
    onLoginSuccess(matched);
  };

  const handleQuickStaffTap = (user: StaffUser) => {
    setErrorMsg('');
    if (currentDb.shop.requirePinOnStaffTap) {
      playPosBeep('tap');
      setSelectedStaffForPin(user);
      setAuthTab('pin');
      setPinInput('');
      return;
    }
    playPosBeep('settle');
    onLoginSuccess(user);
  };

  const handleCreateShopSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setWizError('');
    if (!canCreateBranch) {
      setWizError('Master Provider Admin authentication is required to create new branches.');
      return;
    }
    const cleanId = wizShopId.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
    if (!cleanId || !wizName.trim() || !wizAdminName.trim() || !/^\d{4}$/.test(wizAdminPin)) {
      setWizError('Please fill Shop ID, Shop Name, Admin Name, and a valid 4-digit PIN.');
      return;
    }
    if (shops.some((s) => s.shop_id === cleanId)) {
      setWizError(`Shop ID "${cleanId}" already exists on this terminal.`);
      return;
    }

    const businessType: ShopBusinessType =
      wizTemplate === 'mart_grocery' ? 'mart_grocery' : 'restaurant';

    const newShop: ShopConfig = {
      shop_id: cleanId,
      name: wizName.trim(),
      branch: wizBranch.trim() || 'Main Branch',
      city: wizCity.trim() || 'Lahore',
      address: wizAddress.trim() || 'Main Boulevard',
      phone: wizPhone.trim() || '+92 300 0000000',
      ntnTaxId: '',
      currency: wizCurrency.trim().toUpperCase() || 'PKR',
      taxRate: Math.max(0, Number(wizTaxRate) || 0),
      taxMode: wizTaxMode,
      serviceChargePercent: 0,
      deliveryFee: 0,
      receiptHeader: wizHeader.trim(),
      receiptFooter: wizFooter.trim(),
      autoLockMinutes: 15,
      loyaltyEarnRate: 5,
      loyaltyPointValue: 1,
      businessType,
      createdAt: new Date().toISOString(),
    };

    const adminUser: StaffUser = {
      id: `usr-admin-${Date.now()}`,
      name: wizAdminName.trim(),
      username: wizAdminUsername.trim() || 'admin',
      password: wizAdminPassword || 'admin123',
      pin: wizAdminPin,
      role: 'owner',
      active: true,
    };

    const newDb = createNewShopDatabase(newShop, adminUser, wizTemplate);
    playPosBeep('settle');
    setShowOnboarding(false);
    onCreateShop(newDb, adminUser);
  };

  return (
    <div className="min-h-dvh w-full flex flex-col transition-colors">
      {/* Frosted iOS Top Brand Header — strictly zero cross-shop leakage */}
      <header className="min-h-14 py-2 glass-bubble-panel border-x-0 border-t-0 px-4 sm:px-6 flex flex-wrap items-center justify-between gap-2.5 shrink-0 z-10">
        <div className="flex items-center gap-3">
          <div className="h-10 w-10 rounded-[14px] btn-3d-primary flex items-center justify-center font-extrabold text-base">
            T
          </div>
          <span className="text-base font-extrabold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap">
            Trivox POS
          </span>
          {isTerminalConnected && (
            <span className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-blue-50 dark:bg-blue-950/60 border border-blue-200/80 dark:border-blue-800 text-xs font-bold text-blue-700 dark:text-blue-300">
              <Store className="h-3.5 w-3.5" />
              <span className="max-w-[180px] truncate">{currentDb.shop.name}</span>
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2">
          <button
            type="button"
            onClick={() => {
              playPosBeep('tap');
              onToggleTheme();
            }}
            aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
            className="h-10 w-10 rounded-full btn-3d-surface flex items-center justify-center shrink-0"
            title={theme === 'dark' ? 'Daylight Mode' : 'Night Shift Mode'}
          >
            {theme === 'dark' ? (
              <Sun className="h-4 w-4 text-amber-400" />
            ) : (
              <Moon className="h-4 w-4 text-slate-600" />
            )}
          </button>

          {isTerminalConnected && (
            <button
              type="button"
              onClick={() => {
                playPosBeep('tap');
                setPinInput('');
                setSelectedStaffForPin(null);
                setErrorMsg('');
                setConnectShopName('');
                setConnectLicenseKey('');
                setConnectError('');
                onDisconnectShop();
              }}
              className="h-10 px-3.5 rounded-full btn-3d-surface text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0"
              title="Disconnect this shop and sign in to a different Shop Name & License Key"
            >
              <ArrowLeftRight className="h-3.5 w-3.5 text-slate-600 dark:text-slate-300" />
              <span>Switch Shop</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              playPosBeep('tap');
              onOpenRemoteAnalytics();
            }}
            className="h-10 px-3.5 rounded-full btn-3d-surface text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0"
            title="Sign in from any device to view live sales analytics"
          >
            <BarChart3 className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
            <span className="hidden md:inline">Remote Analytics</span>
          </button>

          {isTerminalConnected && canCreateBranch && (
            <button
              type="button"
              onClick={() => {
                playPosBeep('tap');
                onOpenWebsite();
              }}
              className="h-10 px-3.5 rounded-full btn-3d-surface text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0"
              title="Open connected online storefront website (Provider Admin)"
            >
              <Globe className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
              <span className="hidden md:inline">Online Website</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              playPosBeep('tap');
              onOpenLicensePortal();
            }}
            className="h-10 px-3.5 rounded-full btn-3d-surface text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0"
            title="Master Provider Admin"
          >
            <KeyRound className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />
            <span className="hidden md:inline">Provider Admin</span>
          </button>

          {canCreateBranch && (
            <button
              type="button"
              onClick={() => {
                playPosBeep('tap');
                setShowOnboarding(true);
              }}
              className="h-10 px-4 rounded-full btn-3d-primary text-xs sm:text-sm font-bold flex items-center gap-2 whitespace-nowrap shrink-0"
            >
              <Plus className="h-4 w-4" />
              <span>New Shop Wizard</span>
            </button>
          )}
        </div>
      </header>

      {/* Main Split Entry Workspace */}
      <main className="flex-1 flex items-center justify-center p-3 sm:p-6">
        {!isTerminalConnected ? (
          <div className="w-full max-w-4xl grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
            {/* Left Security Overview Card */}
            <section className="lg:col-span-5 glass-bubble-panel rounded-[28px] p-6 flex flex-col justify-between">
              <div className="space-y-4">
                <div className="h-14 w-14 rounded-[18px] btn-3d-primary flex items-center justify-center text-2xl font-black">
                  T
                </div>
                <div>
                  <div className="inline-flex items-center gap-1.5 text-xs font-bold text-blue-600 dark:text-blue-400">
                    <ShieldCheck className="h-4 w-4" />
                    <span>Isolated Multi-Shop Terminal</span>
                  </div>
                  <h1 className="mt-1.5 text-2xl font-extrabold text-slate-900 dark:text-white tracking-tight leading-tight">
                    Sign In to Your Shop
                  </h1>
                  <p className="mt-2 text-xs sm:text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                    Enter your registered <strong>Shop Name</strong> and <strong>License Key</strong> to load only your shop&apos;s POS register, menu catalog, and analytics.
                  </p>
                </div>

                <div className="pt-3 border-t border-slate-200/70 dark:border-slate-800 space-y-2.5 text-xs text-slate-600 dark:text-slate-300">
                  <div className="flex items-start gap-2.5">
                    <span className="h-5 w-5 rounded-full bg-blue-600 text-white text-[11px] font-bold flex items-center justify-center shrink-0 mt-0.5">
                      1
                    </span>
                    <span>Enter the exact Shop Name &amp; Key provided by your Trivox administrator.</span>
                  </div>
                  <div className="flex items-start gap-2.5">
                    <span className="h-5 w-5 rounded-full bg-blue-600 text-white text-[11px] font-bold flex items-center justify-center shrink-0 mt-0.5">
                      2
                    </span>
                    <span>Unlock your register with your 4-digit staff PIN (default new shop PIN: 1234).</span>
                  </div>
                  <div className="flex items-start gap-2.5">
                    <span className="h-5 w-5 rounded-full bg-blue-600 text-white text-[11px] font-bold flex items-center justify-center shrink-0 mt-0.5">
                      3
                    </span>
                    <span>Upload your custom Menu File (JSON/CSV) in Inventory to load your shop&apos;s items.</span>
                  </div>
                </div>
              </div>

              <div className="mt-6 pt-4 border-t border-slate-200/70 dark:border-slate-800 flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                <span className="flex items-center gap-1.5">
                  <Lock className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                  <span>Private shop workspace · zero shared tenants</span>
                </span>
              </div>
            </section>

            {/* Right Shop Name + License Key Connection Form */}
            <section className="lg:col-span-7 glass-bubble-panel rounded-[28px] p-6 sm:p-8 flex flex-col justify-center">
              <div className="border-b border-slate-200/70 dark:border-slate-800 pb-4 mb-5">
                <h2 className="text-lg font-extrabold text-slate-900 dark:text-white tracking-tight">
                  Shop Access Verification
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Each shop has its own private database &amp; menu protected by its License Key
                </p>
              </div>

              {connectError && (
                <div
                  role="alert"
                  className="mb-4 rounded-2xl border border-rose-200 dark:border-rose-800 bg-rose-50/90 dark:bg-rose-950/60 px-4 py-3 text-xs sm:text-sm font-medium text-rose-700 dark:text-rose-300"
                >
                  {connectError}
                </div>
              )}

              <form onSubmit={handleConnectSubmit} className="space-y-4">
                <div>
                  <label
                    htmlFor="shop-connect-name"
                    className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5"
                  >
                    Shop Name *
                  </label>
                  <div className="relative">
                    <Store className="h-4 w-4 text-slate-400 absolute left-4 top-1/2 -translate-y-1/2" />
                    <input
                      id="shop-connect-name"
                      type="text"
                      required
                      autoComplete="organization"
                      value={connectShopName}
                      onChange={(e) => setConnectShopName(e.target.value)}
                      placeholder="e.g. Lahore Fried Chicken"
                      className="w-full h-12 rounded-2xl border border-slate-300/80 dark:border-slate-700 bg-white/95 dark:bg-slate-900/95 pl-11 pr-4 text-sm font-semibold text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="shop-connect-key"
                    className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5"
                  >
                    License Key *
                  </label>
                  <div className="relative">
                    <KeyRound className="h-4 w-4 text-slate-400 absolute left-4 top-1/2 -translate-y-1/2" />
                    <input
                      id="shop-connect-key"
                      type="text"
                      required
                      autoComplete="off"
                      spellCheck={false}
                      value={connectLicenseKey}
                      onChange={(e) => setConnectLicenseKey(normalizeLicenseKey(e.target.value))}
                      placeholder="TRVX-XXXXX-XXXXX-XXXXX"
                      className="w-full h-12 rounded-2xl border border-slate-300/80 dark:border-slate-700 bg-white/95 dark:bg-slate-900/95 pl-11 pr-4 font-mono text-sm font-bold tracking-wider text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={connectBusy}
                  className="h-12 w-full rounded-full btn-3d-primary text-sm font-bold flex items-center justify-center gap-2 disabled:opacity-60"
                >
                  <KeyRound className="h-4 w-4" />
                  <span>{connectBusy ? 'Verifying Shop License...' : 'Verify & Open Shop POS'}</span>
                </button>
              </form>

              <div className="mt-5 pt-4 border-t border-slate-200/70 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                <span>Need a new Shop Name &amp; License Key?</span>
                <button
                  type="button"
                  onClick={() => {
                    playPosBeep('tap');
                    onOpenLicensePortal();
                  }}
                  className="font-bold text-blue-600 dark:text-blue-400 hover:underline"
                >
                  Open Provider Admin
                </button>
              </div>
            </section>
          </div>
        ) : (
        <div className="w-full max-w-5xl grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
          {/* Left Tenant Info & Quick Staff Bubble Cards */}
          <section className="lg:col-span-5 glass-bubble-panel rounded-[28px] p-6 flex flex-col justify-between">
            <div>
              {justConnectedHint && (
                <div className="mb-4 rounded-2xl border border-emerald-300 dark:border-emerald-800 bg-emerald-50/90 dark:bg-emerald-950/50 p-3.5 text-xs space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-extrabold text-emerald-800 dark:text-emerald-300 flex items-center gap-1.5">
                      <CheckCircle2 className="h-4 w-4 shrink-0" />
                      <span>
                        {justConnectedHint.restoredFrom === 'cloud'
                          ? 'Shop, Live Data & Cloud Backups Restored!'
                          : justConnectedHint.restoredFrom === 'server'
                          ? 'Shop Connected & Full Server Backup Restored!'
                          : justConnectedHint.restoredFrom === 'vault'
                          ? 'Shop Connected & Vault Data Restored!'
                          : 'Shop Connected!'}
                      </span>
                    </span>
                    {onDismissConnectedHint && (
                      <button
                        type="button"
                        onClick={onDismissConnectedHint}
                        className="text-[11px] font-bold text-emerald-700 dark:text-emerald-300 hover:underline"
                      >
                        Dismiss
                      </button>
                    )}
                  </div>
                  <p className="text-emerald-800 dark:text-emerald-200 leading-relaxed">
                    {justConnectedHint.restoredFrom === 'cloud'
                      ? 'Your menu, logo, custom QR, orders, expenses, shifts & backups were restored automatically. Previous devices stay logged in.'
                      : justConnectedHint.restoredFrom === 'server'
                      ? 'Your full shop database, staff, orders, shifts, logo & QR were restored from server backup. Previous devices stay logged in.'
                      : justConnectedHint.restoredFrom === 'vault'
                      ? 'Your menu, logo, custom QR, tables, recent orders, expenses & shifts were restored automatically. Previous devices stay logged in — connect Google Cloud below to merge older history & cloud backups.'
                      : 'Previous devices stay logged in. Upload your menu in Inventory after signing in, or restore an existing backup from Google Cloud.'}{' '}
                    {justConnectedHint.restoredCounts && (
                      <span className="font-mono font-bold block mt-1">
                        Synced: {justConnectedHint.restoredCounts.items} items ·{' '}
                        {justConnectedHint.restoredCounts.orders} orders ·{' '}
                        {justConnectedHint.restoredCounts.shifts} shifts ·{' '}
                        {justConnectedHint.restoredCounts.expenses} expenses ·{' '}
                        {justConnectedHint.restoredCounts.customers} customers
                      </span>
                    )}
                    <span className="block mt-1">
                      Default Owner PIN: <strong className="font-mono">{justConnectedHint.defaultPin}</strong>{' '}
                      (<code className="font-mono">{justConnectedHint.defaultUsername}</code> /{' '}
                      <code className="font-mono">{justConnectedHint.defaultPassword}</code>).
                    </span>
                  </p>
                  {onRestoreCloudBackup && justConnectedHint.restoredFrom !== 'cloud' && (
                    <button
                      type="button"
                      disabled={cloudRestoreBusy}
                      onClick={() => {
                        playPosBeep('tap');
                        setCloudRestoreBusy(true);
                        setCloudRestoreFeedback(null);
                        onRestoreCloudBackup()
                          .then((res) => {
                            setCloudRestoreFeedback({ ok: res.ok, text: res.message });
                            playPosBeep(res.ok ? 'settle' : 'error');
                          })
                          .catch((err) => {
                            setCloudRestoreFeedback({
                              ok: false,
                              text: formatCloudAuthError(err),
                            });
                            playPosBeep('error');
                          })
                          .finally(() => setCloudRestoreBusy(false));
                      }}
                      className="h-9 px-3.5 rounded-full btn-3d-primary text-[11px] font-bold inline-flex items-center gap-1.5"
                    >
                      <CloudDownload className="h-3.5 w-3.5" />
                      <span>
                        {cloudRestoreBusy
                          ? 'Checking Google Cloud...'
                          : 'Restore Full Old Backup from Google'}
                      </span>
                    </button>
                  )}
                  {cloudRestoreFeedback && (
                    <div
                      className={`rounded-xl px-2.5 py-1.5 text-[11px] font-semibold ${
                        cloudRestoreFeedback.ok
                          ? 'bg-emerald-100 dark:bg-emerald-900/60 text-emerald-900 dark:text-emerald-100'
                          : 'bg-rose-100 dark:bg-rose-900/60 text-rose-800 dark:text-rose-200'
                      }`}
                    >
                      {cloudRestoreFeedback.text}
                    </div>
                  )}
                  {!cloudRestoreFeedback?.ok && (
                    <AuthDomainFixHint
                      forced={Boolean(getAuthDomainBlockedHost())}
                      message={cloudRestoreFeedback?.text}
                    />
                  )}
                </div>
              )}

              <div className="flex items-start gap-3.5">
                {currentDb.shop.logoDataUrl ? (
                  <img
                    src={currentDb.shop.logoDataUrl}
                    alt={`${currentDb.shop.name} logo`}
                    className="h-14 w-14 rounded-[16px] object-cover border border-slate-200/80 dark:border-slate-700 bg-white shadow-xs shrink-0"
                  />
                ) : (
                  <div className="h-14 w-14 rounded-[16px] btn-3d-primary flex items-center justify-center text-xl font-extrabold shrink-0">
                    {currentDb.shop.name.charAt(0).toUpperCase()}
                  </div>
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-blue-600 dark:text-blue-400">
                    <Store className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">
                      {currentDb.shop.businessType === 'mart_grocery'
                        ? 'Mart & Barcode POS'
                        : 'Restaurant & Café POS'}{' '}
                      · {currentDb.shop.shop_id}
                    </span>
                  </div>
                  <h1 className="mt-1 text-2xl sm:text-[26px] font-extrabold text-slate-900 dark:text-white tracking-tight leading-tight">
                    {currentDb.shop.name}
                  </h1>
                  {currentDb.shop.tagline && (
                    <p className="mt-0.5 text-xs font-medium text-slate-500 dark:text-slate-400">
                      {currentDb.shop.tagline}
                    </p>
                  )}
                </div>
              </div>

              <p className="mt-3 text-xs sm:text-sm text-slate-600 dark:text-slate-400">
                {currentDb.shop.branch} · {currentDb.shop.city} · {currentDb.shop.currency} (
                {currentDb.shop.taxRate}% {currentDb.shop.taxMode})
              </p>

              <div className="mt-5 pt-5 border-t border-slate-200/70 dark:border-slate-800">
                <div className="flex items-center justify-between mb-3">
                  <span className="text-xs font-bold text-slate-500 dark:text-slate-400">
                    {currentDb.shop.hideQuickLoginOnLock
                      ? 'Restricted Terminal Access'
                      : currentDb.shop.requirePinOnStaffTap
                      ? 'Select Staff Profile to Enter PIN'
                      : 'Quick-Switch Staff'}
                  </span>
                  <ShieldCheck className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                </div>

                {currentDb.shop.hideQuickLoginOnLock ? (
                  <div className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/60 p-4 text-xs text-slate-600 dark:text-slate-400 space-y-1.5">
                    <div className="font-bold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                      <Lock className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                      <span>Quick-Switch Staff List Hidden by Admin</span>
                    </div>
                    <p className="leading-relaxed">
                      Enter your personal 4-digit staff PIN or switch to Username &amp; Password to unlock this register.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-2.5 max-h-[300px] overflow-y-auto pos-scroll pr-0.5">
                    {currentDb.users
                      .filter((u) => u.active)
                      .map((user) => {
                        const isSelected = selectedStaffForPin?.id === user.id;
                        return (
                          <button
                            key={user.id}
                            type="button"
                            onClick={() => handleQuickStaffTap(user)}
                            className={`w-full min-h-14 px-3.5 py-2.5 rounded-[18px] flex items-center justify-between text-left ${
                              isSelected ? 'tile-3d tile-3d-active' : 'tile-3d'
                            }`}
                          >
                            <div className="flex items-center gap-3 min-w-0">
                              <span
                                className={`h-10 w-10 rounded-full flex items-center justify-center font-extrabold text-sm shrink-0 ${
                                  ROLE_AVATAR_CLASS[user.role]
                                }`}
                              >
                                {user.name.charAt(0).toUpperCase()}
                              </span>
                              <div className="min-w-0">
                                <div className="text-sm font-bold text-slate-900 dark:text-slate-100 truncate">
                                  {user.name}
                                </div>
                                <div className="text-xs text-slate-500 dark:text-slate-400 truncate">
                                  {ROLE_LABELS[user.role]} · @{user.username}
                                </div>
                              </div>
                            </div>
                            <div className="text-right shrink-0 ml-2 flex items-center gap-1.5 text-slate-500 dark:text-slate-400">
                              <Lock className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                              <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">
                                {currentDb.shop.requirePinOnStaffTap ? 'Enter PIN' : 'Sign In'}
                              </span>
                            </div>
                          </button>
                        );
                      })}
                  </div>
                )}
              </div>
            </div>

            <div className="mt-6 pt-4 border-t border-slate-200/70 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <Lock
                  className={`h-3.5 w-3.5 shrink-0 ${
                    shopLicense.valid
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-amber-600 dark:text-amber-400'
                  }`}
                />
                <span className="truncate">
                  {shopLicense.valid
                    ? `Licensed Store (${currentDb.shop.license?.keyPreview}) · Expires ${currentDb.shop.license?.expiresAt}`
                    : `License Key Required · ${currentDb.shop.shop_id}`}
                </span>
              </div>
              {!shopLicense.valid && (
                <button
                  type="button"
                  onClick={() => {
                    playPosBeep('tap');
                    onOpenLicensePortal();
                  }}
                  className="text-[11px] font-bold text-blue-600 dark:text-blue-400 hover:underline shrink-0"
                >
                  Provider Admin
                </button>
              )}
            </div>
          </section>

          {/* Right iPhone Lockscreen 3D Bubble Dual Login Terminal */}
          <section className="lg:col-span-7 glass-bubble-panel rounded-[28px] p-6 flex flex-col">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200/70 dark:border-slate-800 pb-4">
              <div>
                <h2 className="text-lg font-extrabold text-slate-900 dark:text-white tracking-tight">
                  Terminal Sign In
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Enter 4-digit staff PIN or switch to username &amp; password
                </p>
              </div>
              <div className="flex items-center gap-1 p-1 bubble-dock rounded-full">
                <button
                  type="button"
                  onClick={() => {
                    playPosBeep('tap');
                    setAuthTab('pin');
                    setErrorMsg('');
                  }}
                  className={`h-9 px-4 rounded-full text-xs font-bold transition-all whitespace-nowrap ${
                    authTab === 'pin'
                      ? 'btn-3d-primary'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  4-Digit PIN
                </button>
                <button
                  type="button"
                  onClick={() => {
                    playPosBeep('tap');
                    setAuthTab('password');
                    setErrorMsg('');
                  }}
                  className={`h-9 px-4 rounded-full text-xs font-bold transition-all whitespace-nowrap ${
                    authTab === 'password'
                      ? 'btn-3d-primary'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  Username &amp; Password
                </button>
              </div>
            </div>

            {errorMsg && (
              <div
                role="alert"
                className="mt-4 rounded-2xl border border-rose-200 dark:border-rose-800 bg-rose-50/90 dark:bg-rose-950/60 px-4 py-2.5 text-sm font-medium text-rose-700 dark:text-rose-300"
              >
                {errorMsg}
              </div>
            )}

            {authTab === 'pin' ? (
              <div className="flex-1 flex flex-col items-center justify-center py-2 sm:py-4">
                <div className="rounded-[30px] bg-slate-100/65 dark:bg-slate-900/50 border border-slate-200/75 dark:border-slate-800/80 px-4 sm:px-8 py-5 sm:py-6 flex flex-col items-center">
                  {/* iPhone Passcode Dot Track */}
                  <div className="mb-2.5 text-xs font-semibold text-slate-500 dark:text-slate-400 flex items-center gap-2">
                    <span>
                      {selectedStaffForPin
                        ? `Enter PIN for ${selectedStaffForPin.name}`
                        : 'Enter Staff Passcode'}
                    </span>
                    {selectedStaffForPin && (
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedStaffForPin(null);
                          setPinInput('');
                          setErrorMsg('');
                        }}
                        className="text-blue-600 dark:text-blue-400 font-bold hover:underline"
                      >
                        Reset
                      </button>
                    )}
                  </div>
                  <div className="flex items-center gap-4 mb-6 h-8">
                    {[0, 1, 2, 3].map((slot) => {
                      const filled = slot < pinInput.length;
                      return (
                        <div
                          key={slot}
                          className={`h-4 w-4 rounded-full transition-all duration-150 ${
                            filled
                              ? 'btn-3d-primary scale-125 shadow-md shadow-blue-500/35'
                              : 'border-2 border-slate-300 dark:border-slate-600 bg-white/80 dark:bg-slate-900/70'
                          }`}
                        />
                      );
                    })}
                  </div>

                  {/* Iconic iPhone 3D Circular Bubble Keypad */}
                  <div className="grid grid-cols-3 gap-3.5 justify-items-center">
                    {PIN_KEYPAD_KEYS.map(({ digit, sub }) => (
                      <button
                        key={digit}
                        type="button"
                        onClick={() => handlePinDigit(digit)}
                        className="h-[66px] w-[66px] rounded-full pin-bubble flex flex-col items-center justify-center leading-none"
                      >
                        <span className="font-mono text-2xl font-bold">{digit}</span>
                        {sub && (
                          <span className="text-[9px] font-bold tracking-[0.14em] text-slate-500 dark:text-slate-400 mt-0.5">
                            {sub}
                          </span>
                        )}
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={() => {
                        playPosBeep('tap');
                        setPinInput('');
                        setErrorMsg('');
                      }}
                      className="h-[66px] w-[66px] rounded-full pin-bubble text-xs font-bold text-slate-600 dark:text-slate-300 flex items-center justify-center"
                    >
                      Clear
                    </button>
                    <button
                      type="button"
                      onClick={() => handlePinDigit('0')}
                      className="h-[66px] w-[66px] rounded-full pin-bubble flex flex-col items-center justify-center leading-none"
                    >
                      <span className="font-mono text-2xl font-bold">0</span>
                      <span className="text-[9px] font-bold text-slate-400">+</span>
                    </button>
                    <button
                      type="button"
                      aria-label="Backspace PIN digit"
                      onClick={() => {
                        playPosBeep('tap');
                        setPinInput((p) => p.slice(0, -1));
                      }}
                      className="h-[66px] w-[66px] rounded-full pin-bubble flex items-center justify-center"
                    >
                      <Delete className="h-5 w-5" />
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <form
                onSubmit={handlePasswordSubmit}
                className="flex-1 flex flex-col justify-center max-w-md mx-auto w-full py-6 space-y-4"
              >
                <div>
                  <label
                    htmlFor="login-username"
                    className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                  >
                    Username
                  </label>
                  <input
                    id="login-username"
                    type="text"
                    required
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="e.g. owner, cashier, waiter, kitchen"
                    className="w-full h-12 rounded-2xl border border-slate-300/80 dark:border-slate-700 bg-white/90 dark:bg-slate-900/90 px-4 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
                <div>
                  <label
                    htmlFor="login-password"
                    className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                  >
                    Password
                  </label>
                  <input
                    id="login-password"
                    type="password"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter staff password"
                    className="w-full h-12 rounded-2xl border border-slate-300/80 dark:border-slate-700 bg-white/90 dark:bg-slate-900/90 px-4 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
                <button
                  type="submit"
                  className="h-12 w-full rounded-full btn-3d-primary text-sm font-bold flex items-center justify-center gap-2"
                >
                  <KeyRound className="h-4 w-4" />
                  <span>Sign In to Terminal</span>
                </button>
              </form>
            )}
          </section>
        </div>
        )}
      </main>

      {/* New Shop Onboarding Wizard Modal */}
      {showOnboarding && (
        <div className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-md flex items-center justify-center p-4">
          <div className="glass-bubble-panel rounded-[28px] w-full max-w-2xl max-h-[90vh] flex flex-col shadow-2xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200/70 dark:border-slate-800 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="h-9 w-9 rounded-full btn-3d-primary flex items-center justify-center">
                  <Building2 className="h-4 w-4" />
                </div>
                <h2 className="text-base font-extrabold text-slate-900 dark:text-white">
                  New Shop Onboarding Wizard
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setShowOnboarding(false)}
                className="h-9 px-4 rounded-full btn-3d-surface text-xs font-bold"
              >
                Cancel
              </button>
            </div>

            <form onSubmit={handleCreateShopSubmit} className="p-6 overflow-y-auto pos-scroll space-y-5">
              {wizError && (
                <div className="rounded-2xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-700">
                  {wizError}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="wiz-shop-id" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Unique Shop ID *
                  </label>
                  <input
                    id="wiz-shop-id"
                    type="text"
                    required
                    value={wizShopId}
                    onChange={(e) => setWizShopId(e.target.value)}
                    className="w-full h-11 rounded-2xl border border-slate-300/80 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 font-mono text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="wiz-shop-name" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Shop / Restaurant Name *
                  </label>
                  <input
                    id="wiz-shop-name"
                    type="text"
                    required
                    value={wizName}
                    onChange={(e) => setWizName(e.target.value)}
                    placeholder="e.g. Clifton Roast Café"
                    className="w-full h-11 rounded-2xl border border-slate-300/80 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="wiz-branch" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Branch
                  </label>
                  <input
                    id="wiz-branch"
                    type="text"
                    value={wizBranch}
                    onChange={(e) => setWizBranch(e.target.value)}
                    placeholder="e.g. DHA Phase 6"
                    className="w-full h-11 rounded-2xl border border-slate-300/80 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="wiz-city" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    City
                  </label>
                  <input
                    id="wiz-city"
                    type="text"
                    value={wizCity}
                    onChange={(e) => setWizCity(e.target.value)}
                    className="w-full h-11 rounded-2xl border border-slate-300/80 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="wiz-address" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Street Address
                  </label>
                  <input
                    id="wiz-address"
                    type="text"
                    value={wizAddress}
                    onChange={(e) => setWizAddress(e.target.value)}
                    className="w-full h-11 rounded-2xl border border-slate-300/80 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="wiz-phone" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Phone Number
                  </label>
                  <input
                    id="wiz-phone"
                    type="text"
                    value={wizPhone}
                    onChange={(e) => setWizPhone(e.target.value)}
                    className="w-full h-11 rounded-2xl border border-slate-300/80 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="wiz-currency" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Currency Code
                  </label>
                  <input
                    id="wiz-currency"
                    type="text"
                    value={wizCurrency}
                    onChange={(e) => setWizCurrency(e.target.value)}
                    className="w-full h-11 rounded-2xl border border-slate-300/80 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 font-mono text-sm"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label htmlFor="wiz-tax" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      Tax %
                    </label>
                    <input
                      id="wiz-tax"
                      type="number"
                      min="0"
                      max="50"
                      step="0.5"
                      value={wizTaxRate}
                      onChange={(e) => setWizTaxRate(e.target.value)}
                      className="w-full h-11 rounded-2xl border border-slate-300/80 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 font-mono text-sm"
                    />
                  </div>
                  <div>
                    <label htmlFor="wiz-tax-mode" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      Tax Mode
                    </label>
                    <select
                      id="wiz-tax-mode"
                      value={wizTaxMode}
                      onChange={(e) => setWizTaxMode(e.target.value as TaxMode)}
                      className="w-full h-11 rounded-2xl border border-slate-300/80 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 text-sm"
                    >
                      <option value="exclusive">Exclusive</option>
                      <option value="inclusive">Inclusive</option>
                    </select>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-slate-200/70 dark:border-slate-800">
                <div>
                  <label htmlFor="wiz-header" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Receipt Header
                  </label>
                  <input
                    id="wiz-header"
                    type="text"
                    value={wizHeader}
                    onChange={(e) => setWizHeader(e.target.value)}
                    className="w-full h-11 rounded-2xl border border-slate-300/80 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="wiz-footer" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Receipt Footer
                  </label>
                  <input
                    id="wiz-footer"
                    type="text"
                    value={wizFooter}
                    onChange={(e) => setWizFooter(e.target.value)}
                    className="w-full h-11 rounded-2xl border border-slate-300/80 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 text-sm"
                  />
                </div>
              </div>

              <div className="pt-2 border-t border-slate-200/70 dark:border-slate-800">
                <h3 className="text-xs font-bold text-slate-700 dark:text-slate-300 mb-3 flex items-center gap-1.5">
                  <UserCheck className="h-4 w-4 text-blue-600" />
                  Owner / Admin Credentials
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                  <input
                    type="text"
                    required
                    aria-label="Owner Full Name"
                    placeholder="Owner Name *"
                    value={wizAdminName}
                    onChange={(e) => setWizAdminName(e.target.value)}
                    className="h-11 rounded-2xl border border-slate-300/80 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 text-sm"
                  />
                  <input
                    type="text"
                    required
                    aria-label="Owner Username"
                    placeholder="Username"
                    value={wizAdminUsername}
                    onChange={(e) => setWizAdminUsername(e.target.value)}
                    className="h-11 rounded-2xl border border-slate-300/80 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 text-sm"
                  />
                  <input
                    type="password"
                    required
                    aria-label="Owner Password"
                    placeholder="Password"
                    value={wizAdminPassword}
                    onChange={(e) => setWizAdminPassword(e.target.value)}
                    className="h-11 rounded-2xl border border-slate-300/80 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 text-sm"
                  />
                  <input
                    type="password"
                    inputMode="numeric"
                    required
                    maxLength={4}
                    aria-label="Owner 4-Digit PIN"
                    placeholder="4-Digit PIN"
                    value={wizAdminPin}
                    onChange={(e) => setWizAdminPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                    className="h-11 rounded-2xl border border-slate-300/80 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 font-mono text-sm"
                  />
                </div>
              </div>

              <div className="pt-2 border-t border-slate-200/70 dark:border-slate-800 space-y-2">
                <span className="block text-xs font-bold text-slate-700 dark:text-slate-300">
                  Business Mode &amp; Starter Catalog
                </span>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  {(
                    [
                      { id: 'restaurant', label: 'Restaurant & Café', sub: 'Tables, KOT & Menu' },
                      { id: 'mart_grocery', label: 'Mart & Grocery', sub: 'EAN-13 Barcodes & Kg' },
                      { id: 'blank', label: 'Blank Catalog', sub: 'Start from scratch' },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => {
                        playPosBeep('tap');
                        setWizTemplate(opt.id);
                        if (opt.id === 'mart_grocery') {
                          setWizHeader('Fresh Produce & Express Grocery Checkout');
                        } else if (opt.id === 'restaurant') {
                          setWizHeader('Welcome to our kitchen');
                        }
                      }}
                      className={`p-3 rounded-2xl flex flex-col items-start justify-center text-left whitespace-normal transition-all ${
                        wizTemplate === opt.id ? 'btn-3d-primary' : 'btn-3d-surface'
                      }`}
                    >
                      <div className="text-xs font-extrabold">{opt.label}</div>
                      <div
                        className={`text-[11px] mt-0.5 ${
                          wizTemplate === opt.id ? 'text-blue-100' : 'text-slate-500 dark:text-slate-400'
                        }`}
                      >
                        {opt.sub}
                      </div>
                    </button>
                  ))}
                </div>
              </div>

              <div className="pt-3 border-t border-slate-200/70 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
                <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  A provider-issued License Key will be required after setup to unlock this shop.
                </span>
                <button
                  type="submit"
                  className="h-11 px-6 rounded-full btn-3d-primary text-sm font-bold flex items-center gap-2"
                >
                  <CheckCircle2 className="h-4 w-4" />
                  Provision Isolated Shop
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
