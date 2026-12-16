import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CalendarClock,
  Check,
  Download,
  Edit3,
  EyeOff,
  FileJson,
  FileSpreadsheet,
  FileUp,
  History,
  PackagePlus,
  Plus,
  Printer,
  RefreshCw,
  ScanBarcode,
  Search,
  SlidersHorizontal,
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
  PrinterSettings,
  ProductUnit,
  ShopConfig,
  StaffUser,
  StockAdjustmentEntry,
  StockAdjustmentReason,
} from '../types/pos';
import {
  formatMoney,
  generateEan13Barcode,
  hasPermission,
  isItemExpiringSoon,
} from '../core/posEngine';
import { exportTextFileWithAndroidSupport } from '../services/backupService';
import { exportInventoryWorkbook } from '../services/excelExportService';
import { dispatchThermalPrintJob } from '../services/printerService';
import {
  applyImportedMenuToDatabase,
  buildSampleMenuCsvTemplate,
  buildSampleMenuJsonTemplate,
  exportMenuAsJson,
  parseImportedMenuText,
  type MenuImportMode,
  type ParsedMenuImport,
} from '../services/menuImportService';
import { playPosBeep } from '../services/soundService';
import { ProductBarcodeSvg } from './MenuArtwork';
import { BarcodeScannerModal } from './BarcodeScannerModal';

