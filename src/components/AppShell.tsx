import React, { useState } from 'react';
import {
  BarChart3,
  ChefHat,
  ChevronLeft,
  ChevronRight,
  Cloud,
  Download,
  Globe,
  HardDrive,
  LayoutGrid,
  Lock,
  MessageCircle,
  Moon,
  MoreHorizontal,
  Package,
  Printer,
  QrCode,
  ReceiptText,
  Settings,
  ShoppingBag,
  Sun,
  Users,
  Volume2,
  VolumeX,
  Wallet,
  WifiOff,
  X,
} from 'lucide-react';
import type { DiskAutoBackupStatus, NavTab, ShopConfig, StaffUser } from '../types/pos';
import type { AndroidReleaseManifest } from '../services/firebaseSyncService';
import { getAllowedTabsForRole } from '../core/posEngine';
import { useOnlineStatus, usePWAInstall } from '../hooks/usePWAInstall';
import { playPosBeep } from '../services/soundService';

interface AppShellProps {
  shop: ShopConfig;
  currentUser: StaffUser;
  activeTab: NavTab;
  theme: 'light' | 'dark';
  soundEnabled: boolean;
  onToggleTheme: () => void;
  onToggleSound: () => void;
  onSelectTab: (tab: NavTab) => void;
  onLockScreen: () => void;
  openShiftActive: boolean;
  kdsPendingCount: number;
  pendingWebOrdersCount?: number;
  cloudConnected?: boolean;
  onOpenWebOrders?: () => void;
  onOpenRemoteAnalytics?: () => void;
  onOpenShopQr?: () => void;
  diskStatus: DiskAutoBackupStatus;
  onQuickLinkDisk: () => void;
  autoLandBanner?: { id: string; text: string; source: 'website' | 'whatsapp' } | null;
  onDismissAutoLandBanner?: () => void;
  onJumpToAutoLandedOrder?: () => void;
  printRelayBanner?: string | null;
  onDismissPrintRelayBanner?: () => void;
  availableApkUpdate?: AndroidReleaseManifest | null;
  onOpenApkUpdate?: () => void;
  children: React.ReactNode;
}

const NAV_ITEMS: Array<{
  id: NavTab;
  label: string;
  shortLabel: string;
  Icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'pos', label: 'POS Terminal', shortLabel: 'POS', Icon: ShoppingBag },
  { id: 'tables', label: 'Floor & Tables', shortLabel: 'Tables', Icon: LayoutGrid },
  { id: 'kds', label: 'Kitchen KDS', shortLabel: 'KDS', Icon: ChefHat },
  { id: 'orders', label: 'Orders & Reports', shortLabel: 'Orders', Icon: BarChart3 },
  { id: 'inventory', label: 'Menu & Stock', shortLabel: 'Inventory', Icon: Package },
  { id: 'shift_expenses', label: 'Shift & Cash', shortLabel: 'Shift', Icon: Wallet },
  { id: 'customers', label: 'VIP Loyalty', shortLabel: 'Loyalty', Icon: Users },
  { id: 'printers', label: 'Printers', shortLabel: 'Printers', Icon: Printer },
  { id: 'backups', label: 'Backup & Sync', shortLabel: 'Backups', Icon: HardDrive },
  { id: 'settings', label: 'Admin', shortLabel: 'Admin', Icon: Settings },
];

