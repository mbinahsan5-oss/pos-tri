import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Award,
  Banknote,
  Bike,
  ChefHat,
  ChevronDown,
  ChevronLeft,
  Clock,
  CreditCard,
  Edit3,
  KeyRound,
  Keyboard,
  LayoutGrid,
  List,
  Minus,
  Monitor,
  PauseCircle,
  Percent,
  Plus,
  Printer,
  QrCode,
  Radar,
  ReceiptText,
  RotateCcw,
  Scale,
  ScanBarcode,
  Search,
  ShoppingBag,
  Star,
  StickyNote,
  Tag,
  Trash2,
  UserPlus,
  Users,
  Utensils,
  X,
} from 'lucide-react';
import type {
  Category,
  CustomerProfile,
  DeliveryDispatchStatus,
  DeliveryInfo,
  DiscountRule,
  FloorTable,
  KdsTicket,
  MenuItem,
  Order,
  OrderItem,
  OrderType,
  PaymentSplit,
  PrintStationConfig,
  PrinterSettings,
  RemotePrintJobType,
  SavedPrinterProfile,
  ShiftOpeningPayments,
  ShiftSession,
  ShopConfig,
  StaffUser,
} from '../types/pos';
import {
  computeActiveShiftTodaySummary,
  computeCartTotals,
  computeItemLineTotals,
  findCatalogItemByScan,
  formatCustomerReceiptText,
  formatDeliveryDispatchSlipText,
  formatKitchenKotText,
  formatMoney,
  formatTodayBillsSummaryText,
  getBusinessDateKey,
  hasPermission,
  isItemExpiringSoon,
  roundMoney,
} from '../core/posEngine';
import { playPosBeep } from '../services/soundService';
import {
  applySavedPrinterToSettings,
  discoverHardwarePrinter,
  dispatchCashDrawerKick,
  dispatchThermalPrintJob,
  getSavedPrintersList,
  isLegacyEscPosPrinter,
  resolveEffectiveKotPrinter,
  scanAllAvailablePrinters,
  type DiscoveredPrinterCandidate,
} from '../services/printerService';
import { buildShopWebsiteUrl } from '../services/shopUrlService';
import { MenuItemArtwork, ProductBarcodeSvg, ReceiptQrSvg } from './MenuArtwork';
import { VariantModifierModal } from './VariantModifierModal';
import { SettleBillModal } from './SettleBillModal';
import { ReceiptPreviewModal } from './ReceiptPreviewModal';
import { BarcodeScannerModal } from './BarcodeScannerModal';
import { QuickAddPrinterModal } from './QuickAddPrinterModal';

interface PosTerminalViewProps {
  shop: ShopConfig;
  currentUser: StaffUser;
  categories: Category[];
  menuItems: MenuItem[];
  tables: FloorTable[];
  orders: Order[];
  shifts?: ShiftSession[];
  kdsTickets: KdsTicket[];
  customers: CustomerProfile[];
  printers: PrinterSettings;
  printStation?: PrintStationConfig;
  /** True only when this device is signed into a verified Google cloud account — relay prints require it. */
  canRelayPrints?: boolean;
  onEnqueueRemotePrint?: (params: {
    jobType: RemotePrintJobType;
    targetPrinter: 'customer' | 'kot';
    order?: Order;
    textPayload: string;
  }) => Promise<{ ok: boolean; message: string }>;
  onQuickOpenShift?: (
    openingFloat: number,
    openingPayments?: ShiftOpeningPayments,
    openingNote?: string,
    meta?: { shiftLabel?: string; registerName?: string }
  ) => void;
  nextTokenNumber: number;
  activeTableOrderId?: string;
  onClearActiveTableOrder: () => void;
  preselectedFloorTable?: { tableId: string; guests?: number };
  onClearPreselectedFloorTable?: () => void;
  onToggleFavoriteItem: (menuItemId: string) => void;
  onSendKot: (payload: {
    orderId?: string;
    orderType: OrderType;
    tableId?: string;
    guestCount?: number;
    orderNote?: string;
    items: OrderItem[];
    billDiscount?: DiscountRule;
    serviceChargePercent?: number;
    deliveryFeeAmount?: number;
    deliveryInfo?: DeliveryInfo;
  }) => { order: Order; createdTickets: KdsTicket[] };
  onHoldOrder: (payload: {
    orderId?: string;
    orderType: OrderType;
    tableId?: string;
    guestCount?: number;
    orderNote?: string;
    items: OrderItem[];
    billDiscount?: DiscountRule;
    deliveryFeeAmount?: number;
    deliveryInfo?: DeliveryInfo;
  }) => void;
  onSettleOrder: (payload: {
    existingOrderId?: string;
    orderType: OrderType;
    tableId?: string;
    guestCount?: number;
    orderNote?: string;
    items: OrderItem[];
    billDiscount?: DiscountRule;
    serviceChargePercent?: number;
    deliveryFeeAmount?: number;
    deliveryInfo?: DeliveryInfo;
    payments: PaymentSplit[];
    changeDue: number;
    customerName: string;
    customerPhone: string;
    redeemPoints: number;
    loyaltyDiscountAmount: number;
    tipAmount: number;
    finalGrandTotal: number;
    roundOffAmount?: number;
  }) => { order: Order; tickets: KdsTicket[] };
  onVoidOrder: (orderId: string, reason: string) => void;
  onReprintKot?: (orderId: string) => KdsTicket[];
  onSavePrinters?: (next: PrinterSettings) => void;
  onSaveDeliveryRiders?: (riders: string[]) => void;
  onQuickCreateBarcodeProduct?: (barcode: string) => void;
  pendingReorderItems?: OrderItem[] | null;
  onClearPendingReorder?: () => void;
}

const COOKING_CHIPS = [
  'No Onion',
  'Less Spicy',
  'Extra Spicy',
  'Extra Crispy',
  'Well Done',
  'No Garlic',
  'No Mayo',
  'Extra Cheese',
] as const;

