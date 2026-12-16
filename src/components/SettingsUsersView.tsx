import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Bike,
  CheckCircle2,
  Clock,
  Coins,
  Eye,
  EyeOff,
  Globe,
  History,
  ImagePlus,
  KeyRound,
  Lock,
  Plus,
  QrCode,
  Search,
  Shield,
  Store,
  Trash2,
  UserCheck,
  UserCog,
  UserPlus,
  Volume2,
  X,
} from 'lucide-react';
import type {
  AuditLogEntry,
  ShopBusinessType,
  ShopConfig,
  StaffRole,
  StaffUser,
  TaxMode,
} from '../types/pos';
import { computeCartTotals, formatMoney, getBusinessDayWindowLabel } from '../core/posEngine';
import {
  getPosSoundProfile,
  getPosSoundVolume,
  playPosBeep,
  setPosSoundProfile,
  setPosSoundVolume,
  type PosSoundKind,
} from '../services/soundService';
import { ProductBarcodeSvg } from './MenuArtwork';
import { isShopLicenseValid } from '../services/licenseService';
import {
  processCustomQrToDataUrl,
  processLogoToDarkFillDataUrl,
} from '../utils/thermalImage';

const SOUND_TESTS: Array<{ id: PosSoundKind; label: string }> = [
  { id: 'scan', label: 'Barcode Scan' },
  { id: 'add', label: 'Add Item' },
  { id: 'kot', label: 'Kitchen KOT' },
  { id: 'settle', label: 'Bill Paid' },
  { id: 'print', label: 'Thermal Print' },
  { id: 'web_order', label: 'New Web Order' },
];

type AdminSection = 'store_logo' | 'tax_loyalty' | 'staff_security' | 'security_audit';

interface SettingsUsersViewProps {
  shop: ShopConfig;
  users: StaffUser[];
  currentUserId: string;
  auditLogs: AuditLogEntry[];
  onUpdateShop: (next: ShopConfig) => void;
  onSaveUser: (user: StaffUser, auditDetails?: string) => void;
  onDeleteUser: (userId: string) => void;
  onOpenWebsiteSetup?: () => void;
  onOpenLicensePortal?: () => void;
}

const ROLE_LABELS: Record<StaffRole, string> = {
  owner: 'Owner / Admin',
  cashier: 'Cashier',
  waiter: 'Waiter / Server',
  kitchen: 'Kitchen Staff',
};

const ROLE_AVATAR_STYLES: Record<StaffRole, string> = {
  owner: 'btn-3d-primary',
  cashier: 'btn-3d-emerald',
  waiter: 'btn-3d-amber',
  kitchen: 'btn-3d-dark',
};