export const AppShell: React.FC<AppShellProps> = ({
  shop,
  currentUser,
  activeTab,
  theme,
  soundEnabled,
  onToggleTheme,
  onToggleSound,
  onSelectTab,
  onLockScreen,
  openShiftActive,
  kdsPendingCount,
  pendingWebOrdersCount = 0,
  cloudConnected = false,
  onOpenWebOrders,
  onOpenRemoteAnalytics,
  onOpenShopQr,
  diskStatus,
  onQuickLinkDisk,
  autoLandBanner,
  onDismissAutoLandBanner,
  onJumpToAutoLandedOrder,
  printRelayBanner,
  onDismissPrintRelayBanner,
  availableApkUpdate,
  onOpenApkUpdate,
  children,
}) => {
  const [expandedRail, setExpandedRail] = useState(false);
  const [showIosGuide, setShowIosGuide] = useState(false);
  const [showMobileMoreSheet, setShowMobileMoreSheet] = useState(false);
  const isOnline = useOnlineStatus();
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const allowedTabs = getAllowedTabsForRole(currentUser.role);
  const visibleNavItems = NAV_ITEMS.filter((item) => {
    if (!allowedTabs.includes(item.id)) return false;
    if (shop.businessType === 'mart_grocery' && (item.id === 'tables' || item.id === 'kds')) {
      return false;
    }
    return true;
  });
  const primaryMobileTabs =
    visibleNavItems.length <= 4 ? visibleNavItems : visibleNavItems.slice(0, 3);
  const overflowMobileTabs =
    visibleNavItems.length <= 4 ? [] : visibleNavItems.slice(3);
  const overflowHasActiveTab = overflowMobileTabs.some((t) => t.id === activeTab);

  return (
    <div className="h-dvh w-full max-w-full overflow-hidden flex flex-col transition-colors">
      {/* Frosted Top Navigation Bar */}
      <header className="h-13 sm:h-14 pt-safe glass-bubble-panel border-x-0 border-t-0 px-2.5 sm:px-4 flex items-center justify-between gap-2 shrink-0 z-20">
        <div className="flex items-center gap-2 sm:gap-3 min-w-0">
          {shop.logoDataUrl ? (
            <img
              src={shop.logoDataUrl}
              alt={`${shop.name} logo`}
              className="h-8 w-8 sm:h-9 sm:w-9 rounded-[11px] sm:rounded-[12px] object-cover border border-slate-200/80 dark:border-slate-700 bg-white shrink-0 shadow-xs"
            />
          ) : (
            <div className="h-8 w-8 sm:h-9 sm:w-9 rounded-[11px] sm:rounded-[12px] btn-3d-primary flex items-center justify-center font-extrabold text-sm shrink-0">
              {shop.name.charAt(0).toUpperCase()}
            </div>
          )}
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-sm sm:text-[15px] font-extrabold tracking-tight text-slate-900 dark:text-white whitespace-nowrap truncate max-w-[140px] sm:max-w-[260px] md:max-w-none">
              {shop.name}
            </span>
            <span className="hidden sm:inline text-xs text-slate-400">·</span>
            <span className="hidden sm:inline text-xs font-medium text-slate-500 dark:text-slate-400 whitespace-nowrap truncate">
              {shop.branch} ({shop.shop_id})
            </span>
          </div>
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          {!isOnline && (
            <div className="h-8 px-2 sm:px-3 rounded-full bg-amber-50 dark:bg-amber-950/60 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300 text-xs font-semibold flex items-center gap-1 whitespace-nowrap">
              <WifiOff className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Offline</span>
            </div>
          )}

          {/* Segmented Audio + Theme Utility Capsule */}
          <div className="flex items-center p-0.5 bubble-dock rounded-full shrink-0">
            <button
              type="button"
              onClick={() => {
                const nextOn = !soundEnabled;
                onToggleSound();
                if (nextOn) {
                  setTimeout(() => playPosBeep('add'), 30);
                }
              }}
              aria-label={soundEnabled ? 'Mute POS audio feedback' : 'Enable POS audio feedback'}
              title={soundEnabled ? 'Hardware Audio On' : 'Hardware Audio Muted'}
              className="h-7 w-7 rounded-full flex items-center justify-center hover:bg-white dark:hover:bg-slate-800 transition-colors shrink-0"
            >
              {soundEnabled ? (
                <Volume2 className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
              ) : (
                <VolumeX className="h-3.5 w-3.5 text-slate-400" />
              )}
            </button>

            <button
              type="button"
              onClick={() => {
                playPosBeep('tap');
                onToggleTheme();
              }}
              aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
              title={theme === 'dark' ? 'Daylight Mode' : 'Night Shift Mode'}
              className="h-7 w-7 rounded-full flex items-center justify-center hover:bg-white dark:hover:bg-slate-800 transition-colors shrink-0"
            >
              {theme === 'dark' ? (
                <Sun className="h-3.5 w-3.5 text-amber-400" />
              ) : (
                <Moon className="h-3.5 w-3.5 text-slate-600" />
              )}
            </button>
          </div>

          {pendingWebOrdersCount > 0 && onOpenWebOrders && (
            <button
              type="button"
              onClick={() => {
                playPosBeep('tap');
                onOpenWebOrders();
              }}
              className="h-8 px-3 rounded-full btn-3d-primary text-xs font-bold flex items-center gap-1.5 whitespace-nowrap"
            >
              <Globe className="h-3.5 w-3.5" />
              <span>Web Orders ({pendingWebOrdersCount})</span>
            </button>
          )}

          {onOpenShopQr && (
            <button
              type="button"
              onClick={() => {
                playPosBeep('tap');
                onOpenShopQr();
              }}
              title="Open scannable Shop Website QR Code & Poster"
              className="hidden sm:flex h-8 px-3 rounded-full btn-3d-surface text-xs font-bold items-center gap-1.5 whitespace-nowrap"
            >
              <QrCode className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
              <span>Shop QR</span>
            </button>
          )}

          {onOpenRemoteAnalytics && (
            <button
              type="button"
              onClick={() => {
                playPosBeep('tap');
                onOpenRemoteAnalytics();
              }}
              title="Open Multi-Device Cloud Analytics"
              className={`hidden md:flex h-8 px-3 rounded-full text-xs font-bold items-center gap-1.5 whitespace-nowrap ${
                cloudConnected ? 'btn-3d-emerald' : 'btn-3d-surface'
              }`}
            >
              <Cloud className="h-3.5 w-3.5" />
              <span>{cloudConnected ? 'Cloud Live' : 'Cloud'}</span>
            </button>
          )}

          <button
            type="button"
            onClick={onQuickLinkDisk}
            className={`hidden sm:flex h-8 px-2.5 sm:px-3 rounded-full text-xs font-bold items-center gap-1.5 whitespace-nowrap ${
              diskStatus.linked ? 'btn-3d-emerald' : 'btn-3d-surface'
            }`}
            title={
              diskStatus.linked
                ? `Backup Drive linked: ${diskStatus.folderName}`
                : 'Link Backup Drive Folder (Local / Google Drive)'
            }
          >
            <HardDrive className="h-3.5 w-3.5 shrink-0" />
            <span className="max-w-[140px] truncate">
              {diskStatus.linked ? `Drive: ${diskStatus.folderName}` : 'Backup Drive'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => allowedTabs.includes('shift_expenses') && onSelectTab('shift_expenses')}
            className={`hidden sm:flex h-8 px-3 rounded-full text-xs font-bold items-center gap-1.5 whitespace-nowrap ${
              openShiftActive ? 'btn-3d-emerald' : 'btn-3d-amber'
            }`}
          >
            <ReceiptText className="h-3.5 w-3.5" />
            <span>{openShiftActive ? 'Shift Open' : 'Shift Closed'}</span>
          </button>

          {availableApkUpdate && onOpenApkUpdate && (
            <button
              type="button"
              onClick={() => {
                playPosBeep('tap');
                onOpenApkUpdate();
              }}
              title={`New POS APK v${availableApkUpdate.versionName} available (Data-Safe Update)`}
              className="hidden sm:flex h-8 px-3 rounded-full btn-3d-amber text-xs font-bold items-center gap-1.5 whitespace-nowrap"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Update v{availableApkUpdate.versionName}</span>
            </button>
          )}

          {!isInstalled && (isInstallable || isIOS) && (
            <button
              type="button"
              onClick={() => (isInstallable ? install() : setShowIosGuide(true))}
              className="hidden sm:flex h-8 px-3 rounded-full btn-3d-primary text-xs font-bold items-center gap-1.5 whitespace-nowrap"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Install App</span>
            </button>
          )}

          <div className="hidden lg:flex items-center gap-2 px-3 h-8 border-l border-slate-200/80 dark:border-slate-800 text-xs whitespace-nowrap">
            <span className="font-bold text-slate-900 dark:text-slate-100">{currentUser.name}</span>
            <span className="text-slate-400">·</span>
            <span className="capitalize font-medium text-slate-500 dark:text-slate-400">
              {currentUser.role}
            </span>
          </div>

          <button
            type="button"
            onClick={() => {
              playPosBeep('tap');
              onLockScreen();
            }}
            aria-label="Lock or Switch Staff"
            className="h-8 sm:h-9 px-2.5 sm:px-3.5 rounded-full btn-3d-dark text-xs font-bold flex items-center gap-1.5 whitespace-nowrap"
          >
            <Lock className="h-3.5 w-3.5" />
            <span className="hidden xs:inline sm:inline">Lock</span>
            <span className="hidden md:inline">/ Switch</span>
          </button>
        </div>
      </header>

      {/* Main Shell Body */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        {/* Tablet & Desktop Left Navigation Dock (hidden on mobile; 84px collapsed or 214px expanded) */}
        <nav
          aria-label="POS Modules"
          className={`hidden md:flex glass-bubble-panel border-y-0 border-l-0 flex-col justify-between py-2.5 shrink-0 transition-all duration-150 ${
            expandedRail ? 'w-[214px]' : 'w-[84px]'
          }`}
        >
          <div className="px-2 space-y-1.5 overflow-y-auto pos-scroll pb-2 pt-0.5">
            {visibleNavItems.map(
              ({ id, label, shortLabel, Icon }) => {
                const active = activeTab === id;
                const displayLabel =
                  shop.businessType === 'mart_grocery' && id === 'inventory'
                    ? 'Products & Stock'
                    : label;
                const displayShort =
                  shop.businessType === 'mart_grocery' && id === 'inventory'
                    ? 'Products'
                    : shortLabel;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => {
                      playPosBeep('tap');
                      onSelectTab(id);
                    }}
                    aria-label={displayLabel}
                    aria-current={active ? 'page' : undefined}
                    className={`relative w-full min-h-12 rounded-[16px] flex items-center whitespace-nowrap ${
                      expandedRail ? 'px-3.5 gap-3 !justify-start' : '!flex-col justify-center py-2 px-1 gap-1'
                    } ${
                      active
                        ? 'btn-3d-primary'
                        : 'text-slate-600 dark:text-slate-400 hover:bg-slate-200/55 dark:hover:bg-slate-800/70 hover:text-slate-900 dark:hover:text-white transition-colors'
                    }`}
                  >
                    <Icon className="h-[18px] w-[18px] shrink-0" />
                    <span
                      className={`font-bold leading-tight whitespace-nowrap ${
                        expandedRail ? 'text-xs' : 'text-[10.5px]'
                      }`}
                    >
                      {expandedRail ? displayLabel : displayShort}
                    </span>
                    {id === 'kds' && kdsPendingCount > 0 && (
                      <span
                        className={`font-mono text-[10px] font-extrabold px-1.5 py-0.5 rounded-full shadow-xs ${
                          active ? 'bg-white text-blue-700' : 'bg-amber-500 text-white'
                        } ${expandedRail ? 'ml-auto' : 'absolute top-1 right-1'}`}
                      >
                        {kdsPendingCount}
                      </span>
                    )}
                  </button>
                );
              }
            )}
          </div>

          <div className="px-2 pt-2 border-t border-slate-200/60 dark:border-slate-800">
            <button
              type="button"
              onClick={() => {
                playPosBeep('tap');
                setExpandedRail((v) => !v);
              }}
              aria-label={expandedRail ? 'Collapse sidebar' : 'Expand sidebar'}
              className="w-full h-10 rounded-full btn-3d-surface flex items-center justify-center gap-2 text-xs font-bold"
            >
              {expandedRail ? (
                <>
                  <ChevronLeft className="h-4 w-4" />
                  <span>Collapse</span>
                </>
              ) : (
                <ChevronRight className="h-4 w-4" />
              )}
            </button>
          </div>
        </nav>

        {/* Active Workspace Pane */}
        <main className="flex-1 min-w-0 min-h-0 overflow-hidden flex flex-col">
          {autoLandBanner && (
            <div
              role="status"
              className={`px-4 py-2 border-b flex flex-wrap items-center justify-between gap-2 text-xs font-bold shrink-0 ${
                autoLandBanner.source === 'whatsapp'
                  ? 'bg-emerald-50 dark:bg-emerald-950/70 border-emerald-200 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200'
                  : 'bg-blue-50 dark:bg-blue-950/70 border-blue-200 dark:border-blue-800 text-blue-900 dark:text-blue-200'
              }`}
            >
              <div className="flex items-center gap-2 min-w-0">
                {autoLandBanner.source === 'whatsapp' ? (
                  <MessageCircle className="h-4 w-4 text-emerald-600 shrink-0" />
                ) : (
                  <Globe className="h-4 w-4 text-blue-600 shrink-0" />
                )}
                <span className="truncate">{autoLandBanner.text}</span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {onJumpToAutoLandedOrder && (
                  <button
                    type="button"
                    onClick={onJumpToAutoLandedOrder}
                    className="h-7 px-3 rounded-full bg-slate-900 dark:bg-white text-white dark:text-slate-900 text-[11px] font-bold"
                  >
                    Open in POS
                  </button>
                )}
                {onDismissAutoLandBanner && (
                  <button
                    type="button"
                    onClick={onDismissAutoLandBanner}
                    className="h-7 px-2.5 rounded-full border border-current/25 text-[11px] font-bold"
                  >
                    Dismiss
                  </button>
                )}
              </div>
            </div>
          )}
          {printRelayBanner && (
            <div
              role="status"
              className="px-4 py-2 border-b bg-emerald-50 dark:bg-emerald-950/70 border-emerald-200 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200 flex items-center justify-between gap-2 text-xs font-bold shrink-0"
            >
              <div className="flex items-center gap-2 min-w-0">
                <Printer className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                <span className="truncate">{printRelayBanner}</span>
              </div>
              {onDismissPrintRelayBanner && (
                <button
                  type="button"
                  onClick={onDismissPrintRelayBanner}
                  className="h-7 px-2.5 rounded-full border border-current/25 text-[11px] font-bold shrink-0"
                >
                  Dismiss
                </button>
              )}
            </div>
          )}
          {children}
        </main>
      </div>

      {/* Mobile Bottom Thumb Navigation Bar */}
      <nav
        aria-label="Mobile POS Navigation"
        className="md:hidden glass-bubble-panel border-x-0 border-b-0 pb-safe px-1.5 py-1 flex items-center justify-around gap-1 shrink-0 z-30"
      >
        {primaryMobileTabs.map(({ id, label, shortLabel, Icon }) => {
          const active = activeTab === id;
          const displayShort =
            shop.businessType === 'mart_grocery' && id === 'inventory' ? 'Products' : shortLabel;
          return (
            <button
              key={id}
              type="button"
              onClick={() => {
                playPosBeep('tap');
                setShowMobileMoreSheet(false);
                onSelectTab(id);
              }}
              aria-label={label}
              aria-current={active ? 'page' : undefined}
              className={`relative flex-1 min-h-11 py-1 px-1 rounded-[14px] flex flex-col items-center justify-center gap-0.5 transition-colors ${
                active
                  ? 'btn-3d-primary'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200/50 dark:hover:bg-slate-800/60'
              }`}
            >
              <Icon className="h-[18px] w-[18px] shrink-0" />
              <span className="text-[10px] font-bold leading-none whitespace-nowrap">
                {displayShort}
              </span>
              {id === 'kds' && kdsPendingCount > 0 && (
                <span
                  className={`absolute top-0.5 right-1.5 font-mono text-[9px] font-extrabold px-1.5 rounded-full ${
                    active ? 'bg-white text-blue-700' : 'bg-amber-500 text-white'
                  }`}
                >
                  {kdsPendingCount}
                </span>
              )}
            </button>
          );
        })}

        {overflowMobileTabs.length > 0 && (
          <button
            type="button"
            onClick={() => {
              playPosBeep('tap');
              setShowMobileMoreSheet((v) => !v);
            }}
            aria-label="More POS Modules & Quick Actions"
            aria-expanded={showMobileMoreSheet}
            className={`relative flex-1 min-h-11 py-1 px-1 rounded-[14px] flex flex-col items-center justify-center gap-0.5 transition-colors ${
              overflowHasActiveTab || showMobileMoreSheet
                ? 'btn-3d-dark'
                : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200/50 dark:hover:bg-slate-800/60'
            }`}
          >
            <MoreHorizontal className="h-[18px] w-[18px] shrink-0" />
            <span className="text-[10px] font-bold leading-none whitespace-nowrap">More</span>
          </button>
        )}
      </nav>

      {/* Mobile Slide-Up More Modules & Quick Actions Sheet */}
      {showMobileMoreSheet && (
        <div
          className="md:hidden fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-sm flex items-end justify-center"
          onClick={() => setShowMobileMoreSheet(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="All POS Modules and Quick Actions"
            onClick={(e) => e.stopPropagation()}
            className="w-full glass-bubble-panel rounded-t-[28px] rounded-b-none border-b-0 p-4 pb-safe shadow-2xl space-y-4 max-h-[82dvh] overflow-y-auto pos-scroll animate-modal-pop"
          >
            <div className="w-10 h-1.5 bg-slate-300 dark:bg-slate-700 rounded-full mx-auto" />
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-sm font-extrabold text-slate-900 dark:text-white truncate">
                  {shop.name} · {currentUser.name}
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400 capitalize truncate">
                  {currentUser.role} · {openShiftActive ? 'Shift Open' : 'Shift Closed'}
                </div>
              </div>
              <button
                type="button"
                aria-label="Close menu"
                onClick={() => setShowMobileMoreSheet(false)}
                className="h-10 w-10 rounded-full btn-3d-surface flex items-center justify-center shrink-0"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid grid-cols-3 gap-2">
              {visibleNavItems.map(({ id, label, shortLabel, Icon }) => {
                const active = activeTab === id;
                const displayShort =
                  shop.businessType === 'mart_grocery' && id === 'inventory'
                    ? 'Products'
                    : shortLabel;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => {
                      playPosBeep('tap');
                      setShowMobileMoreSheet(false);
                      onSelectTab(id);
                    }}
                    aria-label={label}
                    className={`min-h-[60px] p-2 rounded-[16px] flex flex-col items-center justify-center gap-1.5 text-center ${
                      active ? 'btn-3d-primary' : 'btn-3d-surface'
                    }`}
                  >
                    <Icon className="h-4 w-4 shrink-0" />
                    <span className="text-[11px] font-bold leading-tight whitespace-nowrap truncate max-w-full">
                      {displayShort}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="pt-2 border-t border-slate-200/70 dark:border-slate-800 grid grid-cols-2 gap-2">
              {onOpenRemoteAnalytics && (
                <button
                  type="button"
                  onClick={() => {
                    playPosBeep('tap');
                    setShowMobileMoreSheet(false);
                    onOpenRemoteAnalytics();
                  }}
                  className={`h-11 px-3 rounded-2xl text-xs font-bold flex items-center justify-center gap-1.5 ${
                    cloudConnected ? 'btn-3d-emerald' : 'btn-3d-surface'
                  }`}
                >
                  <Cloud className="h-4 w-4" />
                  <span>{cloudConnected ? 'Cloud Live' : 'Cloud Analytics'}</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setShowMobileMoreSheet(false);
                  onQuickLinkDisk();
                }}
                className={`h-11 px-3 rounded-2xl text-xs font-bold flex items-center justify-center gap-1.5 ${
                  diskStatus.linked ? 'btn-3d-emerald' : 'btn-3d-surface'
                }`}
              >
                <HardDrive className="h-4 w-4" />
                <span className="truncate">
                  {diskStatus.linked ? 'Drive Linked' : 'Backup Drive'}
                </span>
              </button>
              {onOpenShopQr && (
                <button
                  type="button"
                  onClick={() => {
                    playPosBeep('tap');
                    setShowMobileMoreSheet(false);
                    onOpenShopQr();
                  }}
                  className="h-11 px-3 rounded-2xl btn-3d-surface text-xs font-bold flex items-center justify-center gap-1.5"
                >
                  <QrCode className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                  <span>Shop QR</span>
                </button>
              )}
              {availableApkUpdate && onOpenApkUpdate && (
                <button
                  type="button"
                  onClick={() => {
                    playPosBeep('tap');
                    setShowMobileMoreSheet(false);
                    onOpenApkUpdate();
                  }}
                  className="h-11 px-3 rounded-2xl btn-3d-amber text-xs font-bold flex items-center justify-center gap-1.5"
                >
                  <Download className="h-4 w-4" />
                  <span>Update v{availableApkUpdate.versionName}</span>
                </button>
              )}
              {!isInstalled && (isInstallable || isIOS) && (
                <button
                  type="button"
                  onClick={() => {
                    setShowMobileMoreSheet(false);
                    if (isInstallable) install();
                    else setShowIosGuide(true);
                  }}
                  className="h-11 px-3 rounded-2xl btn-3d-primary text-xs font-bold flex items-center justify-center gap-1.5"
                >
                  <Download className="h-4 w-4" />
                  <span>Install App</span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {showIosGuide && (
        <div className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-md flex items-center justify-center p-4">
          <div className="glass-bubble-panel rounded-[28px] max-w-sm w-full p-6 shadow-2xl">
            <h3 className="text-base font-extrabold text-slate-900 dark:text-white">
              Install Trivox POS
            </h3>
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">
              Tap the Share icon in your browser toolbar, then select{' '}
              <strong>Add to Home Screen</strong> or <strong>Install App</strong> to run in
              standalone desktop mode.
            </p>
            <button
              type="button"
              onClick={() => setShowIosGuide(false)}
              className="mt-4 h-11 w-full rounded-full btn-3d-dark text-sm font-bold"
            >
              Close
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