export const PosTerminalView: React.FC<PosTerminalViewProps> = ({
  shop,
  currentUser,
  categories,
  menuItems,
  tables,
  orders,
  shifts = [],
  kdsTickets,
  customers,
  printers,
  printStation,
  canRelayPrints,
  onEnqueueRemotePrint,
  onQuickOpenShift,
  nextTokenNumber,
  activeTableOrderId,
  onClearActiveTableOrder,
  preselectedFloorTable,
  onClearPreselectedFloorTable,
  onToggleFavoriteItem,
  onSendKot,
  onHoldOrder,
  onSettleOrder,
  onVoidOrder,
  onReprintKot,
  onSavePrinters,
  onSaveDeliveryRiders,
  onQuickCreateBarcodeProduct,
  pendingReorderItems,
  onClearPendingReorder,
}) => {
  const isMartMode = shop.businessType === 'mart_grocery';
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [selectedCategoryId, setSelectedCategoryId] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [compactGrid, setCompactGrid] = useState(false);
  const [mobilePane, setMobilePane] = useState<'catalog' | 'ticket'>('catalog');
  const [showMobileDeliveryExtra, setShowMobileDeliveryExtra] = useState(false);

  const [orderType, setOrderType] = useState<OrderType>('takeaway');
  const [selectedTableId, setSelectedTableId] = useState<string>('');
  const [guestCount, setGuestCount] = useState<number>(2);
  const [orderNote, setOrderNote] = useState<string>('');
  const [showOrderNote, setShowOrderNote] = useState(false);

  const [applyServiceCharge, setApplyServiceCharge] = useState(true);
  const [applyDeliveryFee, setApplyDeliveryFee] = useState(true);
  const [customDeliveryFeeInput, setCustomDeliveryFeeInput] = useState<string>(() =>
    String(shop.deliveryFee ?? 0)
  );
  const [packagingFeeInput, setPackagingFeeInput] = useState<string>(() =>
    String(shop.defaultPackagingFee ?? 0)
  );

  const [loadedOrderId, setLoadedOrderId] = useState<string | undefined>(undefined);
  const [cartItems, setCartItems] = useState<OrderItem[]>([]);
  const [selectedLineId, setSelectedLineId] = useState<string | null>(null);
  const [billDiscount, setBillDiscount] = useState<DiscountRule | undefined>(undefined);
  const [showDiscountDrawer, setShowDiscountDrawer] = useState(false);
  const [discountInputType, setDiscountInputType] = useState<'percent' | 'fixed'>('percent');
  const [discountInputVal, setDiscountInputVal] = useState('');
  const [discountError, setDiscountError] = useState('');

  // Item-level edit / discount modal
  const [editingLine, setEditingLine] = useState<OrderItem | null>(null);
  const [lineNoteInput, setLineNoteInput] = useState('');
  const [lineDiscType, setLineDiscType] = useState<'percent' | 'fixed'>('percent');
  const [lineDiscVal, setLineDiscVal] = useState('');
  const [lineDiscError, setLineDiscError] = useState('');

  const [deliveryInfo, setDeliveryInfo] = useState<DeliveryInfo>(() => {
    const firstName = shop.deliveryRiders?.[0] || shop.deliveryRiderDirectory?.[0]?.name || 'Kamran Rider';
    const firstPhone = (shop.deliveryRiderDirectory || []).find(
      (r) => r.name.toLowerCase() === firstName.toLowerCase()
    )?.phone;
    return {
      customerName: '',
      phone: '',
      address: '',
      riderName: firstName,
      riderPhone: firstPhone || '',
      zone: '',
      dispatchStatus: 'pending',
      deliveryPriority: 'asap',
      estimatedMinutes: 35,
      packagingFee: shop.defaultPackagingFee ?? 0,
    };
  });
  const [customRiderMode, setCustomRiderMode] = useState(false);

  const [customizingItem, setCustomizingItem] = useState<MenuItem | null>(null);
  const [showScannerModal, setShowScannerModal] = useState(false);
  const [priceCheckMode, setPriceCheckMode] = useState(false);
  const [priceCheckItem, setPriceCheckItem] = useState<MenuItem | null>(null);
  const [unknownScanCode, setUnknownScanCode] = useState<string | null>(null);
  const [weightPrompt, setWeightPrompt] = useState<{
    mode: 'add' | 'edit_line';
    item?: MenuItem;
    lineId?: string;
    label: string;
    unit: string;
    unitPrice: number;
  } | null>(null);
  const [weightInput, setWeightInput] = useState('1');

  const [attachedCustomer, setAttachedCustomer] = useState<CustomerProfile | null>(null);
  const [showCustomerPicker, setShowCustomerPicker] = useState(false);
  const [customerSearch, setCustomerSearch] = useState('');
  const [showCustomerDisplay, setShowCustomerDisplay] = useState(false);
  const [showShortcutsModal, setShowShortcutsModal] = useState(false);

  const [showHeldDrawer, setShowHeldDrawer] = useState(false);
  const [showPrinterDrawer, setShowPrinterDrawer] = useState(false);
  const [showAddPrinterModal, setShowAddPrinterModal] = useState(false);
  const [discoveredPrinters, setDiscoveredPrinters] = useState<DiscoveredPrinterCandidate[]>([]);
  const [scanningPrinters, setScanningPrinters] = useState(false);
  const [showSettleModal, setShowSettleModal] = useState(false);
  const [receiptModalData, setReceiptModalData] = useState<{
    order: Order;
    tickets: KdsTicket[];
  } | null>(null);
  const [toastMsg, setToastMsg] = useState('');

  const savedPrinters = useMemo(() => getSavedPrintersList(printers), [printers]);

  const canSettle = hasPermission(currentUser.role, 'pos_settle_bill');
  const canVoid = hasPermission(currentUser.role, 'pos_void_order');
  const canHighDiscount = hasPermission(currentUser.role, 'pos_discount_high');
  const canCreateProduct = hasPermission(currentUser.role, 'inventory_edit');

  const heldOrders = useMemo(() => orders.filter((o) => o.status === 'held'), [orders]);
  const openOnlineOrders = useMemo(
    () =>
      orders.filter(
        (o) =>
          o.status === 'open' &&
          (o.sourceChannel === 'website' || o.sourceChannel === 'whatsapp' || !o.tableId)
      ),
    [orders]
  );
  const [showTodayBillsModal, setShowTodayBillsModal] = useState(false);
  const [todayBillsChannelFilter, setTodayBillsChannelFilter] = useState<'all' | OrderType>('all');
  const [showQuickOpenShiftModal, setShowQuickOpenShiftModal] = useState(false);
  const [quickShiftFloat, setQuickShiftFloat] = useState('15000');
  const [quickShiftLabel, setQuickShiftLabel] = useState('Full Day');
  const [quickShiftNote, setQuickShiftNote] = useState('');
  const [showMiscItemModal, setShowMiscItemModal] = useState(false);
  const [miscItemName, setMiscItemName] = useState('');
  const [miscItemPrice, setMiscItemPrice] = useState('');
  const [miscItemQty, setMiscItemQty] = useState('1');

  const favoritesCount = useMemo(() => menuItems.filter((m) => m.isFavorite).length, [menuItems]);
  const todaySummary = useMemo(
    () => computeActiveShiftTodaySummary(orders, shifts, shop),
    [orders, shifts, shop]
  );
  const latestSettledOrder = useMemo(
    () => todaySummary.todayOrders[0],
    [todaySummary.todayOrders]
  );
  const todayStats = useMemo(
    () => ({
      count: todaySummary.billCount,
      revenue: todaySummary.totalRevenue,
      isShiftOpen: todaySummary.isShiftOpen,
    }),
    [todaySummary]
  );

  const cartQtyByItemId = useMemo(() => {
    const map = new Map<string, number>();
    for (const line of cartItems) {
      map.set(line.menuItemId, (map.get(line.menuItemId) || 0) + line.quantity);
    }
    return map;
  }, [cartItems]);

  const cartLineCount = cartItems.length;

  // Load table order if jumped from Tables view
  useEffect(() => {
    if (!activeTableOrderId) return;
    const found = orders.find((o) => o.id === activeTableOrderId);
    if (found) {
      setLoadedOrderId(found.id);
      setOrderType(found.orderType);
      setSelectedTableId(found.tableId || '');
      setGuestCount(found.guestCount || 2);
      setOrderNote(found.orderNote || '');
      setCartItems(found.items);
      setBillDiscount(found.billDiscount);
      if (found.deliveryInfo) {
        setDeliveryInfo({
          ...found.deliveryInfo,
          dispatchStatus: found.deliveryInfo.dispatchStatus || 'pending',
        });
        setPackagingFeeInput(String(found.deliveryInfo.packagingFee ?? shop.defaultPackagingFee ?? 0));
      }
      if (found.deliveryFeeAmount !== undefined) {
        const pkg = found.deliveryInfo?.packagingFee ?? 0;
        const baseFee = Math.max(0, roundMoney(found.deliveryFeeAmount - pkg));
        setCustomDeliveryFeeInput(String(baseFee));
        setApplyDeliveryFee(baseFee > 0);
      }
    }
    onClearActiveTableOrder();
  }, [activeTableOrderId, orders, onClearActiveTableOrder, shop.defaultPackagingFee]);

  useEffect(() => {
    if (!loadedOrderId && cartItems.length === 0) {
      setCustomDeliveryFeeInput(String(shop.deliveryFee ?? 0));
      setPackagingFeeInput(String(shop.defaultPackagingFee ?? 0));
    }
  }, [shop.shop_id, shop.deliveryFee, shop.defaultPackagingFee, loadedOrderId, cartItems.length]);

  useEffect(() => {
    if (!preselectedFloorTable) return;
    const tableObj = tables.find((t) => t.id === preselectedFloorTable.tableId);
    if (loadedOrderId) {
      setLoadedOrderId(undefined);
      setCartItems([]);
      setBillDiscount(undefined);
      setOrderNote('');
      setAttachedCustomer(null);
    }
    setOrderType('dine_in');
    setSelectedTableId(preselectedFloorTable.tableId);
    setGuestCount(preselectedFloorTable.guests || tableObj?.seats || 2);
    onClearPreselectedFloorTable?.();
  }, [preselectedFloorTable, tables, loadedOrderId, onClearPreselectedFloorTable]);

  useEffect(() => {
    if (isMartMode && orderType === 'dine_in') {
      setOrderType('takeaway');
    }
  }, [isMartMode, shop.shop_id]);

  // Intake cloned items from "Reorder to POS" in Orders & Reports
  useEffect(() => {
    if (!pendingReorderItems || pendingReorderItems.length === 0) return;
    setLoadedOrderId(undefined);
    setCartItems(
      pendingReorderItems.map((line, idx) => ({
        ...line,
        lineId: `reorder-${Date.now()}-${idx}`,
      }))
    );
    showToast(`Loaded ${pendingReorderItems.length} item(s) into active ticket.`);
    onClearPendingReorder?.();
  }, [pendingReorderItems]);

  // Keep selected cart line synced to newest line added or remaining lines
  const prevCartLengthRef = useRef(0);
  useEffect(() => {
    if (cartItems.length > prevCartLengthRef.current && cartItems.length > 0) {
      setSelectedLineId(cartItems[cartItems.length - 1].lineId);
    } else if (cartItems.length === 0) {
      setSelectedLineId(null);
    } else if (selectedLineId && !cartItems.some((l) => l.lineId === selectedLineId)) {
      setSelectedLineId(cartItems[cartItems.length - 1].lineId);
    }
    prevCartLengthRef.current = cartItems.length;
  }, [cartItems, selectedLineId]);

  // Keyboard shortcut: `/` focuses search + USB/Bluetooth rapid barcode wedge listener
  const wedgeBufferRef = useRef<{ value: string; lastTime: number }>({ value: '', lastTime: 0 });
  const scanHandlerRef = useRef<(raw: string) => boolean>(() => false);

  const shortcutActionsRef = useRef<{
    hold: () => void;
    fastCash: () => void;
    openSettle: () => void;
    reprintLast: () => void;
  }>({ hold: () => {}, fastCash: () => {}, openSettle: () => {}, reprintLast: () => {} });

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const tag = document.activeElement?.tagName;
      const inInput = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';

      if (e.key === 'Escape') {
        setShowShortcutsModal(false);
        setShowCustomerDisplay(false);
        setShowCustomerPicker(false);
        setWeightPrompt(null);
        setEditingLine(null);
        setCustomizingItem(null);
        return;
      }

      if (e.key === 'F2') {
        e.preventDefault();
        playPosBeep('tap');
        setShowScannerModal(true);
        return;
      }
      if (e.key === 'F4') {
        e.preventDefault();
        playPosBeep('tap');
        setPriceCheckMode((v) => {
          if (v) setPriceCheckItem(null);
          return !v;
        });
        return;
      }
      if (e.key === 'F8') {
        e.preventDefault();
        shortcutActionsRef.current.hold();
        return;
      }
      if (e.key === 'F9') {
        e.preventDefault();
        shortcutActionsRef.current.fastCash();
        return;
      }
      if (e.key === 'F10') {
        e.preventDefault();
        shortcutActionsRef.current.openSettle();
        return;
      }
      if (e.key === 'F12') {
        e.preventDefault();
        shortcutActionsRef.current.reprintLast();
        return;
      }

      if (e.key === '/' && !inInput) {
        e.preventDefault();
        searchInputRef.current?.focus();
        return;
      }

      if (inInput || showScannerModal || showSettleModal || customizingItem) return;

      const now = Date.now();
      if (e.key === 'Enter') {
        if (wedgeBufferRef.current.value.length >= 4) {
          const code = wedgeBufferRef.current.value;
          wedgeBufferRef.current = { value: '', lastTime: 0 };
          e.preventDefault();
          scanHandlerRef.current(code);
        } else {
          wedgeBufferRef.current = { value: '', lastTime: 0 };
        }
        return;
      }

      if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (now - wedgeBufferRef.current.lastTime > 90) {
          wedgeBufferRef.current.value = e.key;
        } else {
          wedgeBufferRef.current.value += e.key;
        }
        wedgeBufferRef.current.lastTime = now;
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [showScannerModal, showSettleModal, customizingItem]);

  const showToast = (msg: string) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg(''), 3000);
  };

  const filteredMenu = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return menuItems.filter((item) => {
      if (selectedCategoryId === 'favorites' && !item.isFavorite) return false;
      if (
        selectedCategoryId !== 'all' &&
        selectedCategoryId !== 'favorites' &&
        item.categoryId !== selectedCategoryId
      ) {
        return false;
      }
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.sku.toLowerCase().includes(q) ||
        (item.barcode ? item.barcode.toLowerCase().includes(q) : false)
      );
    });
  }, [menuItems, selectedCategoryId, searchQuery]);

  const availableRiders = useMemo(() => {
    const set = new Set<string>();
    for (const r of shop.deliveryRiders || []) {
      const clean = r.trim();
      if (clean) set.add(clean);
    }
    for (const prof of shop.deliveryRiderDirectory || []) {
      const clean = prof.name.trim();
      if (clean) set.add(clean);
    }
    for (const o of orders) {
      const clean = o.deliveryInfo?.riderName?.trim();
      if (clean) set.add(clean);
    }
    if (set.size === 0) set.add('Kamran Rider');
    return Array.from(set);
  }, [shop.deliveryRiders, shop.deliveryRiderDirectory, orders]);

  const parsedCustomDeliveryFee = useMemo(() => {
    const n = Number(customDeliveryFeeInput);
    if (!Number.isFinite(n) || n < 0) return 0;
    return Math.round(n * 100) / 100;
  }, [customDeliveryFeeInput]);

  const parsedPackagingFee = useMemo(() => {
    const n = Number(packagingFeeInput);
    if (!Number.isFinite(n) || n < 0) return 0;
    return Math.round(n * 100) / 100;
  }, [packagingFeeInput]);

  const shouldRelayToCounter = Boolean(
    printStation?.role === 'mobile_client' &&
      printStation.autoRoutePrintsToCounter !== false &&
      onEnqueueRemotePrint &&
      canRelayPrints
  );

  const effectiveServicePct =
    orderType === 'dine_in' && applyServiceCharge ? shop.serviceChargePercent || 0 : 0;
  const effectiveDeliveryFee =
    orderType === 'delivery'
      ? roundMoney((applyDeliveryFee ? parsedCustomDeliveryFee : 0) + parsedPackagingFee)
      : 0;

  const buildOrderDeliveryInfo = (): DeliveryInfo | undefined => {
    if (orderType !== 'delivery') return undefined;
    return {
      ...deliveryInfo,
      packagingFee: parsedPackagingFee > 0 ? parsedPackagingFee : undefined,
    };
  };

  const totals = useMemo(
    () =>
      computeCartTotals(
        cartItems,
        billDiscount,
        shop.taxRate,
        shop.taxMode,
        0,
        effectiveServicePct,
        effectiveDeliveryFee,
        0
      ),
    [cartItems, billDiscount, shop.taxRate, shop.taxMode, effectiveServicePct, effectiveDeliveryFee]
  );

  const getCategoryStation = (categoryId: string) =>
    categories.find((c) => c.id === categoryId)?.kotStation || 'hot_kitchen';

  const openWeightPromptForAdd = (item: MenuItem) => {
    playPosBeep('tap');
    setWeightInput('1');
    setWeightPrompt({
      mode: 'add',
      item,
      label: item.name,
      unit: item.unit || 'kg',
      unitPrice: item.price,
    });
  };

  const handleProductCardClick = (item: MenuItem) => {
    if (priceCheckMode) {
      playPosBeep('tap');
      setPriceCheckItem(item);
      setUnknownScanCode(null);
      return;
    }
    if (!item.available || (item.trackStock && item.stockQty <= 0)) {
      playPosBeep('error');
      showToast(`${item.name} is currently out of stock.`);
      return;
    }
    if (item.variants.length > 0 || item.modifiers.length > 0) {
      playPosBeep('tap');
      setCustomizingItem(item);
      return;
    }
    if (item.allowDecimalQty) {
      openWeightPromptForAdd(item);
      return;
    }
    playPosBeep('add');
    addLineToCart(item, undefined, [], '', 1);
  };

  const handleBarcodeMatch = (item: MenuItem, quantity: number, matchedByScale = false) => {
    setUnknownScanCode(null);
    if (priceCheckMode) {
      setPriceCheckItem(item);
      return;
    }
    if (!item.available || (item.trackStock && item.stockQty <= 0)) {
      playPosBeep('error');
      showToast(`${item.name} is currently out of stock.`);
      return;
    }
    if (item.variants.length > 0 || item.modifiers.length > 0) {
      setCustomizingItem(item);
      return;
    }
    if (item.allowDecimalQty && !matchedByScale && quantity === 1) {
      openWeightPromptForAdd(item);
      return;
    }
    addLineToCart(item, undefined, [], '', quantity);
    showToast(`Scanned ${quantity}${item.unit ? ` ${item.unit}` : '×'} ${item.name}`);
  };

  const handleRawScanInput = (raw: string): boolean => {
    const match = findCatalogItemByScan(menuItems, raw);
    if (match) {
      playPosBeep('scan');
      handleBarcodeMatch(match.item, match.quantity, match.matchedBy === 'scale_plu');
      return true;
    }
    playPosBeep('error');
    setUnknownScanCode(raw.trim());
    showToast(`Unregistered barcode: ${raw.trim()}`);
    return false;
  };

  scanHandlerRef.current = handleRawScanInput;

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter' || !searchQuery.trim()) return;
    e.preventDefault();
    const match = findCatalogItemByScan(menuItems, searchQuery);
    if (match) {
      playPosBeep('scan');
      handleBarcodeMatch(match.item, match.quantity, match.matchedBy === 'scale_plu');
      setSearchQuery('');
      return;
    }
    if (filteredMenu.length === 1) {
      handleProductCardClick(filteredMenu[0]);
      setSearchQuery('');
      return;
    }
    if (/^\d{6,14}$/.test(searchQuery.trim())) {
      playPosBeep('error');
      setUnknownScanCode(searchQuery.trim());
    }
  };

  const addLineToCart = (
    item: MenuItem,
    variantName: string | undefined,
    modifiers: MenuItem['modifiers'],
    kitchenNote: string,
    quantity: number,
    unitPriceOverride?: number
  ) => {
    const unitPrice = unitPriceOverride ?? item.price;
    const modKey = modifiers.map((m) => m.id).sort().join(',');

    setCartItems((prev) => {
      const existingIdx = prev.findIndex(
        (line) =>
          line.menuItemId === item.id &&
          (line.variantName || '') === (variantName || '') &&
          line.modifiers.map((m) => m.id).sort().join(',') === modKey &&
          (line.kitchenNote || '') === kitchenNote &&
          !line.itemDiscount
      );

      if (existingIdx >= 0) {
        return prev.map((line, i) =>
          i === existingIdx ? { ...line, quantity: line.quantity + quantity } : line
        );
      }

      const newLine: OrderItem = {
        lineId: `line-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        menuItemId: item.id,
        name: item.name,
        categoryId: item.categoryId,
        kotStation: getCategoryStation(item.categoryId),
        quantity,
        unitPrice,
        variantName,
        modifiers,
        kitchenNote: kitchenNote || undefined,
      };
      return [...prev, newLine];
    });
  };

  const updateLineQty = (lineId: string, delta: number) => {
    playPosBeep(delta < 0 ? 'remove' : 'add');
    setCartItems((prev) =>
      prev
        .map((line) => (line.lineId === lineId ? { ...line, quantity: line.quantity + delta } : line))
        .filter((line) => line.quantity > 0)
    );
  };

  const openLineEditor = (line: OrderItem) => {
    playPosBeep('tap');
    setEditingLine(line);
    setLineNoteInput(line.kitchenNote || '');
    setLineDiscType(line.itemDiscount?.type || 'percent');
    setLineDiscVal(line.itemDiscount?.value ? String(line.itemDiscount.value) : '');
    setLineDiscError('');
  };

  const saveLineEdits = (compFree = false) => {
    if (!editingLine) return;
    setLineDiscError('');
    const num = compFree ? 100 : Number(lineDiscVal) || 0;
    const type: 'percent' | 'fixed' = compFree ? 'percent' : lineDiscType;

    if (!canHighDiscount && type === 'percent' && num > 10) {
      setLineDiscError('Waiter role is limited to 10% maximum item discount.');
      return;
    }

    const lineTotalsBefore = computeItemLineTotals({ ...editingLine, itemDiscount: undefined });
    if (
      !canHighDiscount &&
      type === 'fixed' &&
      lineTotalsBefore.grossLine > 0 &&
      num > lineTotalsBefore.grossLine * 0.1
    ) {
      setLineDiscError('Waiter role cannot discount more than 10% of item price.');
      return;
    }

    setCartItems((prev) =>
      prev.map((l) =>
        l.lineId === editingLine.lineId
          ? {
              ...l,
              kitchenNote: lineNoteInput.trim() || undefined,
              itemDiscount:
                num > 0
                  ? { type, value: num, reason: compFree ? 'Complimentary' : undefined }
                  : undefined,
            }
          : l
      )
    );
    playPosBeep('add');
    setEditingLine(null);
  };

  const toggleCookingChip = (chip: string) => {
    const targetLine = selectedLineId ? cartItems.find((l) => l.lineId === selectedLineId) : undefined;
    if (!targetLine) {
      playPosBeep('error');
      showToast('Tap a cart line to apply cooking instructions.');
      return;
    }
    playPosBeep('tap');
    setCartItems((prev) =>
      prev.map((line) => {
        if (line.lineId !== targetLine.lineId) return line;
        const parts = (line.kitchenNote || '')
          .split(',')
          .map((p) => p.trim())
          .filter(Boolean);
        const existsIdx = parts.findIndex((p) => p.toLowerCase() === chip.toLowerCase());
        if (existsIdx >= 0) {
          parts.splice(existsIdx, 1);
        } else {
          parts.push(chip);
        }
        return {
          ...line,
          kitchenNote: parts.length > 0 ? parts.join(', ') : undefined,
        };
      })
    );
  };

  const resetCart = () => {
    setLoadedOrderId(undefined);
    setCartItems([]);
    setMobilePane('catalog');
    setBillDiscount(undefined);
    setSelectedTableId('');
    setOrderNote('');
    setShowOrderNote(false);
    setAttachedCustomer(null);
    setShowCustomerPicker(false);
    setApplyDeliveryFee(true);
    setCustomDeliveryFeeInput(String(shop.deliveryFee ?? 0));
    setPackagingFeeInput(String(shop.defaultPackagingFee ?? 0));
    setCustomRiderMode(false);
    const firstRider = availableRiders[0] || 'Kamran Rider';
    const firstPhone = (shop.deliveryRiderDirectory || []).find(
      (r) => r.name.toLowerCase() === firstRider.toLowerCase()
    )?.phone;
    setDeliveryInfo({
      customerName: '',
      phone: '',
      address: '',
      riderName: firstRider,
      riderPhone: firstPhone || '',
      zone: '',
      dispatchStatus: 'pending',
      deliveryPriority: 'asap',
      estimatedMinutes: 35,
      packagingFee: shop.defaultPackagingFee ?? 0,
    });
  };

  const handleApplyBillDiscount = () => {
    setDiscountError('');
    const num = Number(discountInputVal) || 0;
    if (num <= 0) {
      setBillDiscount(undefined);
      setShowDiscountDrawer(false);
      return;
    }
    if (!canHighDiscount && discountInputType === 'percent' && num > 10) {
      playPosBeep('error');
      setDiscountError('Waiter role is limited to maximum 10% discount.');
      return;
    }
    if (!canHighDiscount && discountInputType === 'fixed' && totals.subtotal > 0 && num > totals.subtotal * 0.1) {
      playPosBeep('error');
      setDiscountError('Waiter role discount cannot exceed 10% of order subtotal.');
      return;
    }
    playPosBeep('add');
    setBillDiscount({ type: discountInputType, value: num });
    setShowDiscountDrawer(false);
  };

  const handleSendKotClick = () => {
    if (cartItems.length === 0) return;
    if (orderType === 'dine_in' && !selectedTableId) {
      playPosBeep('error');
      showToast('Select a Dine-In table before sending KOT.');
      return;
    }
    const { order, createdTickets } = onSendKot({
      orderId: loadedOrderId,
      orderType,
      tableId: orderType === 'dine_in' ? selectedTableId : undefined,
      guestCount: orderType === 'dine_in' ? guestCount : undefined,
      orderNote: orderNote.trim() || undefined,
      items: cartItems,
      billDiscount,
      serviceChargePercent: effectiveServicePct,
      deliveryFeeAmount: effectiveDeliveryFee,
      deliveryInfo: buildOrderDeliveryInfo(),
    });
    playPosBeep('kot');
    setLoadedOrderId(order.id);
    showToast(`KOT sent to Kitchen (${createdTickets.length} station ticket(s)) · ${order.orderNumber}`);

    if (createdTickets.length > 0) {
      const combinedKot = createdTickets.map((t) => formatKitchenKotText(t, shop)).join('\n\n');
      if (shouldRelayToCounter && onEnqueueRemotePrint) {
        void onEnqueueRemotePrint({
          jobType: 'kitchen_kot',
          targetPrinter: 'kot',
          order,
          textPayload: combinedKot,
        }).then((res) => {
          showToast(res.message);
        });
      } else if (printers.kotPrinter.autoPrintOnAction) {
        const kotDevice = resolveEffectiveKotPrinter(printers);
        void dispatchThermalPrintJob(kotDevice, 'kitchen_kot', combinedKot).then((res) => {
          if (!res.ok) {
            playPosBeep('error');
            showToast(`KOT print error: ${res.message}`);
          } else {
            showToast(`KOT printed to ${kotDevice.label}: ${res.message}`);
          }
        });
      }
    }
  };

  const handleReprintKotClick = () => {
    if (!loadedOrderId) {
      playPosBeep('error');
      showToast('Send KOT to kitchen first before reprinting.');
      return;
    }
    const orderTickets = onReprintKot
      ? onReprintKot(loadedOrderId)
      : kdsTickets.filter((t) => t.orderId === loadedOrderId);
    if (orderTickets.length === 0) {
      playPosBeep('error');
      showToast('No kitchen KOT slips found for this order yet. Click Send KOT first.');
      return;
    }
    playPosBeep('kot');
    const combinedKot = orderTickets.map((t) => formatKitchenKotText(t, shop)).join('\n\n');
    if (shouldRelayToCounter && onEnqueueRemotePrint) {
      const ordObj = orders.find((o) => o.id === loadedOrderId);
      void onEnqueueRemotePrint({
        jobType: 'kitchen_kot',
        targetPrinter: 'kot',
        order: ordObj,
        textPayload: combinedKot,
      }).then((res) => {
        if (!res.ok) playPosBeep('error');
        showToast(res.message);
      });
      return;
    }
    const kotDevice = resolveEffectiveKotPrinter(printers);
    void dispatchThermalPrintJob(kotDevice, 'kitchen_kot', combinedKot).then((res) => {
      if (!res.ok) {
        playPosBeep('error');
        showToast(`KOT reprint failed: ${res.message}`);
      } else {
        showToast(`KOT reprinted (${orderTickets.length} slip(s)) to ${kotDevice.label}: ${res.message}`);
      }
    });
  };

  const handleHoldClick = () => {
    if (cartItems.length === 0) return;
    playPosBeep('tap');
    onHoldOrder({
      orderId: loadedOrderId,
      orderType,
      tableId: orderType === 'dine_in' ? selectedTableId : undefined,
      guestCount: orderType === 'dine_in' ? guestCount : undefined,
      orderNote: orderNote.trim() || undefined,
      items: cartItems,
      billDiscount,
      deliveryFeeAmount: effectiveDeliveryFee,
      deliveryInfo: buildOrderDeliveryInfo(),
    });
    resetCart();
    showToast('Order placed on Hold.');
  };

  const handleFastCashSettle = () => {
    if (!canSettle || cartItems.length === 0) return;
    if (orderType === 'dine_in' && !selectedTableId) {
      playPosBeep('error');
      showToast('Please select a Dine-In table before settling.');
      return;
    }
    if (orderType === 'delivery' && (!deliveryInfo.customerName.trim() || !deliveryInfo.phone.trim())) {
      playPosBeep('error');
      showToast('Please enter Delivery customer name and phone.');
      return;
    }
    playPosBeep('settle');
    const settled = onSettleOrder({
      existingOrderId: loadedOrderId,
      orderType,
      tableId: orderType === 'dine_in' ? selectedTableId : undefined,
      guestCount: orderType === 'dine_in' ? guestCount : undefined,
      orderNote: orderNote.trim() || undefined,
      items: cartItems,
      billDiscount,
      serviceChargePercent: effectiveServicePct,
      deliveryFeeAmount: effectiveDeliveryFee,
      deliveryInfo: buildOrderDeliveryInfo(),
      payments: [{ id: `pay-${Date.now()}`, method: 'cash', amount: totals.grandTotal }],
      changeDue: 0,
      customerName:
        attachedCustomer?.name || (orderType === 'delivery' ? deliveryInfo.customerName : ''),
      customerPhone:
        attachedCustomer?.phone || (orderType === 'delivery' ? deliveryInfo.phone : ''),
      redeemPoints: 0,
      loyaltyDiscountAmount: 0,
      tipAmount: 0,
      finalGrandTotal: totals.grandTotal,
    });
    resetCart();
    const drawerCfg = printers.cashDrawer;
    const shouldKickDrawer = Boolean(
      drawerCfg?.enabled &&
        (drawerCfg.openOnAllSettlements || drawerCfg.openOnCashSettlement !== false)
    );
    const resolvedTextSize =
      printers.customerPrinter.receiptTextSize ?? printers.receiptTextSize ?? 'standard';
    const resolvedCols =
      printers.customerPrinter.paperWidth === '58mm'
        ? 32
        : resolvedTextSize === 'compact' || printers.customerPrinter.useFontB
        ? 48
        : 42;
    const receiptTxt = formatCustomerReceiptText(settled.order, shop, currentUser.name, resolvedCols);
    if (shouldRelayToCounter && onEnqueueRemotePrint) {
      void onEnqueueRemotePrint({
        jobType: 'customer_receipt',
        targetPrinter: 'customer',
        order: settled.order,
        textPayload: receiptTxt,
      }).then((res) => {
        if (!res.ok) playPosBeep('error');
        showToast(res.message);
      });
    } else if (printers.customerPrinter.autoPrintOnAction) {
      void dispatchThermalPrintJob(
        printers.customerPrinter,
        'customer_receipt',
        receiptTxt,
        {
          order: settled.order,
          shop,
          cashierName: currentUser.name,
          showQr: printers.showQrOnReceipt !== false,
          showBarcode: printers.showBarcodeOnReceipt !== false,
          textSize: resolvedTextSize,
          useFontB: resolvedTextSize === 'compact' || printers.customerPrinter.useFontB,
        },
        { openCashDrawer: shouldKickDrawer, drawerPin: drawerCfg?.pin ?? 2 }
      ).then((res) => {
        if (!res.ok) playPosBeep('error');
        showToast(
          res.ok
            ? `Auto-printed to ${printers.customerPrinter.label}: ${res.message}`
            : `Print failed: ${res.message}`
        );
      });
    } else if (shouldKickDrawer) {
      void dispatchCashDrawerKick(printers.customerPrinter, drawerCfg?.pin ?? 2);
    }
    setReceiptModalData({
      order: settled.order,
      tickets:
        settled.tickets.length > 0
          ? settled.tickets
          : kdsTickets.filter((t) => t.orderId === settled.order.id),
    });
  };

  const handleOpenPreBill = () => {
    if (cartItems.length === 0) return;
    playPosBeep('tap');
    const existing = loadedOrderId ? orders.find((o) => o.id === loadedOrderId) : undefined;
    const selectedTable = tables.find((t) => t.id === selectedTableId);
    const proformaOrder: Order = {
      id: existing?.id || `prebill-${Date.now()}`,
      shop_id: shop.shop_id,
      orderNumber: existing?.orderNumber || `PRE-${String(nextTokenNumber).padStart(3, '0')}`,
      tokenNumber: existing?.tokenNumber || nextTokenNumber,
      orderType,
      tableId: orderType === 'dine_in' ? selectedTableId || undefined : undefined,
      tableName: orderType === 'dine_in' ? selectedTable?.name : undefined,
      guestCount: orderType === 'dine_in' ? guestCount : undefined,
      status: 'open',
      items: cartItems,
      billDiscount,
      subtotal: totals.subtotal,
      discountTotal: totals.discountTotal,
      serviceChargeAmount: totals.serviceChargeAmount,
      deliveryFeeAmount: totals.deliveryFeeAmount,
      taxTotal: totals.taxTotal,
      grandTotal: totals.grandTotal,
      payments: [],
      paidTotal: 0,
      changeDue: 0,
      loyaltyPointsEarned: 0,
      loyaltyPointsRedeemed: 0,
      loyaltyDiscountAmount: 0,
      orderNote: orderNote.trim() || undefined,
      deliveryInfo: orderType === 'delivery' ? deliveryInfo : undefined,
      customerName:
        attachedCustomer?.name || (orderType === 'delivery' ? deliveryInfo.customerName : undefined),
      customerPhone:
        attachedCustomer?.phone || (orderType === 'delivery' ? deliveryInfo.phone : undefined),
      createdByUserId: currentUser.id,
      createdByName: currentUser.name,
      createdAt: existing?.createdAt || new Date().toISOString(),
    };
    setReceiptModalData({
      order: proformaOrder,
      tickets: existing ? kdsTickets.filter((t) => t.orderId === existing.id) : [],
    });
  };

  const handleRepeatLastOrder = () => {
    if (!latestSettledOrder || latestSettledOrder.items.length === 0) return;
    playPosBeep('add');
    setLoadedOrderId(undefined);
    setCartItems(
      latestSettledOrder.items.map((line, idx) => ({
        ...line,
        lineId: `repeat-${Date.now()}-${idx}`,
      }))
    );
    showToast(`Repeated ${latestSettledOrder.orderNumber} (${latestSettledOrder.items.length} item(s))`);
  };

  shortcutActionsRef.current = {
    hold: handleHoldClick,
    fastCash: handleFastCashSettle,
    openSettle: () => {
      if (canSettle && cartItems.length > 0) {
        playPosBeep('tap');
        setShowSettleModal(true);
      }
    },
    reprintLast: () => {
      if (!latestSettledOrder) return;
      playPosBeep('tap');
      setReceiptModalData({
        order: latestSettledOrder,
        tickets: kdsTickets.filter((t) => t.orderId === latestSettledOrder.id),
      });
    },
  };

  const handleRecallHeld = (held: Order) => {
    playPosBeep('tap');
    setLoadedOrderId(held.id);
    setOrderType(held.orderType);
    setSelectedTableId(held.tableId || '');
    setGuestCount(held.guestCount || 2);
    setOrderNote(held.orderNote || '');
    setCartItems(held.items);
    setBillDiscount(held.billDiscount);
    if (held.deliveryInfo) {
      setDeliveryInfo({
        ...held.deliveryInfo,
        dispatchStatus: held.deliveryInfo.dispatchStatus || 'pending',
      });
    }
    if (held.deliveryFeeAmount !== undefined) {
      setCustomDeliveryFeeInput(String(held.deliveryFeeAmount));
      setApplyDeliveryFee(held.deliveryFeeAmount > 0);
    }
    setShowHeldDrawer(false);
    setMobilePane('ticket');
  };

  const handlePrintDeliveryDispatchSlip = () => {
    if (cartItems.length === 0) {
      playPosBeep('error');
      showToast('Add items to cart before printing Rider Dispatch Slip.');
      return;
    }
    const existing = loadedOrderId ? orders.find((o) => o.id === loadedOrderId) : undefined;
    const slipOrder: Order = {
      id: existing?.id || `dispatch-${Date.now()}`,
      shop_id: shop.shop_id,
      orderNumber: existing?.orderNumber || `ORD-${nextTokenNumber}`,
      tokenNumber: existing?.tokenNumber || nextTokenNumber,
      orderType: 'delivery',
      status: existing?.status || 'open',
      items: cartItems,
      billDiscount,
      subtotal: totals.subtotal,
      discountTotal: totals.discountTotal,
      deliveryFeeAmount: effectiveDeliveryFee,
      taxTotal: totals.taxTotal,
      grandTotal: totals.grandTotal,
      payments: existing?.payments || [],
      paidTotal: existing?.paidTotal || 0,
      changeDue: existing?.changeDue || 0,
      loyaltyPointsEarned: 0,
      loyaltyPointsRedeemed: 0,
      loyaltyDiscountAmount: 0,
      orderNote: orderNote.trim() || undefined,
      deliveryInfo: buildOrderDeliveryInfo(),
      customerName: deliveryInfo.customerName || attachedCustomer?.name,
      customerPhone: deliveryInfo.phone || attachedCustomer?.phone,
      createdByUserId: currentUser.id,
      createdByName: currentUser.name,
      createdAt: existing?.createdAt || new Date().toISOString(),
    };
    const resolvedCols = printers.customerPrinter.paperWidth === '58mm' ? 32 : 42;
    const slipText = formatDeliveryDispatchSlipText(slipOrder, shop, resolvedCols);
    if (shouldRelayToCounter && onEnqueueRemotePrint) {
      void onEnqueueRemotePrint({
        jobType: 'delivery_slip',
        targetPrinter: 'customer',
        order: slipOrder,
        textPayload: slipText,
      }).then((res) => {
        if (!res.ok) playPosBeep('error');
        showToast(res.message);
      });
      return;
    }
    void dispatchThermalPrintJob(printers.customerPrinter, 'delivery_slip', slipText).then((res) => {
      if (!res.ok) playPosBeep('error');
      showToast(
        res.ok
          ? `Printed Rider Dispatch Slip (${deliveryInfo.riderName || 'Rider'}) to ${printers.customerPrinter.label}`
          : `Dispatch print failed: ${res.message}`
      );
    });
  };

  const handleSelectTable = (tableId: string) => {
    setSelectedTableId(tableId);
    const tbl = tables.find((t) => t.id === tableId);
    if (tbl?.activeOrderId) {
      const activeOrd = orders.find((o) => o.id === tbl.activeOrderId);
      if (activeOrd) {
        setLoadedOrderId(activeOrd.id);
        setGuestCount(activeOrd.guestCount || tbl.seats || 2);
        setOrderNote(activeOrd.orderNote || '');
        setCartItems(activeOrd.items);
        setBillDiscount(activeOrd.billDiscount);
        return;
      }
    }
    setLoadedOrderId(undefined);
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden p-2 sm:p-3 gap-2.5 sm:gap-3">
      {/* Mobile / Portrait Tablet Pane Switcher */}
      <div className="lg:hidden grid grid-cols-2 gap-1.5 p-1 glass-bubble-panel rounded-2xl shrink-0">
        <button
          type="button"
          onClick={() => {
            playPosBeep('tap');
            setMobilePane('catalog');
          }}
          className={`h-10 rounded-xl text-xs font-extrabold flex items-center justify-center gap-1.5 transition-all ${
            mobilePane === 'catalog'
              ? 'btn-3d-primary'
              : 'text-slate-700 dark:text-slate-200 hover:bg-white/60 dark:hover:bg-slate-800/60'
          }`}
        >
          <LayoutGrid className="h-3.5 w-3.5" />
          <span>Menu ({filteredMenu.length})</span>
        </button>
        <button
          type="button"
          onClick={() => {
            playPosBeep('tap');
            setMobilePane('ticket');
          }}
          className={`h-10 rounded-xl text-xs font-extrabold flex items-center justify-center gap-1.5 transition-all tabular-nums ${
            mobilePane === 'ticket'
              ? 'btn-3d-primary'
              : 'text-slate-700 dark:text-slate-200 hover:bg-white/60 dark:hover:bg-slate-800/60'
          }`}
        >
          <ReceiptText className="h-3.5 w-3.5" />
          <span>
            Ticket ({cartLineCount}) · {formatMoney(totals.grandTotal, shop.currency)}
          </span>
        </button>
      </div>

      {/* Left/Center Catalog Workspace */}
      <div
        className={`flex-1 min-w-0 min-h-0 flex-col gap-2.5 sm:gap-3 overflow-hidden ${
          mobilePane === 'catalog' ? 'flex' : 'hidden lg:flex'
        }`}
      >
        {/* Frosted Order Type, Barcode Scan & Search Toolbar */}
        <div className="glass-bubble-panel rounded-[20px] px-3 py-2 flex flex-wrap xl:flex-nowrap items-center gap-2 shrink-0">
          <div className="flex items-center gap-1 p-1 bubble-dock rounded-full shrink-0">
            {(isMartMode
              ? ([
                  { id: 'takeaway', label: 'Counter', Icon: ShoppingBag },
                  { id: 'delivery', label: 'Delivery', Icon: Bike },
                ] as const)
              : ([
                  { id: 'dine_in', label: 'Dine-In', Icon: Utensils },
                  { id: 'takeaway', label: 'Takeaway', Icon: ShoppingBag },
                  { id: 'delivery', label: 'Delivery', Icon: Bike },
                ] as const)
            ).map(({ id, label, Icon }) => {
              const active = orderType === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => {
                    playPosBeep('tap');
                    setOrderType(id);
                  }}
                  className={`h-8 px-3 rounded-full text-xs font-bold flex items-center gap-1.5 whitespace-nowrap ${
                    active
                      ? 'btn-3d-primary'
                      : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  <span>{label}</span>
                </button>
              );
            })}
          </div>

          {orderType === 'dine_in' && !isMartMode && (
            <div className="flex items-center gap-1.5 shrink-0">
              <select
                aria-label="Select Dine-In Table"
                value={selectedTableId}
                onChange={(e) => handleSelectTable(e.target.value)}
                className="h-9 rounded-full border border-slate-300/80 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs font-semibold text-slate-900 dark:text-white min-w-[140px]"
              >
                <option value="">-- Table --</option>
                {tables.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name} ({t.status.toUpperCase()})
                  </option>
                ))}
              </select>

              <div className="h-9 px-2 rounded-full border border-slate-200 dark:border-slate-700 bg-white/80 dark:bg-slate-900 flex items-center gap-1 text-xs">
                <Users className="h-3.5 w-3.5 text-slate-500" />
                <button
                  type="button"
                  aria-label="Decrease guest count"
                  onClick={() => setGuestCount((g) => Math.max(1, g - 1))}
                  className="h-6 w-6 rounded-full btn-3d-surface flex items-center justify-center font-bold"
                >
                  -
                </button>
                <span className="font-mono font-bold w-4 text-center">{guestCount}</span>
                <button
                  type="button"
                  aria-label="Increase guest count"
                  onClick={() => setGuestCount((g) => Math.min(20, g + 1))}
                  className="h-6 w-6 rounded-full btn-3d-surface flex items-center justify-center font-bold"
                >
                  +
                </button>
              </div>
            </div>
          )}

          {orderType === 'takeaway' && (
            <div className="hidden sm:flex h-9 px-2.5 items-center gap-1 text-xs shrink-0">
              <span className="text-slate-500 dark:text-slate-400 font-medium">
                {isMartMode ? 'Rcpt' : 'Token'}
              </span>
              <span className="font-mono font-extrabold text-blue-600 dark:text-blue-400">
                #{String(nextTokenNumber).padStart(3, '0')}
              </span>
            </div>
          )}

          <div className="relative flex-1 min-w-[160px]">
            <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              ref={searchInputRef}
              type="search"
              aria-label="Search or scan barcode"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={handleSearchKeyDown}
              placeholder="Item, SKU or barcode (/)"
              className="w-full h-9 pl-9 pr-3.5 rounded-full border border-slate-200/90 dark:border-slate-700 bg-white/95 dark:bg-slate-900/90 focus:bg-white dark:focus:bg-slate-950 text-xs sm:text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => {
                playPosBeep('tap');
                setShowScannerModal(true);
              }}
              className="h-9 px-3.5 rounded-full btn-3d-primary text-xs font-bold flex items-center gap-1.5 whitespace-nowrap"
            >
              <ScanBarcode className="h-4 w-4" />
              <span>Scan</span>
            </button>

            <button
              type="button"
              onClick={() => {
                playPosBeep('tap');
                setMiscItemName('');
                setMiscItemPrice('');
                setMiscItemQty('1');
                setShowMiscItemModal(true);
              }}
              title="Add custom / miscellaneous charge or open-price item to cart"
              className="h-9 px-3 rounded-full btn-3d-surface text-xs font-bold flex items-center gap-1 whitespace-nowrap"
            >
              <Plus className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
              <span className="hidden xl:inline">Custom Item</span>
            </button>

            <button
              type="button"
              onClick={() => {
                playPosBeep('tap');
                setPriceCheckMode((v) => !v);
                if (priceCheckMode) setPriceCheckItem(null);
              }}
              title="Price & Stock Check Mode"
              className={`h-9 px-3 rounded-full text-xs font-bold flex items-center gap-1.5 whitespace-nowrap ${
                priceCheckMode ? 'btn-3d-amber' : 'btn-3d-surface'
              }`}
            >
              <Tag className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Price Check</span>
            </button>

            <div className="flex items-center p-0.5 bubble-dock rounded-full">
              <button
                type="button"
                onClick={() => {
                  playPosBeep('tap');
                  setCompactGrid((v) => !v);
                }}
                aria-label={compactGrid ? 'Switch to photo cards' : 'Switch to compact grid'}
                title={compactGrid ? 'Photo Cards' : 'Compact Fast Grid'}
                className="h-8 w-8 rounded-full flex items-center justify-center text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-white transition-colors"
              >
                {compactGrid ? <LayoutGrid className="h-4 w-4" /> : <List className="h-4 w-4" />}
              </button>

              <button
                type="button"
                onClick={() => {
                  playPosBeep('tap');
                  setShowShortcutsModal(true);
                }}
                aria-label="Keyboard shortcuts"
                title="Keyboard Shortcuts (F2, F4, F8, F9, F10, F12)"
                className="h-8 w-8 rounded-full flex items-center justify-center text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-white transition-colors"
              >
                <Keyboard className="h-4 w-4" />
              </button>
            </div>
          </div>
        </div>

        {/* Unknown Barcode Quick Register Banner */}
        {unknownScanCode && (
          <div className="rounded-[18px] border border-amber-300/90 dark:border-amber-800 bg-amber-50/95 dark:bg-amber-950/50 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 shrink-0">
            <div className="text-xs font-semibold text-amber-900 dark:text-amber-200">
              Barcode <span className="font-mono font-bold">{unknownScanCode}</span> is not registered in{' '}
              {shop.name}.
            </div>
            <div className="flex items-center gap-2">
              {canCreateProduct && onQuickCreateBarcodeProduct && (
                <button
                  type="button"
                  onClick={() => {
                    const code = unknownScanCode;
                    setUnknownScanCode(null);
                    onQuickCreateBarcodeProduct(code);
                  }}
                  className="h-8 px-3.5 rounded-full btn-3d-amber text-xs font-bold flex items-center gap-1"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add Product with Barcode
                </button>
              )}
              <button
                type="button"
                onClick={() => setUnknownScanCode(null)}
                className="h-8 w-8 rounded-full btn-3d-surface flex items-center justify-center"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}

        {/* Live Price & Stock Check Inspector Banner */}
        {priceCheckMode && (
          <div className="glass-bubble-panel rounded-[20px] p-3.5 border-amber-300/80 dark:border-amber-700/70 flex flex-wrap items-center justify-between gap-3 shrink-0">
            {priceCheckItem ? (
              <>
                <div className="flex items-center gap-3 min-w-0">
                  {priceCheckItem.barcode && (
                    <div className="hidden sm:block shrink-0">
                      <ProductBarcodeSvg code={priceCheckItem.barcode} height={42} />
                    </div>
                  )}
                  <div className="min-w-0">
                    <div className="text-sm font-extrabold text-slate-900 dark:text-white truncate">
                      {priceCheckItem.name}
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 font-mono">
                      SKU {priceCheckItem.sku}
                      {priceCheckItem.barcode ? ` · ${priceCheckItem.barcode}` : ''} ·{' '}
                      {priceCheckItem.trackStock
                        ? `${priceCheckItem.stockQty} ${priceCheckItem.unit || 'pcs'} left`
                        : 'Unlimited'}
                      {priceCheckItem.expiryDate ? ` · Exp ${priceCheckItem.expiryDate}` : ''}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-3 shrink-0">
                  <div className="text-right">
                    <div className="font-mono text-lg font-black text-blue-600 dark:text-blue-400 tabular-nums">
                      {formatMoney(priceCheckItem.price, shop.currency)}
                      {priceCheckItem.unit && priceCheckItem.unit !== 'pcs' && (
                        <span className="text-xs font-bold text-slate-400">
                          /{priceCheckItem.unit}
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      Tax {shop.taxRate}% ({shop.taxMode})
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      playPosBeep('add');
                      addLineToCart(priceCheckItem, undefined, [], '', 1);
                    }}
                    className="h-9 px-3.5 rounded-full btn-3d-primary text-xs font-bold"
                  >
                    + Add to Cart
                  </button>
                </div>
              </>
            ) : (
              <div className="flex items-center gap-2 text-xs font-semibold text-amber-800 dark:text-amber-300">
                <Tag className="h-4 w-4 shrink-0" />
                <span>
                  Price Check Mode active — scan any barcode or tap a product below to verify price, stock &amp; expiry without adding to cart.
                </span>
              </div>
            )}
          </div>
        )}

        {/* Delivery Info Bar when Delivery is selected */}
        {orderType === 'delivery' && (
          <div className="glass-bubble-panel rounded-[22px] p-3 space-y-2.5 shrink-0">
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
              <input
                type="text"
                aria-label="Delivery Customer Name"
                placeholder="Customer Name *"
                value={deliveryInfo.customerName}
                onChange={(e) => setDeliveryInfo((d) => ({ ...d, customerName: e.target.value }))}
                className="h-9 rounded-2xl border border-slate-200 dark:border-slate-700 bg-white/95 dark:bg-slate-900 px-3 text-xs text-slate-900 dark:text-white"
              />
              <input
                type="tel"
                aria-label="Delivery Phone"
                placeholder="Phone Number *"
                value={deliveryInfo.phone}
                onChange={(e) => {
                  const val = e.target.value;
                  const digits = val.replace(/\D/g, '');
                  const matched =
                    digits.length >= 7
                      ? customers.find((c) => c.phone.replace(/\D/g, '').endsWith(digits.slice(-8)))
                      : undefined;
                  setDeliveryInfo((d) => ({
                    ...d,
                    phone: val,
                    customerName: !d.customerName.trim() && matched ? matched.name : d.customerName,
                  }));
                  if (matched && !attachedCustomer) {
                    setAttachedCustomer(matched);
                  }
                }}
                className="h-9 rounded-2xl border border-slate-200 dark:border-slate-700 bg-white/95 dark:bg-slate-900 px-3 font-mono text-xs text-slate-900 dark:text-white"
              />
              <input
                type="text"
                aria-label="Delivery Address"
                placeholder="Street / House / Sector Address"
                value={deliveryInfo.address}
                onChange={(e) => setDeliveryInfo((d) => ({ ...d, address: e.target.value }))}
                className="h-9 rounded-2xl border border-slate-200 dark:border-slate-700 bg-white/95 dark:bg-slate-900 px-3 text-xs text-slate-900 dark:text-white"
              />
              {(shop.deliveryZones || []).length > 0 ? (
                <select
                  aria-label="Select Delivery Zone Preset"
                  value={
                    (shop.deliveryZones || []).some((z) => z.name === deliveryInfo.zone)
                      ? deliveryInfo.zone || ''
                      : ''
                  }
                  onChange={(e) => {
                    const zoneName = e.target.value;
                    const foundZone = (shop.deliveryZones || []).find((z) => z.name === zoneName);
                    if (foundZone) {
                      playPosBeep('tap');
                      setDeliveryInfo((d) => ({
                        ...d,
                        zone: foundZone.name,
                        estimatedMinutes: foundZone.etaMinutes || d.estimatedMinutes,
                      }));
                      setCustomDeliveryFeeInput(String(foundZone.fee));
                      setApplyDeliveryFee(foundZone.fee > 0);
                    } else {
                      setDeliveryInfo((d) => ({ ...d, zone: '' }));
                    }
                  }}
                  className="h-9 rounded-2xl border border-slate-200 dark:border-slate-700 bg-white/95 dark:bg-slate-900 px-3 text-xs font-semibold text-slate-900 dark:text-white"
                >
                  <option value="">Select Zone Preset...</option>
                  {(shop.deliveryZones || []).map((z) => (
                    <option key={z.id} value={z.name}>
                      {z.name} ({formatMoney(z.fee, shop.currency)}
                      {z.etaMinutes ? ` · ${z.etaMinutes}m` : ''})
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  type="text"
                  aria-label="Delivery Area or Zone"
                  placeholder="Area / Zone (e.g. Gulberg)"
                  value={deliveryInfo.zone || ''}
                  onChange={(e) => setDeliveryInfo((d) => ({ ...d, zone: e.target.value }))}
                  className="h-9 rounded-2xl border border-slate-200 dark:border-slate-700 bg-white/95 dark:bg-slate-900 px-3 text-xs text-slate-900 dark:text-white"
                />
              )}
            </div>

            <button
              type="button"
              onClick={() => {
                playPosBeep('tap');
                setShowMobileDeliveryExtra((v) => !v);
              }}
              className="sm:hidden w-full h-9 px-3 rounded-xl btn-3d-surface text-[11px] font-bold flex items-center justify-between gap-2"
            >
              <span className="truncate">
                Rider: {deliveryInfo.riderName || 'Unassigned'} · Fee:{' '}
                {formatMoney(effectiveDeliveryFee, shop.currency)}
              </span>
              <ChevronDown
                className={`h-3.5 w-3.5 shrink-0 transition-transform ${
                  showMobileDeliveryExtra ? 'rotate-180' : ''
                }`}
              />
            </button>

            <div className={showMobileDeliveryExtra ? 'space-y-2.5' : 'hidden sm:block space-y-2.5'}>
            {/* Extra Delivery Details Row: Landmark, Priority, ETA, Packaging Fee, Drop Note */}
            <div className="grid grid-cols-2 lg:grid-cols-12 gap-2">
              <input
                type="text"
                aria-label="Delivery Landmark"
                placeholder="Landmark (e.g. Near Park Gate)"
                value={deliveryInfo.landmark || ''}
                onChange={(e) => setDeliveryInfo((d) => ({ ...d, landmark: e.target.value }))}
                className="lg:col-span-3 h-8 rounded-2xl border border-slate-200 dark:border-slate-700 bg-white/95 dark:bg-slate-900 px-3 text-[11px] text-slate-900 dark:text-white"
              />
              <select
                aria-label="Delivery Priority"
                value={deliveryInfo.deliveryPriority || 'asap'}
                onChange={(e) =>
                  setDeliveryInfo((d) => ({
                    ...d,
                    deliveryPriority: e.target.value as 'asap' | 'scheduled',
                  }))
                }
                className="lg:col-span-2 h-8 rounded-2xl border border-slate-200 dark:border-slate-700 bg-white/95 dark:bg-slate-900 px-2.5 text-[11px] font-semibold text-slate-900 dark:text-white"
              >
                <option value="asap">Priority: ASAP</option>
                <option value="scheduled">Scheduled Time</option>
              </select>
              {deliveryInfo.deliveryPriority === 'scheduled' ? (
                <input
                  type="time"
                  aria-label="Scheduled Delivery Time"
                  value={deliveryInfo.scheduledTime || ''}
                  onChange={(e) => setDeliveryInfo((d) => ({ ...d, scheduledTime: e.target.value }))}
                  className="lg:col-span-2 h-8 rounded-2xl border border-slate-200 dark:border-slate-700 bg-white/95 dark:bg-slate-900 px-2.5 font-mono text-[11px] text-slate-900 dark:text-white"
                />
              ) : (
                <div className="lg:col-span-2 flex items-center gap-1 rounded-2xl border border-slate-200 dark:border-slate-700 bg-white/95 dark:bg-slate-900 px-2.5 h-8">
                  <Clock className="h-3 w-3 text-slate-400 shrink-0" />
                  <input
                    type="number"
                    min="5"
                    aria-label="Estimated Delivery Minutes"
                    value={deliveryInfo.estimatedMinutes ?? 35}
                    onChange={(e) =>
                      setDeliveryInfo((d) => ({
                        ...d,
                        estimatedMinutes: Math.max(5, Number(e.target.value) || 35),
                      }))
                    }
                    className="w-full bg-transparent font-mono text-[11px] text-slate-900 dark:text-white focus:outline-none"
                  />
                  <span className="text-[10px] text-slate-400 shrink-0">min</span>
                </div>
              )}
              <div className="lg:col-span-2 flex items-center gap-1 rounded-2xl border border-slate-200 dark:border-slate-700 bg-white/95 dark:bg-slate-900 px-2.5 h-8">
                <span className="text-[10px] font-semibold text-slate-500 shrink-0">Pkg:</span>
                <input
                  type="number"
                  min="0"
                  aria-label="Delivery Packaging Fee"
                  value={packagingFeeInput}
                  onChange={(e) => setPackagingFeeInput(e.target.value)}
                  className="w-full bg-transparent font-mono text-[11px] font-bold text-slate-900 dark:text-white text-right focus:outline-none tabular-nums"
                />
              </div>
              <input
                type="text"
                aria-label="Delivery Drop Instructions"
                placeholder="Drop note (call at gate, extra ketchup...)"
                value={deliveryInfo.deliveryInstructions || ''}
                onChange={(e) =>
                  setDeliveryInfo((d) => ({ ...d, deliveryInstructions: e.target.value }))
                }
                className="col-span-2 lg:col-span-3 h-8 rounded-2xl border border-slate-200 dark:border-slate-700 bg-white/95 dark:bg-slate-900 px-3 text-[11px] text-slate-900 dark:text-white"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-200/70 dark:border-slate-800">
              {/* Delivery Boy Selector + Inline Add */}
              <div className="flex flex-wrap items-center gap-1.5">
                <Bike className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
                {!customRiderMode ? (
                  <select
                    aria-label="Select Delivery Boy"
                    value={
                      availableRiders.includes(deliveryInfo.riderName)
                        ? deliveryInfo.riderName
                        : '__custom__'
                    }
                    onChange={(e) => {
                      if (e.target.value === '__custom__') {
                        setCustomRiderMode(true);
                        setDeliveryInfo((d) => ({ ...d, riderName: '', riderPhone: '' }));
                      } else {
                        const chosen = e.target.value;
                        const match = (shop.deliveryRiderDirectory || []).find(
                          (r) => r.name.toLowerCase() === chosen.toLowerCase()
                        );
                        setDeliveryInfo((d) => ({
                          ...d,
                          riderName: chosen,
                          riderPhone: match?.phone || d.riderPhone || '',
                        }));
                      }
                    }}
                    className="h-8 rounded-full border border-slate-300/80 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs font-semibold text-slate-900 dark:text-white"
                  >
                    {availableRiders.map((r) => (
                      <option key={r} value={r}>
                        Rider: {r}
                      </option>
                    ))}
                    <option value="__custom__">+ Type New Rider...</option>
                  </select>
                ) : (
                  <div className="flex items-center gap-1">
                    <input
                      type="text"
                      aria-label="Assigned Rider Name"
                      placeholder="Rider name..."
                      value={deliveryInfo.riderName}
                      onChange={(e) => setDeliveryInfo((d) => ({ ...d, riderName: e.target.value }))}
                      className="h-8 w-36 rounded-full border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs text-slate-900 dark:text-white"
                    />
                    {onSaveDeliveryRiders && deliveryInfo.riderName.trim() && (
                      <button
                        type="button"
                        onClick={() => {
                          const clean = deliveryInfo.riderName.trim();
                          const existing = shop.deliveryRiders || [];
                          if (!existing.some((r) => r.toLowerCase() === clean.toLowerCase())) {
                            onSaveDeliveryRiders([...existing, clean]);
                          }
                          setCustomRiderMode(false);
                          playPosBeep('add');
                          showToast(`Saved "${clean}" to delivery riders.`);
                        }}
                        className="h-8 px-2.5 rounded-full btn-3d-emerald text-[11px] font-bold"
                      >
                        Save
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setCustomRiderMode(false)}
                      className="h-8 px-2 rounded-full btn-3d-surface text-[11px] font-bold"
                    >
                      List
                    </button>
                  </div>
                )}

                <select
                  aria-label="Dispatch Status"
                  value={deliveryInfo.dispatchStatus || 'pending'}
                  onChange={(e) =>
                    setDeliveryInfo((d) => ({
                      ...d,
                      dispatchStatus: e.target.value as DeliveryDispatchStatus,
                    }))
                  }
                  className="h-8 rounded-full border border-slate-300/80 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 text-[11px] font-semibold text-slate-800 dark:text-slate-200"
                >
                  <option value="pending">Status: Pending</option>
                  <option value="out_for_delivery">Status: Out for Delivery</option>
                  <option value="delivered">Status: Delivered</option>
                </select>
              </div>

              {/* Delivery Charge Controls + Rider Slip Print */}
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">
                  Deliv Fee ({shop.currency}):
                </span>
                <input
                  type="number"
                  min="0"
                  aria-label="Delivery Charges Amount"
                  value={customDeliveryFeeInput}
                  onChange={(e) => {
                    setCustomDeliveryFeeInput(e.target.value);
                    const n = Number(e.target.value) || 0;
                    setApplyDeliveryFee(n > 0);
                  }}
                  className="h-8 w-20 rounded-full border border-slate-300/80 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 font-mono text-xs font-bold text-slate-900 dark:text-white text-right tabular-nums"
                />
                {[0, 100, 150, 200, 300].map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => {
                      playPosBeep('tap');
                      setCustomDeliveryFeeInput(String(preset));
                      setApplyDeliveryFee(preset > 0);
                    }}
                    className={`h-7 px-2 rounded-full text-[11px] font-mono font-bold ${
                      (applyDeliveryFee ? parsedCustomDeliveryFee : 0) === preset
                        ? 'btn-3d-primary'
                        : 'btn-3d-surface'
                    }`}
                  >
                    {preset === 0 ? 'Free' : preset}
                  </button>
                ))}
                <button
                  type="button"
                  disabled={cartItems.length === 0}
                  onClick={handlePrintDeliveryDispatchSlip}
                  title="Print Rider Dispatch Slip on thermal printer"
                  className="h-8 px-3 rounded-full btn-3d-surface text-[11px] font-bold flex items-center gap-1"
                >
                  <Printer className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                  <span>{shouldRelayToCounter ? 'Rider Slip (Counter)' : 'Rider Slip'}</span>
                </button>
              </div>
            </div>
            </div>
          </div>
        )}

        {/* iPhone 3D Category Bubble Tabs */}
        <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-1.5 pt-0.5 px-0.5 shrink-0">
          <button
            type="button"
            onClick={() => {
              playPosBeep('tap');
              setSelectedCategoryId('all');
            }}
            className={`h-10 px-4 rounded-full text-xs font-bold whitespace-nowrap shrink-0 ${
              selectedCategoryId === 'all' ? 'btn-3d-dark' : 'btn-3d-surface'
            }`}
          >
            All Items ({menuItems.length})
          </button>
          <button
            type="button"
            onClick={() => {
              playPosBeep('tap');
              setSelectedCategoryId('favorites');
            }}
            className={`h-10 px-4 rounded-full text-xs font-bold whitespace-nowrap shrink-0 flex items-center gap-1.5 ${
              selectedCategoryId === 'favorites' ? 'btn-3d-amber' : 'btn-3d-surface'
            }`}
          >
            <Star
              className={`h-3.5 w-3.5 ${
                selectedCategoryId === 'favorites' ? 'fill-current' : 'text-amber-500'
              }`}
            />
            <span>Favorites ({favoritesCount})</span>
          </button>
          {categories.map((cat) => {
            const active = selectedCategoryId === cat.id;
            return (
              <button
                key={cat.id}
                type="button"
                onClick={() => {
                  playPosBeep('tap');
                  setSelectedCategoryId(cat.id);
                }}
                className={`h-10 px-4 rounded-full text-xs font-bold whitespace-nowrap shrink-0 ${
                  active ? 'btn-3d-primary' : 'btn-3d-surface'
                }`}
              >
                {cat.name}
              </button>
            );
          })}
        </div>

        {/* Independent Scrolling iPhone 3D Bubble Product Grid */}
        <div className="flex-1 min-h-0 overflow-y-auto pos-scroll pr-1">
          {filteredMenu.length === 0 ? (
            <div className="h-64 glass-bubble-panel rounded-[24px] flex flex-col items-center justify-center text-slate-500 text-sm">
              <p>No menu items match your current filter.</p>
            </div>
          ) : (
            <div
              className={`grid gap-2.5 sm:gap-3.5 pb-3 pt-0.5 px-0.5 ${
                compactGrid
                  ? 'grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5'
                  : 'grid-cols-2 sm:grid-cols-3 md:grid-cols-3 xl:grid-cols-4'
              }`}
            >
              {filteredMenu.map((item) => {
                const outOfStock = !item.available || (item.trackStock && item.stockQty <= 0);
                const lowStock =
                  item.trackStock && item.stockQty > 0 && item.stockQty <= item.lowStockThreshold;
                const expState = isItemExpiringSoon(item.expiryDate, 14);
                const inCartQty = cartQtyByItemId.get(item.id) || 0;
                return (
                  <div
                    key={item.id}
                    className={`relative rounded-[20px] p-2.5 flex flex-col justify-between tile-3d ${
                      outOfStock ? 'opacity-55' : ''
                    } ${inCartQty > 0 ? 'tile-3d-active' : ''}`}
                  >
                    {inCartQty > 0 && (
                      <span
                        aria-label={`${inCartQty} in cart`}
                        className="absolute top-3.5 left-3.5 z-10 h-6 min-w-6 px-2 rounded-full btn-3d-primary font-mono text-[11px] font-extrabold flex items-center justify-center pointer-events-none"
                      >
                        {inCartQty}{item.unit && item.unit !== 'pcs' ? item.unit : 'x'}
                      </span>
                    )}

                    <button
                      type="button"
                      aria-label={
                        item.isFavorite
                          ? `Unpin ${item.name} from favorites`
                          : `Pin ${item.name} to favorites`
                      }
                      onClick={() => {
                        playPosBeep('tap');
                        onToggleFavoriteItem(item.id);
                      }}
                      className={`absolute top-3.5 right-3.5 z-10 h-7 w-7 rounded-full flex items-center justify-center transition-transform active:scale-90 ${
                        item.isFavorite
                          ? 'btn-3d-amber'
                          : 'bg-white/90 dark:bg-slate-900/85 border border-slate-200/80 dark:border-slate-700 text-slate-400 hover:text-amber-500 shadow-xs'
                      }`}
                    >
                      <Star className={`h-3.5 w-3.5 ${item.isFavorite ? 'fill-current' : ''}`} />
                    </button>

                    <button
                      type="button"
                      onClick={() => handleProductCardClick(item)}
                      className={`group text-left flex-1 flex flex-col justify-between ${
                        outOfStock ? 'cursor-not-allowed' : ''
                      }`}
                    >
                      <div className="w-full">
                        {!compactGrid && (
                          <MenuItemArtwork item={item} className="h-24 w-full mb-2.5" />
                        )}
                        <h3 className="text-[13px] font-bold text-slate-900 dark:text-white leading-snug line-clamp-2 pr-6">
                          {item.name}
                        </h3>
                        <div className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                          <span className="font-mono">
                            {item.allowDecimalQty
                              ? `Weigh (${item.unit || 'kg'})`
                              : item.variants.length > 0
                              ? `${item.variants.length} sizes`
                              : item.barcode
                              ? item.barcode.slice(-6)
                              : item.sku}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span
                            className={
                              outOfStock
                                ? 'text-rose-600 dark:text-rose-400 font-semibold'
                                : lowStock
                                ? 'text-amber-600 dark:text-amber-400 font-semibold'
                                : 'text-slate-500 dark:text-slate-400'
                            }
                          >
                            {outOfStock
                              ? 'Out of stock'
                              : item.trackStock
                              ? `${item.stockQty}${item.unit && item.unit !== 'pcs' ? item.unit : ''} left`
                              : 'Ready'}
                          </span>
                          {expState.expiring && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="text-amber-600 dark:text-amber-400 font-semibold">
                                {expState.expired ? 'Expired' : `Exp ${expState.daysLeft}d`}
                              </span>
                            </>
                          )}
                        </div>
                      </div>

                      <div className="mt-2.5 pt-2 border-t border-slate-200/60 dark:border-slate-800/80 w-full flex items-center justify-between gap-2">
                        <div className="font-mono text-sm font-extrabold text-blue-600 dark:text-blue-400 tabular-nums">
                          {formatMoney(item.price, shop.currency)}
                          {item.unit && item.unit !== 'pcs' && (
                            <span className="text-[11px] font-semibold text-slate-400">
                              /{item.unit}
                            </span>
                          )}
                        </div>
                        <span className="h-7 w-7 rounded-full btn-3d-surface flex items-center justify-center text-blue-600 dark:text-blue-400 group-hover:scale-110 transition-transform shrink-0">
                          {item.allowDecimalQty ? (
                            <Scale className="h-3.5 w-3.5" />
                          ) : (
                            <Plus className="h-3.5 w-3.5" />
                          )}
                        </span>
                      </div>
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Mobile / Tablet Sticky Checkout Dock inside Catalog View */}
        {cartItems.length > 0 && (
          <div className="lg:hidden glass-bubble-panel rounded-[20px] px-3 py-2 flex items-center justify-between gap-2 shrink-0">
            <div className="min-w-0">
              <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 truncate">
                {cartLineCount} item line{cartLineCount === 1 ? '' : 's'}
              </div>
              <div className="font-mono text-base font-extrabold text-slate-900 dark:text-white tabular-nums">
                {formatMoney(totals.grandTotal, shop.currency)}
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {canSettle && (
                <button
                  type="button"
                  onClick={handleFastCashSettle}
                  className="h-11 px-3.5 rounded-full btn-3d-emerald text-xs font-extrabold flex items-center gap-1.5 whitespace-nowrap"
                >
                  <Banknote className="h-4 w-4" />
                  <span>Fast Cash</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  playPosBeep('tap');
                  setMobilePane('ticket');
                }}
                className="h-11 px-4 rounded-full btn-3d-primary text-xs font-extrabold flex items-center gap-1.5 whitespace-nowrap"
              >
                <ReceiptText className="h-4 w-4" />
                <span>Ticket &amp; Pay</span>
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Right Frosted iOS Cart & Checkout Bubble Panel */}
      <aside
        className={`w-full lg:w-[410px] xl:w-[435px] glass-bubble-panel rounded-[22px] sm:rounded-[26px] flex-col min-h-0 shrink-0 overflow-hidden ${
          mobilePane === 'ticket' ? 'flex flex-1' : 'hidden lg:flex'
        }`}
      >
        {/* Cart Header */}
        <div className="px-3 sm:px-4 py-2.5 sm:py-3 border-b border-slate-200/70 dark:border-slate-800 flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => {
                playPosBeep('tap');
                setMobilePane('catalog');
              }}
              aria-label="Back to Menu"
              className="lg:hidden h-9 px-2.5 rounded-full btn-3d-surface text-xs font-bold flex items-center gap-1 shrink-0"
            >
              <ChevronLeft className="h-4 w-4" />
              <span>Menu</span>
            </button>
          <div className="min-w-0">
            <div className="text-sm font-extrabold text-slate-900 dark:text-white tracking-tight truncate">
              {loadedOrderId
                ? orders.find((o) => o.id === loadedOrderId)?.orderNumber || 'Active Ticket'
                : 'New Order Ticket'}
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
              {orderType === 'dine_in'
                ? `${tables.find((t) => t.id === selectedTableId)?.name || 'Select a Table'} · ${guestCount} guests`
                : orderType === 'takeaway'
                ? `${isMartMode ? 'Counter' : 'Takeaway'} · #${String(nextTokenNumber).padStart(3, '0')}`
                : `Delivery · ${deliveryInfo.customerName || 'Guest'}`}
            </div>
          </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <div className="flex items-center p-0.5 bubble-dock rounded-full">
              <button
                type="button"
                onClick={() => {
                  playPosBeep('tap');
                  setShowCustomerPicker((v) => !v);
                }}
                aria-label="Attach VIP customer"
                title="Attach VIP Loyalty Member"
                className={`h-7 w-7 rounded-full flex items-center justify-center shrink-0 transition-colors ${
                  attachedCustomer || showCustomerPicker
                    ? 'btn-3d-emerald'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-800'
                }`}
              >
                <UserPlus className="h-3.5 w-3.5" />
              </button>

              <button
                type="button"
                onClick={() => {
                  playPosBeep('tap');
                  setShowCustomerDisplay(true);
                }}
                aria-label="Customer display screen"
                title="Customer-Facing Counter Display"
                className="h-7 w-7 rounded-full flex items-center justify-center shrink-0 text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-800 transition-colors"
              >
                <Monitor className="h-3.5 w-3.5" />
              </button>

              <button
                type="button"
                onClick={() => {
                  playPosBeep('tap');
                  setShowOrderNote((v) => !v);
                }}
                aria-label="Toggle order note"
                title="Order Kitchen Note"
                className={`h-7 w-7 rounded-full flex items-center justify-center shrink-0 transition-colors ${
                  orderNote || showOrderNote
                    ? 'btn-3d-primary'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-800'
                }`}
              >
                <StickyNote className="h-3.5 w-3.5" />
              </button>
            </div>

            <button
              type="button"
              onClick={() => {
                playPosBeep('tap');
                setShowHeldDrawer((v) => !v);
              }}
              className="h-8 px-2.5 rounded-full btn-3d-surface text-xs font-bold flex items-center gap-1 whitespace-nowrap shrink-0"
            >
              <Clock className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
              <span>
                {openOnlineOrders.length > 0
                  ? `Open / Held (${openOnlineOrders.length + heldOrders.length})`
                  : `Held (${heldOrders.length})`}
              </span>
            </button>

            {latestSettledOrder && (
              <button
                type="button"
                title="Reopen or print most recent settled bill (F12)"
                onClick={() => {
                  playPosBeep('tap');
                  setReceiptModalData({
                    order: latestSettledOrder,
                    tickets: kdsTickets.filter((t) => t.orderId === latestSettledOrder.id),
                  });
                }}
                className="h-8 px-2.5 rounded-full btn-3d-surface text-xs font-bold flex items-center gap-1 whitespace-nowrap shrink-0"
              >
                <ReceiptText className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
                <span className="hidden xl:inline">Last Bill</span>
              </button>
            )}

            {cartItems.length > 0 && !loadedOrderId && (
              <button
                type="button"
                aria-label="Clear cart"
                title="Clear Unsent Cart"
                onClick={() => {
                  playPosBeep('remove');
                  resetCart();
                }}
                className="h-8 w-8 rounded-full btn-3d-surface text-rose-600 dark:text-rose-400 flex items-center justify-center shrink-0"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            )}

            {loadedOrderId && canVoid && (
              <button
                type="button"
                aria-label="Void Active Order"
                onClick={() => {
                  playPosBeep('error');
                  onVoidOrder(loadedOrderId, 'Cancelled at POS terminal');
                  resetCart();
                  showToast('Order voided and logged.');
                }}
                className="h-8 w-8 rounded-full btn-3d-rose flex items-center justify-center shrink-0"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Live Shift-Scoped Today Bill Counter & 1-Tap Pre-Bill / Repeat Bar */}
        <div className="px-4 py-1.5 bg-blue-50/55 dark:bg-slate-900/90 border-b border-slate-200/70 dark:border-slate-800 flex items-center justify-between gap-2 shrink-0 text-[11px]">
          <button
            type="button"
            onClick={() => {
              playPosBeep('tap');
              setShowTodayBillsModal(true);
            }}
            title="Inspect Today's Shift Bills (resets to 0 when shift ends)"
            className="flex items-center gap-1.5 min-w-0 font-mono text-slate-600 dark:text-slate-300 truncate hover:text-blue-700 dark:hover:text-blue-300 text-left"
          >
            <span className="font-bold text-blue-700 dark:text-blue-400">Today Bill:</span>
            <span className="font-extrabold text-slate-900 dark:text-white tabular-nums">
              {todayStats.count} {todayStats.count === 1 ? 'bill' : 'bills'}
            </span>
            <span aria-hidden="true">·</span>
            <span
              className={`font-extrabold tabular-nums ${
                todayStats.isShiftOpen
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : 'text-slate-400 dark:text-slate-500'
              }`}
            >
              {formatMoney(todayStats.revenue, shop.currency)}
            </span>
            {!todayStats.isShiftOpen && (
              <span className="text-[10px] font-sans font-bold text-amber-700 dark:text-amber-400">
                (Shift Closed)
              </span>
            )}
          </button>

          <div className="flex items-center gap-1.5 shrink-0">
            {!todayStats.isShiftOpen && onQuickOpenShift && (
              <button
                type="button"
                onClick={() => {
                  playPosBeep('tap');
                  setShowQuickOpenShiftModal(true);
                }}
                className="h-7 px-2.5 rounded-full btn-3d-emerald text-[11px] font-bold flex items-center gap-1 whitespace-nowrap shrink-0"
              >
                <Plus className="h-3 w-3" />
                <span>Open Shift</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                playPosBeep('tap');
                setShowTodayBillsModal(true);
              }}
              className="h-7 px-2.5 rounded-full btn-3d-surface text-[11px] font-bold flex items-center gap-1 whitespace-nowrap shrink-0"
            >
              <ReceiptText className="h-3 w-3 text-blue-600 dark:text-blue-400" />
              <span>Bills ({todayStats.count})</span>
            </button>
            {cartItems.length > 0 ? (
              <button
                type="button"
                onClick={handleOpenPreBill}
                title="Preview or print unpaid Proforma Pre-Bill check"
                className="h-7 px-2.5 rounded-full btn-3d-surface text-[11px] font-bold flex items-center gap-1 whitespace-nowrap shrink-0"
              >
                <ReceiptText className="h-3 w-3 text-blue-600 dark:text-blue-400" />
                <span>Pre-Bill</span>
              </button>
            ) : (
              latestSettledOrder && (
                <button
                  type="button"
                  onClick={handleRepeatLastOrder}
                  title={`Load items from ${latestSettledOrder.orderNumber}`}
                  className="h-7 px-2.5 rounded-full btn-3d-surface text-[11px] font-bold flex items-center gap-1 whitespace-nowrap shrink-0"
                >
                  <RotateCcw className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
                  <span>Repeat Last</span>
                </button>
              )
            )}
          </div>
        </div>

        {/* Active POS Printer Status & Quick Switcher Strip */}
        <div className="px-4 py-2 bg-slate-50/85 dark:bg-slate-900/75 border-b border-slate-200/70 dark:border-slate-800 flex items-center justify-between gap-2 shrink-0 text-xs">
          <button
            type="button"
            onClick={() => {
              playPosBeep('tap');
              setShowPrinterDrawer((v) => !v);
            }}
            className="flex items-center gap-2 min-w-0 text-left group"
          >
            <Printer className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
            <div className="min-w-0">
              <div className="font-bold text-slate-800 dark:text-slate-100 truncate leading-tight">
                {printers.customerPrinter.label}
              </div>
              <div className="font-mono text-[10px] text-slate-500 dark:text-slate-400 truncate leading-tight">
                {printers.customerPrinter.paperWidth}
                {printers.customerPrinter.autoPrintOnAction ? ' · Auto' : ''}
                {!isMartMode ? ` · KOT: ${printers.kotPrinter.label}` : ''}
              </div>
            </div>
          </button>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => {
                playPosBeep('tap');
                void dispatchCashDrawerKick(
                  printers.customerPrinter,
                  printers.cashDrawer?.pin ?? 2
                ).then((res) => showToast(res.message));
              }}
              title="Open Connected Cash Drawer (RJ11)"
              className="h-7 px-2.5 rounded-full btn-3d-amber text-[11px] font-bold flex items-center gap-1"
            >
              <KeyRound className="h-3 w-3" />
              <span className="hidden sm:inline">Drawer</span>
            </button>
            <button
              type="button"
              onClick={() => {
                playPosBeep('tap');
                setShowPrinterDrawer((v) => !v);
              }}
              className="h-7 px-2.5 rounded-full btn-3d-surface text-[11px] font-bold"
            >
              {showPrinterDrawer ? 'Hide' : 'Printers'}
            </button>
            {onSavePrinters && (
              <button
                type="button"
                onClick={() => {
                  playPosBeep('tap');
                  setShowAddPrinterModal(true);
                }}
                className="h-7 px-2.5 rounded-full btn-3d-primary text-[11px] font-bold flex items-center gap-1"
              >
                <Plus className="h-3 w-3" />
                <span>Add</span>
              </button>
            )}
          </div>
        </div>

        {/* Inline POS Printer Switcher, Scanner & Test Drawer */}
        {showPrinterDrawer && (
          <div className="p-3 bg-blue-50/65 dark:bg-slate-900/90 border-b border-blue-200/70 dark:border-slate-800 space-y-2 max-h-64 overflow-y-auto pos-scroll shrink-0 animate-modal-pop">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-bold text-slate-700 dark:text-slate-300">
              <span>POS &amp; Kitchen Printers ({savedPrinters.length})</span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={scanningPrinters}
                  onClick={async () => {
                    playPosBeep('tap');
                    setScanningPrinters(true);
                    const res = await scanAllAvailablePrinters();
                    setDiscoveredPrinters(res.candidates);
                    setScanningPrinters(false);
                    if (res.candidates.length > 0) {
                      playPosBeep('scan');
                      showToast(`Found ${res.candidates.length} printer(s) ready to add.`);
                    } else {
                      showToast('Opening Printer Finder for System / USB / Wi-Fi IP setup...');
                      setShowAddPrinterModal(true);
                    }
                  }}
                  className="h-7 px-2.5 rounded-full btn-3d-emerald text-[11px] font-bold flex items-center gap-1"
                >
                  <Radar className={`h-3 w-3 ${scanningPrinters ? 'animate-spin' : ''}`} />
                  <span>{scanningPrinters ? 'Scanning...' : 'Find'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const sample = `${shop.name}\nPOS TEST PRINT\nActive Printer: ${printers.customerPrinter.label}\nOK`;
                    void dispatchThermalPrintJob(
                      printers.customerPrinter,
                      'test_print',
                      sample
                    ).then((res) => {
                      if (!res.ok) playPosBeep('error');
                      showToast(res.message);
                    });
                  }}
                  className="h-7 px-2.5 rounded-full btn-3d-surface text-[11px] font-bold"
                >
                  Test Print
                </button>
              </div>
            </div>

            {discoveredPrinters.length > 0 && (
              <div className="space-y-1 pt-1 border-t border-blue-200/70 dark:border-slate-800">
                <div className="text-[10px] font-bold text-emerald-700 dark:text-emerald-400">
                  Detected on Device ({discoveredPrinters.length})
                </div>
                {discoveredPrinters.map((c) => (
                  <div
                    key={c.id}
                    className="px-2.5 py-1.5 rounded-xl bg-white dark:bg-slate-950 border border-emerald-300/80 dark:border-emerald-800 flex items-center justify-between gap-2 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="font-bold text-slate-900 dark:text-white truncate">{c.label}</div>
                      <div className="text-[10px] text-slate-500 truncate">{c.note}</div>
                    </div>
                    {onSavePrinters && (
                      <button
                        type="button"
                        onClick={async () => {
                          let resolvedUsbName = c.usbDeviceName;
                          let resolvedVendorId = c.usbVendorId;
                          let resolvedProductId = c.usbProductId;

                          if (
                            c.source === 'android_usb' &&
                            typeof window !== 'undefined' &&
                            window.TrivoxAndroidPrinter
                          ) {
                            const pairRes = await discoverHardwarePrinter('usb', {
                              usbDeviceName: c.usbDeviceName,
                              usbVendorId: c.usbVendorId,
                              usbProductId: c.usbProductId,
                            });
                            if (!pairRes.ok) {
                              playPosBeep('error');
                              showToast(pairRes.message);
                              return;
                            }
                            resolvedUsbName = pairRes.usbDeviceName || resolvedUsbName;
                            resolvedVendorId = pairRes.usbVendorId || resolvedVendorId;
                            resolvedProductId = pairRes.usbProductId || resolvedProductId;
                          }

                          const profile: SavedPrinterProfile = {
                            id: `prt-${Date.now()}`,
                            label: c.label,
                            role: 'customer',
                            connectionType: c.connectionType,
                            paperWidth: '80mm',
                            escposCompat: isLegacyEscPosPrinter(c.label) ? 'legacy_safe' : undefined,
                            mode:
                              c.source === 'lan_tcp' || c.source === 'bridge' || c.source === 'os_spooler'
                                ? 'bridge'
                                : 'browser',
                            printerName: c.printerName,
                            bridgeUrl: c.ipAddress
                              ? `http://${c.ipAddress}:${c.port || 9100}`
                              : printers.customerPrinter.bridgeUrl,
                            ipAddress: c.ipAddress,
                            port: c.port,
                            usbDeviceName: resolvedUsbName,
                            usbVendorId: resolvedVendorId,
                            usbProductId: resolvedProductId,
                            autoPrintOnAction: true,
                            addedAt: new Date().toISOString(),
                          };
                          onSavePrinters(applySavedPrinterToSettings(printers, profile));
                          playPosBeep('add');
                          showToast(`Added & activated ${c.label} in POS!`);
                        }}
                        className="h-6 px-2.5 rounded-full btn-3d-emerald text-[10px] font-extrabold shrink-0"
                      >
                        Use
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}

            <div className="space-y-1.5">
              {savedPrinters.map((prt: SavedPrinterProfile) => {
                const isActive =
                  (prt.role === 'customer' && printers.customerPrinter.label === prt.label) ||
                  (prt.role === 'kot' && printers.kotPrinter.label === prt.label);
                return (
                  <button
                    key={prt.id}
                    type="button"
                    onClick={() => {
                      if (!onSavePrinters) return;
                      playPosBeep('add');
                      onSavePrinters(applySavedPrinterToSettings(printers, prt));
                      showToast(`Switched ${prt.role === 'customer' ? 'POS Bill' : 'KOT'} printer to ${prt.label}`);
                    }}
                    className={`w-full px-3 py-2 rounded-xl border text-left flex items-center justify-between gap-2 text-xs transition-colors ${
                      isActive
                        ? 'border-blue-500 bg-white dark:bg-slate-950 shadow-xs'
                        : 'border-slate-200/80 dark:border-slate-800 bg-white/75 dark:bg-slate-950/60 hover:border-blue-400'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="font-bold text-slate-900 dark:text-white truncate">{prt.label}</div>
                      <div className="text-[10px] text-slate-500 dark:text-slate-400 font-mono truncate">
                        {prt.role === 'customer' ? 'Bill' : 'KOT'} · {prt.connectionType.toUpperCase()} · {prt.paperWidth}
                      </div>
                    </div>
                    <span
                      className={`text-[10px] font-extrabold px-2 py-0.5 rounded-full shrink-0 ${
                        isActive
                          ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                          : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                      }`}
                    >
                      {isActive ? 'Active' : 'Select'}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Attached VIP Member Strip */}
        {attachedCustomer && !showCustomerPicker && (
          <div className="px-4 py-2 bg-emerald-50/85 dark:bg-emerald-950/45 border-b border-emerald-200/80 dark:border-emerald-900 flex items-center justify-between gap-2 shrink-0 text-xs">
            <div className="flex items-center gap-2 min-w-0">
              <Award className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
              <span className="font-bold text-slate-900 dark:text-white truncate">
                {attachedCustomer.name}
              </span>
              <span className="font-mono text-[11px] text-emerald-700 dark:text-emerald-300 font-semibold shrink-0">
                {attachedCustomer.loyaltyPoints} pts
              </span>
            </div>
            <button
              type="button"
              onClick={() => setAttachedCustomer(null)}
              className="h-7 px-2.5 rounded-full btn-3d-rose text-[11px] font-bold"
            >
              Detach
            </button>
          </div>
        )}

        {/* Quick VIP Customer Picker Drawer */}
        {showCustomerPicker && (
          <div className="p-3 bg-slate-50/90 dark:bg-slate-900/80 border-b border-slate-200/70 dark:border-slate-800 space-y-2 shrink-0">
            <div className="flex items-center justify-between text-xs font-bold text-slate-800 dark:text-slate-200">
              <span>Attach VIP Loyalty Customer</span>
              <button
                type="button"
                onClick={() => setShowCustomerPicker(false)}
                className="h-7 px-2.5 rounded-full btn-3d-surface text-[11px] font-bold"
              >
                Close
              </button>
            </div>
            <input
              type="search"
              placeholder="Search customer name or phone..."
              value={customerSearch}
              onChange={(e) => setCustomerSearch(e.target.value)}
              className="w-full h-9 rounded-full border border-slate-300/80 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 text-xs"
            />
            <div className="max-h-32 overflow-y-auto pos-scroll space-y-1">
              {customers
                .filter((c) => {
                  const q = customerSearch.trim().toLowerCase();
                  if (!q) return true;
                  return (
                    c.name.toLowerCase().includes(q) ||
                    c.phone.toLowerCase().includes(q)
                  );
                })
                .slice(0, 6)
                .map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => {
                      playPosBeep('add');
                      setAttachedCustomer(c);
                      setShowCustomerPicker(false);
                    }}
                    className="w-full px-3 py-1.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 hover:border-blue-500 flex items-center justify-between text-left text-xs"
                  >
                    <div className="min-w-0">
                      <div className="font-bold text-slate-900 dark:text-white truncate">{c.name}</div>
                      <div className="font-mono text-[10px] text-slate-500">{c.phone}</div>
                    </div>
                    <span className="font-mono text-[11px] font-extrabold text-emerald-600 dark:text-emerald-400 shrink-0">
                      {c.loyaltyPoints} pts
                    </span>
                  </button>
                ))}
            </div>
          </div>
        )}

        {/* Optional Ticket Note Input + 1-Tap Chips */}
        {showOrderNote && (
          <div className="px-4 py-2.5 bg-slate-50/80 dark:bg-slate-900/70 border-b border-slate-200/70 dark:border-slate-800 space-y-2 shrink-0">
            <input
              type="text"
              aria-label="Ticket order note"
              value={orderNote}
              onChange={(e) => setOrderNote(e.target.value)}
              placeholder="Ticket note (e.g. Rush order, allergy alert, extra cutlery)..."
              className="w-full h-9 rounded-full border border-slate-300/80 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 text-xs"
            />
            <div className="flex flex-wrap gap-1.5">
              {['Rush Order', 'Pack Separate', 'Extra Cutlery', 'Allergy Alert', 'Call on Arrival'].map((chip) => {
                const active = orderNote.toLowerCase().includes(chip.toLowerCase());
                return (
                  <button
                    key={chip}
                    type="button"
                    onClick={() => {
                      playPosBeep('tap');
                      setOrderNote((prev) => {
                        const trimmed = prev.trim();
                        if (!trimmed) return chip;
                        if (trimmed.toLowerCase().includes(chip.toLowerCase())) return prev;
                        return `${trimmed}, ${chip}`;
                      });
                    }}
                    className={`h-7 px-2.5 rounded-full text-[11px] font-bold ${
                      active ? 'btn-3d-primary' : 'btn-3d-surface'
                    }`}
                  >
                    + {chip}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Open Online & Held Orders Drawer */}
        {showHeldDrawer && (
          <div className="p-3 bg-amber-50/75 dark:bg-amber-950/35 border-b border-amber-200/80 dark:border-amber-900 space-y-2 max-h-64 overflow-y-auto pos-scroll shrink-0">
            <div className="flex items-center justify-between text-xs font-bold text-amber-900 dark:text-amber-300">
              <span>
                Open &amp; Held Orders ({openOnlineOrders.length + heldOrders.length})
              </span>
              <button
                type="button"
                onClick={() => setShowHeldDrawer(false)}
                className="h-7 px-2.5 rounded-full btn-3d-surface text-[11px] font-bold"
              >
                Close
              </button>
            </div>
            {openOnlineOrders.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[10px] font-extrabold uppercase tracking-wider text-blue-700 dark:text-blue-300">
                  Auto-Landed Website &amp; WhatsApp / Open Orders ({openOnlineOrders.length})
                </div>
                {openOnlineOrders.map((ord) => (
                  <button
                    key={ord.id}
                    type="button"
                    onClick={() => handleRecallHeld(ord)}
                    className="w-full p-2.5 rounded-2xl bg-white dark:bg-slate-900 border border-blue-200 dark:border-blue-800 hover:border-blue-500 flex items-center justify-between gap-2 text-left"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 text-xs font-bold text-slate-900 dark:text-white truncate">
                        <span>{ord.orderNumber}</span>
                        {ord.sourceChannel === 'whatsapp' && (
                          <span className="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300 text-[10px] font-extrabold uppercase">
                            WhatsApp
                          </span>
                        )}
                        {ord.sourceChannel === 'website' && (
                          <span className="px-1.5 py-0.5 rounded bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-300 text-[10px] font-extrabold uppercase">
                            Website
                          </span>
                        )}
                        <span className="text-slate-500 font-normal truncate">
                          {ord.customerName || ord.orderType.replace('_', ' ')}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        {ord.items.length} item(s) · {formatMoney(ord.grandTotal, shop.currency)}
                      </div>
                    </div>
                    <span className="font-mono text-xs font-bold text-blue-600 dark:text-blue-400 shrink-0">
                      Load / Bill
                    </span>
                  </button>
                ))}
              </div>
            )}
            {heldOrders.length === 0 && openOnlineOrders.length === 0 ? (
              <p className="text-xs text-amber-800 dark:text-amber-300">No open or held orders in queue.</p>
            ) : (
              heldOrders.map((h) => (
                <button
                  key={h.id}
                  type="button"
                  onClick={() => handleRecallHeld(h)}
                  className="w-full p-2.5 rounded-2xl bg-white dark:bg-slate-900 border border-amber-200 dark:border-amber-800 hover:border-blue-500 flex items-center justify-between text-left"
                >
                  <div>
                    <div className="text-xs font-bold text-slate-900 dark:text-white">
                      {h.orderNumber} · {h.orderType.replace('_', ' ')}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      {h.items.length} line items
                    </div>
                  </div>
                  <span className="font-mono text-xs font-bold text-blue-600 dark:text-blue-400">
                    Recall
                  </span>
                </button>
              ))
            )}
          </div>
        )}

        {/* Toast Feedback */}
        {toastMsg && (
          <div className="px-4 py-2 bg-emerald-50/90 dark:bg-emerald-950/60 border-b border-emerald-200 dark:border-emerald-800 text-xs font-semibold text-emerald-800 dark:text-emerald-300 shrink-0">
            {toastMsg}
          </div>
        )}

        {/* Quick Cooking Instruction Chips (apply to selected cart line) */}
        {cartItems.length > 0 && !isMartMode && (
          <div className="px-3 py-2 bg-slate-50/85 dark:bg-slate-900/75 border-b border-slate-200/70 dark:border-slate-800 space-y-1.5 shrink-0">
            <div className="flex items-center justify-between gap-2 text-[11px]">
              <span className="font-bold text-slate-700 dark:text-slate-200 flex items-center gap-1">
                <ChefHat className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
                <span>Cooking Instructions</span>
              </span>
              <span className="text-slate-500 dark:text-slate-400 truncate max-w-[180px]">
                {(() => {
                  const sel = selectedLineId ? cartItems.find((l) => l.lineId === selectedLineId) : undefined;
                  return sel ? `→ ${sel.name}` : 'Tap a cart line to select';
                })()}
              </span>
            </div>
            <div className="flex flex-wrap gap-1">
              {COOKING_CHIPS.map((chip) => {
                const sel = selectedLineId ? cartItems.find((l) => l.lineId === selectedLineId) : undefined;
                const active = Boolean(
                  sel?.kitchenNote &&
                    sel.kitchenNote
                      .split(',')
                      .some((p) => p.trim().toLowerCase() === chip.toLowerCase())
                );
                return (
                  <button
                    key={chip}
                    type="button"
                    aria-pressed={active}
                    onClick={() => toggleCookingChip(chip)}
                    className={`h-7 px-2.5 rounded-full text-[11px] font-bold transition-all ${
                      active ? 'btn-3d-primary' : 'btn-3d-surface'
                    }`}
                  >
                    {chip}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Scrollable Cart Lines */}
        <div className="flex-1 min-h-0 overflow-y-auto pos-scroll p-3 space-y-2.5">
          {cartItems.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center px-6 py-10 text-slate-400">
              <div className="h-14 w-14 rounded-full btn-3d-surface flex items-center justify-center mb-3">
                <ShoppingBag className="h-6 w-6 text-slate-400 dark:text-slate-500" />
              </div>
              <p className="text-sm font-bold text-slate-600 dark:text-slate-300">
                Order cart is empty
              </p>
              <p className="text-xs text-slate-400 mt-1">
                {isMartMode
                  ? 'Scan a product barcode or tap grocery items on the left to start checkout.'
                  : 'Tap 3D menu bubbles on the left or scan an SKU to start a Dine-In, Takeaway, or Delivery ticket.'}
              </p>
              {latestSettledOrder && (
                <button
                  type="button"
                  onClick={handleRepeatLastOrder}
                  className="mt-4 h-9 px-4 rounded-full btn-3d-surface text-xs font-bold flex items-center gap-1.5"
                >
                  <RotateCcw className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                  <span>Repeat Last Order ({latestSettledOrder.orderNumber})</span>
                </button>
              )}
            </div>
          ) : (
            cartItems.map((line) => {
              const lineTotals = computeItemLineTotals(line);
              const isSelected = selectedLineId === line.lineId;
              return (
                <div
                  key={line.lineId}
                  onClick={() => setSelectedLineId(line.lineId)}
                  className={`animate-cart-enter cursor-pointer rounded-[20px] border p-3 bg-white/85 dark:bg-slate-900/75 flex flex-col gap-2 shadow-xs transition-all ${
                    isSelected
                      ? 'border-blue-500 dark:border-blue-400 ring-2 ring-blue-500/35'
                      : 'border-slate-200/85 dark:border-slate-800'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-sm font-bold text-slate-900 dark:text-white truncate">
                        {line.name}
                      </div>
                      {(line.variantName || line.modifiers.length > 0 || line.kitchenNote || line.itemDiscount) && (
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                          {[
                            line.variantName,
                            ...line.modifiers.map((m) => `+${m.name}`),
                            line.itemDiscount
                              ? `Disc: ${line.itemDiscount.value}${
                                  line.itemDiscount.type === 'percent' ? '%' : ` ${shop.currency}`
                                }`
                              : '',
                            line.kitchenNote ? `Note: ${line.kitchenNote}` : '',
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </div>
                      )}
                    </div>
                    <div className="text-right shrink-0">
                      <div className="font-mono text-sm font-extrabold text-slate-900 dark:text-white">
                        {formatMoney(lineTotals.netLine, shop.currency)}
                      </div>
                      {lineTotals.itemDiscountAmount > 0 && (
                        <div className="font-mono text-[10px] text-emerald-600 dark:text-emerald-400">
                          -{formatMoney(lineTotals.itemDiscountAmount, shop.currency)}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        aria-label={`Decrease ${line.name}`}
                        onClick={() => updateLineQty(line.lineId, -1)}
                        className="h-9 w-9 rounded-full btn-3d-surface flex items-center justify-center"
                      >
                        <Minus className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        title="Tap to enter exact weight or quantity"
                        onClick={() => {
                          const catItem = menuItems.find((m) => m.id === line.menuItemId);
                          playPosBeep('tap');
                          setWeightInput(String(line.quantity));
                          setWeightPrompt({
                            mode: 'edit_line',
                            lineId: line.lineId,
                            label: line.name,
                            unit: catItem?.unit || 'pcs',
                            unitPrice: line.unitPrice,
                          });
                        }}
                        className="min-w-10 px-2 h-8 rounded-full hover:bg-slate-100 dark:hover:bg-slate-800 text-center font-mono text-sm font-extrabold text-slate-900 dark:text-white tabular-nums"
                      >
                        {line.quantity}
                        {(() => {
                          const catItem = menuItems.find((m) => m.id === line.menuItemId);
                          return catItem?.unit && catItem.unit !== 'pcs' ? ` ${catItem.unit}` : '';
                        })()}
                      </button>
                      <button
                        type="button"
                        aria-label={`Increase ${line.name}`}
                        onClick={() => updateLineQty(line.lineId, 1)}
                        className="h-9 w-9 rounded-full btn-3d-surface flex items-center justify-center"
                      >
                        <Plus className="h-4 w-4" />
                      </button>
                    </div>

                    <div className="flex items-center gap-2">
                      <span className="font-mono text-xs text-slate-500 dark:text-slate-400">
                        {formatMoney(line.unitPrice, shop.currency)} ea
                      </span>
                      <button
                        type="button"
                        aria-label={`Edit or discount ${line.name}`}
                        onClick={() => openLineEditor(line)}
                        className="h-8 px-3 rounded-full btn-3d-surface text-[11px] font-bold flex items-center gap-1"
                      >
                        <Edit3 className="h-3 w-3" />
                        <span>Edit</span>
                      </button>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Cart Footer: Discounts, Charges, Totals & 3D Bubble Action Controls */}
        <div className="p-4 border-t border-slate-200/70 dark:border-slate-800 bg-slate-50/75 dark:bg-slate-900/75 space-y-3 shrink-0">
          {showDiscountDrawer && (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl p-3 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-slate-800 dark:text-slate-200">
                  Bill Discount
                </span>
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    onClick={() => setDiscountInputType('percent')}
                    className={`h-8 px-3 rounded-full text-xs font-bold ${
                      discountInputType === 'percent' ? 'btn-3d-primary' : 'btn-3d-surface'
                    }`}
                  >
                    %
                  </button>
                  <button
                    type="button"
                    onClick={() => setDiscountInputType('fixed')}
                    className={`h-8 px-3 rounded-full text-xs font-bold ${
                      discountInputType === 'fixed' ? 'btn-3d-primary' : 'btn-3d-surface'
                    }`}
                  >
                    {shop.currency}
                  </button>
                </div>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {[5, 10, 15, 20].map((pct) => {
                  const locked = !canHighDiscount && pct > 10;
                  return (
                    <button
                      key={pct}
                      type="button"
                      disabled={locked}
                      onClick={() => {
                        playPosBeep('add');
                        setDiscountError('');
                        setBillDiscount({ type: 'percent', value: pct });
                        setShowDiscountDrawer(false);
                      }}
                      className="h-7 px-2.5 rounded-full btn-3d-surface text-[11px] font-mono font-bold"
                    >
                      {pct}%
                    </button>
                  );
                })}
                {billDiscount && (
                  <button
                    type="button"
                    onClick={() => {
                      playPosBeep('tap');
                      setBillDiscount(undefined);
                      setDiscountInputVal('');
                      setShowDiscountDrawer(false);
                    }}
                    className="h-7 px-2.5 rounded-full btn-3d-rose text-[11px] font-bold"
                  >
                    Clear
                  </button>
                )}
              </div>
              <div className="flex gap-2">
                <input
                  type="number"
                  min="0"
                  placeholder={discountInputType === 'percent' ? 'e.g. 10' : 'e.g. 250'}
                  value={discountInputVal}
                  onChange={(e) => setDiscountInputVal(e.target.value)}
                  className="flex-1 h-10 rounded-full border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 font-mono text-xs"
                />
                <button
                  type="button"
                  onClick={handleApplyBillDiscount}
                  className="h-10 px-4 rounded-full btn-3d-dark text-xs font-bold"
                >
                  Apply
                </button>
              </div>
              {discountError && <p className="text-[11px] text-rose-600 font-medium">{discountError}</p>}
            </div>
          )}

          <div className="space-y-1 text-xs">
            <div className="flex justify-between text-slate-600 dark:text-slate-400">
              <span>Subtotal</span>
              <span className="font-mono font-semibold">{formatMoney(totals.subtotal, shop.currency)}</span>
            </div>
            {totals.discountTotal > 0 && (
              <div className="flex justify-between text-emerald-700 dark:text-emerald-400">
                <span>Discount</span>
                <span className="font-mono font-semibold">
                  -{formatMoney(totals.discountTotal, shop.currency)}
                </span>
              </div>
            )}
            {orderType === 'dine_in' && (shop.serviceChargePercent || 0) > 0 && (
              <div className="flex justify-between items-center text-slate-600 dark:text-slate-400">
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={applyServiceCharge}
                    onChange={(e) => setApplyServiceCharge(e.target.checked)}
                    className="h-3.5 w-3.5 rounded"
                  />
                  <span>Service ({shop.serviceChargePercent}%)</span>
                </label>
                <span className="font-mono font-semibold">
                  {formatMoney(totals.serviceChargeAmount, shop.currency)}
                </span>
              </div>
            )}
            {orderType === 'delivery' && (
              <div className="flex justify-between items-center text-slate-600 dark:text-slate-400">
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={applyDeliveryFee}
                    onChange={(e) => setApplyDeliveryFee(e.target.checked)}
                    className="h-3.5 w-3.5 rounded"
                  />
                  <span>
                    Delivery Fee{deliveryInfo.riderName ? ` (${deliveryInfo.riderName})` : ''}
                  </span>
                </label>
                <span className="font-mono font-semibold tabular-nums">
                  {formatMoney(totals.deliveryFeeAmount, shop.currency)}
                </span>
              </div>
            )}
            <div className="flex justify-between text-slate-600 dark:text-slate-400">
              <span>
                Tax ({shop.taxRate}% {shop.taxMode})
              </span>
              <span className="font-mono font-semibold">{formatMoney(totals.taxTotal, shop.currency)}</span>
            </div>
            <div className="pt-2 border-t border-slate-200/80 dark:border-slate-700 flex justify-between items-baseline">
              <span className="text-sm font-extrabold text-slate-900 dark:text-white tracking-tight">
                Grand Total
              </span>
              <span
                key={totals.grandTotal}
                className="animate-total-bump font-mono text-2xl font-extrabold text-slate-900 dark:text-white tracking-tight tabular-nums"
              >
                {formatMoney(totals.grandTotal, shop.currency)}
              </span>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => {
                playPosBeep('tap');
                setShowDiscountDrawer((v) => !v);
              }}
              disabled={cartItems.length === 0}
              className="h-11 rounded-full btn-3d-surface text-xs font-bold flex items-center justify-center gap-1.5"
            >
              <Percent className="h-3.5 w-3.5" />
              <span>Discount</span>
            </button>
            <button
              type="button"
              onClick={handleHoldClick}
              disabled={cartItems.length === 0}
              className="h-11 rounded-full btn-3d-amber text-xs font-bold flex items-center justify-center gap-1.5"
            >
              <PauseCircle className="h-3.5 w-3.5" />
              <span>Hold</span>
            </button>
            {!isMartMode && (
              <>
                <button
                  type="button"
                  onClick={handleSendKotClick}
                  disabled={cartItems.length === 0}
                  className="h-11 rounded-full btn-3d-dark text-xs font-bold flex items-center justify-center gap-1.5"
                >
                  <ChefHat className="h-3.5 w-3.5" />
                  <span>Send KOT</span>
                </button>
                <button
                  type="button"
                  onClick={handleReprintKotClick}
                  disabled={cartItems.length === 0 || !loadedOrderId}
                  title="Print or reprint Kitchen KOT slip(s) for the current active ticket"
                  className="h-11 rounded-full btn-3d-surface text-xs font-bold flex items-center justify-center gap-1.5"
                >
                  <Printer className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                  <span>Reprint KOT</span>
                </button>
              </>
            )}
          </div>

          <div className="flex gap-2.5">
            {canSettle && cartItems.length > 0 && (
              <button
                type="button"
                title="Instant 1-Tap Exact Cash Settlement (F9)"
                onClick={handleFastCashSettle}
                className="h-13 px-4 rounded-full btn-3d-emerald text-xs font-extrabold flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <Banknote className="h-4 w-4" />
                <span>Fast Cash</span>
              </button>
            )}
            <button
              type="button"
              disabled={cartItems.length === 0 || !canSettle}
              onClick={() => {
                playPosBeep('tap');
                setShowSettleModal(true);
              }}
              className="h-13 flex-1 rounded-full btn-3d-primary text-sm font-extrabold flex items-center justify-center gap-2 whitespace-nowrap"
            >
              <CreditCard className="h-4 w-4" />
              <span>{canSettle ? 'Settle Bill' : 'Settlement Locked (Waiter Role)'}</span>
            </button>
          </div>
        </div>
      </aside>

      {/* Item-Level Edit & Discount Modal */}
      {editingLine && (
        <div className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-md flex items-center justify-center p-3 sm:p-4">
          <div className="glass-bubble-panel rounded-[28px] w-full max-w-md max-h-[92dvh] overflow-y-auto pos-scroll p-5 sm:p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-slate-200/70 dark:border-slate-800 pb-3">
              <div>
                <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">{editingLine.name}</h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Item-level discount &amp; kitchen instruction
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingLine(null)}
                className="h-9 w-9 rounded-full btn-3d-surface flex items-center justify-center"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-2">
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-300">
                Kitchen Note
              </label>
              <input
                type="text"
                value={lineNoteInput}
                onChange={(e) => setLineNoteInput(e.target.value)}
                placeholder="e.g. No garlic, well done, kids portion..."
                className="w-full h-11 rounded-2xl border border-slate-300/80 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 text-xs"
              />
              <div className="flex flex-wrap gap-1.5">
                {['Extra Spicy', 'No Onion/Garlic', 'Less Salt', 'Well Done', 'Sauce Separate'].map((chip) => {
                  const active = lineNoteInput.toLowerCase().includes(chip.toLowerCase());
                  return (
                    <button
                      key={chip}
                      type="button"
                      onClick={() => {
                        playPosBeep('tap');
                        setLineNoteInput((prev) => {
                          const trimmed = prev.trim();
                          if (!trimmed) return chip;
                          if (trimmed.toLowerCase().includes(chip.toLowerCase())) return prev;
                          return `${trimmed}, ${chip}`;
                        });
                      }}
                      className={`h-7 px-2.5 rounded-full text-[11px] font-bold ${
                        active ? 'btn-3d-primary' : 'btn-3d-surface'
                      }`}
                    >
                      + {chip}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-slate-700 dark:text-slate-300">
                  Item Discount
                </span>
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    onClick={() => setLineDiscType('percent')}
                    className={`h-8 px-3 rounded-full text-xs font-bold ${
                      lineDiscType === 'percent' ? 'btn-3d-primary' : 'btn-3d-surface'
                    }`}
                  >
                    %
                  </button>
                  <button
                    type="button"
                    onClick={() => setLineDiscType('fixed')}
                    className={`h-8 px-3 rounded-full text-xs font-bold ${
                      lineDiscType === 'fixed' ? 'btn-3d-primary' : 'btn-3d-surface'
                    }`}
                  >
                    {shop.currency}
                  </button>
                </div>
              </div>
              <input
                type="number"
                min="0"
                placeholder={lineDiscType === 'percent' ? 'e.g. 10%' : 'e.g. 150'}
                value={lineDiscVal}
                onChange={(e) => setLineDiscVal(e.target.value)}
                className="w-full h-11 rounded-2xl border border-slate-300/80 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 font-mono text-xs"
              />
              {lineDiscError && <p className="text-xs text-rose-600 font-medium">{lineDiscError}</p>}
            </div>

            <div className="flex flex-wrap justify-between gap-2 pt-2 border-t border-slate-200/70 dark:border-slate-800">
              <button
                type="button"
                onClick={() => {
                  setCartItems((prev) => prev.filter((l) => l.lineId !== editingLine.lineId));
                  setEditingLine(null);
                }}
                className="h-10 px-4 rounded-full btn-3d-rose text-xs font-bold"
              >
                Remove Line
              </button>
              <div className="flex gap-2">
                {canHighDiscount && (
                  <button
                    type="button"
                    onClick={() => saveLineEdits(true)}
                    className="h-10 px-4 rounded-full btn-3d-amber text-xs font-bold"
                  >
                    Comp Free
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => saveLineEdits(false)}
                  className="h-10 px-5 rounded-full btn-3d-primary text-xs font-bold"
                >
                  Save Line
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {customizingItem && (
        <VariantModifierModal
          item={customizingItem}
          currency={shop.currency}
          onClose={() => setCustomizingItem(null)}
          onConfirm={({ variant, modifiers, kitchenNote, quantity }) => {
            addLineToCart(
              customizingItem,
              variant?.name,
              modifiers,
              kitchenNote,
              quantity,
              variant?.priceOverride ?? customizingItem.price
            );
            setCustomizingItem(null);
          }}
        />
      )}

      {showSettleModal && (
        <SettleBillModal
          shop={shop}
          subtotal={totals.subtotal}
          discountTotal={totals.discountTotal}
          serviceChargeAmount={totals.serviceChargeAmount}
          deliveryFeeAmount={totals.deliveryFeeAmount}
          taxTotal={totals.taxTotal}
          grandTotalBeforeLoyalty={totals.grandTotal}
          customers={customers}
          initialPhone={attachedCustomer?.phone || (orderType === 'delivery' ? deliveryInfo.phone : '')}
          initialCustomerName={
            attachedCustomer?.name || (orderType === 'delivery' ? deliveryInfo.customerName : '')
          }
          onClose={() => setShowSettleModal(false)}
          onConfirmSettle={(payload) => {
            const settled = onSettleOrder({
              existingOrderId: loadedOrderId,
              orderType,
              tableId: orderType === 'dine_in' ? selectedTableId : undefined,
              guestCount: orderType === 'dine_in' ? guestCount : undefined,
              orderNote: orderNote.trim() || undefined,
              items: cartItems,
              billDiscount,
              serviceChargePercent: effectiveServicePct,
              deliveryFeeAmount: effectiveDeliveryFee,
              deliveryInfo: buildOrderDeliveryInfo(),
              ...payload,
            });
            setShowSettleModal(false);
            resetCart();
            const drawerCfg = printers.cashDrawer;
            const hasCash = payload.payments.some((p) => p.method === 'cash');
            const shouldKickDrawer = Boolean(
              drawerCfg?.enabled &&
                (drawerCfg.openOnAllSettlements ||
                  (drawerCfg.openOnCashSettlement !== false && hasCash))
            );
            const resolvedTextSize =
              printers.customerPrinter.receiptTextSize ?? printers.receiptTextSize ?? 'standard';
            const resolvedCols =
              printers.customerPrinter.paperWidth === '58mm'
                ? 32
                : resolvedTextSize === 'compact' || printers.customerPrinter.useFontB
                ? 48
                : 42;
            const receiptTxt = formatCustomerReceiptText(settled.order, shop, currentUser.name, resolvedCols);
            if (shouldRelayToCounter && onEnqueueRemotePrint) {
              void onEnqueueRemotePrint({
                jobType: 'customer_receipt',
                targetPrinter: 'customer',
                order: settled.order,
                textPayload: receiptTxt,
              }).then((res) => {
                if (!res.ok) playPosBeep('error');
                showToast(res.message);
              });
            } else if (printers.customerPrinter.autoPrintOnAction) {
              void dispatchThermalPrintJob(
                printers.customerPrinter,
                'customer_receipt',
                receiptTxt,
                {
                  order: settled.order,
                  shop,
                  cashierName: currentUser.name,
                  showQr: printers.showQrOnReceipt !== false,
                  showBarcode: printers.showBarcodeOnReceipt !== false,
                  textSize: resolvedTextSize,
                  useFontB: resolvedTextSize === 'compact' || printers.customerPrinter.useFontB,
                },
                { openCashDrawer: shouldKickDrawer, drawerPin: drawerCfg?.pin ?? 2 }
              ).then((res) => {
                if (!res.ok) playPosBeep('error');
                showToast(
                  res.ok
                    ? `Auto-printed to ${printers.customerPrinter.label}: ${res.message}`
                    : `Print failed: ${res.message}`
                );
              });
            } else if (shouldKickDrawer) {
              void dispatchCashDrawerKick(printers.customerPrinter, drawerCfg?.pin ?? 2);
            }
            setReceiptModalData({
              order: settled.order,
              tickets:
                settled.tickets.length > 0
                  ? settled.tickets
                  : kdsTickets.filter((t) => t.orderId === settled.order.id),
            });
          }}
        />
      )}

      {receiptModalData && (
        <ReceiptPreviewModal
          order={receiptModalData.order}
          tickets={receiptModalData.tickets}
          shop={shop}
          printers={printers}
          cashierName={currentUser.name}
          printStation={printStation}
          canRelayPrints={canRelayPrints}
          onSendRemotePrint={onEnqueueRemotePrint}
          onClose={() => setReceiptModalData(null)}
        />
      )}

      {showScannerModal && (
        <BarcodeScannerModal
          menuItems={menuItems}
          currency={shop.currency}
          mode="cart"
          onScanMatched={(item, quantity, rawCode) => {
            const isScale = /^(20|21)\d{11}$/.test(rawCode);
            handleBarcodeMatch(item, quantity, isScale);
          }}
          onCreateWithBarcode={
            canCreateProduct && onQuickCreateBarcodeProduct
              ? (barcode) => onQuickCreateBarcodeProduct(barcode)
              : undefined
          }
          onClose={() => setShowScannerModal(false)}
        />
      )}

      {/* Loose Weight / Exact Decimal Quantity Pad Modal */}
      {weightPrompt && (
        <div className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-md flex items-center justify-center p-3 sm:p-4">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const parsed = Math.round(Math.max(0.01, Number(weightInput) || 0) * 1000) / 1000;
              if (!Number.isFinite(parsed) || parsed <= 0) return;
              playPosBeep('add');
              if (weightPrompt.mode === 'add' && weightPrompt.item) {
                addLineToCart(weightPrompt.item, undefined, [], '', parsed);
              } else if (weightPrompt.mode === 'edit_line' && weightPrompt.lineId) {
                setCartItems((prev) =>
                  prev.map((l) => (l.lineId === weightPrompt.lineId ? { ...l, quantity: parsed } : l))
                );
              }
              setWeightPrompt(null);
            }}
            className="glass-bubble-panel rounded-[28px] w-full max-w-sm max-h-[92dvh] overflow-y-auto pos-scroll p-5 shadow-2xl space-y-4"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <div className="h-9 w-9 rounded-full btn-3d-primary flex items-center justify-center">
                  <Scale className="h-4 w-4" />
                </div>
                <div>
                  <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">
                    {weightPrompt.label}
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {formatMoney(weightPrompt.unitPrice, shop.currency)} / {weightPrompt.unit}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setWeightPrompt(null)}
                className="h-8 w-8 rounded-full btn-3d-surface flex items-center justify-center"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid grid-cols-4 gap-2">
              {[0.25, 0.5, 1, 1.5, 2, 2.5, 3, 5].map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => {
                    playPosBeep('tap');
                    setWeightInput(String(preset));
                  }}
                  className={`h-10 rounded-full font-mono text-xs font-bold ${
                    Number(weightInput) === preset ? 'btn-3d-primary' : 'btn-3d-surface'
                  }`}
                >
                  {preset} {weightPrompt.unit}
                </button>
              ))}
            </div>

            <div>
              <label
                htmlFor="weight-qty-input"
                className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1"
              >
                Exact Quantity ({weightPrompt.unit})
              </label>
              <input
                id="weight-qty-input"
                type="number"
                step="any"
                min="0.01"
                autoFocus
                value={weightInput}
                onChange={(e) => setWeightInput(e.target.value)}
                className="w-full h-12 rounded-2xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-4 font-mono text-lg font-extrabold text-slate-900 dark:text-white"
              />
            </div>

            <div className="flex items-center justify-between text-xs px-1">
              <span className="text-slate-500 dark:text-slate-400">Line Total</span>
              <span className="font-mono text-base font-extrabold text-blue-600 dark:text-blue-400 tabular-nums">
                {formatMoney((Number(weightInput) || 0) * weightPrompt.unitPrice, shop.currency)}
              </span>
            </div>

            <button
              type="submit"
              className="h-12 w-full rounded-full btn-3d-primary text-sm font-extrabold"
            >
              {weightPrompt.mode === 'add' ? 'Add Weighted Item' : 'Update Quantity'}
            </button>
          </form>
        </div>
      )}

      {/* Customer-Facing Counter Pole Display Mirror */}
      {showCustomerDisplay && (
        <div className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-md flex items-center justify-center p-3 sm:p-4">
          <div className="w-full max-w-2xl rounded-[32px] bg-slate-950 text-white border border-slate-800 shadow-2xl overflow-hidden flex flex-col max-h-[92dvh]">
            <div className="px-5 sm:px-6 py-4 sm:py-5 border-b border-slate-800 flex items-center justify-between">
              <div className="flex items-center gap-3.5">
                {shop.logoDataUrl && (
                  <img
                    src={shop.logoDataUrl}
                    alt={`${shop.name} logo`}
                    className="h-11 w-11 rounded-xl object-contain bg-white p-0.5 shrink-0"
                  />
                )}
                <div>
                  <div className="text-xs font-bold text-blue-400">Customer Counter Display</div>
                  <h3 className="text-xl font-extrabold tracking-tight">{shop.name}</h3>
                  <p className="text-xs text-slate-400">
                    {shop.branch} · {attachedCustomer ? `Welcome back, ${attachedCustomer.name}` : 'Thank you for shopping with us'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowCustomerDisplay(false)}
                aria-label="Close customer display"
                className="h-10 w-10 rounded-full bg-slate-900 border border-slate-700 text-slate-300 hover:text-white flex items-center justify-center"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto pos-scroll p-6 space-y-2.5">
              {cartItems.length === 0 ? (
                <div className="py-16 text-center text-slate-400">
                  <Monitor className="h-10 w-10 mx-auto mb-3 text-slate-600" />
                  <p className="text-base font-bold text-slate-200">Ready for Next Customer</p>
                  <p className="text-xs mt-1">Items scanned at the register will appear live on this display.</p>
                </div>
              ) : (
                cartItems.map((line) => {
                  const lt = computeItemLineTotals(line);
                  return (
                    <div
                      key={line.lineId}
                      className="flex items-center justify-between gap-4 py-2.5 border-b border-slate-800/80 last:border-0"
                    >
                      <div>
                        <div className="text-base font-bold text-white">{line.name}</div>
                        <div className="font-mono text-xs text-slate-400">
                          {line.quantity} × {formatMoney(line.unitPrice, shop.currency)}
                        </div>
                      </div>
                      <div className="font-mono text-lg font-extrabold text-emerald-400 tabular-nums">
                        {formatMoney(lt.netLine, shop.currency)}
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            <div className="px-6 py-5 bg-slate-900/90 border-t border-slate-800 flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-center gap-4">
                <div className="p-1.5 rounded-xl bg-white shrink-0">
                  <ReceiptQrSvg value={buildShopWebsiteUrl(shop)} size={68} className="border-0 rounded-sm" />
                </div>
                <div className="space-y-1 text-xs text-slate-400">
                  <div className="text-[11px] font-bold text-blue-400 flex items-center gap-1">
                    <QrCode className="h-3.5 w-3.5" />
                    <span>Scan QR to Visit Our Website</span>
                  </div>
                  <div>Subtotal: <span className="font-mono text-slate-200">{formatMoney(totals.subtotal, shop.currency)}</span></div>
                  {totals.discountTotal > 0 && (
                    <div className="text-emerald-400">
                      You Saved: <span className="font-mono font-bold">{formatMoney(totals.discountTotal, shop.currency)}</span>
                    </div>
                  )}
                  <div>Tax ({shop.taxRate}% {shop.taxMode}): <span className="font-mono text-slate-200">{formatMoney(totals.taxTotal, shop.currency)}</span></div>
                </div>
              </div>
              <div className="text-right">
                <div className="text-xs font-semibold text-slate-400">Total Payable</div>
                <div className="font-mono text-4xl font-extrabold text-white tabular-nums">
                  {formatMoney(totals.grandTotal, shop.currency)}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Keyboard Shortcuts Reference Modal */}
      {showShortcutsModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-md flex items-center justify-center p-3 sm:p-4">
          <div className="glass-bubble-panel rounded-[28px] w-full max-w-md max-h-[92dvh] overflow-y-auto pos-scroll p-5 sm:p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-slate-200/70 dark:border-slate-800 pb-3">
              <div className="flex items-center gap-2">
                <Keyboard className="h-5 w-5 text-blue-600 dark:text-blue-400" />
                <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">
                  POS Counter Hotkeys
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setShowShortcutsModal(false)}
                className="h-8 w-8 rounded-full btn-3d-surface flex items-center justify-center"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-2 text-xs">
              {[
                { key: '/', desc: 'Focus barcode / item search bar' },
                { key: 'F2', desc: 'Open live camera & USB barcode scanner' },
                { key: 'F4', desc: 'Toggle Price & Stock Check inspector' },
                { key: 'F8', desc: 'Place current order on Hold queue' },
                { key: 'F9', desc: 'Instant Fast Cash 1-tap settlement' },
                { key: 'F10', desc: 'Open Settle Bill & Split Tender modal' },
                { key: 'F12', desc: 'Reopen or reprint last settled bill' },
                { key: 'Esc', desc: 'Close active overlay or modal' },
              ].map((s) => (
                <div
                  key={s.key}
                  className="flex items-center justify-between py-2 border-b border-slate-100 dark:border-slate-800 last:border-0"
                >
                  <span className="text-slate-700 dark:text-slate-300 font-medium">{s.desc}</span>
                  <kbd className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 font-mono font-bold text-slate-900 dark:text-white">
                    {s.key}
                  </kbd>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {showAddPrinterModal && onSavePrinters && (
        <QuickAddPrinterModal
          shopName={shop.name}
          printers={printers}
          onSavePrinters={(next) => {
            onSavePrinters(next);
            setShowPrinterDrawer(true);
            showToast(`Added printer: ${next.customerPrinter.label}`);
          }}
          onClose={() => setShowAddPrinterModal(false)}
        />
      )}

      {/* Today's Shift Bills Modal (Shows ONLY Active Shift Bills; 0 after Shift Close) */}
      {showTodayBillsModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-md flex items-center justify-center p-3 sm:p-4">
          <div className="glass-bubble-panel rounded-[28px] w-full max-w-2xl max-h-[92dvh] flex flex-col p-4 sm:p-5 shadow-2xl space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/70 dark:border-slate-800 pb-3 shrink-0">
              <div>
                <h3 className="text-base font-extrabold text-slate-900 dark:text-white">
                  Today&apos;s Active Shift Bills ({todaySummary.billCount})
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {todaySummary.isShiftOpen
                    ? `Business Day ${todaySummary.businessDateKey} · ${
                        todaySummary.activeShift?.shiftLabel || 'Active Shift'
                      } · Resets automatically to 0 when shift ends`
                    : 'Shift Closed · Today Bill has been reset to 0'}
                </p>
              </div>
              <div className="flex items-center gap-2">
                {todaySummary.isShiftOpen && todaySummary.billCount > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      const cols = printers.customerPrinter.paperWidth === '58mm' ? 32 : 42;
                      const txt = formatTodayBillsSummaryText(shop, todaySummary, cols);
                      if (shouldRelayToCounter && onEnqueueRemotePrint) {
                        void onEnqueueRemotePrint({
                          jobType: 'delivery_slip',
                          targetPrinter: 'customer',
                          textPayload: txt,
                        }).then((r) => showToast(r.message));
                      } else {
                        void dispatchThermalPrintJob(
                          printers.customerPrinter,
                          'customer_receipt',
                          txt
                        ).then((r) => showToast(r.message));
                      }
                    }}
                    className="h-9 px-3 rounded-full btn-3d-primary text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0"
                  >
                    <Printer className="h-3.5 w-3.5" />
                    <span>Print Today Summary</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setShowTodayBillsModal(false)}
                  className="h-9 w-9 rounded-full btn-3d-surface flex items-center justify-center"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 shrink-0">
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/70 px-3 py-2">
                <div className="text-[11px] text-slate-500">Today Bills</div>
                <div className="font-mono text-base font-extrabold text-slate-900 dark:text-white tabular-nums">
                  {todaySummary.billCount}
                </div>
              </div>
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/70 px-3 py-2">
                <div className="text-[11px] text-slate-500">Today Revenue</div>
                <div className="font-mono text-base font-extrabold text-blue-700 dark:text-blue-400 tabular-nums">
                  {formatMoney(todaySummary.totalRevenue, shop.currency)}
                </div>
              </div>
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/70 px-3 py-2">
                <div className="text-[11px] text-slate-500">Cash Total</div>
                <div className="font-mono text-base font-extrabold text-emerald-700 dark:text-emerald-400 tabular-nums">
                  {formatMoney(todaySummary.cashTotal, shop.currency)}
                </div>
              </div>
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/70 px-3 py-2">
                <div className="text-[11px] text-slate-500">Digital / Delivery</div>
                <div className="font-mono text-base font-extrabold text-slate-900 dark:text-white tabular-nums">
                  {formatMoney(todaySummary.digitalTotal, shop.currency)}
                </div>
              </div>
            </div>

            {todaySummary.isShiftOpen && (
              <div className="flex items-center gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-900 w-fit shrink-0">
                {(['all', 'dine_in', 'takeaway', 'delivery'] as const).map((ch) => (
                  <button
                    key={ch}
                    type="button"
                    onClick={() => setTodayBillsChannelFilter(ch)}
                    className={`h-8 px-3 rounded-lg text-xs font-bold capitalize whitespace-nowrap shrink-0 ${
                      todayBillsChannelFilter === ch
                        ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    {ch === 'all' ? 'All Bills' : ch.replace('_', ' ')}
                  </button>
                ))}
              </div>
            )}

            <div className="flex-1 overflow-y-auto pos-scroll space-y-2 pr-1">
              {!todaySummary.isShiftOpen ? (
                <div className="py-10 text-center space-y-3">
                  <p className="text-sm font-bold text-slate-700 dark:text-slate-200">
                    Shift Ended · Today Bill is 0
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400 max-w-sm mx-auto">
                    Previous shift bills remain archived in Orders &amp; Analytics. Open a new shift to begin a fresh Today Bill counter.
                  </p>
                  {onQuickOpenShift && (
                    <button
                      type="button"
                      onClick={() => {
                        setShowTodayBillsModal(false);
                        setShowQuickOpenShiftModal(true);
                      }}
                      className="h-10 px-5 rounded-full btn-3d-emerald text-xs font-bold"
                    >
                      Open New Shift Now
                    </button>
                  )}
                </div>
              ) : (
                (() => {
                  const list = todaySummary.todayOrders.filter((o) =>
                    todayBillsChannelFilter === 'all' ? true : o.orderType === todayBillsChannelFilter
                  );
                  if (list.length === 0) {
                    return (
                      <div className="py-10 text-center text-xs text-slate-400">
                        No settled bills yet in this shift.
                      </div>
                    );
                  }
                  return list.map((ord) => (
                    <div
                      key={ord.id}
                      className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white/80 dark:bg-slate-900/70 p-3 flex flex-wrap items-center justify-between gap-2 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="font-mono font-bold text-slate-900 dark:text-white">
                          {ord.orderNumber} #{String(ord.tokenNumber).padStart(3, '0')} ·{' '}
                          <span className="capitalize font-sans">{ord.orderType.replace('_', ' ')}</span>
                          {ord.tableName ? ` (${ord.tableName})` : ''}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                          {new Date(ord.settledAt || ord.createdAt).toLocaleTimeString([], {
                            hour: '2-digit',
                            minute: '2-digit',
                          })}{' '}
                          · {ord.customerName || ord.deliveryInfo?.customerName || ord.createdByName}
                          {ord.deliveryInfo?.riderName ? ` · Rider: ${ord.deliveryInfo.riderName}` : ''} ·{' '}
                          {ord.payments.map((p) => p.method.toUpperCase()).join(' + ')}
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="font-mono text-sm font-extrabold text-slate-900 dark:text-white tabular-nums">
                          {formatMoney(ord.grandTotal, shop.currency)}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setShowTodayBillsModal(false);
                            setReceiptModalData({
                              order: ord,
                              tickets: kdsTickets.filter((t) => t.orderId === ord.id),
                            });
                          }}
                          className="h-8 px-3 rounded-full btn-3d-surface text-[11px] font-bold flex items-center gap-1 whitespace-nowrap shrink-0"
                        >
                          <Printer className="h-3 w-3 text-blue-600 dark:text-blue-400" />
                          <span>Bill</span>
                        </button>
                      </div>
                    </div>
                  ));
                })()
              )}
            </div>
          </div>
        </div>
      )}

      {/* Quick Open Shift Modal directly inside POS */}
      {showQuickOpenShiftModal && onQuickOpenShift && (
        <div className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-md flex items-center justify-center p-4">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              playPosBeep('settle');
              const flt = Math.max(0, Number(quickShiftFloat) || 0);
              onQuickOpenShift(
                flt,
                { cash: flt, bank: 0, card: 0, online: 0 },
                quickShiftNote.trim() || undefined,
                { shiftLabel: quickShiftLabel, registerName: 'Counter 1' }
              );
              setShowQuickOpenShiftModal(false);
              setQuickShiftNote('');
              showToast(`Opened ${quickShiftLabel} with ${formatMoney(flt, shop.currency)} float.`);
            }}
            className="glass-bubble-panel rounded-[28px] w-full max-w-md max-h-[92dvh] overflow-y-auto pos-scroll p-5 shadow-2xl space-y-4"
          >
            <div className="flex items-center justify-between border-b border-slate-200/70 dark:border-slate-800 pb-3">
              <div>
                <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">
                  Quick Open Shift
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Starts a fresh Today Bill counter from 0
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowQuickOpenShiftModal(false)}
                className="h-8 w-8 rounded-full btn-3d-surface flex items-center justify-center"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {['Morning Shift', 'Evening Shift', 'Night Shift', 'Full Day'].map((lbl) => (
                <button
                  key={lbl}
                  type="button"
                  onClick={() => setQuickShiftLabel(lbl)}
                  className={`h-8 px-3 rounded-lg text-xs font-bold whitespace-nowrap shrink-0 ${
                    quickShiftLabel === lbl ? 'btn-3d-primary' : 'btn-3d-surface'
                  }`}
                >
                  {lbl.replace(' Shift', '')}
                </button>
              ))}
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                Opening Cash Float ({shop.currency})
              </label>
              <input
                type="number"
                min="0"
                required
                value={quickShiftFloat}
                onChange={(e) => setQuickShiftFloat(e.target.value)}
                className="w-full h-11 rounded-2xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 font-mono text-base font-extrabold text-slate-900 dark:text-white tabular-nums"
              />
              <div className="flex flex-wrap gap-1.5 mt-2">
                {[0, 5000, 10000, 15000, 20000].map((v) => (
                  <button
                    key={v}
                    type="button"
                    onClick={() => setQuickShiftFloat(String(v))}
                    className={`h-7 px-2.5 rounded-lg font-mono text-[11px] font-bold ${
                      Number(quickShiftFloat) === v ? 'btn-3d-primary' : 'btn-3d-surface'
                    }`}
                  >
                    {v === 0 ? '0' : formatMoney(v, shop.currency)}
                  </button>
                ))}
              </div>
            </div>

            <input
              type="text"
              placeholder="Opening note (optional)"
              value={quickShiftNote}
              onChange={(e) => setQuickShiftNote(e.target.value)}
              className="w-full h-10 rounded-2xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs text-slate-900 dark:text-white"
            />

            <button
              type="submit"
              className="h-11 w-full rounded-full btn-3d-emerald text-xs font-extrabold"
            >
              Open Shift &amp; Start Today Bill
            </button>
          </form>
        </div>
      )}

      {/* Custom / Misc Item Open-Price Modal */}
      {showMiscItemModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-md flex items-center justify-center p-4">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const cleanName = miscItemName.trim();
              const price = Math.max(0, Number(miscItemPrice) || 0);
              const qty = Math.max(0.01, Number(miscItemQty) || 1);
              if (!cleanName || price <= 0) return;
              playPosBeep('add');
              setCartItems((prev) => [
                ...prev,
                {
                  lineId: `misc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                  menuItemId: `misc-${Date.now()}`,
                  name: cleanName,
                  categoryId: categories[0]?.id || 'cat-misc',
                  kotStation: categories[0]?.kotStation || 'hot_kitchen',
                  quantity: qty,
                  unitPrice: price,
                  modifiers: [],
                },
              ]);
              setShowMiscItemModal(false);
              showToast(`Added custom item: ${cleanName}`);
            }}
            className="glass-bubble-panel rounded-[28px] w-full max-w-sm max-h-[92dvh] overflow-y-auto pos-scroll p-5 shadow-2xl space-y-4"
          >
            <div className="flex items-center justify-between border-b border-slate-200/70 dark:border-slate-800 pb-3">
              <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">
                Add Custom / Open-Price Item
              </h3>
              <button
                type="button"
                onClick={() => setShowMiscItemModal(false)}
                className="h-8 w-8 rounded-full btn-3d-surface flex items-center justify-center"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                Item / Charge Name *
              </label>
              <input
                type="text"
                required
                autoFocus
                placeholder="e.g. Custom Cake, Extra Sauce Box, Catering Charge"
                value={miscItemName}
                onChange={(e) => setMiscItemName(e.target.value)}
                className="w-full h-10 rounded-2xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs text-slate-900 dark:text-white"
              />
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  Unit Price ({shop.currency}) *
                </label>
                <input
                  type="number"
                  min="1"
                  step="any"
                  required
                  value={miscItemPrice}
                  onChange={(e) => setMiscItemPrice(e.target.value)}
                  className="w-full h-10 rounded-2xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 font-mono text-sm font-bold text-slate-900 dark:text-white tabular-nums"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  Qty
                </label>
                <input
                  type="number"
                  min="0.01"
                  step="any"
                  required
                  value={miscItemQty}
                  onChange={(e) => setMiscItemQty(e.target.value)}
                  className="w-full h-10 rounded-2xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 font-mono text-sm font-bold text-slate-900 dark:text-white tabular-nums"
                />
              </div>
            </div>
            <button
              type="submit"
              className="h-11 w-full rounded-full btn-3d-primary text-xs font-extrabold"
            >
              Add to Ticket
            </button>
          </form>
        </div>
      )}
    </div>
  );
};
