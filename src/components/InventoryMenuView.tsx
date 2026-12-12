import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CalendarClock,
  Download,
  Edit3,
  EyeOff,
  FileSpreadsheet,
  PackagePlus,
  Plus,
  Printer,
  RefreshCw,
  ScanBarcode,
  Search,
  Sparkles,
  Star,
  Trash2,
  UploadCloud,
  X,
} from 'lucide-react';
import type {
  Category,
  KotStation,
  MenuItem,
  ProductUnit,
  ShopConfig,
  StaffUser,
} from '../types/pos';
import {
  formatMoney,
  generateEan13Barcode,
  hasPermission,
  isItemExpiringSoon,
} from '../core/posEngine';
import { exportInventoryWorkbook } from '../services/excelExportService';
import { playPosBeep } from '../services/soundService';
import { ProductBarcodeSvg } from './MenuArtwork';
import { BarcodeScannerModal } from './BarcodeScannerModal';

interface InventoryMenuViewProps {
  shop: ShopConfig;
  currency: string;
  currentUser: StaffUser;
  categories: Category[];
  menuItems: MenuItem[];
  initialCreateBarcode?: string | null;
  onClearInitialCreateBarcode?: () => void;
  cloudConnected?: boolean;
  websiteSyncState?: 'idle' | 'syncing' | 'synced' | 'error';
  lastWebsiteSyncAt?: string;
  onSyncWebsiteNow?: () => void;
  onSaveCategory: (category: Category) => void;
  onSaveMenuItem: (item: MenuItem) => void;
  onDeleteMenuItem: (itemId: string) => void;
  onRestockItem: (itemId: string, newQty: number) => void;
  onBulkRestockLowStock?: (increment: number) => void;
}

const UNIT_OPTIONS: ProductUnit[] = ['pcs', 'kg', 'g', 'ltr', 'pack', 'box'];

const ICON_OPTIONS: Array<{ value: NonNullable<MenuItem['iconKey']>; label: string }> = [
  { value: 'grocery', label: 'Grocery Basket' },
  { value: 'dairy', label: 'Dairy & Milk' },
  { value: 'produce', label: 'Fresh Produce' },
  { value: 'bakery', label: 'Bakery & Snacks' },
  { value: 'pantry', label: 'Pantry & Grains' },
  { value: 'household', label: 'Household & Care' },
  { value: 'drink', label: 'Beverage / Cold Drink' },
  { value: 'coffee', label: 'Specialty Coffee' },
  { value: 'burger', label: 'Burger' },
  { value: 'chicken', label: 'Chicken' },
  { value: 'pizza', label: 'Pizza' },
  { value: 'fries', label: 'Sides / Fries' },
  { value: 'dessert', label: 'Dessert' },
];