export const SettingsUsersView: React.FC<SettingsUsersViewProps> = ({
  shop,
  users,
  currentUserId,
  auditLogs,
  onUpdateShop,
  onSaveUser,
  onDeleteUser,
  onOpenWebsiteSetup,
  onOpenLicensePortal,
}) => {
  const [activeSection, setActiveSection] = useState<AdminSection>('store_logo');
  const [shopDraft, setShopDraft] = useState<ShopConfig>(shop);
  const [savedNotice, setSavedNotice] = useState('');
  const [errorNotice, setErrorNotice] = useState('');
  const logoInputRef = useRef<HTMLInputElement | null>(null);
  const qrInputRef = useRef<HTMLInputElement | null>(null);

  // Staff directory state
  const [staffSearch, setStaffSearch] = useState('');
  const [staffModalOpen, setStaffModalOpen] = useState(false);
  const [editingUser, setEditingUser] = useState<StaffUser | null>(null);
  const [formName, setFormName] = useState('');
  const [formUsername, setFormUsername] = useState('');
  const [formRole, setFormRole] = useState<StaffRole>('cashier');
  const [formActive, setFormActive] = useState(true);
  const [formPin, setFormPin] = useState('');
  const [formPassword, setFormPassword] = useState('');
  const [showPinInput, setShowPinInput] = useState(false);
  const [showPasswordInput, setShowPasswordInput] = useState(false);
  const [staffFormError, setStaffFormError] = useState('');
  const [confirmDeleteUserId, setConfirmDeleteUserId] = useState<string | null>(null);

  // Audit log filters
  const [auditSearch, setAuditSearch] = useState('');
  const [auditActionFilter, setAuditActionFilter] = useState<string>('ALL');
  const [newRiderName, setNewRiderName] = useState('');
  const [newRiderPhone, setNewRiderPhone] = useState('');
  const [newRiderCommission, setNewRiderCommission] = useState('');
  const [newZoneName, setNewZoneName] = useState('');
  const [newZoneFee, setNewZoneFee] = useState('');
  const [newZoneEta, setNewZoneEta] = useState('35');

  // Hardware audio settings
  const [soundProfile, setSoundProfileState] = useState<'modern' | 'classic' | 'chime'>(() =>
    getPosSoundProfile()
  );
  const [soundVolume, setSoundVolumeState] = useState<number>(() => getPosSoundVolume());

  useEffect(() => {
    setShopDraft(shop);
  }, [shop]);

  const showSuccess = (message: string) => {
    setErrorNotice('');
    setSavedNotice(message);
    setTimeout(() => {
      setSavedNotice((prev) => (prev === message ? '' : prev));
    }, 3400);
  };

  const activeOwnerCount = useMemo(
    () => users.filter((u) => u.active && u.role === 'owner').length,
    [users]
  );

  const filteredUsers = useMemo(() => {
    const q = staffSearch.trim().toLowerCase();
    if (!q) return users;
    return users.filter(
      (u) =>
        u.name.toLowerCase().includes(q) ||
        u.username.toLowerCase().includes(q) ||
        u.role.toLowerCase().includes(q)
    );
  }, [users, staffSearch]);

  const auditActionOptions = useMemo(() => {
    const unique = Array.from(new Set(auditLogs.map((l) => l.action)));
    return ['ALL', ...unique];
  }, [auditLogs]);

  const filteredAuditLogs = useMemo(() => {
    const q = auditSearch.trim().toLowerCase();
    return auditLogs.filter((log) => {
      if (auditActionFilter !== 'ALL' && log.action !== auditActionFilter) return false;
      if (!q) return true;
      return (
        log.user_name.toLowerCase().includes(q) ||
        log.action.toLowerCase().includes(q) ||
        log.details.toLowerCase().includes(q)
      );
    });
  }, [auditLogs, auditSearch, auditActionFilter]);

  const sampleTotals = useMemo(() => {
    return computeCartTotals(
      [
        {
          lineId: 'sample-1',
          menuItemId: 'sample',
          categoryId: 'sample',
          kotStation: 'hot_kitchen',
          name: 'Sample Order',
          unitPrice: 1000,
          quantity: 1,
          modifiers: [],
        },
      ],
      undefined,
      shopDraft.taxRate,
      shopDraft.taxMode,
      0,
      shopDraft.serviceChargePercent ?? 0,
      0,
      0
    );
  }, [shopDraft.taxRate, shopDraft.taxMode, shopDraft.serviceChargePercent]);

  const handleSaveShopSettings = (e?: React.FormEvent, message?: string) => {
    if (e) e.preventDefault();
    if (!shopDraft.name.trim()) {
      setErrorNotice('Shop Name cannot be empty.');
      return;
    }
    playPosBeep('add');
    onUpdateShop({
      ...shopDraft,
      name: shopDraft.name.trim(),
      branch: shopDraft.branch.trim() || 'Main Branch',
      city: shopDraft.city.trim() || 'Lahore',
      currency: shopDraft.currency.trim().toUpperCase() || 'PKR',
    });
    showSuccess(message || 'Shop profile, logo, tax rules, and security settings saved.');
  };

  const handleLogoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorNotice('');
    try {
      const dataUrl = await processLogoToDarkFillDataUrl(file);
      const nextShop: ShopConfig = {
        ...shopDraft,
        logoDataUrl: dataUrl,
        showLogoOnReceipt: shopDraft.showLogoOnReceipt ?? true,
      };
      setShopDraft(nextShop);
      onUpdateShop(nextShop);
      playPosBeep('add');
      showSuccess('Dark-fill thermal shop logo updated across receipts, lockscreen & reports.');
    } catch (err) {
      playPosBeep('error');
      setErrorNotice(err instanceof Error ? err.message : 'Unable to process logo image.');
    } finally {
      e.target.value = '';
    }
  };

  const handleRemoveLogo = () => {
    const nextShop: ShopConfig = { ...shopDraft, logoDataUrl: undefined };
    setShopDraft(nextShop);
    onUpdateShop(nextShop);
    playPosBeep('tap');
    showSuccess('Custom shop logo removed. Monogram emblem restored.');
  };

  const handleCustomQrUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorNotice('');
    try {
      const dataUrl = await processCustomQrToDataUrl(file);
      const nextShop: ShopConfig = {
        ...shopDraft,
        customBillQrImageDataUrl: dataUrl,
      };
      setShopDraft(nextShop);
      onUpdateShop(nextShop);
      playPosBeep('add');
      showSuccess('Custom shop QR code uploaded! It will print directly on customer receipts & QR standee.');
    } catch (err) {
      playPosBeep('error');
      setErrorNotice(err instanceof Error ? err.message : 'Unable to process QR code image.');
    } finally {
      e.target.value = '';
    }
  };

  const handleRemoveCustomQr = () => {
    const nextShop: ShopConfig = { ...shopDraft, customBillQrImageDataUrl: undefined };
    setShopDraft(nextShop);
    onUpdateShop(nextShop);
    playPosBeep('tap');
    showSuccess('Custom QR image removed. Fallback link QR restored.');
  };

  const openAddStaffModal = () => {
    playPosBeep('tap');
    setEditingUser(null);
    setFormName('');
    setFormUsername('');
    setFormRole('cashier');
    setFormActive(true);
    setFormPin('');
    setFormPassword('');
    setShowPinInput(false);
    setShowPasswordInput(false);
    setStaffFormError('');
    setStaffModalOpen(true);
  };

  const openEditStaffModal = (user: StaffUser) => {
    playPosBeep('tap');
    setEditingUser(user);
    setFormName(user.name);
    setFormUsername(user.username);
    setFormRole(user.role);
    setFormActive(user.active);
    setFormPin('');
    setFormPassword('');
    setShowPinInput(false);
    setShowPasswordInput(false);
    setStaffFormError('');
    setStaffModalOpen(true);
  };

  const handleStaffModalSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setStaffFormError('');

    const cleanName = formName.trim();
    const cleanUsername = formUsername.trim().replace(/\s+/g, '');
    if (!cleanName || !cleanUsername) {
      setStaffFormError('Full name and username are required.');
      return;
    }

    const usernameClash = users.some(
      (u) =>
        u.id !== editingUser?.id &&
        u.username.toLowerCase() === cleanUsername.toLowerCase()
    );
    if (usernameClash) {
      setStaffFormError(`Username "@${cleanUsername}" is already assigned to another staff member.`);
      return;
    }

    // Validate PIN: required on new user; optional on edit (blank = keep existing)
    let nextPin = editingUser?.pin || '';
    if (!editingUser || formPin.length > 0) {
      if (!/^\d{4}$/.test(formPin)) {
        setStaffFormError('Staff PIN must be exactly 4 digits (0-9).');
        return;
      }
      const pinClash = users.some((u) => u.id !== editingUser?.id && u.pin === formPin);
      if (pinClash) {
        setStaffFormError('That 4-digit PIN is already used by another staff member. Choose a unique PIN.');
        return;
      }
      nextPin = formPin;
    }

    // Validate Password: required on new user; optional on edit (blank = keep existing)
    let nextPassword = editingUser?.password || '';
    if (!editingUser) {
      if (formPassword.length < 4) {
        setStaffFormError('Password must be at least 4 characters long.');
        return;
      }
      nextPassword = formPassword;
    } else if (formPassword.length > 0) {
      if (formPassword.length < 4) {
        setStaffFormError('New password must be at least 4 characters long.');
        return;
      }
      nextPassword = formPassword;
    }

    // Guard against disabling or demoting the last active owner
    if (
      editingUser &&
      editingUser.role === 'owner' &&
      editingUser.active &&
      activeOwnerCount <= 1 &&
      (formRole !== 'owner' || !formActive)
    ) {
      setStaffFormError('At least one active Owner / Admin account must remain enabled.');
      return;
    }

    const payload: StaffUser = {
      id: editingUser ? editingUser.id : `usr-${Date.now()}`,
      name: cleanName,
      username: cleanUsername,
      password: nextPassword,
      pin: nextPin,
      role: formRole,
      active: formActive,
    };

    const changes: string[] = [];
    if (editingUser) {
      if (formPin.length > 0) changes.push('PIN reset');
      if (formPassword.length > 0) changes.push('password updated');
      if (editingUser.role !== formRole) changes.push(`role -> ${formRole}`);
      if (editingUser.active !== formActive) changes.push(formActive ? 'activated' : 'disabled');
    }

    const auditSummary = editingUser
      ? `Updated @${payload.username}${changes.length ? ` (${changes.join(', ')})` : ''}`
      : `Created staff @${payload.username} (${payload.role}) with masked PIN & password`;

    playPosBeep('add');
    onSaveUser(payload, auditSummary);
    setStaffModalOpen(false);
    showSuccess(
      editingUser
        ? `Saved credentials & role updates for ${payload.name}.`
        : `Created staff account for ${payload.name}.`
    );
  };

  const handleToggleUserActive = (user: StaffUser) => {
    if (user.active && user.role === 'owner' && activeOwnerCount <= 1) {
      playPosBeep('error');
      setErrorNotice('Cannot disable the last active Owner / Admin account.');
      return;
    }
    playPosBeep('tap');
    onSaveUser(
      { ...user, active: !user.active },
      `${!user.active ? 'Enabled' : 'Disabled'} staff access for @${user.username}`
    );
    showSuccess(`${user.name} is now ${!user.active ? 'active' : 'disabled'}.`);
  };

  const handleConfirmDeleteUser = (user: StaffUser) => {
    if (user.id === currentUserId) {
      setErrorNotice('You cannot delete the currently signed-in account.');
      setConfirmDeleteUserId(null);
      return;
    }
    if (user.role === 'owner' && user.active && activeOwnerCount <= 1) {
      setErrorNotice('Cannot remove the last active Owner / Admin account.');
      setConfirmDeleteUserId(null);
      return;
    }
    playPosBeep('tap');
    onDeleteUser(user.id);
    setConfirmDeleteUserId(null);
    showSuccess(`Removed staff account ${user.name}.`);
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
      {/* Top Sticky Admin Segmented Workspace Header */}
      <div className="glass-bubble-panel border-x-0 border-t-0 px-3 sm:px-5 py-3 flex flex-wrap items-center justify-between gap-2.5 sm:gap-3 shrink-0 z-10">
        <div className="flex items-center gap-3 min-w-0">
          {shopDraft.logoDataUrl ? (
            <img
              src={shopDraft.logoDataUrl}
              alt={shopDraft.name}
              className="h-10 w-10 rounded-[12px] object-cover border border-slate-200 dark:border-slate-700 bg-white shrink-0"
            />
          ) : (
            <div className="h-10 w-10 rounded-[12px] btn-3d-primary flex items-center justify-center font-extrabold text-sm shrink-0">
              {shopDraft.name.charAt(0).toUpperCase()}
            </div>
          )}
          <div className="min-w-0">
            <h1 className="text-base sm:text-lg font-extrabold text-slate-900 dark:text-white tracking-tight truncate">
              Admin &amp; Store Control Center
            </h1>
            <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
              {shop.name} · {shop.branch} · <span className="font-mono">{shop.shop_id}</span>
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1 p-1 bubble-dock rounded-full overflow-x-auto no-scrollbar max-w-full">
          {(
            [
              { id: 'store_logo', label: 'Store & Logo', Icon: Store },
              { id: 'tax_loyalty', label: 'Tax & Loyalty', Icon: Coins },
              { id: 'staff_security', label: 'Staff, PINs & Passwords', Icon: Shield },
              { id: 'security_audit', label: 'Security & Audit', Icon: History },
            ] as const
          ).map(({ id, label, Icon }) => {
            const active = activeSection === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => {
                  playPosBeep('tap');
                  setActiveSection(id);
                }}
                className={`h-9 px-3.5 rounded-full text-xs font-bold flex items-center gap-1.5 whitespace-nowrap transition-all ${
                  active
                    ? 'btn-3d-primary'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <Icon className="h-3.5 w-3.5 shrink-0" />
                <span>{label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Scrollable Workspace Content */}
      <div className="flex-1 min-h-0 overflow-y-auto pos-scroll p-3 sm:p-5 space-y-4 sm:space-y-5">
        {savedNotice && (
          <div
            role="status"
            className="rounded-2xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/60 px-4 py-3 text-xs font-semibold text-emerald-800 dark:text-emerald-300 flex items-center gap-2"
          >
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>{savedNotice}</span>
          </div>
        )}

        {errorNotice && (
          <div
            role="alert"
            className="rounded-2xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/60 px-4 py-3 text-xs font-semibold text-rose-700 dark:text-rose-300 flex items-center gap-2"
          >
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{errorNotice}</span>
          </div>
        )}

        {/* TAB 1: STORE PROFILE & BRAND LOGO */}
        {activeSection === 'store_logo' && (
          <form
            onSubmit={(e) => handleSaveShopSettings(e, 'Store profile, logo, and receipt templates saved.')}
            className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start"
          >
            {/* Logo & Receipt Branding Column */}
            <section className="lg:col-span-4 glass-bubble-panel rounded-[24px] p-5 space-y-4">
              <div className="flex items-center justify-between border-b border-slate-200/70 dark:border-slate-800 pb-3">
                <div className="flex items-center gap-2">
                  <ImagePlus className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                  <h2 className="text-sm font-extrabold text-slate-900 dark:text-white">
                    Shop Logo &amp; Brand Mark
                  </h2>
                </div>
              </div>

              <div className="rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-900/60 p-5 flex flex-col items-center text-center gap-3">
                {shopDraft.logoDataUrl ? (
                  <img
                    src={shopDraft.logoDataUrl}
                    alt={`${shopDraft.name} logo preview`}
                    className="h-24 w-24 rounded-2xl object-contain bg-white p-1.5 border border-slate-200 dark:border-slate-700 shadow-sm"
                  />
                ) : (
                  <div className="h-24 w-24 rounded-2xl btn-3d-primary flex items-center justify-center text-3xl font-extrabold">
                    {shopDraft.name.charAt(0).toUpperCase()}
                  </div>
                )}

                <div className="space-y-1">
                  <div className="text-xs font-bold text-slate-800 dark:text-slate-200">
                    {shopDraft.logoDataUrl ? 'Dark-Fill Thermal Logo Active' : 'Using Default Monogram Mark'}
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Auto-converts PNG, JPG, WebP &amp; SVG into crisp dark-fill ink for thermal printers &amp; PDF bills.
                  </p>
                </div>

                <input
                  ref={logoInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/svg+xml,.svg"
                  onChange={handleLogoUpload}
                  className="hidden"
                  aria-label="Upload shop logo image"
                />

                <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => logoInputRef.current?.click()}
                    className="h-9 px-4 rounded-full btn-3d-primary text-xs font-bold flex items-center gap-1.5"
                  >
                    <ImagePlus className="h-3.5 w-3.5" />
                    <span>{shopDraft.logoDataUrl ? 'Replace Logo' : 'Upload Logo'}</span>
                  </button>
                  {shopDraft.logoDataUrl && (
                    <button
                      type="button"
                      onClick={handleRemoveLogo}
                      className="h-9 px-3.5 rounded-full btn-3d-surface text-xs font-bold text-rose-600 dark:text-rose-400 flex items-center gap-1.5"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      <span>Remove</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Per-Shop Custom QR Image Upload */}
              <div className="rounded-2xl border border-dashed border-blue-300 dark:border-blue-800/70 bg-blue-50/50 dark:bg-blue-950/20 p-4 flex flex-col items-center text-center gap-2.5">
                <div className="flex items-center gap-1.5 text-xs font-extrabold text-slate-900 dark:text-white">
                  <QrCode className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                  <span>Custom Shop QR Code Image</span>
                </div>
                {shopDraft.customBillQrImageDataUrl ? (
                  <img
                    src={shopDraft.customBillQrImageDataUrl}
                    alt="Uploaded custom shop QR"
                    className="h-24 w-24 rounded-xl object-contain bg-white p-1.5 border border-slate-300 [image-rendering:pixelated]"
                  />
                ) : (
                  <div className="h-16 w-16 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 flex items-center justify-center text-slate-400">
                    <QrCode className="h-8 w-8" />
                  </div>
                )}
                <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-snug">
                  Upload your own Raast / JazzCash / Review / WhatsApp QR picture for <strong>{shopDraft.name}</strong>. Printed directly on every receipt instead of auto-generated QR.
                </p>
                <input
                  ref={qrInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/svg+xml,.svg"
                  onChange={handleCustomQrUpload}
                  className="hidden"
                  aria-label="Upload custom shop QR image"
                />
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => qrInputRef.current?.click()}
                    className="h-9 px-4 rounded-full btn-3d-primary text-xs font-bold flex items-center gap-1.5"
                  >
                    <QrCode className="h-3.5 w-3.5" />
                    <span>{shopDraft.customBillQrImageDataUrl ? 'Replace Custom QR' : 'Upload Custom QR'}</span>
                  </button>
                  {shopDraft.customBillQrImageDataUrl && (
                    <button
                      type="button"
                      onClick={handleRemoveCustomQr}
                      className="h-9 px-3.5 rounded-full btn-3d-surface text-xs font-bold text-rose-600 dark:text-rose-400 flex items-center gap-1.5"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      <span>Remove</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Thermal / Report Logo Toggle */}
              <label className="flex items-center justify-between gap-3 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white/70 dark:bg-slate-900/60 px-3.5 py-3 cursor-pointer">
                <div>
                  <div className="text-xs font-bold text-slate-900 dark:text-white">
                    Print Logo on Receipts &amp; A4
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    Include uploaded logo on customer thermal slips and A4 reports
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={shopDraft.showLogoOnReceipt !== false}
                  onChange={(e) =>
                    setShopDraft({ ...shopDraft, showLogoOnReceipt: e.target.checked })
                  }
                  className="h-4 w-4 accent-blue-600 rounded"
                />
              </label>

              {/* Live Receipt Header & Bill Footer Preview */}
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white text-slate-950 p-4 font-mono text-[10px] text-center space-y-1.5 tabular-nums shadow-xs">
                <div className="text-[9px] uppercase tracking-wider text-slate-400 font-sans font-bold mb-1">
                  Live Bill Design Preview
                </div>
                <div className="border-t-2 border-b-[1.5px] border-slate-950 py-2 space-y-0.5">
                  {shopDraft.logoDataUrl && shopDraft.showLogoOnReceipt !== false && (
                    <img
                      src={shopDraft.logoDataUrl}
                      alt="Receipt logo preview"
                      className="h-10 max-w-[110px] mx-auto mb-1 object-contain contrast-125"
                    />
                  )}
                  <div className="font-black text-[13px] tracking-wide leading-tight break-words">
                    {shopDraft.name.toUpperCase()}
                  </div>
                  {shopDraft.tagline && <div className="text-[9.5px] text-slate-700 font-semibold">{shopDraft.tagline}</div>}
                  <div className="text-[9.5px] text-slate-600">
                    {shopDraft.branch} · {shopDraft.city}
                  </div>
                  <div className="text-[9.5px] text-slate-800 font-bold">{shopDraft.phone}</div>
                  {(shopDraft.websiteCustomDomain || shopDraft.website) && (
                    <div className="text-[9.5px] font-extrabold text-slate-950">
                      {shopDraft.websiteCustomDomain || shopDraft.website}
                    </div>
                  )}
                </div>

                <div className="flex items-center justify-between text-[9.5px] py-0.5">
                  <span className="font-bold">INV: ORD-1042</span>
                  <span className="px-1.5 py-0.5 bg-slate-950 text-white rounded text-[9px] font-extrabold">
                    TOKEN #042
                  </span>
                </div>

                <div className="border-y border-slate-950 py-1 text-[9.5px] text-left space-y-0.5">
                  <div className="grid grid-cols-12 font-extrabold uppercase text-[8.5px] text-slate-600 border-b border-dotted border-slate-300 pb-0.5">
                    <span className="col-span-6">Item</span>
                    <span className="col-span-2 text-right">Qty</span>
                    <span className="col-span-4 text-right">Amount</span>
                  </div>
                  <div className="grid grid-cols-12 font-bold">
                    <span className="col-span-6 truncate">Signature Combo</span>
                    <span className="col-span-2 text-right">2</span>
                    <span className="col-span-4 text-right">1,900</span>
                  </div>
                </div>

                <div className="flex justify-between font-black text-[11px] border-b-2 border-slate-950 pb-1">
                  <span>GRAND TOTAL</span>
                  <span>{shopDraft.currency} 1,900</span>
                </div>

                <div className="pt-1 flex justify-center">
                  <ProductBarcodeSvg code="ORD-1042" height={32} showLabel className="max-w-[180px]" />
                </div>
                {(shopDraft.customBillQrImageDataUrl || shopDraft.customBillQrValue) && (
                  <div className="pt-1 flex flex-col items-center gap-1">
                    {shopDraft.customBillQrImageDataUrl && (
                      <img
                        src={shopDraft.customBillQrImageDataUrl}
                        alt="Live custom QR preview"
                        className="h-14 w-14 border border-slate-300 bg-white p-0.5 object-contain [image-rendering:pixelated]"
                      />
                    )}
                    <div className="text-[9px] font-extrabold text-slate-900 uppercase">
                      QR: {shopDraft.customBillQrLabel || 'Scan QR Code'}
                    </div>
                  </div>
                )}
                <div className="pt-1 border-t border-dashed border-slate-300 text-[9px] font-extrabold text-slate-900 uppercase">
                  Partner: {shopDraft.billPartnerDomain || 'trivoxsolutions.online'}
                </div>
              </div>
            </section>

            {/* Store Details & Receipt Copy Column */}
            <section className="lg:col-span-8 glass-bubble-panel rounded-[24px] p-5 space-y-4">
              <div className="flex items-center justify-between border-b border-slate-200/70 dark:border-slate-800 pb-3">
                <div className="flex items-center gap-2">
                  <Store className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                  <h2 className="text-sm font-extrabold text-slate-900 dark:text-white">
                    Store Profile, Contact &amp; Receipt Copy
                  </h2>
                </div>
                <span className="font-mono text-xs font-bold text-slate-500 dark:text-slate-400">
                  {shop.shop_id}
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Shop / Business Name *
                  </label>
                  <input
                    type="text"
                    required
                    value={shopDraft.name}
                    onChange={(e) => setShopDraft({ ...shopDraft, name: e.target.value })}
                    className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-sm text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Brand Tagline / Subtitle
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. Fresh Kitchen & Express Checkout"
                    value={shopDraft.tagline || ''}
                    onChange={(e) => setShopDraft({ ...shopDraft, tagline: e.target.value })}
                    className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-sm text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Branch Name
                  </label>
                  <input
                    type="text"
                    value={shopDraft.branch}
                    onChange={(e) => setShopDraft({ ...shopDraft, branch: e.target.value })}
                    className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-sm text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    City
                  </label>
                  <input
                    type="text"
                    value={shopDraft.city}
                    onChange={(e) => setShopDraft({ ...shopDraft, city: e.target.value })}
                    className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-sm text-slate-900 dark:text-white"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Street Address
                  </label>
                  <input
                    type="text"
                    value={shopDraft.address}
                    onChange={(e) => setShopDraft({ ...shopDraft, address: e.target.value })}
                    className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-sm text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Phone Number
                  </label>
                  <input
                    type="text"
                    value={shopDraft.phone}
                    onChange={(e) => setShopDraft({ ...shopDraft, phone: e.target.value })}
                    className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-sm text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Support / Receipt Email
                  </label>
                  <input
                    type="email"
                    placeholder="orders@yourshop.com"
                    value={shopDraft.email || ''}
                    onChange={(e) => setShopDraft({ ...shopDraft, email: e.target.value })}
                    className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-sm text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Bill Partner Domain
                  </label>
                  <input
                    type="text"
                    placeholder="trivoxsolutions.online"
                    value={shopDraft.billPartnerDomain ?? 'trivoxsolutions.online'}
                    onChange={(e) => setShopDraft({ ...shopDraft, billPartnerDomain: e.target.value })}
                    className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 font-mono text-sm text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    NTN / Tax Registration ID
                  </label>
                  <input
                    type="text"
                    value={shopDraft.ntnTaxId}
                    onChange={(e) => setShopDraft({ ...shopDraft, ntnTaxId: e.target.value })}
                    className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 font-mono text-sm text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Store Operating Mode
                  </label>
                  <select
                    value={shopDraft.businessType || 'restaurant'}
                    onChange={(e) =>
                      setShopDraft({ ...shopDraft, businessType: e.target.value as ShopBusinessType })
                    }
                    className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-sm text-slate-900 dark:text-white"
                  >
                    <option value="restaurant">Restaurant &amp; Café (Tables + KDS)</option>
                    <option value="mart_grocery">Mart &amp; Grocery Store (Barcodes + Weight)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Receipt Header Note
                  </label>
                  <input
                    type="text"
                    value={shopDraft.receiptHeader}
                    onChange={(e) => setShopDraft({ ...shopDraft, receiptHeader: e.target.value })}
                    className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-sm text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Receipt Footer Message
                  </label>
                  <input
                    type="text"
                    value={shopDraft.receiptFooter}
                    onChange={(e) => setShopDraft({ ...shopDraft, receiptFooter: e.target.value })}
                    className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-sm text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Custom Bill QR Link / Data (Optional)
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. https://g.page/r/... or WhatsApp / Bank QR"
                    value={shopDraft.customBillQrValue || ''}
                    onChange={(e) =>
                      setShopDraft({ ...shopDraft, customBillQrValue: e.target.value })
                    }
                    className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-sm text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Custom Bill QR Caption
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. SCAN FOR GOOGLE REVIEW / RAAST PAY"
                    value={shopDraft.customBillQrLabel || ''}
                    onChange={(e) =>
                      setShopDraft({ ...shopDraft, customBillQrLabel: e.target.value })
                    }
                    className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-sm text-slate-900 dark:text-white"
                  />
                </div>
              </div>

              {/* Per-Shop Opening/Closing Business Hours & KDS Auto-Serve */}
              <div className="pt-4 border-t border-slate-200/70 dark:border-slate-800 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Clock className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                    <div>
                      <div className="text-xs font-extrabold text-slate-900 dark:text-white">
                        Business Hours (Overnight Same-Day Rollover) &amp; KDS Timer
                      </div>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        Active Window:{' '}
                        <strong className="font-mono text-blue-700 dark:text-blue-300">
                          {getBusinessDayWindowLabel(shopDraft)}
                        </strong>
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        playPosBeep('tap');
                        setShopDraft({
                          ...shopDraft,
                          openingTime: '16:00',
                          closingTime: '04:00',
                        });
                      }}
                      className="h-8 px-3 rounded-full btn-3d-surface text-[11px] font-bold text-blue-700 dark:text-blue-300"
                    >
                      4:00 PM → 4:00 AM (Same 1 Day)
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        playPosBeep('tap');
                        setShopDraft({
                          ...shopDraft,
                          openingTime: '',
                          closingTime: '',
                        });
                      }}
                      className="h-8 px-3 rounded-full btn-3d-surface text-[11px] font-semibold"
                    >
                      Standard 24h Day
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      Shop Opening Time
                    </label>
                    <input
                      type="time"
                      value={shopDraft.openingTime || ''}
                      onChange={(e) =>
                        setShopDraft({ ...shopDraft, openingTime: e.target.value })
                      }
                      className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 font-mono text-sm text-slate-900 dark:text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      Shop Closing Time
                    </label>
                    <input
                      type="time"
                      value={shopDraft.closingTime || ''}
                      onChange={(e) =>
                        setShopDraft({ ...shopDraft, closingTime: e.target.value })
                      }
                      className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 font-mono text-sm text-slate-900 dark:text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      KDS Auto-Serve Timer
                    </label>
                    <select
                      value={shopDraft.kdsAutoServeMinutes ?? 40}
                      onChange={(e) =>
                        setShopDraft({
                          ...shopDraft,
                          kdsAutoServeMinutes: Number(e.target.value),
                        })
                      }
                      className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-sm text-slate-900 dark:text-white"
                    >
                      <option value={40}>40 Minutes (Recommended)</option>
                      <option value={20}>20 Minutes</option>
                      <option value={30}>30 Minutes</option>
                      <option value={60}>60 Minutes</option>
                      <option value={0}>Disabled (Manual Serve Only)</option>
                    </select>
                  </div>
                </div>
              </div>

              <div className="pt-2 flex justify-end">
                <button
                  type="submit"
                  className="h-11 px-6 rounded-full btn-3d-primary text-xs font-bold flex items-center gap-2"
                >
                  <CheckCircle2 className="h-4 w-4" />
                  Save Store Profile &amp; Branding
                </button>
              </div>
            </section>
          </form>
        )}

        {activeSection === 'store_logo' && (
          <section className="glass-bubble-panel rounded-[24px] p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200/70 dark:border-slate-800 pb-3">
              <div className="flex items-center gap-2">
                <Volume2 className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                <div>
                  <h2 className="text-sm font-extrabold text-slate-900 dark:text-white">
                    Hardware Audio Profile &amp; POS Sound Effects
                  </h2>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Choose tone style, adjust volume, and test register beeps
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-1 p-1 bubble-dock rounded-full">
                {(['modern', 'classic', 'chime'] as const).map((p) => (
                  <button
                    key={p}
                    type="button"
                    onClick={() => {
                      setPosSoundProfile(p);
                      setSoundProfileState(p);
                      playPosBeep('add');
                    }}
                    className={`h-8 px-3.5 rounded-full text-xs font-bold capitalize ${
                      soundProfile === p ? 'btn-3d-primary' : 'text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    {p}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-center">
              <div className="lg:col-span-5">
                <div className="flex items-center justify-between mb-1.5 text-xs">
                  <span className="font-bold text-slate-700 dark:text-slate-300">Effect Volume</span>
                  <span className="font-mono font-bold text-blue-600 dark:text-blue-400 tabular-nums">
                    {Math.round(soundVolume * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  aria-label="POS Sound Effect Volume"
                  min="0.1"
                  max="1"
                  step="0.05"
                  value={soundVolume}
                  onChange={(e) => {
                    const next = Number(e.target.value);
                    setSoundVolumeState(next);
                    setPosSoundVolume(next);
                  }}
                  onMouseUp={() => playPosBeep('tap')}
                  onTouchEnd={() => playPosBeep('tap')}
                  className="w-full accent-blue-600"
                />
              </div>

              <div className="lg:col-span-7 grid grid-cols-2 sm:grid-cols-3 gap-2">
                {SOUND_TESTS.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => playPosBeep(item.id)}
                    className="h-10 px-3 rounded-full btn-3d-surface text-xs font-bold flex items-center justify-center gap-1.5"
                  >
                    <Volume2 className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
                    <span>{item.label}</span>
                  </button>
                ))}
              </div>
            </div>
          </section>
        )}

        {/* TAB 2: TAX, CHARGES & LOYALTY */}
        {activeSection === 'tax_loyalty' && (
          <form
            onSubmit={(e) => handleSaveShopSettings(e, 'Tax rates, service charges, and loyalty rules saved.')}
            className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start"
          >
            <section className="lg:col-span-8 glass-bubble-panel rounded-[24px] p-5 space-y-4">
              <div className="flex items-center justify-between border-b border-slate-200/70 dark:border-slate-800 pb-3">
                <div className="flex items-center gap-2">
                  <Coins className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                  <h2 className="text-sm font-extrabold text-slate-900 dark:text-white">
                    Currency, Tax Rules, Fees &amp; VIP Loyalty
                  </h2>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Currency Code
                  </label>
                  <input
                    type="text"
                    maxLength={5}
                    value={shopDraft.currency}
                    onChange={(e) =>
                      setShopDraft({ ...shopDraft, currency: e.target.value.toUpperCase() })
                    }
                    className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 font-mono text-sm text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Tax Rate %
                  </label>
                  <input
                    type="number"
                    min="0"
                    max="50"
                    step="0.5"
                    value={shopDraft.taxRate}
                    onChange={(e) =>
                      setShopDraft({
                        ...shopDraft,
                        taxRate: Math.max(0, Number(e.target.value) || 0),
                      })
                    }
                    className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 font-mono text-sm text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Tax Calculation Mode
                  </label>
                  <select
                    value={shopDraft.taxMode}
                    onChange={(e) =>
                      setShopDraft({ ...shopDraft, taxMode: e.target.value as TaxMode })
                    }
                    className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-sm text-slate-900 dark:text-white"
                  >
                    <option value="exclusive">Exclusive (Added at Checkout)</option>
                    <option value="inclusive">Inclusive (Included in Price)</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Dine-In Service Charge %
                  </label>
                  <input
                    type="number"
                    min="0"
                    max="30"
                    step="0.5"
                    value={shopDraft.serviceChargePercent ?? 0}
                    onChange={(e) =>
                      setShopDraft({
                        ...shopDraft,
                        serviceChargePercent: Math.max(0, Number(e.target.value) || 0),
                      })
                    }
                    className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 font-mono text-sm text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Default Delivery Fee ({shopDraft.currency})
                  </label>
                  <input
                    type="number"
                    min="0"
                    value={shopDraft.deliveryFee ?? 0}
                    onChange={(e) =>
                      setShopDraft({
                        ...shopDraft,
                        deliveryFee: Math.max(0, Number(e.target.value) || 0),
                      })
                    }
                    className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 font-mono text-sm text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Default Packaging Fee ({shopDraft.currency})
                  </label>
                  <input
                    type="number"
                    min="0"
                    value={shopDraft.defaultPackagingFee ?? 0}
                    onChange={(e) =>
                      setShopDraft({
                        ...shopDraft,
                        defaultPackagingFee: Math.max(0, Number(e.target.value) || 0),
                      })
                    }
                    className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 font-mono text-sm text-slate-900 dark:text-white"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Loyalty Earn Rate (pts / 100)
                  </label>
                  <input
                    type="number"
                    min="0"
                    max="100"
                    step="1"
                    value={shopDraft.loyaltyEarnRate}
                    onChange={(e) =>
                      setShopDraft({
                        ...shopDraft,
                        loyaltyEarnRate: Math.max(0, Number(e.target.value) || 0),
                      })
                    }
                    className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 font-mono text-sm text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Point Value ({shopDraft.currency} / pt)
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="0.5"
                    value={shopDraft.loyaltyPointValue}
                    onChange={(e) =>
                      setShopDraft({
                        ...shopDraft,
                        loyaltyPointValue: Math.max(0, Number(e.target.value) || 0),
                      })
                    }
                    className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 font-mono text-sm text-slate-900 dark:text-white"
                  />
                </div>
              </div>

              {/* Delivery Boys / Riders Roster */}
              <div className="pt-3 border-t border-slate-200/70 dark:border-slate-800 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-xs font-bold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                      <Bike className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                      <span>Saved Delivery Boys / Riders</span>
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      Save rider names, contact phones, and per-delivery commissions for instant POS auto-fill &amp; settlement slips
                    </p>
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                  <input
                    type="text"
                    value={newRiderName}
                    onChange={(e) => setNewRiderName(e.target.value)}
                    placeholder="Rider name (e.g. Kamran Rider)"
                    className="sm:col-span-5 h-10 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs text-slate-900 dark:text-white"
                  />
                  <input
                    type="tel"
                    value={newRiderPhone}
                    onChange={(e) => setNewRiderPhone(e.target.value)}
                    placeholder="Rider Phone (+92...)"
                    className="sm:col-span-4 h-10 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 font-mono text-xs text-slate-900 dark:text-white"
                  />
                  <input
                    type="number"
                    min="0"
                    value={newRiderCommission}
                    onChange={(e) => setNewRiderCommission(e.target.value)}
                    placeholder={`Fee (${shopDraft.currency})`}
                    className="sm:col-span-3 h-10 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 font-mono text-xs text-slate-900 dark:text-white"
                  />
                </div>
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={() => {
                      const clean = newRiderName.trim();
                      if (!clean) return;
                      playPosBeep('add');
                      const existingNames = shopDraft.deliveryRiders || [];
                      const nextNames = existingNames.some((r) => r.toLowerCase() === clean.toLowerCase())
                        ? existingNames
                        : [...existingNames, clean];
                      const existingDir = shopDraft.deliveryRiderDirectory || [];
                      const commNum = Math.max(0, Number(newRiderCommission) || 0);
                      const nextDir = [
                        ...existingDir.filter((d) => d.name.toLowerCase() !== clean.toLowerCase()),
                        {
                          id: `rider-${Date.now().toString(36)}`,
                          name: clean,
                          phone: newRiderPhone.trim() || undefined,
                          commissionPerDelivery: commNum > 0 ? commNum : undefined,
                        },
                      ];
                      setShopDraft({
                        ...shopDraft,
                        deliveryRiders: nextNames,
                        deliveryRiderDirectory: nextDir,
                      });
                      setNewRiderName('');
                      setNewRiderPhone('');
                      setNewRiderCommission('');
                    }}
                    className="h-9 px-4 rounded-full btn-3d-surface text-xs font-bold flex items-center gap-1 shrink-0"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>Add Rider</span>
                  </button>
                </div>
                {(shopDraft.deliveryRiders || []).length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {(shopDraft.deliveryRiders || []).map((rider) => {
                      const prof = (shopDraft.deliveryRiderDirectory || []).find(
                        (d) => d.name.toLowerCase() === rider.toLowerCase()
                      );
                      return (
                        <span
                          key={rider}
                          className="inline-flex items-center gap-1.5 h-8 pl-3 pr-2 rounded-full border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-xs font-semibold text-slate-800 dark:text-slate-200"
                        >
                          <span>
                            {rider}
                            {prof?.phone ? ` · ${prof.phone}` : ''}
                            {prof?.commissionPerDelivery ? ` (+${prof.commissionPerDelivery})` : ''}
                          </span>
                          <button
                            type="button"
                            aria-label={`Remove rider ${rider}`}
                            onClick={() => {
                              playPosBeep('tap');
                              setShopDraft({
                                ...shopDraft,
                                deliveryRiders: (shopDraft.deliveryRiders || []).filter((r) => r !== rider),
                                deliveryRiderDirectory: (shopDraft.deliveryRiderDirectory || []).filter(
                                  (d) => d.name.toLowerCase() !== rider.toLowerCase()
                                ),
                              });
                            }}
                            className="h-5 w-5 rounded-full hover:bg-rose-100 dark:hover:bg-rose-950/60 text-slate-500 hover:text-rose-600 flex items-center justify-center"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </span>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Delivery Zones & Preset Charges */}
              <div className="pt-3 border-t border-slate-200/70 dark:border-slate-800 space-y-2.5">
                <div>
                  <div className="text-xs font-bold text-slate-800 dark:text-slate-200">
                    Delivery Zones &amp; Preset Fees
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Define area presets with delivery fee and estimated arrival time for 1-tap POS dispatch
                  </p>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                  <input
                    type="text"
                    value={newZoneName}
                    onChange={(e) => setNewZoneName(e.target.value)}
                    placeholder="Zone / Area (e.g. Gulberg III)"
                    className="sm:col-span-5 h-10 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs text-slate-900 dark:text-white"
                  />
                  <input
                    type="number"
                    min="0"
                    value={newZoneFee}
                    onChange={(e) => setNewZoneFee(e.target.value)}
                    placeholder={`Fee (${shopDraft.currency})`}
                    className="sm:col-span-4 h-10 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 font-mono text-xs text-slate-900 dark:text-white"
                  />
                  <input
                    type="number"
                    min="5"
                    value={newZoneEta}
                    onChange={(e) => setNewZoneEta(e.target.value)}
                    placeholder="ETA mins"
                    className="sm:col-span-3 h-10 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 font-mono text-xs text-slate-900 dark:text-white"
                  />
                </div>
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={() => {
                      const clean = newZoneName.trim();
                      if (!clean) return;
                      playPosBeep('add');
                      const feeNum = Math.max(0, Number(newZoneFee) || 0);
                      const etaNum = Math.max(5, Number(newZoneEta) || 35);
                      const nextZones = [
                        ...(shopDraft.deliveryZones || []).filter(
                          (z) => z.name.toLowerCase() !== clean.toLowerCase()
                        ),
                        {
                          id: `zone-${Date.now().toString(36)}`,
                          name: clean,
                          fee: feeNum,
                          etaMinutes: etaNum,
                        },
                      ];
                      setShopDraft({ ...shopDraft, deliveryZones: nextZones });
                      setNewZoneName('');
                      setNewZoneFee('');
                      setNewZoneEta('35');
                    }}
                    className="h-9 px-4 rounded-full btn-3d-surface text-xs font-bold flex items-center gap-1 shrink-0"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>Add Zone</span>
                  </button>
                </div>
                {(shopDraft.deliveryZones || []).length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {(shopDraft.deliveryZones || []).map((z) => (
                      <span
                        key={z.id}
                        className="inline-flex items-center gap-1.5 h-8 pl-3 pr-2 rounded-full border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-xs font-semibold text-slate-800 dark:text-slate-200"
                      >
                        <span>
                          {z.name} · {formatMoney(z.fee, shopDraft.currency)}
                          {z.etaMinutes ? ` · ${z.etaMinutes}m` : ''}
                        </span>
                        <button
                          type="button"
                          aria-label={`Remove zone ${z.name}`}
                          onClick={() => {
                            playPosBeep('tap');
                            setShopDraft({
                              ...shopDraft,
                              deliveryZones: (shopDraft.deliveryZones || []).filter((x) => x.id !== z.id),
                            });
                          }}
                          className="h-5 w-5 rounded-full hover:bg-rose-100 dark:hover:bg-rose-950/60 text-slate-500 hover:text-rose-600 flex items-center justify-center"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>

              <div className="pt-2 flex justify-end">
                <button
                  type="submit"
                  className="h-11 px-6 rounded-full btn-3d-primary text-xs font-bold flex items-center gap-2"
                >
                  <CheckCircle2 className="h-4 w-4" />
                  Save Tax &amp; Loyalty Rules
                </button>
              </div>
            </section>

            <section className="lg:col-span-4 glass-bubble-panel rounded-[24px] p-5 space-y-3">
              <h3 className="text-sm font-extrabold text-slate-900 dark:text-white border-b border-slate-200/70 dark:border-slate-800 pb-3">
                Live Bill Calculation Preview
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Sample dine-in order of {formatMoney(1000, shopDraft.currency)} using your current tax &amp; fee rules:
              </p>
              <div className="space-y-2 text-xs pt-1">
                <div className="flex justify-between">
                  <span className="text-slate-600 dark:text-slate-400">Item Subtotal</span>
                  <span className="font-mono font-semibold tabular-nums">
                    {formatMoney(sampleTotals.subtotal, shopDraft.currency)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-600 dark:text-slate-400">
                    Service Charge ({shopDraft.serviceChargePercent ?? 0}%)
                  </span>
                  <span className="font-mono font-semibold tabular-nums">
                    {formatMoney(sampleTotals.serviceChargeAmount, shopDraft.currency)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-600 dark:text-slate-400">
                    Tax ({shopDraft.taxRate}% {shopDraft.taxMode})
                  </span>
                  <span className="font-mono font-semibold tabular-nums">
                    {formatMoney(sampleTotals.taxTotal, shopDraft.currency)}
                  </span>
                </div>
                <div className="pt-2 border-t border-slate-200 dark:border-slate-800 flex justify-between text-sm font-extrabold text-slate-900 dark:text-white">
                  <span>Sample Grand Total</span>
                  <span className="font-mono tabular-nums text-blue-600 dark:text-blue-400">
                    {formatMoney(sampleTotals.grandTotal, shopDraft.currency)}
                  </span>
                </div>
                <div className="pt-2 text-[11px] text-slate-500 dark:text-slate-400">
                  Earns{' '}
                  <strong className="font-mono text-emerald-600 dark:text-emerald-400">
                    {Math.floor((sampleTotals.grandTotal / 100) * shopDraft.loyaltyEarnRate)} pts
                  </strong>{' '}
                  worth{' '}
                  <strong className="font-mono">
                    {formatMoney(
                      Math.floor((sampleTotals.grandTotal / 100) * shopDraft.loyaltyEarnRate) *
                        shopDraft.loyaltyPointValue,
                      shopDraft.currency
                    )}
                  </strong>
                  .
                </div>
              </div>
            </section>
          </form>
        )}

        {/* TAB 3: STAFF, PINS & PASSWORDS (MASKED CREDENTIALS) */}
        {activeSection === 'staff_security' && (
          <div className="space-y-5">
            {/* Compact KPI Strip */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3.5">
              {[
                { label: 'Total Staff Accounts', val: users.length, accent: 'text-slate-900 dark:text-white' },
                { label: 'Active Accounts', val: users.filter((u) => u.active).length, accent: 'text-emerald-600 dark:text-emerald-400' },
                { label: 'Owners / Admins', val: activeOwnerCount, accent: 'text-blue-600 dark:text-blue-400' },
                { label: 'PIN Protection', val: 'Masked (••••)', accent: 'text-slate-900 dark:text-white' },
              ].map((stat) => (
                <div key={stat.label} className="glass-bubble-panel rounded-[20px] px-4 py-3.5">
                  <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                    {stat.label}
                  </div>
                  <div className={`mt-1 text-lg font-extrabold font-mono tabular-nums ${stat.accent}`}>
                    {stat.val}
                  </div>
                </div>
              ))}
            </div>

            <section className="glass-bubble-panel rounded-[24px] p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200/70 dark:border-slate-800 pb-3.5">
                <div className="flex items-center gap-2">
                  <Shield className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                  <div>
                    <h2 className="text-sm font-extrabold text-slate-900 dark:text-white">
                      Staff Accounts, PINs &amp; Passwords
                    </h2>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      PINs and passwords are never displayed in plaintext. Use Manage Credentials to set or reset a staff member&apos;s PIN or password.
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2.5">
                  <div className="relative">
                    <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={staffSearch}
                      onChange={(e) => setStaffSearch(e.target.value)}
                      placeholder="Filter staff..."
                      className="h-9 w-full sm:w-48 rounded-full border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 pl-8 pr-3 text-xs text-slate-900 dark:text-white"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={openAddStaffModal}
                    className="h-9 px-4 rounded-full btn-3d-primary text-xs font-bold flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <UserPlus className="h-3.5 w-3.5" />
                    <span>Add Staff</span>
                  </button>
                </div>
              </div>

              <div className="overflow-x-auto border border-slate-200/80 dark:border-slate-800 rounded-2xl">
                <table className="w-full min-w-[640px] text-left border-collapse text-xs">
                  <thead className="bg-slate-50/90 dark:bg-slate-900/90 border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 font-bold">
                    <tr>
                      <th className="py-2.5 px-4">Staff Member</th>
                      <th className="py-2.5 px-3">Role</th>
                      <th className="py-2.5 px-3">4-Digit PIN</th>
                      <th className="py-2.5 px-3">Password</th>
                      <th className="py-2.5 px-3">Status</th>
                      <th className="py-2.5 px-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                    {filteredUsers.map((u) => {
                      const isSelf = u.id === currentUserId;
                      const isConfirmingDelete = confirmDeleteUserId === u.id;
                      return (
                        <tr
                          key={u.id}
                          className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40 transition-colors"
                        >
                          <td className="py-3 px-4">
                            <div className="flex items-center gap-3">
                              <span
                                className={`h-9 w-9 rounded-full flex items-center justify-center font-extrabold text-xs shrink-0 ${
                                  ROLE_AVATAR_STYLES[u.role]
                                }`}
                              >
                                {u.name.charAt(0).toUpperCase()}
                              </span>
                              <div>
                                <div className="font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                                  <span>{u.name}</span>
                                  {isSelf && (
                                    <span className="text-[10px] font-bold text-blue-600 dark:text-blue-400">
                                      (You)
                                    </span>
                                  )}
                                </div>
                                <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono">
                                  @{u.username}
                                </div>
                              </div>
                            </div>
                          </td>
                          <td className="py-3 px-3 font-semibold text-slate-700 dark:text-slate-200">
                            {ROLE_LABELS[u.role]}
                          </td>
                          <td className="py-3 px-3 font-mono text-slate-500 dark:text-slate-400">
                            <span className="inline-flex items-center gap-1.5">
                              <Lock className="h-3 w-3 text-slate-400" />
                              <span>••••</span>
                            </span>
                          </td>
                          <td className="py-3 px-3 font-mono text-slate-500 dark:text-slate-400">
                            ••••••••
                          </td>
                          <td className="py-3 px-3">
                            <button
                              type="button"
                              onClick={() => handleToggleUserActive(u)}
                              className={`h-7 px-3 rounded-full text-[11px] font-bold ${
                                u.active ? 'btn-3d-emerald' : 'btn-3d-surface text-slate-500'
                              }`}
                            >
                              {u.active ? 'Active' : 'Disabled'}
                            </button>
                          </td>
                          <td className="py-3 px-4 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => openEditStaffModal(u)}
                                className="h-8 px-3 rounded-full btn-3d-surface text-[11px] font-bold inline-flex items-center gap-1.5"
                              >
                                <KeyRound className="h-3 w-3 text-blue-600 dark:text-blue-400" />
                                <span>Manage PIN / Edit</span>
                              </button>

                              {!isSelf && (
                                isConfirmingDelete ? (
                                  <div className="inline-flex items-center gap-1">
                                    <button
                                      type="button"
                                      onClick={() => handleConfirmDeleteUser(u)}
                                      className="h-8 px-2.5 rounded-full btn-3d-rose text-[11px] font-bold"
                                    >
                                      Confirm
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setConfirmDeleteUserId(null)}
                                      className="h-8 px-2.5 rounded-full btn-3d-surface text-[11px] font-bold"
                                    >
                                      Cancel
                                    </button>
                                  </div>
                                ) : (
                                  <button
                                    type="button"
                                    aria-label={`Delete ${u.name}`}
                                    onClick={() => setConfirmDeleteUserId(u.id)}
                                    className="h-8 w-8 rounded-full btn-3d-surface text-rose-600 dark:text-rose-400 inline-flex items-center justify-center"
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                  </button>
                                )
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                    {filteredUsers.length === 0 && (
                      <tr>
                        <td colSpan={6} className="py-8 text-center text-xs text-slate-500 dark:text-slate-400">
                          No staff accounts match &ldquo;{staffSearch}&rdquo;.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        )}

        {/* TAB 4: SECURITY POLICIES & IMMUTABLE AUDIT LOG */}
        {activeSection === 'security_audit' && (
          <div className="space-y-5">
            {/* Active Shop License Status & Provider Control */}
            <section className="glass-bubble-panel rounded-[24px] p-5 flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-start gap-3">
                <div className="h-11 w-11 rounded-2xl btn-3d-primary flex items-center justify-center shrink-0">
                  <KeyRound className="h-5 w-5" />
                </div>
                <div>
                  <div className="text-sm font-extrabold text-slate-900 dark:text-white">
                    Shop License Key Status
                  </div>
                  {isShopLicenseValid(shop).valid && shop.license ? (
                    <div className="text-xs text-slate-600 dark:text-slate-300 mt-0.5 space-y-0.5">
                      <div>
                        Plan: <span className="font-bold uppercase">{shop.license.plan.replace('_', ' ')}</span>{' '}
                        · Key: <span className="font-mono font-bold">{shop.license.keyPreview}</span>
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono">
                        Bound Shop: {shop.license.shopId} · Valid until {shop.license.expiresAt}
                      </div>
                    </div>
                  ) : (
                    <div className="text-xs text-rose-600 dark:text-rose-400 mt-0.5">
                      {isShopLicenseValid(shop).reason}
                    </div>
                  )}
                </div>
              </div>

              {onOpenLicensePortal && (
                <button
                  type="button"
                  onClick={() => {
                    playPosBeep('tap');
                    onOpenLicensePortal();
                  }}
                  className="h-10 px-4 rounded-full btn-3d-surface text-xs font-bold flex items-center gap-1.5"
                >
                  <KeyRound className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />
                  <span>Master Provider Admin</span>
                </button>
              )}
            </section>

            <form
              onSubmit={(e) => handleSaveShopSettings(e, 'Terminal lockscreen & idle security policy updated.')}
              className="glass-bubble-panel rounded-[24px] p-5 space-y-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200/70 dark:border-slate-800 pb-3">
                <div className="flex items-center gap-2">
                  <Lock className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                  <h2 className="text-sm font-extrabold text-slate-900 dark:text-white">
                    Lockscreen &amp; Terminal Access Controls
                  </h2>
                </div>
                <button
                  type="submit"
                  className="h-9 px-4 rounded-full btn-3d-primary text-xs font-bold flex items-center gap-1.5"
                >
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  <span>Save Security Policy</span>
                </button>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Idle Auto-Lock Timeout
                  </label>
                  <select
                    value={shopDraft.autoLockMinutes}
                    onChange={(e) =>
                      setShopDraft({ ...shopDraft, autoLockMinutes: Number(e.target.value) || 0 })
                    }
                    className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-sm text-slate-900 dark:text-white"
                  >
                    <option value={0}>Disabled (Never Auto-Lock)</option>
                    <option value={5}>5 Minutes of Inactivity</option>
                    <option value={15}>15 Minutes of Inactivity</option>
                    <option value={30}>30 Minutes of Inactivity</option>
                    <option value={60}>60 Minutes of Inactivity</option>
                  </select>
                </div>

                <label className="flex items-start gap-3 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white/70 dark:bg-slate-900/60 p-3.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(shopDraft.requirePinOnStaffTap)}
                    onChange={(e) =>
                      setShopDraft({ ...shopDraft, requirePinOnStaffTap: e.target.checked })
                    }
                    className="mt-0.5 h-4 w-4 accent-blue-600 rounded shrink-0"
                  />
                  <div>
                    <div className="text-xs font-bold text-slate-900 dark:text-white">
                      Require PIN on Staff Card Tap
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      Tapping a staff card selects them and prompts for their secret 4-digit PIN.
                    </div>
                  </div>
                </label>

                <label className="flex items-start gap-3 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white/70 dark:bg-slate-900/60 p-3.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(shopDraft.hideQuickLoginOnLock)}
                    onChange={(e) =>
                      setShopDraft({ ...shopDraft, hideQuickLoginOnLock: e.target.checked })
                    }
                    className="mt-0.5 h-4 w-4 accent-blue-600 rounded shrink-0"
                  />
                  <div>
                    <div className="text-xs font-bold text-slate-900 dark:text-white">
                      Hide Quick-Switch List on Lockscreen
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      Staff must unlock strictly via personal 4-digit PIN or username &amp; password.
                    </div>
                  </div>
                </label>
              </div>
            </form>

            {/* Immutable Audit Trail */}
            <section className="glass-bubble-panel rounded-[24px] p-5 space-y-3.5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <History className="h-4 w-4 text-slate-600 dark:text-slate-400" />
                  <h2 className="text-sm font-extrabold text-slate-900 dark:text-white">
                    Immutable Security &amp; Operations Audit Log
                  </h2>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative">
                    <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={auditSearch}
                      onChange={(e) => setAuditSearch(e.target.value)}
                      placeholder="Search logs..."
                      className="h-9 w-full sm:w-48 rounded-full border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 pl-8 pr-3 text-xs text-slate-900 dark:text-white"
                    />
                  </div>
                  <select
                    value={auditActionFilter}
                    onChange={(e) => setAuditActionFilter(e.target.value)}
                    aria-label="Filter audit actions"
                    className="h-9 rounded-full border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs font-semibold text-slate-800 dark:text-slate-200"
                  >
                    {auditActionOptions.map((act) => (
                      <option key={act} value={act}>
                        {act === 'ALL' ? 'All Events' : act}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="max-h-96 overflow-auto pos-scroll border border-slate-200 dark:border-slate-800 rounded-2xl">
                <table className="w-full min-w-[640px] text-left border-collapse text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 sticky top-0">
                    <tr className="text-slate-500 dark:text-slate-400 font-bold">
                      <th className="py-2.5 px-3">Timestamp</th>
                      <th className="py-2.5 px-3">User &amp; Role</th>
                      <th className="py-2.5 px-3">Action</th>
                      <th className="py-2.5 px-3">Details</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {filteredAuditLogs.map((log) => (
                      <tr key={log.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                        <td className="py-2.5 px-3 font-mono text-[11px] text-slate-500 dark:text-slate-400 whitespace-nowrap tabular-nums">
                          {new Date(log.timestamp).toLocaleString()}
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <span className="font-semibold text-slate-900 dark:text-white">
                            {log.user_name}
                          </span>{' '}
                          <span className="text-slate-500 dark:text-slate-400">({log.role})</span>
                        </td>
                        <td className="py-2.5 px-3 font-mono font-bold text-blue-700 dark:text-blue-400 whitespace-nowrap">
                          {log.action}
                        </td>
                        <td className="py-2.5 px-3 text-slate-700 dark:text-slate-300">{log.details}</td>
                      </tr>
                    ))}
                    {filteredAuditLogs.length === 0 && (
                      <tr>
                        <td colSpan={4} className="py-8 text-center text-xs text-slate-500 dark:text-slate-400">
                          No audit log events match your current filter.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        )}
      </div>

      {/* Add / Edit Staff PIN & Password Modal */}
      {staffModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-md flex items-center justify-center p-4">
          <div className="glass-bubble-panel rounded-[28px] w-full max-w-lg shadow-2xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200/70 dark:border-slate-800 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="h-9 w-9 rounded-full btn-3d-primary flex items-center justify-center">
                  {editingUser ? <UserCog className="h-4 w-4" /> : <UserCheck className="h-4 w-4" />}
                </div>
                <div>
                  <h2 className="text-sm font-extrabold text-slate-900 dark:text-white">
                    {editingUser ? `Manage Credentials · ${editingUser.name}` : 'Create Staff Account'}
                  </h2>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    {editingUser
                      ? 'Leave PIN or password blank to keep existing secret credentials unchanged.'
                      : 'Assign a unique 4-digit terminal PIN and staff password.'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                aria-label="Close staff modal"
                onClick={() => setStaffModalOpen(false)}
                className="h-8 w-8 rounded-full btn-3d-surface flex items-center justify-center"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleStaffModalSubmit} className="p-6 space-y-4">
              {staffFormError && (
                <div
                  role="alert"
                  className="rounded-2xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/60 px-3.5 py-2.5 text-xs font-semibold text-rose-700 dark:text-rose-300"
                >
                  {staffFormError}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Full Name *
                  </label>
                  <input
                    type="text"
                    required
                    value={formName}
                    onChange={(e) => setFormName(e.target.value)}
                    placeholder="e.g. Ayesha Khan"
                    className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-sm text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Username *
                  </label>
                  <input
                    type="text"
                    required
                    value={formUsername}
                    onChange={(e) => setFormUsername(e.target.value)}
                    placeholder="e.g. ayesha"
                    className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 font-mono text-sm text-slate-900 dark:text-white"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Staff Role
                  </label>
                  <select
                    value={formRole}
                    onChange={(e) => setFormRole(e.target.value as StaffRole)}
                    className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-sm text-slate-900 dark:text-white"
                  >
                    <option value="cashier">Cashier</option>
                    <option value="waiter">Waiter / Server</option>
                    <option value="kitchen">Kitchen Staff</option>
                    <option value="owner">Owner / Admin</option>
                  </select>
                </div>

                <div className="flex items-end">
                  <label className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 flex items-center justify-between cursor-pointer">
                    <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                      Account Enabled
                    </span>
                    <input
                      type="checkbox"
                      checked={formActive}
                      onChange={(e) => setFormActive(e.target.checked)}
                      className="h-4 w-4 accent-blue-600 rounded"
                    />
                  </label>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    {editingUser ? 'New 4-Digit PIN (Optional)' : '4-Digit PIN *'}
                  </label>
                  <div className="relative">
                    <input
                      type={showPinInput ? 'text' : 'password'}
                      inputMode="numeric"
                      maxLength={4}
                      required={!editingUser}
                      value={formPin}
                      onChange={(e) => setFormPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                      placeholder={editingUser ? '•••• (unchanged)' : '4 digits'}
                      className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 pl-3 pr-10 font-mono text-sm text-slate-900 dark:text-white"
                    />
                    <button
                      type="button"
                      aria-label={showPinInput ? 'Hide PIN input' : 'Show PIN input'}
                      onClick={() => setShowPinInput((v) => !v)}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                    >
                      {showPinInput ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    {editingUser ? 'New Password (Optional)' : 'Password *'}
                  </label>
                  <div className="relative">
                    <input
                      type={showPasswordInput ? 'text' : 'password'}
                      required={!editingUser}
                      value={formPassword}
                      onChange={(e) => setFormPassword(e.target.value)}
                      placeholder={editingUser ? '•••••••• (unchanged)' : 'Min 4 characters'}
                      className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 pl-3 pr-10 text-sm text-slate-900 dark:text-white"
                    />
                    <button
                      type="button"
                      aria-label={showPasswordInput ? 'Hide password input' : 'Show password input'}
                      onClick={() => setShowPasswordInput((v) => !v)}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                    >
                      {showPasswordInput ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>
              </div>

              <div className="pt-2 flex items-center justify-end gap-2.5">
                <button
                  type="button"
                  onClick={() => setStaffModalOpen(false)}
                  className="h-10 px-4 rounded-full btn-3d-surface text-xs font-bold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="h-10 px-5 rounded-full btn-3d-primary text-xs font-bold flex items-center gap-1.5"
                >
                  <CheckCircle2 className="h-4 w-4" />
                  <span>{editingUser ? 'Save Credentials' : 'Create Staff Account'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