interface InventoryMenuViewProps {
  shop: ShopConfig;
  currency: string;
  currentUser: StaffUser;
  categories: Category[];
  menuItems: MenuItem[];
  printers?: PrinterSettings;
  stockAdjustments?: StockAdjustmentEntry[];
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
  onAdjustStock?: (payload: {
    itemId: string;
    delta: number;
    reason: StockAdjustmentReason;
    note?: string;
    supplierName?: string;
    costPrice?: number;
  }) => void;
  onBulkRestockLowStock?: (increment: number) => void;
  onImportMenuBatch?: (payload: {
    categories: Category[];
    menuItems: MenuItem[];
    summary: string;
  }) => void;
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
  printers,
  stockAdjustments = [],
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
  onAdjustStock,
  onBulkRestockLowStock,
  onImportMenuBatch,
}) => {
  const isMartMode = shop.businessType === 'mart_grocery';
  const [search, setSearch] = useState('');
  const [stockFilter, setStockFilter] = useState<'all' | 'low' | 'out' | 'expiring'>('all');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [restockTarget, setRestockTarget] = useState<MenuItem | null>(null);
  const [restockQty, setRestockQty] = useState('');
  const [adjustTarget, setAdjustTarget] = useState<MenuItem | null>(null);
  const [adjustReason, setAdjustReason] = useState<StockAdjustmentReason>('purchase');
  const [adjustQty, setAdjustQty] = useState('10');
  const [adjustSupplier, setAdjustSupplier] = useState('');
  const [adjustCostPrice, setAdjustCostPrice] = useState('');
  const [adjustNote, setAdjustNote] = useState('');
  const [showStockHistoryModal, setShowStockHistoryModal] = useState(false);
  const [editingItem, setEditingItem] = useState<MenuItem | null>(null);
  const [labelTarget, setLabelTarget] = useState<MenuItem | null>(null);
  const [showShelfSheetModal, setShowShelfSheetModal] = useState(false);
  const [showScanner, setShowScanner] = useState(false);

  // Universal Menu File Importer state
  const [showImportModal, setShowImportModal] = useState(false);
  const [importRawText, setImportRawText] = useState('');
  const [importFileName, setImportFileName] = useState('');
  const [importMode, setImportMode] = useState<MenuImportMode>(
    menuItems.length === 0 ? 'replace' : 'merge'
  );
  const [importPreview, setImportPreview] = useState<ParsedMenuImport | null>(null);
  const [importError, setImportError] = useState('');
  const [importSuccessBanner, setImportSuccessBanner] = useState('');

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
  const outOfStockCount = menuItems.filter((m) => m.trackStock && m.stockQty <= 0).length;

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
    if (categoryFilter !== 'all' && item.categoryId !== categoryFilter) {
      return false;
    }
    if (stockFilter === 'low' && !(item.trackStock && item.stockQty <= item.lowStockThreshold)) {
      return false;
    }
    if (stockFilter === 'out' && !(item.trackStock && item.stockQty <= 0)) {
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

  const downloadTextFile = (filename: string, content: string, mime: string) => {
    exportTextFileWithAndroidSupport(content, filename, mime);
  };

  const handlePrintThermalReorderSlip = () => {
    const lowItems = menuItems.filter((m) => m.trackStock && m.stockQty <= m.lowStockThreshold);
    const lines: string[] = [
      shop.name.toUpperCase(),
      'LOW & OUT-OF-STOCK REORDER LIST',
      new Date().toLocaleString(),
      '--------------------------------',
      ...lowItems.map(
        (m) =>
          `${m.name.slice(0, 20).padEnd(20)} ${String(m.stockQty)}/${m.lowStockThreshold}${m.unit || ''}`
      ),
      '--------------------------------',
      `Total SKUs to Reorder: ${lowItems.length}`,
    ];
    if (printers?.customerPrinter) {
      void dispatchThermalPrintJob(
        printers.customerPrinter,
        'inventory_reorder',
        lines.join('\n')
      );
      playPosBeep('settle');
    } else {
      downloadTextFile(
        `TrivoxPOS_${shop.shop_id}_Reorder_List_${new Date().toISOString().slice(0, 10)}.txt`,
        lines.join('\n'),
        'text/plain;charset=utf-8;'
      );
      playPosBeep('add');
    }
  };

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
    downloadTextFile(
      `TrivoxPOS_Catalog_${new Date().toISOString().slice(0, 10)}.csv`,
      [header, ...rows].join('\n'),
      'text/csv;charset=utf-8;'
    );
  };

  const handleExportMenuJson = () => {
    playPosBeep('add');
    const json = exportMenuAsJson(shop, categories, menuItems);
    downloadTextFile(
      `TrivoxPOS_Menu_${shop.shop_id}_${new Date().toISOString().slice(0, 10)}.json`,
      json,
      'application/json;charset=utf-8;'
    );
  };

  const handleParseMenuImport = (textToParse: string) => {
    setImportError('');
    try {
      const parsed = parseImportedMenuText(textToParse);
      setImportPreview(parsed);
      playPosBeep('add');
    } catch (err) {
      setImportPreview(null);
      playPosBeep('error');
      setImportError(err instanceof Error ? err.message : 'Unable to parse menu file.');
    }
  };

  const handleSelectMenuFile = async (file: File | undefined) => {
    if (!file) return;
    setImportFileName(file.name);
    const text = await file.text();
    setImportRawText(text);
    handleParseMenuImport(text);
  };

  const handleImportTextChange = (nextText: string) => {
    setImportRawText(nextText);
    setImportError('');
    const t = nextText.trim();
    if (!t) {
      setImportPreview(null);
      return;
    }
    if (t.startsWith('{') || t.startsWith('[') || t.startsWith('```')) {
      try {
        const parsed = parseImportedMenuText(nextText);
        setImportPreview(parsed);
      } catch {
        setImportPreview(null);
      }
    }
  };

  const handleCommitMenuImport = () => {
    if (!onImportMenuBatch) return;
    let targetPreview = importPreview;
    if (!targetPreview && importRawText.trim()) {
      try {
        targetPreview = parseImportedMenuText(importRawText);
        setImportPreview(targetPreview);
        setImportError('');
      } catch (err) {
        playPosBeep('error');
        setImportError(err instanceof Error ? err.message : 'Unable to parse menu data.');
        return;
      }
    }
    if (!targetPreview) return;

    const applied = applyImportedMenuToDatabase(
      categories,
      menuItems,
      targetPreview,
      importMode
    );
    const summary =
      importMode === 'replace'
        ? `Replaced menu with ${applied.menuItems.length} items across ${applied.categories.length} categories`
        : `Imported menu (+${applied.addedCount} added, ${applied.updatedCount} updated, +${applied.createdCategoriesCount} categories)`;
    onImportMenuBatch({
      categories: applied.categories,
      menuItems: applied.menuItems,
      summary,
    });
    playPosBeep('settle');
    setShowImportModal(false);
    setImportPreview(null);
    setImportRawText('');
    setImportFileName('');
    setCategoryFilter('all');
    setImportSuccessBanner(summary);
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col p-3 sm:p-5 gap-3 sm:gap-4 overflow-hidden">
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
              className="h-10 pl-10 pr-4 rounded-full border border-slate-300/80 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs w-full sm:w-64 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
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

          <div className="flex items-center gap-1 p-1 bubble-dock rounded-full max-w-full overflow-x-auto no-scrollbar">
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
                setStockFilter('out');
              }}
              className={`h-9 px-3 rounded-full text-xs font-bold whitespace-nowrap shrink-0 ${
                stockFilter === 'out' ? 'btn-3d-rose' : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              Out ({outOfStockCount})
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
              setShowStockHistoryModal(true);
            }}
            className="h-10 px-3.5 rounded-full btn-3d-surface text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0"
            title="View Stock Purchases, Wastage & Audit Trail"
          >
            <History className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />
            <span>History ({stockAdjustments.length})</span>
          </button>

          {lowStockCount > 0 && (
            <button
              type="button"
              onClick={handlePrintThermalReorderSlip}
              className="h-10 px-3.5 rounded-full btn-3d-amber text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0"
              title="Print Low Stock Reorder Slip on Thermal Printer"
            >
              <Printer className="h-3.5 w-3.5" />
              <span>Reorder Slip</span>
            </button>
          )}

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

          <button
            type="button"
            onClick={handleExportMenuJson}
            className="h-10 px-3.5 rounded-full btn-3d-surface text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0"
            title="Download reusable Trivox JSON menu file for backup or another shop"
          >
            <FileJson className="h-3.5 w-3.5 text-violet-600 dark:text-violet-400" />
            <span>JSON</span>
          </button>

          {canEdit && onImportMenuBatch && (
            <button
              type="button"
              onClick={() => {
                playPosBeep('tap');
                setImportError('');
                setImportPreview(null);
                setImportMode(menuItems.length === 0 ? 'replace' : 'merge');
                setShowImportModal(true);
              }}
              className="h-10 px-4 rounded-full btn-3d-amber text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0"
              title="Upload a JSON or CSV menu file generated from a menu picture or spreadsheet"
            >
              <FileUp className="h-3.5 w-3.5" />
              <span>Import Menu</span>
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

      {importSuccessBanner && (
        <div className="rounded-2xl border border-emerald-300 dark:border-emerald-800 bg-emerald-50/90 dark:bg-emerald-950/50 px-4 py-2.5 flex items-center justify-between gap-3 text-xs font-bold text-emerald-800 dark:text-emerald-200 shrink-0">
          <div className="flex items-center gap-2">
            <Check className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
            <span>{importSuccessBanner}</span>
          </div>
          <button
            type="button"
            onClick={() => setImportSuccessBanner('')}
            className="text-emerald-700 dark:text-emerald-300 hover:underline"
          >
            Dismiss
          </button>
        </div>
      )}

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

      {/* Category Filter Strip */}
      {categories.length > 0 && (
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5 shrink-0">
          <button
            type="button"
            onClick={() => {
              playPosBeep('tap');
              setCategoryFilter('all');
            }}
            className={`h-8 px-3.5 rounded-full text-xs font-bold whitespace-nowrap shrink-0 ${
              categoryFilter === 'all' ? 'btn-3d-primary' : 'btn-3d-surface'
            }`}
          >
            All Categories ({menuItems.length})
          </button>
          {[...categories]
            .sort((a, b) => a.sortOrder - b.sortOrder)
            .map((c) => {
              const count = menuItems.filter((m) => m.categoryId === c.id).length;
              return (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => {
                    playPosBeep('tap');
                    setCategoryFilter(c.id);
                  }}
                  className={`h-8 px-3.5 rounded-full text-xs font-bold whitespace-nowrap shrink-0 ${
                    categoryFilter === c.id ? 'btn-3d-primary' : 'btn-3d-surface'
                  }`}
                >
                  {c.name} ({count})
                </button>
              );
            })}
        </div>
      )}

      {/* Inventory Table */}
      <div className="flex-1 min-h-0 glass-bubble-panel rounded-[24px] overflow-hidden flex flex-col">
        {menuItems.length === 0 ? (
          <div className="flex-1 flex flex-col items-center justify-center p-8 text-center space-y-4">
            <div className="h-14 w-14 rounded-2xl btn-3d-amber flex items-center justify-center">
              <FileUp className="h-7 w-7" />
            </div>
            <div className="space-y-1 max-w-md">
              <h2 className="text-base font-extrabold text-slate-900 dark:text-white">
                No Menu Items Loaded Yet
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                Upload a <strong>.json</strong> or <strong>.csv</strong> menu file prepared for this shop (for example, generated from a menu picture) to instantly add all categories, prices, variants, and add-ons.
              </p>
            </div>
            {canEdit && (
              <div className="flex flex-wrap items-center justify-center gap-2.5">
                {onImportMenuBatch && (
                  <button
                    type="button"
                    onClick={() => {
                      playPosBeep('tap');
                      setImportMode('replace');
                      setShowImportModal(true);
                    }}
                    className="h-11 px-5 rounded-full btn-3d-primary text-xs font-bold flex items-center gap-2"
                  >
                    <FileUp className="h-4 w-4" />
                    <span>Upload Menu File (JSON / CSV)</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => openNewProductWithBarcode('')}
                  className="h-11 px-5 rounded-full btn-3d-surface text-xs font-bold flex items-center gap-2"
                >
                  <Plus className="h-4 w-4" />
                  <span>Add Single Item</span>
                </button>
              </div>
            )}
          </div>
        ) : (
        <div className="flex-1 overflow-auto pos-scroll">
          <table className="w-full min-w-[680px] text-left border-collapse">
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
                          <>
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
                            {onAdjustStock && (
                              <button
                                type="button"
                                onClick={() => {
                                  playPosBeep('tap');
                                  setAdjustTarget(item);
                                  setAdjustReason('purchase');
                                  setAdjustQty('10');
                                  setAdjustSupplier('');
                                  setAdjustCostPrice(
                                    item.costPrice !== undefined ? String(item.costPrice) : ''
                                  );
                                  setAdjustNote('');
                                }}
                                title="Log Stock Purchase, Wastage, Damage or Count Audit"
                                className="h-9 px-3 rounded-full btn-3d-surface text-[11px] font-bold inline-flex items-center gap-1"
                              >
                                <SlidersHorizontal className="h-3 w-3 text-amber-600 dark:text-amber-400" />
                                <span>Adjust</span>
                              </button>
                            )}
                          </>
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
        )}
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
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-md flex items-center justify-center p-3 sm:p-4">
          <div className="glass-bubble-panel rounded-[28px] w-full max-w-4xl max-h-[92dvh] flex flex-col overflow-hidden shadow-2xl">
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

      {/* Universal Menu File Importer Modal */}
      {showImportModal && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/65 backdrop-blur-md flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Import Menu File"
        >
          <div className="glass-bubble-panel rounded-[28px] w-full max-w-4xl max-h-[92vh] flex flex-col shadow-2xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200/70 dark:border-slate-800 flex items-center justify-between gap-3 shrink-0">
              <div className="flex items-center gap-3">
                <div className="h-10 w-10 rounded-full btn-3d-amber flex items-center justify-center shrink-0">
                  <FileUp className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="text-base font-extrabold text-slate-900 dark:text-white">
                    Upload Shop Menu File (JSON or CSV)
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Load custom categories, items, prices, sizes, and add-ons exclusively into {shop.name}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowImportModal(false)}
                aria-label="Close Menu Importer"
                className="h-9 w-9 rounded-full btn-3d-surface flex items-center justify-center"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto pos-scroll p-6 space-y-4 text-xs">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {/* File Drop / Picker */}
                <div className="rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 bg-slate-50/75 dark:bg-slate-900/60 p-4 space-y-3">
                  <div className="font-extrabold text-slate-900 dark:text-white">
                    1. Choose .json or .csv Menu File
                  </div>
                  <input
                    type="file"
                    accept=".json,.csv,.txt,application/json,text/csv"
                    onChange={(e) => void handleSelectMenuFile(e.target.files?.[0])}
                    className="block w-full text-xs text-slate-600 dark:text-slate-300 file:mr-3 file:py-2 file:px-4 file:rounded-full file:border-0 file:text-xs file:font-bold file:bg-blue-600 file:text-white hover:file:bg-blue-700 cursor-pointer"
                  />
                  {importFileName && (
                    <div className="text-[11px] font-mono text-blue-600 dark:text-blue-400">
                      Loaded: {importFileName}
                    </div>
                  )}
                  <div className="flex flex-wrap gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() =>
                        downloadTextFile(
                          'TrivoxPOS_Sample_Menu.json',
                          buildSampleMenuJsonTemplate(shop.businessType),
                          'application/json;charset=utf-8;'
                        )
                      }
                      className="h-8 px-3 rounded-full btn-3d-surface text-[11px] font-bold flex items-center gap-1"
                    >
                      <Download className="h-3 w-3" />
                      <span>Sample JSON</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        downloadTextFile(
                          'TrivoxPOS_Sample_Menu.csv',
                          buildSampleMenuCsvTemplate(shop.businessType),
                          'text/csv;charset=utf-8;'
                        )
                      }
                      className="h-8 px-3 rounded-full btn-3d-surface text-[11px] font-bold flex items-center gap-1"
                    >
                      <Download className="h-3 w-3" />
                      <span>Sample CSV</span>
                    </button>
                  </div>
                </div>

                {/* Import Mode Selector */}
                <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white/80 dark:bg-slate-900/60 p-4 space-y-2.5">
                  <div className="font-extrabold text-slate-900 dark:text-white">
                    2. Import Mode for {shop.name}
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        playPosBeep('tap');
                        setImportMode('merge');
                      }}
                      className={`p-3 rounded-2xl text-left transition-all ${
                        importMode === 'merge' ? 'btn-3d-primary' : 'btn-3d-surface'
                      }`}
                    >
                      <div className="font-extrabold text-xs">Merge &amp; Update</div>
                      <div
                        className={`text-[11px] mt-0.5 ${
                          importMode === 'merge' ? 'text-blue-100' : 'text-slate-500 dark:text-slate-400'
                        }`}
                      >
                        Keep existing items, add new &amp; update matching SKUs
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        playPosBeep('tap');
                        setImportMode('replace');
                      }}
                      className={`p-3 rounded-2xl text-left transition-all ${
                        importMode === 'replace' ? 'btn-3d-amber' : 'btn-3d-surface'
                      }`}
                    >
                      <div className="font-extrabold text-xs">Replace Entire Menu</div>
                      <div
                        className={`text-[11px] mt-0.5 ${
                          importMode === 'replace' ? 'text-amber-50' : 'text-slate-500 dark:text-slate-400'
                        }`}
                      >
                        Clear current menu and load only this file
                      </div>
                    </button>
                  </div>
                </div>
              </div>

              {/* Paste JSON/CSV Directly */}
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label
                    htmlFor="menu-import-textarea"
                    className="font-bold text-slate-700 dark:text-slate-300"
                  >
                    Enter / Paste Menu JSON Code (Auto-Detects &amp; Adds Menu)
                  </label>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handleParseMenuImport(importRawText)}
                      className="h-8 px-3.5 rounded-full btn-3d-surface text-[11px] font-bold"
                    >
                      Validate &amp; Preview
                    </button>
                    {importRawText.trim() && (
                      <button
                        type="button"
                        onClick={handleCommitMenuImport}
                        disabled={!onImportMenuBatch}
                        className="h-8 px-3.5 rounded-full btn-3d-emerald text-[11px] font-bold"
                      >
                        {importPreview
                          ? `Add ${importPreview.items.length} Items Now`
                          : 'Add JSON Menu Now'}
                      </button>
                    )}
                  </div>
                </div>
                <textarea
                  id="menu-import-textarea"
                  rows={5}
                  value={importRawText}
                  onChange={(e) => handleImportTextChange(e.target.value)}
                  placeholder='Paste JSON code e.g. {"categories":["Burgers"],"items":[{"name":"Zinger","category":"Burgers","price":450}]} or category blocks...'
                  className="w-full rounded-2xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 p-3 font-mono text-[11px] text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>

              {importError && (
                <div
                  role="alert"
                  className="rounded-2xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/60 px-4 py-3 text-xs font-semibold text-rose-700 dark:text-rose-300"
                >
                  {importError}
                </div>
              )}

              {/* Live Parsed Preview */}
              {importPreview && (
                <div className="rounded-2xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50/60 dark:bg-emerald-950/25 p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="font-extrabold text-emerald-900 dark:text-emerald-200">
                      Ready to Import ({importPreview.format.toUpperCase()}): {importPreview.items.length} Items across {importPreview.categories.length} Categories
                    </div>
                    <span className="font-mono text-[11px] text-emerald-700 dark:text-emerald-300">
                      Mode: {importMode === 'replace' ? 'Replace Menu' : 'Merge & Update'}
                    </span>
                  </div>

                  {importPreview.warnings.length > 0 && (
                    <div className="rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 px-3 py-2 text-[11px] text-amber-800 dark:text-amber-200">
                      {importPreview.warnings.slice(0, 3).join(' · ')}
                    </div>
                  )}

                  <div className="max-h-52 overflow-auto rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950">
                    <table className="w-full text-left border-collapse text-[11px]">
                      <thead className="bg-slate-50 dark:bg-slate-900 sticky top-0">
                        <tr className="text-slate-500 dark:text-slate-400">
                          <th className="py-2 px-3">Item Name</th>
                          <th className="py-2 px-3">Category</th>
                          <th className="py-2 px-3 text-right">Price</th>
                          <th className="py-2 px-3">Sizes / Add-ons</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {importPreview.items.slice(0, 20).map((it) => {
                          const cat = importPreview.categories.find((c) => c.id === it.categoryId);
                          return (
                            <tr key={it.id}>
                              <td className="py-1.5 px-3 font-semibold text-slate-900 dark:text-white">
                                {it.name}
                              </td>
                              <td className="py-1.5 px-3 text-slate-600 dark:text-slate-300">
                                {cat?.name || 'General Menu'}
                              </td>
                              <td className="py-1.5 px-3 text-right font-mono font-bold">
                                {formatMoney(it.price, currency)}
                              </td>
                              <td className="py-1.5 px-3 text-slate-500 dark:text-slate-400">
                                {it.variants.length > 0 && `${it.variants.length} size(s)`}
                                {it.variants.length > 0 && it.modifiers.length > 0 && ' · '}
                                {it.modifiers.length > 0 && `${it.modifiers.length} add-on(s)`}
                                {it.variants.length === 0 && it.modifiers.length === 0 && 'Standard'}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                    {importPreview.items.length > 20 && (
                      <div className="py-2 px-3 text-center text-[11px] text-slate-500 bg-slate-50 dark:bg-slate-900">
                        + {importPreview.items.length - 20} more items will also be imported
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>

            <div className="px-6 py-4 border-t border-slate-200/70 dark:border-slate-800 flex flex-wrap items-center justify-end gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setShowImportModal(false)}
                className="h-10 px-4 rounded-full btn-3d-surface text-xs font-bold"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={(!importPreview && !importRawText.trim()) || !onImportMenuBatch}
                onClick={handleCommitMenuImport}
                className="h-10 px-5 rounded-full btn-3d-emerald text-xs font-bold flex items-center gap-1.5 disabled:opacity-50"
              >
                <Check className="h-4 w-4" />
                <span>
                  {importPreview
                    ? `Import ${importPreview.items.length} Items to ${shop.name}`
                    : importRawText.trim()
                    ? `Parse & Import Menu to ${shop.name}`
                    : 'Upload or Paste JSON First'}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Stock Adjustment Modal (Purchase / Wastage / Damage / Audit) */}
      {adjustTarget && onAdjustStock && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const qtyVal = parseFloat(adjustQty);
              if (Number.isNaN(qtyVal) || qtyVal === 0) return;
              const isDeduction = adjustReason === 'wastage' || adjustReason === 'damage';
              const delta = isDeduction ? -Math.abs(qtyVal) : adjustReason === 'purchase' ? Math.abs(qtyVal) : qtyVal;
              const parsedCost = parseFloat(adjustCostPrice);
              onAdjustStock({
                itemId: adjustTarget.id,
                delta,
                reason: adjustReason,
                supplierName: adjustSupplier.trim() || undefined,
                costPrice: Number.isFinite(parsedCost) && parsedCost > 0 ? parsedCost : undefined,
                note: adjustNote.trim() || undefined,
              });
              playPosBeep('settle');
              setAdjustTarget(null);
            }}
            className="glass-bubble-panel rounded-[28px] w-full max-w-md p-6 shadow-2xl space-y-4"
          >
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-base font-extrabold text-slate-900 dark:text-white">
                  Adjust Stock · {adjustTarget.name}
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Current Stock: <span className="font-mono font-bold">{adjustTarget.stockQty} {adjustTarget.unit || 'units'}</span>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setAdjustTarget(null)}
                className="h-8 w-8 rounded-full btn-3d-surface flex items-center justify-center"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2">
              {(
                [
                  { id: 'purchase', label: 'Purchase (+)' },
                  { id: 'wastage', label: 'Wastage (-)' },
                  { id: 'damage', label: 'Damage / Expiry (-)' },
                  { id: 'audit', label: 'Count Audit (+/-)' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setAdjustReason(opt.id)}
                  className={`h-9 rounded-xl text-xs font-bold ${
                    adjustReason === opt.id ? 'btn-3d-primary' : 'btn-3d-surface'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-[11px] font-bold text-slate-600 dark:text-slate-300">
                  {adjustReason === 'audit'
                    ? 'Adjustment (+/- Qty)'
                    : adjustReason === 'purchase'
                    ? 'Qty Purchased (+)'
                    : 'Qty Deducted (-)'}
                </label>
                <input
                  type="number"
                  step="any"
                  required
                  value={adjustQty}
                  onChange={(e) => setAdjustQty(e.target.value)}
                  className="mt-1 w-full h-10 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 font-mono text-sm font-bold text-slate-900 dark:text-white"
                />
              </div>
              <div>
                <label className="text-[11px] font-bold text-slate-600 dark:text-slate-300">
                  Unit Cost ({currency})
                </label>
                <input
                  type="number"
                  step="any"
                  min={0}
                  placeholder="Optional"
                  value={adjustCostPrice}
                  onChange={(e) => setAdjustCostPrice(e.target.value)}
                  className="mt-1 w-full h-10 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 font-mono text-sm text-slate-900 dark:text-white"
                />
              </div>
            </div>

            {adjustReason === 'purchase' && (
              <div>
                <label className="text-[11px] font-bold text-slate-600 dark:text-slate-300">
                  Supplier / Vendor Name
                </label>
                <input
                  type="text"
                  placeholder="e.g. Metro Cash & Carry"
                  value={adjustSupplier}
                  onChange={(e) => setAdjustSupplier(e.target.value)}
                  className="mt-1 w-full h-10 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs text-slate-900 dark:text-white"
                />
              </div>
            )}

            <div>
              <label className="text-[11px] font-bold text-slate-600 dark:text-slate-300">
                Reason / Note
              </label>
              <input
                type="text"
                placeholder="Invoice #, reason, or shelf count note"
                value={adjustNote}
                onChange={(e) => setAdjustNote(e.target.value)}
                className="mt-1 w-full h-10 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs text-slate-900 dark:text-white"
              />
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setAdjustTarget(null)}
                className="h-10 px-4 rounded-full btn-3d-surface text-xs font-bold"
              >
                Cancel
              </button>
              <button type="submit" className="h-10 px-5 rounded-full btn-3d-emerald text-xs font-bold">
                Apply Stock Adjustment
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Stock Movement History Modal */}
      {showStockHistoryModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="glass-bubble-panel rounded-[28px] w-full max-w-2xl max-h-[82vh] flex flex-col shadow-2xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200/70 dark:border-slate-800 flex items-center justify-between">
              <div>
                <h3 className="text-base font-extrabold text-slate-900 dark:text-white">
                  Stock Movement &amp; Purchase Log
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {stockAdjustments.length} recorded inventory adjustments
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowStockHistoryModal(false)}
                className="h-8 w-8 rounded-full btn-3d-surface flex items-center justify-center"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-5 overflow-y-auto pos-scroll flex-1">
              {stockAdjustments.length === 0 ? (
                <div className="py-10 text-center text-xs text-slate-500 dark:text-slate-400">
                  No stock adjustments logged yet. Use <strong>Adjust</strong> on any SKU to record purchases, wastage, or stock counts.
                </div>
              ) : (
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="border-b border-slate-200 dark:border-slate-800 text-[11px] font-bold text-slate-500 dark:text-slate-400">
                    <tr>
                      <th className="py-2 px-3">Date / Staff</th>
                      <th className="py-2 px-3">Item</th>
                      <th className="py-2 px-3">Reason</th>
                      <th className="py-2 px-3 text-right">Change</th>
                      <th className="py-2 px-3 text-right">New Qty</th>
                      <th className="py-2 px-3">Supplier / Note</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {stockAdjustments.slice(0, 80).map((entry) => (
                      <tr key={entry.id}>
                        <td className="py-2 px-3 text-[11px] text-slate-500 dark:text-slate-400">
                          <div>{new Date(entry.createdAt).toLocaleString()}</div>
                          <div className="font-semibold text-slate-700 dark:text-slate-300">
                            {entry.recordedBy}
                          </div>
                        </td>
                        <td className="py-2 px-3 font-bold text-slate-900 dark:text-white">
                          {entry.itemName}
                        </td>
                        <td className="py-2 px-3 uppercase font-bold text-[10px] text-slate-600 dark:text-slate-300">
                          {entry.reason}
                        </td>
                        <td
                          className={`py-2 px-3 text-right font-mono font-extrabold ${
                            entry.delta >= 0
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-rose-600 dark:text-rose-400'
                          }`}
                        >
                          {entry.delta >= 0 ? `+${entry.delta}` : entry.delta}
                        </td>
                        <td className="py-2 px-3 text-right font-mono font-bold text-slate-800 dark:text-slate-200">
                          {entry.newQty}
                        </td>
                        <td className="py-2 px-3 text-[11px] text-slate-500 dark:text-slate-400">
                          {[entry.supplierName, entry.note].filter(Boolean).join(' · ') || '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