export const InventoryMenuView: React.FC<InventoryMenuViewProps> = ({
  shop,
  currency,
  currentUser,
  categories,
  menuItems,
  initialCreateBarcode,
  onClearInitialCreateBarcode,
  cloudConnected,
  websiteSyncState = 'idle',
  lastWebsiteSyncAt,
  onSyncWebsiteNow,
  onSaveCategory,
  onSaveMenuItem,
  onDeleteMenuItem,
  onRestockItem,
  onBulkRestockLowStock,
}) => {
  const isMartMode = shop.businessType === 'mart_grocery';
  const [search, setSearch] = useState('');
  const [stockFilter, setStockFilter] = useState<'all' | 'low' | 'expiring'>('all');
  const [restockTarget, setRestockTarget] = useState<MenuItem | null>(null);
  const [restockQty, setRestockQty] = useState('');
  const [editingItem, setEditingItem] = useState<MenuItem | null>(null);
  const [labelTarget, setLabelTarget] = useState<MenuItem | null>(null);
  const [showShelfSheetModal, setShowShelfSheetModal] = useState(false);
  const [showScanner, setShowScanner] = useState(false);

  const [newVarName, setNewVarName] = useState('');
  const [newVarPrice, setNewVarPrice] = useState('');
  const [newModName, setNewModName] = useState('');
  const [newModDelta, setNewModDelta] = useState('');

  const [showCatModal, setShowCatModal] = useState(false);
  const [editingCatId, setEditingCatId] = useState<string>('');
  const [catName, setCatName] = useState('');
  const [catStation, setCatStation] = useState<KotStation>('hot_kitchen');
  const [catSortOrder, setCatSortOrder] = useState('1');

  const canDelete = hasPermission(currentUser.role, 'inventory_delete');
  const canEdit = hasPermission(currentUser.role, 'inventory_edit');

  const openNewProductWithBarcode = (barcode = '') => {
    playPosBeep('tap');
    const skuNum = Math.floor(10000 + Math.random() * 89999);
    setEditingItem({
      id: `item-${Date.now()}`,
      categoryId: categories[0]?.id || 'cat-general',
      name: '',
      sku: `${isMartMode ? 'RET' : 'SKU'}-${skuNum}`,
      barcode: barcode || generateEan13Barcode(String(skuNum)),
      price: 500,
      costPrice: undefined,
      unit: 'pcs',
      allowDecimalQty: false,
      expiryDate: '',
      iconKey: isMartMode ? 'grocery' : 'burger',
      trackStock: true,
      stockQty: 20,
      lowStockThreshold: 5,
      available: true,
      isFavorite: false,
      variants: [],
      modifiers: [],
    });
    setNewVarName('');
    setNewVarPrice('');
    setNewModName('');
    setNewModDelta('');
  };

  useEffect(() => {
    if (initialCreateBarcode && canEdit) {
      openNewProductWithBarcode(initialCreateBarcode);
      onClearInitialCreateBarcode?.();
    }
  }, [initialCreateBarcode]);

  const lowStockCount = menuItems.filter(
    (m) => m.trackStock && m.stockQty <= m.lowStockThreshold
  ).length;

  const expiringCount = menuItems.filter((m) => isItemExpiringSoon(m.expiryDate, 14).expiring).length;

  const valuation = menuItems.reduce(
    (acc, item) => {
      if (!item.trackStock) return acc;
      const qty = Math.max(0, item.stockQty);
      acc.totalUnits += qty;
      acc.retailValue += qty * item.price;
      if (item.costPrice !== undefined && item.costPrice > 0) {
        acc.costValue += qty * item.costPrice;
        acc.retailWithCost += qty * item.price;
      }
      return acc;
    },
    { totalUnits: 0, retailValue: 0, costValue: 0, retailWithCost: 0 }
  );
  const potentialMarginPct =
    valuation.retailWithCost > 0
      ? Math.round(((valuation.retailWithCost - valuation.costValue) / valuation.retailWithCost) * 100)
      : null;

  const filtered = menuItems.filter((item) => {
    if (stockFilter === 'low' && !(item.trackStock && item.stockQty <= item.lowStockThreshold)) {
      return false;
    }
    if (stockFilter === 'expiring' && !isItemExpiringSoon(item.expiryDate, 14).expiring) {
      return false;
    }
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return (
      item.name.toLowerCase().includes(q) ||
      item.sku.toLowerCase().includes(q) ||
      (item.barcode && item.barcode.toLowerCase().includes(q))
    );
  });

  const handleExportMenuCsv = () => {
    playPosBeep('add');
    const header = 'SKU,Barcode,Name,Category,Unit,CostPrice,Price,TrackStock,StockQty,ExpiryDate,Available';
    const rows = menuItems.map((m) => {
      const cat = categories.find((c) => c.id === m.categoryId)?.name || '';
      return [
        m.sku,
        m.barcode || '',
        `"${m.name.replace(/"/g, '""')}"`,
        `"${cat.replace(/"/g, '""')}"`,
        m.unit || 'pcs',
        m.costPrice ?? '',
        m.price,
        m.trackStock,
        m.stockQty,
        m.expiryDate || '',
        m.available,
      ].join(',');
    });
    const blob = new Blob([[header, ...rows].join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `TrivoxPOS_Catalog_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col p-5 gap-4 overflow-hidden">
      {/* Header Toolbar */}
      <div className="glass-bubble-panel rounded-[22px] p-4 flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div>
          <h1 className="text-lg font-extrabold text-slate-900 dark:text-white">
            {isMartMode ? 'Retail Products, Barcodes & Stock' : 'Menu Catalog & Live Inventory'}
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {menuItems.length} SKUs · {categories.length} {isMartMode ? 'Aisles' : 'Categories'} ·{' '}
            <span className={lowStockCount > 0 ? 'text-amber-700 dark:text-amber-400 font-semibold' : ''}>
              {lowStockCount} Low Stock
            </span>
            {expiringCount > 0 && (
              <>
                {' · '}
                <span className="text-rose-600 dark:text-rose-400 font-semibold">
                  {expiringCount} Expiring Soon
                </span>
              </>
            )}
            {shop.websitePublished && (
              <>
                {' · '}
                <span className="text-emerald-700 dark:text-emerald-400 font-semibold">
                  {websiteSyncState === 'syncing'
                    ? 'Uploading menu to website...'
                    : cloudConnected
                    ? `Website Auto-Sync Active${
                        lastWebsiteSyncAt
                          ? ` (${new Date(lastWebsiteSyncAt).toLocaleTimeString([], {
                              hour: '2-digit',
                              minute: '2-digit',
                            })})`
                          : ''
                      }`
                    : 'Sign in Cloud on Backup tab to auto-sync website'}
                </span>
              </>
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="h-4 w-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              placeholder="Filter name, SKU or barcode..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="h-10 pl-10 pr-4 rounded-full border border-slate-300/80 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs w-64 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          <button
            type="button"
            onClick={() => {
              playPosBeep('tap');
              setShowScanner(true);
            }}
            className="h-10 px-3.5 rounded-full btn-3d-surface text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <ScanBarcode className="h-4 w-4 text-blue-600 dark:text-blue-400" />
            <span>Scan Lookup</span>
          </button>

          <div className="flex items-center gap-1 p-1 bubble-dock rounded-full">
            <button
              type="button"
              onClick={() => {
                playPosBeep('tap');
                setStockFilter('all');
              }}
              className={`h-9 px-3 rounded-full text-xs font-bold whitespace-nowrap shrink-0 ${
                stockFilter === 'all' ? 'btn-3d-surface' : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              All SKUs
            </button>
            <button
              type="button"
              onClick={() => {
                playPosBeep('tap');
                setStockFilter('low');
              }}
              className={`h-9 px-3 rounded-full text-xs font-bold whitespace-nowrap shrink-0 ${
                stockFilter === 'low' ? 'btn-3d-amber' : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              Low ({lowStockCount})
            </button>
            <button
              type="button"
              onClick={() => {
                playPosBeep('tap');
                setStockFilter('expiring');
              }}
              className={`h-9 px-3 rounded-full text-xs font-bold whitespace-nowrap shrink-0 ${
                stockFilter === 'expiring' ? 'btn-3d-rose' : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              Expiring ({expiringCount})
            </button>
          </div>

          <button
            type="button"
            onClick={() => {
              playPosBeep('tap');
              setShowShelfSheetModal(true);
            }}
            className="h-10 px-3.5 rounded-full btn-3d-surface text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <Printer className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
            <span>Shelf Labels</span>
          </button>

          <button
            type="button"
            onClick={() => {
              playPosBeep('add');
              exportInventoryWorkbook({
                shop,
                categories,
                menuItems,
                preparedBy: currentUser.name,
              });
            }}
            className="h-10 px-3.5 rounded-full btn-3d-emerald text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <FileSpreadsheet className="h-3.5 w-3.5" />
            <span>Excel (A4)</span>
          </button>

          <button
            type="button"
            onClick={handleExportMenuCsv}
            className="h-10 px-3.5 rounded-full btn-3d-surface text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <Download className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
            <span>CSV</span>
          </button>

          {shop.websitePublished && onSyncWebsiteNow && canEdit && (
            <button
              type="button"
              disabled={websiteSyncState === 'syncing'}
              onClick={() => {
                playPosBeep('tap');
                onSyncWebsiteNow();
              }}
              className="h-10 px-3.5 rounded-full btn-3d-emerald text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-60"
            >
              {websiteSyncState === 'syncing' ? (
                <RefreshCw className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <UploadCloud className="h-3.5 w-3.5" />
              )}
              <span>{websiteSyncState === 'syncing' ? 'Syncing...' : 'Sync Website'}</span>
            </button>
          )}

          {canEdit && (
            <>
              <button
                type="button"
                onClick={() => {
                  playPosBeep('tap');
                  setEditingCatId('');
                  setCatName('');
                  setCatStation('hot_kitchen');
                  setCatSortOrder(String(categories.length + 1));
                  setShowCatModal(true);
                }}
                className="h-10 px-4 rounded-full btn-3d-surface text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <Plus className="h-3.5 w-3.5" />
                {isMartMode ? 'Aisles' : 'Categories'}
              </button>
              <button
                type="button"
                onClick={() => openNewProductWithBarcode('')}
                className="h-10 px-4 rounded-full btn-3d-primary text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <Plus className="h-3.5 w-3.5" />
                {isMartMode ? 'Add Product' : 'Add Menu Item'}
              </button>
            </>
          )}
        </div>
      </div>

      {/* Live Inventory Valuation Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 shrink-0">
        <div className="glass-bubble-panel rounded-[18px] px-4 py-3">
          <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Retail Stock Value
          </div>
          <div className="mt-1 font-mono text-xl font-extrabold text-slate-900 dark:text-white tracking-tight tabular-nums">
            {formatMoney(Math.round(valuation.retailValue), currency)}
          </div>
        </div>
        <div className="glass-bubble-panel rounded-[18px] px-4 py-3">
          <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Cost Value &amp; Margin
          </div>
          <div className="mt-1 font-mono text-xl font-extrabold text-emerald-600 dark:text-emerald-400 tracking-tight tabular-nums">
            {valuation.costValue > 0 ? formatMoney(Math.round(valuation.costValue), currency) : '—'}
            {potentialMarginPct !== null && (
              <span className="text-xs font-bold text-slate-500 dark:text-slate-400 ml-1.5">
                ({potentialMarginPct}% margin)
              </span>
            )}
          </div>
        </div>
        <div className="glass-bubble-panel rounded-[18px] px-4 py-3">
          <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Tracked Inventory Units
          </div>
          <div className="mt-1 font-mono text-xl font-extrabold text-blue-600 dark:text-blue-400 tracking-tight tabular-nums">
            {Math.round(valuation.totalUnits * 100) / 100} units
          </div>
        </div>
        <div className="glass-bubble-panel rounded-[18px] px-4 py-3 flex items-center justify-between gap-2">
          <div>
            <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Reorder Alerts
            </div>
            <div className="mt-1 font-mono text-sm font-extrabold text-amber-600 dark:text-amber-400 tabular-nums">
              {lowStockCount} low · {expiringCount} expiring
            </div>
          </div>
          {canEdit && lowStockCount > 0 && onBulkRestockLowStock && (
            <button
              type="button"
              onClick={() => {
                playPosBeep('add');
                onBulkRestockLowStock(20);
              }}
              className="h-9 px-3 rounded-full btn-3d-emerald text-[11px] font-bold whitespace-nowrap shrink-0"
            >
              +20 All Low
            </button>
          )}
        </div>
      </div>

      {/* Inventory Table */}
      <div className="flex-1 min-h-0 glass-bubble-panel rounded-[24px] overflow-hidden flex flex-col">
        <div className="flex-1 overflow-auto pos-scroll">
          <table className="w-full text-left border-collapse">
            <thead className="bg-slate-50/95 dark:bg-slate-900/95 backdrop-blur-md border-b border-slate-200 dark:border-slate-800 sticky top-0 z-10">
              <tr className="text-[11px] font-bold text-slate-500 dark:text-slate-400">
                <th className="py-3 px-4">Product, SKU &amp; Barcode</th>
                <th className="py-3 px-4">{isMartMode ? 'Aisle & Expiry' : 'Category & Station'}</th>
                <th className="py-3 px-4 text-right">Price / Margin</th>
                <th className="py-3 px-4">Stock Level</th>
                <th className="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
              {filtered.map((item) => {
                const cat = categories.find((c) => c.id === item.categoryId);
                const isLow = item.trackStock && item.stockQty <= item.lowStockThreshold;
                const expState = isItemExpiringSoon(item.expiryDate, 14);
                const marginPct =
                  item.costPrice && item.price > 0
                    ? Math.round(((item.price - item.costPrice) / item.price) * 100)
                    : null;
                return (
                  <tr
                    key={item.id}
                    className={`hover:bg-slate-50/70 dark:hover:bg-slate-900/40 ${
                      !item.available ? 'opacity-65' : ''
                    }`}
                  >
                    <td className="py-3 px-4">
                      <div className="font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
                        <span>{item.name}</span>
                        {item.isFavorite && (
                          <Star className="h-3.5 w-3.5 text-amber-500 fill-amber-400 shrink-0" />
                        )}
                        {!item.available && (
                          <span className="px-1.5 py-0.5 rounded bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 text-[10px] font-bold">
                            Unavailable
                          </span>
                        )}
                      </div>
                      <div className="font-mono text-xs text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-x-2">
                        <span>{item.sku}</span>
                        {item.barcode && (
                          <>
                            <span>·</span>
                            <span className="text-blue-600 dark:text-blue-400 font-semibold">
                              {item.barcode}
                            </span>
                          </>
                        )}
                        {item.allowDecimalQty && (
                          <>
                            <span>·</span>
                            <span className="text-emerald-700 dark:text-emerald-400 font-semibold">
                              Weighed ({item.unit || 'kg'})
                            </span>
                          </>
                        )}
                      </div>
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-600 dark:text-slate-300">
                      <div className="font-medium text-slate-800 dark:text-slate-200">
                        {cat?.name || 'Uncategorized'}
                      </div>
                      {item.expiryDate ? (
                        <div
                          className={`text-[11px] flex items-center gap-1 mt-0.5 font-mono ${
                            expState.expired
                              ? 'text-rose-600 dark:text-rose-400 font-bold'
                              : expState.expiring
                              ? 'text-amber-600 dark:text-amber-400 font-bold'
                              : 'text-slate-500 dark:text-slate-400'
                          }`}
                        >
                          <CalendarClock className="h-3 w-3 shrink-0" />
                          <span>
                            {expState.expired
                              ? `Expired (${item.expiryDate})`
                              : expState.expiring
                              ? `Exp in ${expState.daysLeft}d (${item.expiryDate})`
                              : `Exp ${item.expiryDate}`}
                          </span>
                        </div>
                      ) : (
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                          {cat?.kotStation.replace('_', ' ')}
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-4 text-right">
                      <div className="font-mono font-bold text-slate-900 dark:text-white tabular-nums">
                        {formatMoney(item.price, currency)}
                        {item.unit && item.unit !== 'pcs' && (
                          <span className="text-[11px] font-medium text-slate-400">
                            /{item.unit}
                          </span>
                        )}
                      </div>
                      {marginPct !== null && (
                        <div className="font-mono text-[11px] text-emerald-700 dark:text-emerald-400">
                          Cost {formatMoney(item.costPrice!, currency)} · {marginPct}% margin
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-4">
                      {item.trackStock ? (
                        <div className="flex items-center gap-1.5">
                          {isLow && <AlertTriangle className="h-4 w-4 text-amber-500 shrink-0" />}
                          <span
                            className={`font-mono text-xs font-bold tabular-nums ${
                              item.stockQty <= 0
                                ? 'text-rose-600 dark:text-rose-400'
                                : isLow
                                ? 'text-amber-700 dark:text-amber-400'
                                : 'text-emerald-700 dark:text-emerald-400'
                            }`}
                          >
                            {item.stockQty} {item.unit || 'units'}
                          </span>
                          <span className="text-xs text-slate-400 dark:text-slate-500">
                            (min {item.lowStockThreshold})
                          </span>
                        </div>
                      ) : (
                        <span className="text-xs text-slate-500 dark:text-slate-400">
                          Made to order
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-4 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            playPosBeep('tap');
                            setLabelTarget(item);
                          }}
                          title="Print Barcode / Shelf Label"
                          className="h-9 px-3 rounded-full btn-3d-surface text-[11px] font-bold inline-flex items-center gap-1"
                        >
                          <Printer className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                          <span>Label</span>
                        </button>
                        {canEdit && (
                          <button
                            type="button"
                            onClick={() => {
                              playPosBeep('tap');
                              onSaveMenuItem({ ...item, available: !item.available });
                            }}
                            title="Toggle Availability"
                            className={`h-9 px-3 rounded-full text-[11px] font-bold inline-flex items-center gap-1 ${
                              item.available ? 'btn-3d-surface' : 'btn-3d-rose'
                            }`}
                          >
                            <EyeOff className="h-3 w-3" />
                            <span>{item.available ? 'Active' : 'Off'}</span>
                          </button>
                        )}
                        {item.trackStock && canEdit && (
                          <button
                            type="button"
                            onClick={() => {
                              playPosBeep('tap');
                              setRestockTarget(item);
                              setRestockQty(String(item.stockQty + 20));
                            }}
                            className="h-9 px-3.5 rounded-full btn-3d-emerald text-xs font-bold inline-flex items-center gap-1"
                          >
                            <PackagePlus className="h-3.5 w-3.5" />
                            Restock
                          </button>
                        )}
                        {canEdit && (
                          <button
                            type="button"
                            aria-label={`Edit ${item.name}`}
                            onClick={() => {
                              playPosBeep('tap');
                              setEditingItem(item);
                            }}
                            className="h-9 w-9 rounded-full btn-3d-surface inline-flex items-center justify-center"
                          >
                            <Edit3 className="h-3.5 w-3.5" />
                          </button>
                        )}
                        {canDelete && (
                          <button
                            type="button"
                            aria-label={`Delete ${item.name}`}
                            onClick={() => {
                              playPosBeep('error');
                              onDeleteMenuItem(item.id);
                            }}
                            className="h-9 w-9 rounded-full btn-3d-rose inline-flex items-center justify-center"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Printable Shelf / Barcode Sticker Modal */}
      {labelTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="glass-bubble-panel rounded-[28px] w-full max-w-sm p-5 shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">
                Barcode Price Sticker
              </h3>
              <button
                type="button"
                onClick={() => setLabelTarget(null)}
                className="h-8 w-8 rounded-full btn-3d-surface flex items-center justify-center"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div
              id="barcode-sticker-print-area"
              className="rounded-2xl border-2 border-dashed border-slate-300 bg-white p-4 text-center text-slate-900 space-y-2"
            >
              <div className="text-[10px] font-extrabold uppercase tracking-wider text-slate-500">
                {shop.name}
              </div>
              <div className="text-sm font-extrabold leading-tight">{labelTarget.name}</div>
              <div className="font-mono text-xl font-black text-blue-700">
                {formatMoney(labelTarget.price, currency)}
                {labelTarget.unit && labelTarget.unit !== 'pcs' && (
                  <span className="text-xs font-bold text-slate-500"> / {labelTarget.unit}</span>
                )}
              </div>
              <div className="flex justify-center pt-1">
                <ProductBarcodeSvg
                  code={labelTarget.barcode || labelTarget.sku}
                  height={52}
                />
              </div>
              <div className="flex justify-between text-[10px] font-mono text-slate-500 pt-1">
                <span>SKU: {labelTarget.sku}</span>
                {labelTarget.expiryDate && <span>EXP: {labelTarget.expiryDate}</span>}
              </div>
            </div>

            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setLabelTarget(null)}
                className="h-11 flex-1 rounded-full btn-3d-surface text-xs font-bold"
              >
                Close
              </button>
              <button
                type="button"
                onClick={() => {
                  playPosBeep('tap');
                  window.print();
                }}
                className="h-11 flex-1 rounded-full btn-3d-primary text-xs font-bold flex items-center justify-center gap-1.5"
              >
                <Printer className="h-4 w-4" />
                Print Label
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Printable A4 Multi-Label Shelf Tag Sheet */}
      {showShelfSheetModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-md flex items-center justify-center p-4">
          <div className="glass-bubble-panel rounded-[28px] w-full max-w-4xl max-h-[92vh] flex flex-col overflow-hidden shadow-2xl">
            <div className="px-6 py-4 border-b border-slate-200/70 dark:border-slate-800 flex items-center justify-between gap-3 shrink-0">
              <div>
                <h3 className="text-base font-extrabold text-slate-900 dark:text-white">
                  A4 Shelf &amp; Barcode Sticker Sheet ({filtered.length} Labels)
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Print directly to A4 adhesive sticker paper or PDF for retail shelf edges
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    playPosBeep('tap');
                    window.print();
                  }}
                  className="h-10 px-4 rounded-full btn-3d-primary text-xs font-bold flex items-center gap-1.5"
                >
                  <Printer className="h-3.5 w-3.5" />
                  Print A4 Sheet
                </button>
                <button
                  type="button"
                  onClick={() => setShowShelfSheetModal(false)}
                  aria-label="Close shelf label sheet"
                  className="h-10 w-10 rounded-full btn-3d-surface flex items-center justify-center"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto pos-scroll p-6 bg-slate-100/70 dark:bg-slate-950/60">
              <div
                id="shelf-sheet-print-area"
                className="bg-white text-slate-900 p-5 rounded-2xl grid grid-cols-2 sm:grid-cols-3 gap-3 border border-slate-200"
              >
                {filtered.map((item) => (
                  <div
                    key={item.id}
                    className="border border-dashed border-slate-300 rounded-xl p-3 text-center flex flex-col justify-between gap-1.5 bg-white"
                  >
                    <div className="text-[9px] font-bold uppercase tracking-wider text-slate-400 truncate">
                      {shop.name}
                    </div>
                    <div className="text-xs font-extrabold text-slate-900 leading-tight line-clamp-2">
                      {item.name}
                    </div>
                    <div className="font-mono text-base font-black text-blue-700 tabular-nums">
                      {formatMoney(item.price, currency)}
                      {item.unit && item.unit !== 'pcs' && (
                        <span className="text-[10px] font-bold text-slate-500"> /{item.unit}</span>
                      )}
                    </div>
                    <div className="flex justify-center">
                      <ProductBarcodeSvg code={item.barcode || item.sku} height={38} />
                    </div>
                    <div className="flex justify-between text-[9px] font-mono text-slate-500">
                      <span>{item.sku}</span>
                      {item.expiryDate && <span>EXP {item.expiryDate}</span>}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Quick Restock Modal */}
      {restockTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-[2px] flex items-center justify-center p-4">
          <div className="glass-bubble-panel rounded-[28px] w-full max-w-sm p-5 shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                Restock {restockTarget.name}
              </h3>
              <button
                type="button"
                onClick={() => setRestockTarget(null)}
                className="h-8 w-8 rounded-full btn-3d-surface flex items-center justify-center"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="text-xs text-slate-600 dark:text-slate-400">
              Current Stock:{' '}
              <strong className="font-mono">
                {restockTarget.stockQty} {restockTarget.unit || 'units'}
              </strong>
            </div>
            <div className="flex gap-2">
              {[10, 25, 50].map((inc) => (
                <button
                  key={inc}
                  type="button"
                  onClick={() => {
                    playPosBeep('tap');
                    setRestockQty(String(restockTarget.stockQty + inc));
                  }}
                  className="h-10 flex-1 rounded-full btn-3d-surface font-mono text-xs font-bold"
                >
                  +{inc}
                </button>
              ))}
            </div>
            <input
              type="number"
              min="0"
              step="any"
              aria-label="New stock quantity"
              value={restockQty}
              onChange={(e) => setRestockQty(e.target.value)}
              className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 font-mono text-sm font-bold text-slate-900 dark:text-white"
            />
            <button
              type="button"
              onClick={() => {
                playPosBeep('add');
                onRestockItem(restockTarget.id, Math.max(0, Number(restockQty) || 0));
                setRestockTarget(null);
              }}
              className="h-11 w-full rounded-full btn-3d-emerald text-sm font-bold"
            >
              Confirm Stock Update
            </button>
          </div>
        </div>
      )}

      {/* Add / Edit Item Modal with Barcode, Retail Margin & Modifiers */}
      {editingItem && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-[2px] flex items-center justify-center p-4">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!editingItem.name.trim()) return;
              playPosBeep('add');
              onSaveMenuItem({
                ...editingItem,
                barcode: editingItem.barcode?.trim() || undefined,
                expiryDate: editingItem.expiryDate?.trim() || undefined,
                available: editingItem.trackStock
                  ? editingItem.stockQty > 0 && editingItem.available
                  : editingItem.available,
              });
              setEditingItem(null);
            }}
            className="glass-bubble-panel rounded-[28px] w-full max-w-2xl max-h-[92vh] flex flex-col shadow-2xl"
          >
            <div className="px-5 py-4 flex items-center justify-between border-b border-slate-200 dark:border-slate-800 shrink-0">
              <h3 className="text-base font-extrabold text-slate-900 dark:text-white">
                {isMartMode ? 'Product, Barcode & Pricing Editor' : 'Menu Item & Modifiers Editor'}
              </h3>
              <button
                type="button"
                onClick={() => setEditingItem(null)}
                className="h-8 w-8 rounded-full btn-3d-surface flex items-center justify-center"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto pos-scroll space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Product / Item Name *
                  </label>
                  <input
                    type="text"
                    required
                    value={editingItem.name}
                    onChange={(e) => setEditingItem({ ...editingItem, name: e.target.value })}
                    placeholder="e.g. Olpers Full Cream Milk 1L or Double Wagyu Smash"
                    className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-sm text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    SKU
                  </label>
                  <input
                    type="text"
                    value={editingItem.sku}
                    onChange={(e) => setEditingItem({ ...editingItem, sku: e.target.value })}
                    className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 font-mono text-sm text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Barcode (EAN-13 / UPC)
                  </label>
                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      value={editingItem.barcode || ''}
                      onChange={(e) => setEditingItem({ ...editingItem, barcode: e.target.value })}
                      placeholder="Scan or generate EAN-13"
                      className="flex-1 h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 font-mono text-sm text-slate-900 dark:text-white"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        playPosBeep('tap');
                        setEditingItem({
                          ...editingItem,
                          barcode: generateEan13Barcode(String(Date.now()).slice(-6)),
                        });
                      }}
                      title="Generate valid EAN-13 barcode"
                      className="h-11 px-3.5 rounded-full btn-3d-surface text-xs font-bold flex items-center gap-1 shrink-0"
                    >
                      <Sparkles className="h-3.5 w-3.5 text-blue-600" />
                      <span>Gen</span>
                    </button>
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    {isMartMode ? 'Aisle / Category' : 'Category'}
                  </label>
                  <select
                    value={editingItem.categoryId}
                    onChange={(e) => setEditingItem({ ...editingItem, categoryId: e.target.value })}
                    className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-sm text-slate-900 dark:text-white"
                  >
                    {categories.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      Unit
                    </label>
                    <select
                      value={editingItem.unit || 'pcs'}
                      onChange={(e) => {
                        const unit = e.target.value as ProductUnit;
                        setEditingItem({
                          ...editingItem,
                          unit,
                          allowDecimalQty: unit === 'kg' ? true : editingItem.allowDecimalQty,
                        });
                      }}
                      className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 text-sm text-slate-900 dark:text-white"
                    >
                      {UNIT_OPTIONS.map((u) => (
                        <option key={u} value={u}>
                          {u}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      Icon Style
                    </label>
                    <select
                      value={editingItem.iconKey || 'grocery'}
                      onChange={(e) =>
                        setEditingItem({
                          ...editingItem,
                          iconKey: e.target.value as MenuItem['iconKey'],
                        })
                      }
                      className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 text-xs text-slate-900 dark:text-white"
                    >
                      {ICON_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Selling Price ({currency})
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    value={editingItem.price}
                    onChange={(e) =>
                      setEditingItem({
                        ...editingItem,
                        price: Math.max(0, Number(e.target.value) || 0),
                      })
                    }
                    className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 font-mono text-sm text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Cost Price ({currency}){' '}
                    {editingItem.costPrice && editingItem.price > 0 && (
                      <span className="text-emerald-600 dark:text-emerald-400 font-mono">
                        ({Math.round(((editingItem.price - editingItem.costPrice) / editingItem.price) * 100)}% margin)
                      </span>
                    )}
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    value={editingItem.costPrice ?? ''}
                    placeholder="Optional purchase cost"
                    onChange={(e) =>
                      setEditingItem({
                        ...editingItem,
                        costPrice: e.target.value ? Math.max(0, Number(e.target.value) || 0) : undefined,
                      })
                    }
                    className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 font-mono text-sm text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Stock Qty ({editingItem.unit || 'pcs'})
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    disabled={!editingItem.trackStock}
                    value={editingItem.stockQty}
                    onChange={(e) =>
                      setEditingItem({
                        ...editingItem,
                        stockQty: Math.max(0, Number(e.target.value) || 0),
                      })
                    }
                    className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 font-mono text-sm text-slate-900 dark:text-white disabled:bg-slate-100 dark:disabled:bg-slate-800"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Expiry Date (Perishables)
                  </label>
                  <input
                    type="date"
                    value={editingItem.expiryDate || ''}
                    onChange={(e) => setEditingItem({ ...editingItem, expiryDate: e.target.value })}
                    className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 font-mono text-sm text-slate-900 dark:text-white"
                  />
                </div>
              </div>

              <div className="flex flex-wrap gap-4 text-xs text-slate-700 dark:text-slate-300">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={editingItem.trackStock}
                    onChange={(e) => setEditingItem({ ...editingItem, trackStock: e.target.checked })}
                    className="h-4 w-4 rounded"
                  />
                  <span>Track live stock</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(editingItem.allowDecimalQty)}
                    onChange={(e) =>
                      setEditingItem({ ...editingItem, allowDecimalQty: e.target.checked })
                    }
                    className="h-4 w-4 rounded"
                  />
                  <span>Weighed / Decimal Qty (e.g. 1.5 kg)</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={editingItem.available}
                    onChange={(e) => setEditingItem({ ...editingItem, available: e.target.checked })}
                    className="h-4 w-4 rounded"
                  />
                  <span>Available on POS</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(editingItem.isFavorite)}
                    onChange={(e) => setEditingItem({ ...editingItem, isFavorite: e.target.checked })}
                    className="h-4 w-4 rounded"
                  />
                  <span>Pin to Favorites</span>
                </label>
              </div>

              {/* Variants Builder */}
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900/80 border border-slate-200 dark:border-slate-800 space-y-2">
                <div className="text-xs font-bold text-slate-800 dark:text-slate-200">
                  Pack Sizes / Variants ({editingItem.variants.length})
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {editingItem.variants.map((v) => (
                    <span
                      key={v.id}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-semibold"
                    >
                      <span>{v.name}</span>
                      <span className="font-mono text-blue-600 dark:text-blue-400">
                        {formatMoney(v.priceOverride, currency)}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setEditingItem({
                            ...editingItem,
                            variants: editingItem.variants.filter((x) => x.id !== v.id),
                          })
                        }
                        className="text-rose-500 hover:text-rose-700"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </span>
                  ))}
                </div>
                <div className="flex gap-2">
                  <input
                    type="text"
                    placeholder="Variant / Pack (e.g. 6-Pack Carton)"
                    value={newVarName}
                    onChange={(e) => setNewVarName(e.target.value)}
                    className="flex-1 h-9 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 text-xs"
                  />
                  <input
                    type="number"
                    min="0"
                    placeholder="Price"
                    value={newVarPrice}
                    onChange={(e) => setNewVarPrice(e.target.value)}
                    className="w-24 h-9 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 font-mono text-xs"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      if (!newVarName.trim()) return;
                      setEditingItem({
                        ...editingItem,
                        variants: [
                          ...editingItem.variants,
                          {
                            id: `var-${Date.now()}`,
                            name: newVarName.trim(),
                            priceOverride: Math.max(0, Number(newVarPrice) || editingItem.price),
                          },
                        ],
                      });
                      setNewVarName('');
                      setNewVarPrice('');
                    }}
                    className="h-9 px-3.5 rounded-full btn-3d-surface text-xs font-bold"
                  >
                    + Add
                  </button>
                </div>
              </div>

              {/* Modifiers Builder */}
              {!isMartMode && (
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900/80 border border-slate-200 dark:border-slate-800 space-y-2">
                  <div className="text-xs font-bold text-slate-800 dark:text-slate-200">
                    Kitchen Modifiers / Add-ons ({editingItem.modifiers.length})
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {editingItem.modifiers.map((m) => (
                      <span
                        key={m.id}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-semibold"
                      >
                        <span>{m.name}</span>
                        <span className="font-mono text-emerald-600 dark:text-emerald-400">
                          +{formatMoney(m.priceDelta, currency)}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setEditingItem({
                              ...editingItem,
                              modifiers: editingItem.modifiers.filter((x) => x.id !== m.id),
                            })
                          }
                          className="text-rose-500 hover:text-rose-700"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      placeholder="Modifier (e.g. Extra Cheese)"
                      value={newModName}
                      onChange={(e) => setNewModName(e.target.value)}
                      className="flex-1 h-9 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 text-xs"
                    />
                    <input
                      type="number"
                      min="0"
                      placeholder="+Price"
                      value={newModDelta}
                      onChange={(e) => setNewModDelta(e.target.value)}
                      className="w-24 h-9 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 font-mono text-xs"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        if (!newModName.trim()) return;
                        setEditingItem({
                          ...editingItem,
                          modifiers: [
                            ...editingItem.modifiers,
                            {
                              id: `mod-${Date.now()}`,
                              name: newModName.trim(),
                              priceDelta: Math.max(0, Number(newModDelta) || 0),
                            },
                          ],
                        });
                        setNewModName('');
                        setNewModDelta('');
                      }}
                      className="h-9 px-3.5 rounded-full btn-3d-surface text-xs font-bold"
                    >
                      + Add
                    </button>
                  </div>
                </div>
              )}
            </div>

            <div className="px-5 py-3.5 border-t border-slate-200 dark:border-slate-800 flex justify-end gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setEditingItem(null)}
                className="h-10 px-4 rounded-full btn-3d-surface text-xs font-bold"
              >
                Cancel
              </button>
              <button type="submit" className="h-10 px-5 rounded-full btn-3d-primary text-xs font-bold">
                Save Product
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Add / Edit Category Modal */}
      {showCatModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-[2px] flex items-center justify-center p-4">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!catName.trim()) return;
              playPosBeep('add');
              onSaveCategory({
                id: editingCatId || `cat-${Date.now()}`,
                name: catName.trim(),
                kotStation: catStation,
                sortOrder: Math.max(1, Number(catSortOrder) || categories.length + 1),
              });
              setEditingCatId('');
              setCatName('');
              setShowCatModal(false);
            }}
            className="glass-bubble-panel rounded-[28px] w-full max-w-md p-5 shadow-2xl space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                {editingCatId
                  ? isMartMode
                    ? 'Edit Retail Aisle'
                    : 'Edit Menu Category'
                  : isMartMode
                  ? 'Manage / New Retail Aisle'
                  : 'Manage / New Category'}
              </h3>
              <button
                type="button"
                onClick={() => setShowCatModal(false)}
                className="h-8 w-8 rounded-full btn-3d-surface flex items-center justify-center"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {categories.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[11px] font-bold text-slate-500 dark:text-slate-400">
                  Existing {isMartMode ? 'Aisles' : 'Categories'} (tap to edit &amp; sync to website)
                </div>
                <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto pos-scroll">
                  <button
                    type="button"
                    onClick={() => {
                      setEditingCatId('');
                      setCatName('');
                      setCatStation('hot_kitchen');
                      setCatSortOrder(String(categories.length + 1));
                    }}
                    className={`h-7 px-3 rounded-full text-[11px] font-bold ${
                      !editingCatId ? 'btn-3d-primary' : 'btn-3d-surface'
                    }`}
                  >
                    + New
                  </button>
                  {[...categories]
                    .sort((a, b) => a.sortOrder - b.sortOrder)
                    .map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => {
                          setEditingCatId(c.id);
                          setCatName(c.name);
                          setCatStation(c.kotStation);
                          setCatSortOrder(String(c.sortOrder));
                        }}
                        className={`h-7 px-3 rounded-full text-[11px] font-semibold ${
                          editingCatId === c.id ? 'btn-3d-primary' : 'btn-3d-surface'
                        }`}
                      >
                        {c.sortOrder}. {c.name}
                      </button>
                    ))}
                </div>
              </div>
            )}

            <div className="space-y-3">
              <input
                type="text"
                required
                placeholder={isMartMode ? 'Aisle Name (e.g. Frozen Foods)' : 'Category Name'}
                value={catName}
                onChange={(e) => setCatName(e.target.value)}
                className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-sm text-slate-900 dark:text-white"
              />
              <div className="grid grid-cols-3 gap-2">
                <select
                  value={catStation}
                  onChange={(e) => setCatStation(e.target.value as KotStation)}
                  className="col-span-2 h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-sm text-slate-900 dark:text-white"
                >
                  <option value="hot_kitchen">Primary Packing / Hot Kitchen</option>
                  <option value="bar_cafe">Chiller / Beverages</option>
                  <option value="dessert">Bakery / Confectionery</option>
                </select>
                <input
                  type="number"
                  min={1}
                  title="Website & POS Sort Order"
                  placeholder="Order"
                  value={catSortOrder}
                  onChange={(e) => setCatSortOrder(e.target.value)}
                  className="h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 font-mono text-sm text-slate-900 dark:text-white"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowCatModal(false)}
                className="h-10 px-4 rounded-full btn-3d-surface text-xs font-bold"
              >
                Cancel
              </button>
              <button type="submit" className="h-10 px-5 rounded-full btn-3d-primary text-xs font-bold">
                {editingCatId ? 'Update & Sync' : 'Create'}
              </button>
            </div>
          </form>
        </div>
      )}

      {showScanner && (
        <BarcodeScannerModal
          menuItems={menuItems}
          currency={currency}
          mode="inventory_lookup"
          onScanMatched={(item) => {
            setEditingItem(item);
          }}
          onCreateWithBarcode={(barcode) => {
            if (canEdit) openNewProductWithBarcode(barcode);
          }}
          onClose={() => setShowScanner(false)}
        />
      )}
    </div>
  );
};
