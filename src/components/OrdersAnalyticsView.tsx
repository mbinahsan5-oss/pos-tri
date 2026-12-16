import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Award,
  BarChart3,
  Bike,
  Calendar,
  CalendarRange,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Download,
  Eye,
  FileSpreadsheet,
  Filter,
  MessageCircle,
  Phone,
  Printer,
  RotateCcw,
  Search,
  Sparkles,
  TrendingUp,
  Undo2,
  Users,
  Wallet,
  X,
  XCircle,
} from 'lucide-react';
import type {
  Category,
  DeliveryDispatchStatus,
  DeliveryInfo,
  ExpenseEntry,
  KdsTicket,
  MenuItem,
  Order,
  OrderItem,
  OrderStatus,
  OrderType,
  PaymentMethod,
  PrintStationConfig,
  PrinterSettings,
  RemotePrintJobType,
  ShiftSession,
  ShopConfig,
  StaffUser,
} from '../types/pos';
import {
  computeCustomRangeBreakdown,
  computeDailyExecutiveComparison,
  computeDeliveryAnalytics,
  computeItemLineTotals,
  computeSalesAnalytics,
  type DeliveryRiderStats,
  filterRecordsByDateRange,
  formatDeliveryAnalyticsReportText,
  formatDeliveryDispatchSlipText,
  formatDeliveryRiderSettlementSlipText,
  formatMoney,
  formatOrdersCsv,
  formatRiderManifestThermalText,
  getBusinessDateKey,
  getBusinessDayWindowLabel,
  getPreviousBusinessDateKey,
  hasPermission,
  parseBusinessDateBounds,
  roundMoney,
  toLocalDateKey,
} from '../core/posEngine';
import { exportTextFileWithAndroidSupport } from '../services/backupService';
import { exportFullReportWorkbook } from '../services/excelExportService';
import { dispatchThermalPrintJob } from '../services/printerService';
import { playPosBeep } from '../services/soundService';
import { ReceiptPreviewModal } from './ReceiptPreviewModal';
import { A4ReportPreviewModal } from './A4ReportPreviewModal';

interface OrdersAnalyticsViewProps {
  shop: ShopConfig;
  currentUser: StaffUser;
  orders: Order[];
  shifts: ShiftSession[];
  expenses: ExpenseEntry[];
  categories: Category[];
  menuItems: MenuItem[];
  kdsTickets: KdsTicket[];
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
  onVoidOrder: (orderId: string, reason: string) => void;
  onRefundOrder?: (
    orderId: string,
    opts: { reason: string; method: PaymentMethod; restock: boolean }
  ) => { ok: boolean; message: string };
  onUpdateDeliveryInfo?: (orderId: string, patch: Partial<DeliveryInfo>) => void;
  onSettleRiderCod?: (
    riderName: string
  ) => { ok: boolean; count: number; totalAmount: number; message: string };
  onReorderOrder?: (items: OrderItem[]) => void;
}

type DateRangeFilter = 'today' | 'yesterday' | 'week' | '30d' | 'all' | 'custom';
type ChartViewMode = 'auto' | 'daily' | 'hourly';
type RankingTab = 'items' | 'staff';

function shiftBusinessDays(baseKey: string, daysOffset: number): string {
  const [y, m, d] = baseKey.split('-').map(Number);
  if (!y || !m || !d) {
    const dt = new Date();
    dt.setDate(dt.getDate() + daysOffset);
    return toLocalDateKey(dt);
  }
  return toLocalDateKey(new Date(y, m - 1, d + daysOffset));
}

export const OrdersAnalyticsView: React.FC<OrdersAnalyticsViewProps> = ({
  shop,
  currentUser,
  orders,
  shifts,
  expenses,
  categories,
  menuItems,
  kdsTickets,
  printers,
  printStation,
  canRelayPrints,
  onEnqueueRemotePrint,
  onVoidOrder,
  onRefundOrder,
  onUpdateDeliveryInfo,
  onSettleRiderCod,
  onReorderOrder,
}) => {
  const [riderBanner, setRiderBanner] = useState<string>('');
  const todayStr = getBusinessDateKey(new Date(), shop);
  const yesterdayDateStr = getPreviousBusinessDateKey(todayStr);
  const [search, setSearch] = useState('');
  const [dateRange, setDateRange] = useState<DateRangeFilter>('today');
  const [customStartDate, setCustomStartDate] = useState<string>(() => shiftBusinessDays(todayStr, -6));
  const [customEndDate, setCustomEndDate] = useState<string>(() => todayStr);
  const [chartMode, setChartMode] = useState<ChartViewMode>('auto');
  const [rankingTab, setRankingTab] = useState<RankingTab>('items');
  const [statusFilter, setStatusFilter] = useState<'all' | OrderStatus>('all');
  const [typeFilter, setTypeFilter] = useState<'all' | OrderType>('all');
  const [paymentFilter, setPaymentFilter] = useState<'all' | 'cash' | 'card' | 'bank' | 'online'>('all');
  const [riderFilter, setRiderFilter] = useState<string>('all');
  const [delivDispatchFilter, setDelivDispatchFilter] = useState<'all' | DeliveryDispatchStatus>('all');
  const [delivCodFilter, setDelivCodFilter] = useState<
    'all' | 'unsettled_cod' | 'settled_cod' | 'digital'
  >('all');
  const [delivZoneFilter, setDelivZoneFilter] = useState<string>('all');
  const [delivSearch, setDelivSearch] = useState<string>('');
  const [expandedRider, setExpandedRider] = useState<string | null>(null);
  const [dayPreviewOpen, setDayPreviewOpen] = useState(false);
  const [dayPreviewDate, setDayPreviewDate] = useState<string>(() => todayStr);
  const [showA4Modal, setShowA4Modal] = useState(false);
  const [a4InitialSheet, setA4InitialSheet] = useState<'summary' | 'ledger' | 'shifts' | 'inventory' | 'delivery'>('summary');
  const [deliveryFeedback, setDeliveryFeedback] = useState('');
  const [dayPreviewFeedback, setDayPreviewFeedback] = useState('');
  const [exportingExcel, setExportingExcel] = useState(false);
  const [reprintTarget, setReprintTarget] = useState<{
    order: Order;
    tickets: KdsTicket[];
  } | null>(null);
  const [voidTarget, setVoidTarget] = useState<Order | null>(null);
  const [voidReason, setVoidReason] = useState('');
  const [refundTarget, setRefundTarget] = useState<Order | null>(null);
  const [refundReason, setRefundReason] = useState('');
  const [refundMethod, setRefundMethod] = useState<PaymentMethod>('cash');
  const [refundRestock, setRefundRestock] = useState(true);
  const [refundError, setRefundError] = useState('');
  const [refundFeedback, setRefundFeedback] = useState('');

  const canVoid = hasPermission(currentUser.role, 'pos_void_order');

  const { activeStartStr, activeEndStr, periodLabel, isMultiDay } = useMemo(() => {
    const yesterdayStr = getPreviousBusinessDateKey(todayStr);
    const weekAgoStr = shiftBusinessDays(todayStr, -6);
    const monthAgoStr = shiftBusinessDays(todayStr, -29);

    if (dateRange === 'today') {
      return {
        activeStartStr: todayStr,
        activeEndStr: todayStr,
        periodLabel: `Today (${todayStr})`,
        isMultiDay: false,
      };
    }
    if (dateRange === 'yesterday') {
      return {
        activeStartStr: yesterdayStr,
        activeEndStr: yesterdayStr,
        periodLabel: `Yesterday (${yesterdayStr})`,
        isMultiDay: false,
      };
    }
    if (dateRange === 'week') {
      return {
        activeStartStr: weekAgoStr,
        activeEndStr: todayStr,
        periodLabel: `Last 7 Days (${weekAgoStr} to ${todayStr})`,
        isMultiDay: true,
      };
    }
    if (dateRange === '30d') {
      return {
        activeStartStr: monthAgoStr,
        activeEndStr: todayStr,
        periodLabel: `Last 30 Days (${monthAgoStr} to ${todayStr})`,
        isMultiDay: true,
      };
    }
    if (dateRange === 'custom') {
      const s = customStartDate || todayStr;
      const e = customEndDate || todayStr;
      const [normStart, normEnd] = s <= e ? [s, e] : [e, s];
      return {
        activeStartStr: normStart,
        activeEndStr: normEnd,
        periodLabel:
          normStart === normEnd
            ? `Custom Date (${normStart})`
            : `Custom Range (${normStart} to ${normEnd})`,
        isMultiDay: normStart !== normEnd,
      };
    }
    return {
      activeStartStr: undefined,
      activeEndStr: undefined,
      periodLabel: 'All Recorded History',
      isMultiDay: true,
    };
  }, [dateRange, customStartDate, customEndDate, todayStr]);

  const ordersInRange = useMemo(
    () =>
      filterRecordsByDateRange(
        orders,
        (o) => o.settledAt || o.createdAt,
        activeStartStr,
        activeEndStr,
        shop
      ),
    [orders, activeStartStr, activeEndStr, shop]
  );

  const expensesInRange = useMemo(
    () => filterRecordsByDateRange(expenses, (e) => e.createdAt, activeStartStr, activeEndStr, shop),
    [expenses, activeStartStr, activeEndStr, shop]
  );

  const shiftsInRange = useMemo(() => {
    if (!activeStartStr && !activeEndStr) return shifts;
    const { startMs, endMs } = parseBusinessDateBounds(activeStartStr, activeEndStr, shop);
    return shifts.filter((sh) => {
      const opened = new Date(sh.openedAt).getTime();
      const closed = sh.closedAt ? new Date(sh.closedAt).getTime() : Date.now();
      return (endMs === null || opened <= endMs) && (startMs === null || closed >= startMs);
    });
  }, [shifts, activeStartStr, activeEndStr, shop]);

  const analytics = useMemo(() => computeSalesAnalytics(ordersInRange), [ordersInRange]);
  const deliveryAnalytics = useMemo(() => computeDeliveryAnalytics(ordersInRange), [ordersInRange]);

  const deliveryZones = useMemo(() => {
    const zones = new Set<string>();
    for (const o of ordersInRange) {
      if (o.orderType !== 'delivery') continue;
      const z = (o.deliveryInfo?.zone || '').trim();
      if (z) zones.add(z);
    }
    return Array.from(zones).sort((a, b) => a.localeCompare(b));
  }, [ordersInRange]);

  const hasActiveDeliveryFilters = Boolean(
    riderFilter !== 'all' ||
      delivDispatchFilter !== 'all' ||
      delivCodFilter !== 'all' ||
      delivZoneFilter !== 'all' ||
      delivSearch.trim()
  );

  const filteredDeliveryOrders = useMemo(() => {
    const q = delivSearch.trim().toLowerCase();
    return ordersInRange.filter((o) => {
      if (o.orderType !== 'delivery') return false;
      const rName = (o.deliveryInfo?.riderName || '').trim() || 'Unassigned';
      if (riderFilter !== 'all' && rName !== riderFilter) return false;

      const dispatchSt: DeliveryDispatchStatus =
        o.deliveryInfo?.dispatchStatus || (o.status === 'settled' ? 'delivered' : 'pending');
      if (delivDispatchFilter !== 'all' && dispatchSt !== delivDispatchFilter) return false;

      const zoneVal = (o.deliveryInfo?.zone || '').trim();
      if (delivZoneFilter !== 'all' && zoneVal !== delivZoneFilter) return false;

      if (delivCodFilter !== 'all') {
        const cashAmt = Math.max(
          0,
          o.payments.filter((p) => p.method === 'cash').reduce((s, p) => s + p.amount, 0) -
            o.changeDue
        );
        const digitalAmt = o.payments
          .filter((p) => p.method !== 'cash')
          .reduce((s, p) => s + p.amount, 0);
        const isCodOrder = o.status !== 'settled' || cashAmt > 0 || digitalAmt === 0;
        if (delivCodFilter === 'unsettled_cod' && (!isCodOrder || o.deliveryInfo?.codSettled)) {
          return false;
        }
        if (delivCodFilter === 'settled_cod' && (!isCodOrder || !o.deliveryInfo?.codSettled)) {
          return false;
        }
        if (delivCodFilter === 'digital' && digitalAmt <= 0) {
          return false;
        }
      }

      if (!q) return true;
      return (
        o.orderNumber.toLowerCase().includes(q) ||
        String(o.tokenNumber).includes(q) ||
        rName.toLowerCase().includes(q) ||
        (o.deliveryInfo?.customerName || o.customerName || '').toLowerCase().includes(q) ||
        (o.deliveryInfo?.phone || o.customerPhone || '').toLowerCase().includes(q) ||
        (o.deliveryInfo?.address || '').toLowerCase().includes(q) ||
        zoneVal.toLowerCase().includes(q)
      );
    });
  }, [
    ordersInRange,
    riderFilter,
    delivDispatchFilter,
    delivCodFilter,
    delivZoneFilter,
    delivSearch,
  ]);

  const filteredDeliveryAnalytics = useMemo(
    () => computeDeliveryAnalytics(filteredDeliveryOrders),
    [filteredDeliveryOrders]
  );

  const dayPreviewData = useMemo(() => {
    const prevKey = getPreviousBusinessDateKey(dayPreviewDate);
    const comparison = computeDailyExecutiveComparison(
      orders,
      expenses,
      menuItems,
      dayPreviewDate,
      prevKey,
      shop
    );
    const dayOrders = filterRecordsByDateRange(
      orders,
      (o) => o.settledAt || o.createdAt,
      dayPreviewDate,
      dayPreviewDate,
      shop
    );
    const dayDelivery = computeDeliveryAnalytics(dayOrders);
    const itemMap = new Map<string, { name: string; qty: number; revenue: number }>();
    for (const o of dayOrders) {
      if (o.status !== 'settled') continue;
      for (const item of o.items) {
        const cur = itemMap.get(item.name) || { name: item.name, qty: 0, revenue: 0 };
        cur.qty += item.quantity;
        cur.revenue = roundMoney(cur.revenue + computeItemLineTotals(item).netLine);
        itemMap.set(item.name, cur);
      }
    }
    const topItems = Array.from(itemMap.values())
      .sort((a, b) => b.revenue - a.revenue)
      .slice(0, 5);
    return {
      metrics: comparison.today,
      prevMetrics: comparison.yesterday,
      deltas: comparison.deltas,
      delivery: dayDelivery,
      topItems,
      totalRecords: dayOrders.length,
    };
  }, [dayPreviewDate, orders, expenses, menuItems, shop]);

  const rangeBreakdown = useMemo(
    () => computeCustomRangeBreakdown(ordersInRange, expensesInRange, activeStartStr, activeEndStr, shop),
    [ordersInRange, expensesInRange, activeStartStr, activeEndStr, shop]
  );

  const categoryBreakdown = useMemo(() => {
    const map = new Map<string, { name: string; revenue: number; qty: number }>();
    for (const o of ordersInRange) {
      if (o.status !== 'settled') continue;
      for (const item of o.items) {
        const line = computeItemLineTotals(item);
        const catName = categories.find((c) => c.id === item.categoryId)?.name || 'General';
        const cur = map.get(item.categoryId) || { name: catName, revenue: 0, qty: 0 };
        cur.revenue = roundMoney(cur.revenue + line.netLine);
        cur.qty += item.quantity;
        map.set(item.categoryId, cur);
      }
    }
    return Array.from(map.values()).sort((a, b) => b.revenue - a.revenue).slice(0, 5);
  }, [ordersInRange, categories]);

  const cogsMetrics = useMemo(() => {
    let costTotal = 0;
    let coveredRev = 0;
    for (const o of ordersInRange) {
      if (o.status !== 'settled') continue;
      for (const item of o.items) {
        const catItem = menuItems.find((m) => m.id === item.menuItemId);
        if (catItem?.costPrice !== undefined && catItem.costPrice > 0) {
          costTotal += catItem.costPrice * item.quantity;
          coveredRev += computeItemLineTotals(item).netLine;
        }
      }
    }
    const grossProfit = roundMoney(coveredRev - costTotal);
    const marginPct = coveredRev > 0 ? Math.round((grossProfit / coveredRev) * 100) : null;
    return { costTotal: roundMoney(costTotal), grossProfit, marginPct };
  }, [ordersInRange, menuItems]);

  const filteredOrders = useMemo(() => {
    const q = search.trim().toLowerCase();
    return ordersInRange.filter((o) => {
      if (statusFilter !== 'all' && o.status !== statusFilter) return false;
      if (typeFilter !== 'all' && o.orderType !== typeFilter) return false;
      if (riderFilter !== 'all') {
        if (o.orderType !== 'delivery') return false;
        const rName = (o.deliveryInfo?.riderName || '').trim() || 'Unassigned';
        if (rName !== riderFilter) return false;
      }
      if (paymentFilter !== 'all') {
        const hasMatch = o.payments.some((p) => {
          if (paymentFilter === 'online') {
            return p.method === 'raast' || p.method === 'jazzcash' || p.method === 'easypaisa';
          }
          return p.method === paymentFilter;
        });
        if (!hasMatch) return false;
      }
      if (!q) return true;
      return (
        o.orderNumber.toLowerCase().includes(q) ||
        String(o.tokenNumber).includes(q) ||
        (o.tableName || '').toLowerCase().includes(q) ||
        (o.customerName || '').toLowerCase().includes(q) ||
        (o.customerPhone || '').toLowerCase().includes(q) ||
        (o.deliveryInfo?.riderName || '').toLowerCase().includes(q) ||
        (o.deliveryInfo?.zone || '').toLowerCase().includes(q) ||
        o.createdByName.toLowerCase().includes(q)
      );
    });
  }, [ordersInRange, search, statusFilter, typeFilter, paymentFilter, riderFilter]);

  const dailyComparison = useMemo(
    () =>
      computeDailyExecutiveComparison(
        orders,
        expenses,
        menuItems,
        todayStr,
        yesterdayDateStr,
        shop
      ),
    [orders, expenses, menuItems, todayStr, yesterdayDateStr, shop]
  );

  // Use the selected single-day hourly breakdown when viewing Today or Yesterday, otherwise rolling 8h
  const activeHourlySeries = useMemo(() => {
    if (dateRange === 'today' || dateRange === 'yesterday') {
      const target = dateRange === 'today' ? dailyComparison.today : dailyComparison.yesterday;
      // Show 09:00 through 23:00 plus any earlier/midnight hours that have orders
      const visible = target.hourly24.filter(
        (b) => (b.hour >= 9 && b.hour <= 23) || b.revenue > 0 || b.count > 0
      );
      return visible.map((b) => ({ label: b.label, revenue: b.revenue, count: b.count }));
    }
    return analytics.hourlySeries;
  }, [dateRange, dailyComparison, analytics.hourlySeries]);

  const effectiveChartView =
    chartMode === 'auto' ? (isMultiDay ? 'daily' : 'hourly') : chartMode;

  const maxHourlyRevenue = Math.max(1, ...activeHourlySeries.map((b) => b.revenue));
  const peakHour = useMemo(() => {
    return activeHourlySeries.reduce(
      (best, b) => (b.revenue > best.revenue ? b : best),
      activeHourlySeries[0] || { label: '—', revenue: 0, count: 0 }
    );
  }, [activeHourlySeries]);

  const maxDailyRevenue = Math.max(1, ...rangeBreakdown.dailySeries.map((d) => d.revenue));
  const peakDay = useMemo(() => {
    if (rangeBreakdown.dailySeries.length === 0) {
      return { dateKey: '', label: '—', revenue: 0, count: 0, expenses: 0 };
    }
    return rangeBreakdown.dailySeries.reduce(
      (best, d) => (d.revenue > best.revenue ? d : best),
      rangeBreakdown.dailySeries[0]
    );
  }, [rangeBreakdown.dailySeries]);

  const totalPaymentsMix = Math.max(
    1,
    analytics.byPaymentMethod.cash +
      analytics.byPaymentMethod.card +
      analytics.byPaymentMethod.bank +
      analytics.byPaymentMethod.online
  );

  const selectedDayCount = useMemo(() => {
    if (!activeStartStr || !activeEndStr) return rangeBreakdown.dailySeries.length;
    const { startMs, endMs } = parseBusinessDateBounds(activeStartStr, activeEndStr, shop);
    if (startMs === null || endMs === null) return 1;
    return Math.max(1, Math.round((endMs - startMs) / 86400000));
  }, [activeStartStr, activeEndStr, rangeBreakdown.dailySeries.length, shop]);

  const shouldRelayToCounter = Boolean(
    printStation?.role === 'mobile_client' &&
      printStation.autoRoutePrintsToCounter !== false &&
      onEnqueueRemotePrint &&
      canRelayPrints
  );

  const handleExportCsv = () => {
    playPosBeep('add');
    const csv = formatOrdersCsv(filteredOrders);
    exportTextFileWithAndroidSupport(
      csv,
      `TrivoxPOS_${shop.shop_id}_Orders_${new Date().toISOString().slice(0, 10)}.csv`,
      'text/csv;charset=utf-8;'
    );
  };

  const handleExportDeliveryCsv = () => {
    playPosBeep('add');
    const header = [
      'Rider',
      'RiderPhone',
      'OrderNumbers',
      'TotalDeliveries',
      'Settled',
      'Active',
      'Pending',
      'OutForDelivery',
      'Delivered',
      'DeliveryCharges',
      'CashCollected',
      'UnsettledCOD',
      'SettledCOD',
      'DigitalCollected',
      'TotalSales',
    ].join(',');
    const esc = (v: string | number) => {
      const s = String(v);
      return s.includes(',') || s.includes('"') ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const riderRows = filteredDeliveryAnalytics.riders.map((r) =>
      [
        esc(r.riderName),
        esc(r.riderPhone || ''),
        esc(r.orderNumbers.join(' | ')),
        r.totalDeliveries,
        r.settledDeliveries,
        r.activeDeliveries,
        r.pendingCount,
        r.outForDeliveryCount,
        r.deliveredCount,
        r.totalDeliveryCharges,
        r.cashCollected,
        r.unsettledCodTotal,
        r.settledCodTotal,
        r.digitalCollected,
        r.totalSales,
      ].join(',')
    );
    const ordersCsv = formatOrdersCsv(filteredDeliveryAnalytics.orders);
    const combined = `${header}\n${riderRows.join('\n')}\n\n${ordersCsv}`;
    exportTextFileWithAndroidSupport(
      combined,
      `TrivoxPOS_${shop.shop_id}_Delivery_Analytics_${new Date().toISOString().slice(0, 10)}.csv`,
      'text/csv;charset=utf-8;'
    );
  };

  const handlePrintThermalDeliveryAnalytics = (targetRider?: string) => {
    const resolvedCols = printers.customerPrinter.paperWidth === '58mm' ? 32 : 42;
    const text = formatDeliveryAnalyticsReportText(
      shop,
      filteredDeliveryOrders,
      periodLabel,
      resolvedCols,
      targetRider
    );
    if (shouldRelayToCounter && onEnqueueRemotePrint) {
      void onEnqueueRemotePrint({
        jobType: 'delivery_slip',
        targetPrinter: 'customer',
        textPayload: text,
      }).then((res) => {
        if (!res.ok) playPosBeep('error');
        setDeliveryFeedback(res.message);
        setTimeout(() => setDeliveryFeedback(''), 4500);
      });
      return;
    }
    void dispatchThermalPrintJob(printers.customerPrinter, 'delivery_report', text).then((res) => {
      if (!res.ok) playPosBeep('error');
      setDeliveryFeedback(
        res.ok
          ? `Printed Delivery Analytics${targetRider ? ` (${targetRider})` : ''} to ${printers.customerPrinter.label}: ${res.message}`
          : `Thermal print failed: ${res.message}`
      );
      setTimeout(() => setDeliveryFeedback(''), 4500);
    });
  };

  const handlePrintRiderManifest = (riderStat: DeliveryRiderStats) => {
    const resolvedCols = printers.customerPrinter.paperWidth === '58mm' ? 32 : 42;
    const text = formatRiderManifestThermalText(
      shop,
      riderStat,
      filteredDeliveryOrders,
      periodLabel,
      resolvedCols
    );
    if (shouldRelayToCounter && onEnqueueRemotePrint) {
      void onEnqueueRemotePrint({
        jobType: 'delivery_slip',
        targetPrinter: 'customer',
        textPayload: text,
      }).then((res) => {
        if (!res.ok) playPosBeep('error');
        setDeliveryFeedback(res.message);
        setTimeout(() => setDeliveryFeedback(''), 4500);
      });
      return;
    }
    void dispatchThermalPrintJob(printers.customerPrinter, 'rider_manifest', text).then((res) => {
      if (!res.ok) playPosBeep('error');
      setDeliveryFeedback(
        res.ok
          ? `Printed Rider Manifest (${riderStat.riderName}) to ${printers.customerPrinter.label}`
          : `Manifest print failed: ${res.message}`
      );
      setTimeout(() => setDeliveryFeedback(''), 4500);
    });
  };

  const handlePrintDayPreviewThermal = () => {
    const cols = printers.customerPrinter.paperWidth === '58mm' ? 32 : 42;
    const hr = '='.repeat(cols);
    const dash = '-'.repeat(cols);
    const lr = (left: string, right: string) => {
      const gap = Math.max(1, cols - left.length - right.length);
      return `${left}${' '.repeat(gap)}${right}`;
    };
    const m = dayPreviewData.metrics;
    const d = dayPreviewData.delivery;
    const lines = [
      shop.name.toUpperCase(),
      `DAY PREVIEW REPORT · ${dayPreviewDate}`,
      `Hours: ${getBusinessDayWindowLabel(shop)}`,
      hr,
      lr('Settled Orders', String(m.ordersCount)),
      lr('Voided Orders', String(m.voidedCount)),
      lr('Avg Ticket', formatMoney(m.avgTicket, shop.currency)),
      dash,
      lr('Gross Revenue', formatMoney(m.revenue, shop.currency)),
      lr('Expenses', formatMoney(m.expensesTotal, shop.currency)),
      lr('Net Profit', formatMoney(m.netProfit, shop.currency)),
      dash,
      lr('Cash Sales', formatMoney(m.cashSales, shop.currency)),
      lr('Card Sales', formatMoney(m.cardSales, shop.currency)),
      lr('Bank Transfer', formatMoney(m.bankSales, shop.currency)),
      lr('Raast / Online', formatMoney(m.onlineSales, shop.currency)),
      dash,
      lr('Deliveries', String(d.totalOrders)),
      lr('Delivery Fees', formatMoney(d.totalDeliveryFees, shop.currency)),
      lr('Delivery Sales', formatMoney(d.grossSales, shop.currency)),
      hr,
      ...dayPreviewData.topItems.map((it) =>
        lr(`${it.qty}x ${it.name.slice(0, cols - 14)}`, formatMoney(it.revenue, shop.currency))
      ),
      dash,
      `Printed: ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`,
    ];
    const payload = lines.join('\n');
    if (shouldRelayToCounter && onEnqueueRemotePrint) {
      void onEnqueueRemotePrint({
        jobType: 'delivery_slip',
        targetPrinter: 'customer',
        textPayload: payload,
      }).then((res) => {
        if (!res.ok) playPosBeep('error');
        setDayPreviewFeedback(res.message);
        setTimeout(() => setDayPreviewFeedback(''), 4000);
      });
      return;
    }
    void dispatchThermalPrintJob(printers.customerPrinter, 'day_preview_report', payload).then(
      (res) => {
        if (!res.ok) playPosBeep('error');
        setDayPreviewFeedback(
          res.ok
            ? `Printed Single-Day Preview (${dayPreviewDate}) to ${printers.customerPrinter.label}`
            : `Print failed: ${res.message}`
        );
        setTimeout(() => setDayPreviewFeedback(''), 4000);
      }
    );
  };

  const handleExportExcelA4 = async () => {
    setExportingExcel(true);
    playPosBeep('add');
    try {
      await exportFullReportWorkbook({
        shop,
        currentUser,
        orders: filteredOrders,
        shifts: shiftsInRange,
        expenses: expensesInRange,
        categories,
        menuItems,
        periodLabel,
      });
    } finally {
      setExportingExcel(false);
    }
  };

  const applyQuickCustomPreset = (daysBack: number) => {
    playPosBeep('tap');
    setDateRange('custom');
    setCustomStartDate(shiftBusinessDays(todayStr, -daysBack));
    setCustomEndDate(todayStr);
  };

  const applyThisMonthPreset = () => {
    playPosBeep('tap');
    const now = new Date();
    const firstOfMonth = toLocalDateKey(new Date(now.getFullYear(), now.getMonth(), 1));
    setDateRange('custom');
    setCustomStartDate(firstOfMonth);
    setCustomEndDate(todayStr);
  };

  return (
    <div className="flex-1 min-h-0 overflow-y-auto pos-scroll p-3 sm:p-5 space-y-4 sm:space-y-5">
      {/* Executive Command Header & Custom Date Analytics Bar */}
      <div className="glass-bubble-panel rounded-[24px] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-lg font-extrabold text-slate-900 dark:text-white tracking-tight">
              Sales Analytics &amp; A4 Accounting Reports
            </h1>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {shop.name} · {ordersInRange.length} orders · {expensesInRange.length} expenses in{' '}
              <span className="font-semibold text-slate-700 dark:text-slate-200">{periodLabel}</span>{' '}
              · Hours: {getBusinessDayWindowLabel(shop)}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex flex-wrap items-center gap-1 p-1 bubble-dock rounded-full">
              <Calendar className="h-3.5 w-3.5 text-slate-500 ml-2 mr-1 hidden sm:block" />
              {(
                [
                  { id: 'today', label: 'Today' },
                  { id: 'yesterday', label: 'Yesterday' },
                  { id: 'week', label: '7 Days' },
                  { id: '30d', label: '30 Days' },
                  { id: 'all', label: 'All Time' },
                  { id: 'custom', label: 'Custom' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    playPosBeep('tap');
                    setDateRange(opt.id);
                  }}
                  className={`h-8 px-3 rounded-full text-[11px] font-bold whitespace-nowrap transition-all ${
                    dateRange === opt.id
                      ? 'btn-3d-primary'
                      : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => {
                playPosBeep('tap');
                setDayPreviewOpen((v) => !v);
              }}
              className={`h-10 px-4 rounded-full text-xs font-extrabold flex items-center gap-1.5 whitespace-nowrap ${
                dayPreviewOpen ? 'btn-3d-amber' : 'btn-3d-surface'
              }`}
            >
              <Eye className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
              <span>{dayPreviewOpen ? 'Hide Day Preview' : 'Day Preview'}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                playPosBeep('tap');
                setShowA4Modal(true);
              }}
              className="h-10 px-4 rounded-full btn-3d-primary text-xs font-extrabold flex items-center gap-1.5 whitespace-nowrap"
            >
              <Printer className="h-3.5 w-3.5" />
              <span>A4 Print &amp; Preview</span>
            </button>

            <button
              type="button"
              disabled={exportingExcel}
              onClick={handleExportExcelA4}
              className="h-10 px-4 rounded-full btn-3d-emerald text-xs font-extrabold flex items-center gap-1.5 whitespace-nowrap"
            >
              <FileSpreadsheet className="h-3.5 w-3.5" />
              <span>{exportingExcel ? 'Exporting...' : 'Export Excel (A4)'}</span>
            </button>
          </div>
        </div>

        {/* Custom Date Range Picker Strip */}
        {dateRange === 'custom' && (
          <div className="pt-3 border-t border-slate-200/75 dark:border-slate-800/80 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <div className="flex items-center gap-1.5 text-xs font-bold text-slate-700 dark:text-slate-200">
                <CalendarRange className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                <span>Custom Window</span>
              </div>

              <label className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                <span>From</span>
                <input
                  aria-label="Custom start date"
                  type="date"
                  value={customStartDate}
                  max={todayStr}
                  onChange={(e) => {
                    const nextStart = e.target.value;
                    setCustomStartDate(nextStart);
                    if (customEndDate && nextStart > customEndDate) {
                      setCustomEndDate(nextStart);
                    }
                  }}
                  className="h-9 px-3 rounded-xl border border-slate-300/85 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-xs text-slate-900 dark:text-white"
                />
              </label>

              <label className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                <span>To</span>
                <input
                  aria-label="Custom end date"
                  type="date"
                  value={customEndDate}
                  min={customStartDate || undefined}
                  max={todayStr}
                  onChange={(e) => {
                    const nextEnd = e.target.value;
                    setCustomEndDate(nextEnd);
                    if (customStartDate && nextEnd < customStartDate) {
                      setCustomStartDate(nextEnd);
                    }
                  }}
                  className="h-9 px-3 rounded-xl border border-slate-300/85 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-xs text-slate-900 dark:text-white"
                />
              </label>

              <span className="font-mono text-[11px] font-bold text-blue-700 dark:text-blue-300 px-2.5 py-1 rounded-lg bg-blue-50/90 dark:bg-blue-950/60 border border-blue-200/80 dark:border-blue-800/80">
                {selectedDayCount} {selectedDayCount === 1 ? 'day' : 'days'}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={applyThisMonthPreset}
                className="h-8 px-3 rounded-full btn-3d-surface text-[11px] font-bold"
              >
                This Month
              </button>
              <button
                type="button"
                onClick={() => applyQuickCustomPreset(13)}
                className="h-8 px-3 rounded-full btn-3d-surface text-[11px] font-bold"
              >
                Last 14 Days
              </button>
              <button
                type="button"
                onClick={() => {
                  playPosBeep('tap');
                  setDateRange('all');
                }}
                className="h-8 px-3 rounded-full btn-3d-surface text-[11px] font-bold text-slate-600 dark:text-slate-300"
              >
                Reset
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Single-Day Preview Inspector */}
      {dayPreviewOpen && (
        <section className="glass-bubble-panel rounded-[24px] p-4 space-y-4 border border-blue-200/80 dark:border-blue-800/70">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="text-xs font-extrabold uppercase tracking-wider text-blue-600 dark:text-blue-400 flex items-center gap-1.5">
                <Eye className="h-4 w-4" />
                <span>Single-Day Business Preview · {dayPreviewDate}</span>
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                Shop Day Window: <strong className="font-mono">{getBusinessDayWindowLabel(shop)}</strong> · Overnight shifts stay grouped in the same 1 business day
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1 p-1 bubble-dock rounded-full">
                <button
                  type="button"
                  onClick={() => {
                    playPosBeep('tap');
                    setDayPreviewDate((d) => shiftBusinessDays(d, -1));
                  }}
                  aria-label="Previous business day"
                  className="h-8 px-2.5 rounded-full btn-3d-surface text-[11px] font-bold flex items-center gap-1"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                  <span>Prev</span>
                </button>
                <input
                  aria-label="Day preview date"
                  type="date"
                  max={todayStr}
                  value={dayPreviewDate}
                  onChange={(e) => {
                    if (e.target.value) setDayPreviewDate(e.target.value);
                  }}
                  className="h-8 px-2.5 rounded-full border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-xs font-bold text-slate-900 dark:text-white"
                />
                <button
                  type="button"
                  disabled={dayPreviewDate >= todayStr}
                  onClick={() => {
                    playPosBeep('tap');
                    setDayPreviewDate((d) => {
                      const next = shiftBusinessDays(d, 1);
                      return next > todayStr ? todayStr : next;
                    });
                  }}
                  aria-label="Next business day"
                  className="h-8 px-2.5 rounded-full btn-3d-surface text-[11px] font-bold flex items-center gap-1 disabled:opacity-45"
                >
                  <span>Next</span>
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
                {dayPreviewDate !== todayStr && (
                  <button
                    type="button"
                    onClick={() => {
                      playPosBeep('tap');
                      setDayPreviewDate(todayStr);
                    }}
                    className="h-8 px-3 rounded-full btn-3d-primary text-[11px] font-bold"
                  >
                    Today
                  </button>
                )}
              </div>

              <button
                type="button"
                onClick={handlePrintDayPreviewThermal}
                className="h-9 px-3.5 rounded-full btn-3d-surface text-xs font-bold flex items-center gap-1.5 whitespace-nowrap"
              >
                <Printer className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                <span>Print Day Thermal</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  playPosBeep('tap');
                  setDateRange('custom');
                  setCustomStartDate(dayPreviewDate);
                  setCustomEndDate(dayPreviewDate);
                  setA4InitialSheet('summary');
                  setShowA4Modal(true);
                }}
                className="h-9 px-3.5 rounded-full btn-3d-primary text-xs font-bold flex items-center gap-1.5 whitespace-nowrap"
              >
                <FileSpreadsheet className="h-3.5 w-3.5" />
                <span>A4 Day Sheet</span>
              </button>
            </div>
          </div>

          {dayPreviewFeedback && (
            <div className="px-3.5 py-2 rounded-2xl bg-blue-50/90 dark:bg-blue-950/60 border border-blue-200 dark:border-blue-800 text-xs font-semibold text-blue-800 dark:text-blue-200">
              {dayPreviewFeedback}
            </div>
          )}

          <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
            {[
              {
                label: 'Day Revenue',
                val: formatMoney(dayPreviewData.metrics.revenue, shop.currency),
                delta: dayPreviewData.deltas.revenuePct,
                sub: `Settled: ${dayPreviewData.metrics.ordersCount} · Voided: ${dayPreviewData.metrics.voidedCount}`,
              },
              {
                label: 'Day Expenses',
                val: formatMoney(dayPreviewData.metrics.expensesTotal, shop.currency),
                delta: null,
                sub:
                  dayPreviewData.metrics.estimatedCogs > 0
                    ? `COGS: ${formatMoney(dayPreviewData.metrics.estimatedCogs, shop.currency)}`
                    : 'Direct shop expenses',
              },
              {
                label: 'Day Net Profit',
                val: formatMoney(dayPreviewData.metrics.netProfit, shop.currency),
                delta: dayPreviewData.deltas.netProfitPct,
                sub: `Avg Ticket: ${formatMoney(dayPreviewData.metrics.avgTicket, shop.currency)}`,
              },
              {
                label: 'Delivery Summary',
                val: `${dayPreviewData.delivery.totalOrders} ord`,
                delta: null,
                sub: `Fees: ${formatMoney(dayPreviewData.delivery.totalDeliveryFees, shop.currency)} · Sales: ${formatMoney(dayPreviewData.delivery.grossSales, shop.currency)}`,
              },
              {
                label: 'Cash / Digital Split',
                val: formatMoney(dayPreviewData.metrics.cashSales, shop.currency),
                delta: null,
                sub: `Digital: ${formatMoney(
                  roundMoney(
                    dayPreviewData.metrics.cardSales +
                      dayPreviewData.metrics.bankSales +
                      dayPreviewData.metrics.onlineSales
                  ),
                  shop.currency
                )}`,
              },
            ].map((kpi) => (
              <div
                key={kpi.label}
                className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/75 dark:bg-slate-900/60 px-3.5 py-2.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                    {kpi.label}
                  </span>
                  {kpi.delta !== null && (
                    <span
                      className={`font-mono text-[10.5px] font-extrabold tabular-nums ${
                        kpi.delta >= 0
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-rose-600 dark:text-rose-400'
                      }`}
                    >
                      {kpi.delta >= 0 ? `+${kpi.delta}%` : `${kpi.delta}%`}
                    </span>
                  )}
                </div>
                <div className="mt-1 font-mono text-base font-extrabold text-slate-900 dark:text-white tabular-nums">
                  {kpi.val}
                </div>
                <div className="mt-0.5 text-[10.5px] text-slate-500 dark:text-slate-400 truncate">
                  {kpi.sub}
                </div>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 text-xs">
            <div className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white/75 dark:bg-slate-950/45 p-3 space-y-2">
              <div className="flex items-center justify-between font-bold text-slate-700 dark:text-slate-200">
                <span>Top Items on {dayPreviewDate}</span>
                <span className="font-mono text-[11px] text-slate-500">
                  Peak:{' '}
                  {dayPreviewData.metrics.peakHour.revenue > 0
                    ? `${dayPreviewData.metrics.peakHour.label} (${formatMoney(dayPreviewData.metrics.peakHour.revenue, shop.currency)})`
                    : '—'}
                </span>
              </div>
              {dayPreviewData.topItems.length === 0 ? (
                <div className="py-2 text-[11px] text-slate-400">No settled sales on this date.</div>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-slate-800/80">
                  {dayPreviewData.topItems.map((it) => (
                    <div key={it.name} className="py-1.5 flex items-center justify-between gap-2">
                      <span className="truncate font-semibold text-slate-800 dark:text-slate-200">
                        {it.qty}× {it.name}
                      </span>
                      <span className="font-mono font-bold text-slate-900 dark:text-white tabular-nums shrink-0">
                        {formatMoney(it.revenue, shop.currency)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white/75 dark:bg-slate-950/45 p-3 space-y-2">
              <div className="flex items-center justify-between font-bold text-slate-700 dark:text-slate-200">
                <span>Delivery Boys on {dayPreviewDate}</span>
                <button
                  type="button"
                  onClick={() => {
                    playPosBeep('tap');
                    setDateRange('custom');
                    setCustomStartDate(dayPreviewDate);
                    setCustomEndDate(dayPreviewDate);
                  }}
                  className="text-[11px] font-bold text-blue-600 dark:text-blue-400 hover:underline"
                >
                  Load Full Ledger for {dayPreviewDate}
                </button>
              </div>
              {dayPreviewData.delivery.riders.length === 0 ? (
                <div className="py-2 text-[11px] text-slate-400">No delivery dispatches on this date.</div>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-slate-800/80">
                  {dayPreviewData.delivery.riders.slice(0, 5).map((r) => (
                    <div key={r.riderName} className="py-1.5 flex items-center justify-between gap-2">
                      <span className="truncate font-semibold text-slate-800 dark:text-slate-200">
                        {r.riderName} · <span className="font-mono">{r.totalDeliveries} ord</span>
                      </span>
                      <span className="font-mono text-[11px] font-bold text-slate-900 dark:text-white tabular-nums shrink-0">
                        Fee {formatMoney(r.allDeliveryCharges, shop.currency)} · {formatMoney(r.totalSales, shop.currency)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </section>
      )}

      {/* Today vs Yesterday Daily Executive Strip */}
      <section className="glass-bubble-panel rounded-[22px] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-xs font-extrabold uppercase tracking-wider text-blue-600 dark:text-blue-400">
              Today&apos;s Daily Pulse · {todayStr}
            </div>
            <div className="text-xs text-slate-500 dark:text-slate-400">
              Live comparison against yesterday ({yesterdayDateStr}) · Peak Hour:{' '}
              <strong className="font-mono text-slate-800 dark:text-slate-200">
                {dailyComparison.today.peakHour.revenue > 0
                  ? `${dailyComparison.today.peakHour.label} (${formatMoney(dailyComparison.today.peakHour.revenue, shop.currency)})`
                  : 'No orders yet'}
              </strong>
              {dailyComparison.today.websiteOrdersCount > 0 && (
                <span>
                  {' '}
                  · Online Web Orders:{' '}
                  <strong className="font-mono text-emerald-600 dark:text-emerald-400">
                    {dailyComparison.today.websiteOrdersCount}
                  </strong>
                </span>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2 text-[11px] font-mono text-slate-500 dark:text-slate-400">
            <span>Yesterday Sales:</span>
            <strong className="text-slate-800 dark:text-slate-200 tabular-nums">
              {formatMoney(dailyComparison.yesterday.revenue, shop.currency)}
            </strong>
            <span>({dailyComparison.yesterday.ordersCount} ord)</span>
          </div>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          {[
            {
              label: "Today's Revenue",
              val: formatMoney(dailyComparison.today.revenue, shop.currency),
              delta: dailyComparison.deltas.revenuePct,
              sub: `Yesterday: ${formatMoney(dailyComparison.yesterday.revenue, shop.currency)}`,
            },
            {
              label: "Today's Net Profit",
              val: formatMoney(dailyComparison.today.netProfit, shop.currency),
              delta: dailyComparison.deltas.netProfitPct,
              sub:
                dailyComparison.today.estimatedCogs > 0
                  ? `COGS ${formatMoney(dailyComparison.today.estimatedCogs, shop.currency)} · Exp ${formatMoney(dailyComparison.today.expensesTotal, shop.currency)}`
                  : `Expenses: ${formatMoney(dailyComparison.today.expensesTotal, shop.currency)}`,
            },
            {
              label: "Today's Orders",
              val: String(dailyComparison.today.ordersCount),
              delta: dailyComparison.deltas.ordersPct,
              sub: `Avg Ticket: ${formatMoney(dailyComparison.today.avgTicket, shop.currency)}`,
            },
            {
              label: "Today's Cash vs Digital",
              val: formatMoney(dailyComparison.today.cashSales, shop.currency),
              delta: null,
              sub: `Card + Bank + Online: ${formatMoney(
                roundMoney(
                  dailyComparison.today.cardSales +
                    dailyComparison.today.bankSales +
                    dailyComparison.today.onlineSales
                ),
                shop.currency
              )}`,
            },
          ].map((card) => (
            <div
              key={card.label}
              className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/75 dark:bg-slate-900/60 px-3.5 py-2.5"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                  {card.label}
                </span>
                {card.delta !== null && (
                  <span
                    className={`font-mono text-[11px] font-extrabold tabular-nums ${
                      card.delta >= 0
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-rose-600 dark:text-rose-400'
                    }`}
                  >
                    {card.delta >= 0 ? `+${card.delta}%` : `${card.delta}%`}
                  </span>
                )}
              </div>
              <div className="mt-1 font-mono text-lg font-extrabold text-slate-900 dark:text-white tabular-nums">
                {card.val}
              </div>
              <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 truncate">
                {card.sub}
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* KPI Overview Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="glass-bubble-panel rounded-[20px] p-4 flex flex-col justify-between">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Settled Revenue
            </span>
            <span className="h-8 w-8 rounded-xl bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200/80 dark:border-emerald-800/70 flex items-center justify-center shrink-0">
              <TrendingUp className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
            </span>
          </div>
          <div className="mt-2.5 font-mono text-2xl font-extrabold text-slate-900 dark:text-white tracking-tight tabular-nums">
            {formatMoney(analytics.totalRevenue, shop.currency)}
          </div>
          <div className="mt-1.5 text-xs text-slate-500 dark:text-slate-400">
            {analytics.settledCount} paid · {analytics.voidedCount} voided
            {analytics.refundedCount > 0 ? ` · ${analytics.refundedCount} refunded` : ''}
          </div>
        </div>

        <div className="glass-bubble-panel rounded-[20px] p-4 flex flex-col justify-between">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Period Net Profit
            </span>
            <span className="h-8 w-8 rounded-xl bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200/80 dark:border-emerald-800/70 flex items-center justify-center shrink-0">
              <Wallet className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
            </span>
          </div>
          <div
            className={`mt-2.5 font-mono text-2xl font-extrabold tracking-tight tabular-nums ${
              rangeBreakdown.netProfit >= 0
                ? 'text-emerald-600 dark:text-emerald-400'
                : 'text-rose-600 dark:text-rose-400'
            }`}
          >
            {formatMoney(rangeBreakdown.netProfit, shop.currency)}
          </div>
          <div className="mt-1.5 text-xs text-slate-500 dark:text-slate-400">
            Expenses: {formatMoney(rangeBreakdown.filteredExpensesTotal, shop.currency)} ({expensesInRange.length})
            {cogsMetrics.marginPct !== null && (
              <span> · Margin {cogsMetrics.marginPct}%</span>
            )}
          </div>
        </div>

        <div className="glass-bubble-panel rounded-[20px] p-4 flex flex-col justify-between">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Average Ticket
            </span>
            <span className="h-8 w-8 rounded-xl bg-blue-50 dark:bg-blue-950/60 border border-blue-200/80 dark:border-blue-800/70 flex items-center justify-center shrink-0">
              <BarChart3 className="h-4 w-4 text-blue-600 dark:text-blue-400" />
            </span>
          </div>
          <div className="mt-2.5 font-mono text-2xl font-extrabold text-blue-600 dark:text-blue-400 tracking-tight tabular-nums">
            {formatMoney(analytics.avgTicket, shop.currency)}
          </div>
          <div className="mt-1.5 text-xs text-slate-500 dark:text-slate-400">
            Discounts: {formatMoney(rangeBreakdown.discountTotal, shop.currency)}
          </div>
        </div>

        <div className="glass-bubble-panel rounded-[20px] p-4 flex flex-col justify-between">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Tax &amp; Service Pool
            </span>
            <span className="h-8 w-8 rounded-xl bg-violet-50 dark:bg-violet-950/60 border border-violet-200/80 dark:border-violet-800/70 flex items-center justify-center shrink-0">
              <Sparkles className="h-4 w-4 text-violet-600 dark:text-violet-400" />
            </span>
          </div>
          <div className="mt-2.5 font-mono text-2xl font-extrabold text-violet-700 dark:text-violet-400 tracking-tight tabular-nums">
            {formatMoney(rangeBreakdown.taxCollected, shop.currency)}
          </div>
          <div className="mt-1.5 text-xs text-slate-500 dark:text-slate-400">
            Tips + Svc: {formatMoney(analytics.totalTips + analytics.totalServiceCharges, shop.currency)} ·{' '}
            {analytics.openCount + analytics.heldCount} active
          </div>
        </div>
      </div>

      {/* Analytics Row */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Daily Trend / Hourly Pulse Chart */}
        <section className="lg:col-span-5 glass-bubble-panel rounded-[22px] p-4 flex flex-col justify-between">
          <div className="flex items-start justify-between gap-2 mb-3">
            <div>
              <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                {effectiveChartView === 'daily'
                  ? 'Daily Sales Trend'
                  : dateRange === 'today' || dateRange === 'yesterday'
                  ? 'Hourly Sales Velocity'
                  : 'Rolling 8-Hour Sales Pulse'}
              </h2>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                {effectiveChartView === 'daily'
                  ? `Peak day: ${peakDay.label} (${formatMoney(peakDay.revenue, shop.currency)})`
                  : `Peak window: ${peakHour.label} (${formatMoney(peakHour.revenue, shop.currency)})`}
              </p>
            </div>

            <div className="flex items-center gap-1 p-0.5 bubble-dock rounded-full shrink-0">
              <button
                type="button"
                onClick={() => {
                  playPosBeep('tap');
                  setChartMode('daily');
                }}
                className={`h-7 px-2.5 rounded-full text-[10px] font-bold transition-all ${
                  effectiveChartView === 'daily'
                    ? 'btn-3d-primary'
                    : 'text-slate-600 dark:text-slate-300'
                }`}
              >
                Daily
              </button>
              <button
                type="button"
                onClick={() => {
                  playPosBeep('tap');
                  setChartMode('hourly');
                }}
                className={`h-7 px-2.5 rounded-full text-[10px] font-bold transition-all ${
                  effectiveChartView === 'hourly'
                    ? 'btn-3d-primary'
                    : 'text-slate-600 dark:text-slate-300'
                }`}
              >
                Hourly
              </button>
            </div>
          </div>

          {effectiveChartView === 'daily' ? (
            rangeBreakdown.dailySeries.length === 0 ? (
              <div className="h-48 flex items-center justify-center text-xs text-slate-400">
                No daily activity recorded in the selected date window.
              </div>
            ) : (
              <>
                <div className="relative h-44 pt-5 pb-1 px-2 border-b border-slate-200 dark:border-slate-800">
                  {/* Architectural horizontal gridlines */}
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-x-0 top-5 bottom-1 flex flex-col justify-between"
                  >
                    {[100, 66, 33].map((pct) => (
                      <div
                        key={pct}
                        className="w-full border-t border-dashed border-slate-200/80 dark:border-slate-800/90"
                      />
                    ))}
                  </div>
                  <div className="relative h-full flex items-end justify-around gap-2">
                    {rangeBreakdown.dailySeries.map((day) => {
                      const heightPct =
                        day.revenue > 0
                          ? Math.max(14, Math.round((day.revenue / maxDailyRevenue) * 100))
                          : 5;
                      const isPeak = day.dateKey === peakDay.dateKey && day.revenue > 0;
                      const shortVal =
                        day.revenue >= 1000
                          ? `${(day.revenue / 1000).toFixed(1)}k`
                          : day.revenue > 0
                          ? String(Math.round(day.revenue))
                          : '';
                      return (
                        <div
                          key={day.dateKey}
                          className="flex-1 max-w-[52px] h-full flex flex-col items-center justify-end gap-1 group min-w-0"
                          title={`${day.dateKey}: ${formatMoney(day.revenue, shop.currency)} (${day.count} orders${
                            day.expenses > 0 ? `, Exp ${formatMoney(day.expenses, shop.currency)}` : ''
                          })`}
                        >
                          {shortVal && (
                            <span className="font-mono text-[10px] font-bold text-slate-600 dark:text-slate-300 tabular-nums truncate">
                              {shortVal}
                            </span>
                          )}
                          <div
                            className={`w-full max-w-[38px] rounded-t-xl transition-all ${
                              isPeak
                                ? 'bg-gradient-to-b from-emerald-400 to-emerald-600 shadow-sm'
                                : day.revenue > 0
                                ? 'bg-gradient-to-b from-blue-500 to-indigo-600 shadow-xs'
                                : 'bg-slate-200/80 dark:bg-slate-800'
                            }`}
                            style={{ height: `${heightPct}%` }}
                          />
                        </div>
                      );
                    })}
                  </div>
                </div>
                <div className="flex items-center justify-around pt-2 px-2 gap-2">
                  {rangeBreakdown.dailySeries.map((day) => (
                    <span
                      key={day.dateKey}
                      className="flex-1 max-w-[52px] text-center font-mono text-[10px] font-semibold text-slate-500 dark:text-slate-400 truncate"
                    >
                      {day.label}
                    </span>
                  ))}
                </div>
              </>
            )
          ) : (
            <>
              <div className="relative h-44 pt-5 pb-1 px-2 border-b border-slate-200 dark:border-slate-800">
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-0 top-5 bottom-1 flex flex-col justify-between"
                >
                  {[100, 66, 33].map((pct) => (
                    <div
                      key={pct}
                      className="w-full border-t border-dashed border-slate-200/80 dark:border-slate-800/90"
                    />
                  ))}
                </div>
                <div className="relative h-full flex items-end justify-around gap-1">
                  {activeHourlySeries.map((bucket) => {
                    const heightPct =
                      bucket.revenue > 0
                        ? Math.max(14, Math.round((bucket.revenue / maxHourlyRevenue) * 100))
                        : 5;
                    const isPeak = bucket.label === peakHour.label && bucket.revenue > 0;
                    const shortVal =
                      bucket.revenue >= 1000
                        ? `${(bucket.revenue / 1000).toFixed(1)}k`
                        : bucket.revenue > 0
                        ? String(Math.round(bucket.revenue))
                        : '';
                    return (
                      <div
                        key={bucket.label}
                        className="flex-1 h-full flex flex-col items-center justify-end gap-1 group min-w-0"
                        title={`${bucket.label}: ${formatMoney(bucket.revenue, shop.currency)} (${bucket.count} orders)`}
                      >
                        {shortVal && (
                          <span className="font-mono text-[9px] font-bold text-slate-600 dark:text-slate-300 tabular-nums truncate">
                            {shortVal}
                          </span>
                        )}
                        <div
                          className={`w-full max-w-[28px] rounded-t-lg transition-all ${
                            isPeak
                              ? 'bg-gradient-to-b from-emerald-400 to-emerald-600 shadow-sm'
                              : bucket.revenue > 0
                              ? 'bg-gradient-to-b from-blue-500 to-indigo-600 shadow-xs'
                              : 'bg-slate-200/80 dark:bg-slate-800'
                          }`}
                          style={{ height: `${heightPct}%` }}
                        />
                      </div>
                    );
                  })}
                </div>
              </div>
              <div className="flex items-center justify-around pt-2 px-2 gap-1">
                {activeHourlySeries.map((bucket) => (
                  <span
                    key={bucket.label}
                    className="flex-1 text-center font-mono text-[9.5px] text-slate-500 dark:text-slate-400"
                  >
                    {bucket.label.slice(0, 2)}
                  </span>
                ))}
              </div>
            </>
          )}
        </section>

        {/* Payment & Order Type Breakdown */}
        <section className="lg:col-span-3 glass-bubble-panel rounded-[22px] p-4 space-y-4">
          <div>
            <h2 className="text-sm font-bold text-slate-900 dark:text-white mb-2.5">Tender Mix</h2>
            <div className="space-y-2.5 text-xs">
              {(
                [
                  { label: 'Cash Drawer', amt: analytics.byPaymentMethod.cash, color: 'bg-emerald-500' },
                  { label: 'Card / POS', amt: analytics.byPaymentMethod.card, color: 'bg-blue-600' },
                  { label: 'Bank Transfer', amt: analytics.byPaymentMethod.bank, color: 'bg-sky-600' },
                  { label: 'Raast / Online / Wallet', amt: analytics.byPaymentMethod.online, color: 'bg-violet-600' },
                ] as const
              ).map((row) => {
                const pct = Math.round((row.amt / totalPaymentsMix) * 100);
                return (
                  <div key={row.label} className="space-y-1">
                    <div className="flex justify-between">
                      <span className="font-medium text-slate-700 dark:text-slate-300">
                        {row.label} ({pct}%)
                      </span>
                      <span className="font-mono font-bold text-slate-900 dark:text-white tabular-nums">
                        {formatMoney(row.amt, shop.currency)}
                      </span>
                    </div>
                    <div className="h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                      <div className={`h-full rounded-full ${row.color}`} style={{ width: `${pct}%` }} />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="pt-3 border-t border-slate-200 dark:border-slate-800">
            <h3 className="text-xs font-bold text-slate-500 dark:text-slate-400 mb-2">
              Channel Volume &amp; Sales
            </h3>
            <div className="grid grid-cols-3 gap-2 text-center">
              {(
                [
                  { key: 'dine_in', label: 'Dine-In' },
                  { key: 'takeaway', label: 'Takeaway' },
                  { key: 'delivery', label: 'Delivery' },
                ] as const
              ).map((ch) => (
                <div
                  key={ch.key}
                  className="p-2 rounded-xl bg-slate-50/90 dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800"
                >
                  <div className="text-[10px] font-semibold text-slate-500 dark:text-slate-400">
                    {ch.label}
                  </div>
                  <div className="font-mono text-sm font-extrabold text-slate-900 dark:text-white tabular-nums">
                    {analytics.byOrderType[ch.key].count}
                  </div>
                  <div className="font-mono text-[10px] text-slate-500 dark:text-slate-400 truncate tabular-nums">
                    {formatMoney(analytics.byOrderType[ch.key].revenue, shop.currency)}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Top Performing SKUs & Staff Performance */}
        <section className="lg:col-span-4 glass-bubble-panel rounded-[22px] p-4 flex flex-col justify-between gap-3">
          <div>
            <div className="flex items-center justify-between gap-2 mb-2.5">
              <h2 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                {rankingTab === 'items' ? (
                  <>
                    <Award className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                    <span>Top Performing SKUs</span>
                  </>
                ) : (
                  <>
                    <Users className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                    <span>Staff Sales Ranking</span>
                  </>
                )}
              </h2>

              <div className="flex items-center gap-1 p-0.5 bubble-dock rounded-full">
                <button
                  type="button"
                  onClick={() => {
                    playPosBeep('tap');
                    setRankingTab('items');
                  }}
                  className={`h-7 px-2.5 rounded-full text-[10px] font-bold ${
                    rankingTab === 'items'
                      ? 'btn-3d-primary'
                      : 'text-slate-600 dark:text-slate-300'
                  }`}
                >
                  Top SKUs
                </button>
                <button
                  type="button"
                  onClick={() => {
                    playPosBeep('tap');
                    setRankingTab('staff');
                  }}
                  className={`h-7 px-2.5 rounded-full text-[10px] font-bold ${
                    rankingTab === 'staff'
                      ? 'btn-3d-primary'
                      : 'text-slate-600 dark:text-slate-300'
                  }`}
                >
                  Staff
                </button>
              </div>
            </div>

            {rankingTab === 'items' ? (
              analytics.topItems.length === 0 ? (
                <div className="py-8 text-center text-xs text-slate-400">
                  No settled items in {periodLabel}.
                </div>
              ) : (
                <div className="space-y-1.5">
                  {analytics.topItems.slice(0, 4).map((item, idx) => (
                    <div
                      key={item.name}
                      className="flex items-center justify-between px-3 py-2 rounded-xl bg-slate-50/90 dark:bg-slate-900/70 border border-slate-200/80 dark:border-slate-800 text-xs"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span className="h-6 w-6 rounded-full bg-blue-600/12 text-blue-700 dark:text-blue-400 font-mono font-bold flex items-center justify-center shrink-0">
                          {idx + 1}
                        </span>
                        <span className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                          {item.name}
                        </span>
                      </div>
                      <div className="text-right shrink-0 ml-2">
                        <div className="font-mono font-bold text-slate-900 dark:text-white">
                          {formatMoney(item.revenue, shop.currency)}
                        </div>
                        <div className="font-mono text-[10px] text-slate-500 dark:text-slate-400">
                          {item.quantity} sold
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )
            ) : rangeBreakdown.staffPerformance.length === 0 ? (
              <div className="py-8 text-center text-xs text-slate-400">
                No cashier settlements in {periodLabel}.
              </div>
            ) : (
              <div className="space-y-1.5">
                {rangeBreakdown.staffPerformance.slice(0, 4).map((member, idx) => (
                  <div
                    key={member.name}
                    className="flex items-center justify-between px-3 py-2 rounded-xl bg-slate-50/90 dark:bg-slate-900/70 border border-slate-200/80 dark:border-slate-800 text-xs"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="h-6 w-6 rounded-full bg-emerald-600/12 text-emerald-700 dark:text-emerald-400 font-mono font-bold flex items-center justify-center shrink-0">
                        {idx + 1}
                      </span>
                      <span className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                        {member.name}
                      </span>
                    </div>
                    <div className="text-right shrink-0 ml-2">
                      <div className="font-mono font-bold text-slate-900 dark:text-white">
                        {formatMoney(member.revenue, shop.currency)}
                      </div>
                      <div className="font-mono text-[10px] text-slate-500 dark:text-slate-400">
                        {member.ordersCount} orders
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {categoryBreakdown.length > 0 && (
            <div className="pt-2.5 border-t border-slate-200/80 dark:border-slate-800">
              <div className="text-[11px] font-bold text-slate-500 dark:text-slate-400 mb-1.5">
                Top Categories
              </div>
              <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-slate-700 dark:text-slate-300">
                {categoryBreakdown.slice(0, 3).map((c) => (
                  <span key={c.name} className="font-medium">
                    {c.name}:{' '}
                    <strong className="font-mono text-slate-900 dark:text-white">
                      {formatMoney(c.revenue, shop.currency)}
                    </strong>
                  </span>
                ))}
              </div>
            </div>
          )}
        </section>
      </div>

      {/* Delivery & Delivery Boy Analytics + Multi-Printer Export */}
      <section className="glass-bubble-panel rounded-[24px] p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-extrabold text-slate-900 dark:text-white flex items-center gap-2">
              <Bike className="h-4 w-4 text-blue-600 dark:text-blue-400" />
              <span>Delivery &amp; Delivery Boy Analytics</span>
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Filter by rider, dispatch stage, COD state, or zone · {periodLabel}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {hasActiveDeliveryFilters && (
              <button
                type="button"
                onClick={() => {
                  playPosBeep('tap');
                  setRiderFilter('all');
                  setDelivDispatchFilter('all');
                  setDelivCodFilter('all');
                  setDelivZoneFilter('all');
                  setDelivSearch('');
                }}
                className="h-9 px-3 rounded-full btn-3d-amber text-xs font-bold flex items-center gap-1"
              >
                <X className="h-3.5 w-3.5" />
                <span>Reset Delivery Filters</span>
              </button>
            )}
            <button
              type="button"
              onClick={() =>
                handlePrintThermalDeliveryAnalytics(riderFilter !== 'all' ? riderFilter : undefined)
              }
              className="h-9 px-3.5 rounded-full btn-3d-primary text-xs font-bold flex items-center gap-1.5 whitespace-nowrap"
            >
              <Printer className="h-3.5 w-3.5" />
              <span>
                Print Thermal ({printers.customerPrinter.paperWidth})
              </span>
            </button>
            <button
              type="button"
              onClick={() => {
                playPosBeep('tap');
                setA4InitialSheet('delivery');
                setShowA4Modal(true);
              }}
              className="h-9 px-3.5 rounded-full btn-3d-surface text-xs font-bold flex items-center gap-1.5 whitespace-nowrap"
            >
              <FileSpreadsheet className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
              <span>A4 / Other Printer</span>
            </button>
            <button
              type="button"
              onClick={handleExportDeliveryCsv}
              className="h-9 px-3.5 rounded-full btn-3d-surface text-xs font-bold flex items-center gap-1.5 whitespace-nowrap"
            >
              <Download className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
              <span>Delivery CSV</span>
            </button>
          </div>
        </div>

        {/* Dedicated Delivery Analytics Filter Strip */}
        <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/75 dark:bg-slate-900/60 p-2.5">
          <div className="flex items-center gap-1.5 text-[11px] font-bold text-slate-600 dark:text-slate-300 px-1.5">
            <Filter className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
            <span>Filters:</span>
          </div>

          <div className="relative">
            <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              value={delivSearch}
              onChange={(e) => setDelivSearch(e.target.value)}
              placeholder="Order #, phone, address, rider..."
              className="h-8 pl-8 pr-3 rounded-full border border-slate-300/80 dark:border-slate-700 bg-white dark:bg-slate-950 text-[11px] w-48 text-slate-900 dark:text-slate-100"
            />
          </div>

          <select
            aria-label="Delivery analytics rider filter"
            value={riderFilter}
            onChange={(e) => setRiderFilter(e.target.value)}
            className="h-8 px-3 rounded-full border border-slate-300/80 dark:border-slate-700 bg-white dark:bg-slate-950 text-[11px] font-bold text-slate-800 dark:text-slate-100"
          >
            <option value="all">All Riders ({deliveryAnalytics.riders.length})</option>
            {deliveryAnalytics.riders.map((r) => (
              <option key={r.riderName} value={r.riderName}>
                {r.riderName} ({r.totalDeliveries})
              </option>
            ))}
          </select>

          <select
            aria-label="Delivery dispatch status filter"
            value={delivDispatchFilter}
            onChange={(e) =>
              setDelivDispatchFilter(e.target.value as 'all' | DeliveryDispatchStatus)
            }
            className="h-8 px-3 rounded-full border border-slate-300/80 dark:border-slate-700 bg-white dark:bg-slate-950 text-[11px] font-bold text-slate-800 dark:text-slate-100"
          >
            <option value="all">All Dispatch Stages</option>
            <option value="pending">Pending Dispatch</option>
            <option value="out_for_delivery">Out for Delivery</option>
            <option value="delivered">Delivered</option>
          </select>

          <select
            aria-label="Delivery COD status filter"
            value={delivCodFilter}
            onChange={(e) =>
              setDelivCodFilter(
                e.target.value as 'all' | 'unsettled_cod' | 'settled_cod' | 'digital'
              )
            }
            className="h-8 px-3 rounded-full border border-slate-300/80 dark:border-slate-700 bg-white dark:bg-slate-950 text-[11px] font-bold text-slate-800 dark:text-slate-100"
          >
            <option value="all">All COD &amp; Payments</option>
            <option value="unsettled_cod">Unsettled COD Due</option>
            <option value="settled_cod">Settled COD Handed Over</option>
            <option value="digital">Digital / Prepaid</option>
          </select>

          {deliveryZones.length > 0 && (
            <select
              aria-label="Delivery zone filter"
              value={delivZoneFilter}
              onChange={(e) => setDelivZoneFilter(e.target.value)}
              className="h-8 px-3 rounded-full border border-slate-300/80 dark:border-slate-700 bg-white dark:bg-slate-950 text-[11px] font-bold text-slate-800 dark:text-slate-100"
            >
              <option value="all">All Zones</option>
              {deliveryZones.map((z) => (
                <option key={z} value={z}>
                  {z}
                </option>
              ))}
            </select>
          )}
        </div>

        {deliveryFeedback && (
          <div className="px-3.5 py-2 rounded-2xl bg-blue-50/90 dark:bg-blue-950/60 border border-blue-200 dark:border-blue-800 text-xs font-semibold text-blue-800 dark:text-blue-200">
            {deliveryFeedback}
          </div>
        )}

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          {[
            {
              label: 'Delivery Orders',
              val: String(filteredDeliveryAnalytics.totalOrders),
              sub: `${filteredDeliveryAnalytics.settledCount} settled · ${filteredDeliveryAnalytics.activeCount} active`,
            },
            {
              label: 'Delivery Sales',
              val: formatMoney(filteredDeliveryAnalytics.grossSales, shop.currency),
              sub: `Avg Bill: ${formatMoney(filteredDeliveryAnalytics.avgTicket, shop.currency)}`,
            },
            {
              label: 'Delivery Charges',
              val: formatMoney(filteredDeliveryAnalytics.totalDeliveryFees, shop.currency),
              sub: `Incl. active: ${formatMoney(filteredDeliveryAnalytics.allDeliveryFees, shop.currency)}`,
            },
            {
              label: 'COD Cash / Digital',
              val: formatMoney(filteredDeliveryAnalytics.cashCollected, shop.currency),
              sub: `Digital: ${formatMoney(filteredDeliveryAnalytics.digitalCollected, shop.currency)}${
                filteredDeliveryAnalytics.pendingCodTotal > 0
                  ? ` · Due: ${formatMoney(filteredDeliveryAnalytics.pendingCodTotal, shop.currency)}`
                  : ''
              }`,
            },
          ].map((kpi) => (
            <div
              key={kpi.label}
              className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/75 dark:bg-slate-900/60 px-3.5 py-2.5"
            >
              <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                {kpi.label}
              </div>
              <div className="mt-1 font-mono text-lg font-extrabold text-slate-900 dark:text-white tabular-nums">
                {kpi.val}
              </div>
              <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 truncate">
                {kpi.sub}
              </div>
            </div>
          ))}
        </div>

        {/* Delivery Boys Leaderboard */}
        <div className="rounded-2xl border border-slate-200/80 dark:border-slate-800 overflow-hidden bg-white/70 dark:bg-slate-950/50">
          <div className="px-3.5 py-2.5 border-b border-slate-200/80 dark:border-slate-800 flex items-center justify-between text-xs font-bold text-slate-700 dark:text-slate-200">
            <span>Delivery Boys Performance ({filteredDeliveryAnalytics.riders.length})</span>
            <span className="text-[11px] font-normal text-slate-500 dark:text-slate-400">
              Tap Orders to expand individual drops or Print Manifest
            </span>
          </div>
          {riderBanner && (
            <div className="mx-4 mt-3 rounded-xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50/90 dark:bg-emerald-950/50 px-3 py-2 flex items-center justify-between text-xs font-bold text-emerald-800 dark:text-emerald-200">
              <span>{riderBanner}</span>
              <button
                type="button"
                onClick={() => setRiderBanner('')}
                className="text-emerald-600 dark:text-emerald-300 underline"
              >
                Dismiss
              </button>
            </div>
          )}
          {filteredDeliveryAnalytics.riders.length === 0 ? (
            <div className="py-6 text-center text-xs text-slate-400">
              {hasActiveDeliveryFilters
                ? 'No delivery orders match the active delivery filters.'
                : `No delivery orders recorded in ${periodLabel}.`}
            </div>
          ) : (
            <div className="overflow-x-auto pos-scroll">
              <table className="w-full min-w-[780px] text-left border-collapse text-xs">
                <thead className="bg-slate-50/90 dark:bg-slate-900/90 border-b border-slate-200 dark:border-slate-800 text-[11px] font-bold text-slate-500 dark:text-slate-400">
                  <tr>
                    <th className="py-2.5 px-3.5">Delivery Boy &amp; Contact</th>
                    <th className="py-2.5 px-3.5">Order Numbers</th>
                    <th className="py-2.5 px-3.5 text-right">Deliveries</th>
                    <th className="py-2.5 px-3.5 text-center">Pend / Out / Done</th>
                    <th className="py-2.5 px-3.5 text-right">Deliv Charges</th>
                    <th className="py-2.5 px-3.5 text-right">Cash (COD)</th>
                    <th className="py-2.5 px-3.5 text-right">Unsettled COD</th>
                    <th className="py-2.5 px-3.5 text-right">Total Sales</th>
                    <th className="py-2.5 px-3.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                  {filteredDeliveryAnalytics.riders.map((r) => {
                    const selected = riderFilter === r.riderName;
                    const isExpanded = expandedRider === r.riderName;
                    const riderOrders = filteredDeliveryOrders.filter(
                      (o) =>
                        o.status !== 'voided' &&
                        o.status !== 'refunded' &&
                        ((o.deliveryInfo?.riderName || '').trim() || 'Unassigned') === r.riderName
                    );
                    const riderProfile = (shop.deliveryRiderDirectory || []).find(
                      (p) => p.name.toLowerCase() === r.riderName.toLowerCase()
                    );
                    const phoneDisplay = r.riderPhone || riderProfile?.phone || '';
                    const waDigits = phoneDisplay.replace(/\D/g, '');
                    const commissionPerOrder = riderProfile?.commissionPerDelivery || 0;
                    const estimatedCommission = roundMoney(r.totalDeliveries * commissionPerOrder);
                    return (
                      <React.Fragment key={r.riderName}>
                        <tr
                          onClick={() => {
                            playPosBeep('tap');
                            setRiderFilter((prev) => (prev === r.riderName ? 'all' : r.riderName));
                          }}
                          className={`cursor-pointer transition-colors ${
                            selected
                              ? 'bg-blue-50/90 dark:bg-blue-950/40'
                              : 'hover:bg-slate-50/80 dark:hover:bg-slate-900/40'
                          }`}
                        >
                          <td className="py-2.5 px-3.5">
                            <div className="font-bold text-slate-900 dark:text-white">{r.riderName}</div>
                            <div
                              className="flex flex-wrap items-center gap-2 mt-0.5 text-[10px]"
                              onClick={(e) => e.stopPropagation()}
                            >
                              {phoneDisplay ? (
                                <>
                                  <a
                                    href={`tel:${phoneDisplay}`}
                                    className="inline-flex items-center gap-0.5 font-mono text-blue-600 dark:text-blue-400 hover:underline"
                                  >
                                    <Phone className="h-2.5 w-2.5" />
                                    {phoneDisplay}
                                  </a>
                                  {waDigits.length >= 7 && (
                                    <a
                                      href={`https://wa.me/${waDigits}`}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="inline-flex items-center gap-0.5 font-semibold text-emerald-600 dark:text-emerald-400 hover:underline"
                                    >
                                      <MessageCircle className="h-2.5 w-2.5" />
                                      WhatsApp
                                    </a>
                                  )}
                                </>
                              ) : (
                                <span className="text-slate-400">No phone saved</span>
                              )}
                              {commissionPerOrder > 0 && (
                                <span className="font-mono text-amber-700 dark:text-amber-300">
                                  · Comm {formatMoney(estimatedCommission, shop.currency)}
                                </span>
                              )}
                            </div>
                          </td>
                          <td
                            className="py-2.5 px-3.5 font-mono text-[10.5px] text-slate-700 dark:text-slate-300 max-w-[220px]"
                            title={r.orderNumbers.join(', ')}
                          >
                            {r.orderNumbers.length > 0 ? (
                              <div className="flex flex-wrap gap-1">
                                {r.orderNumbers.slice(0, 6).map((ordNo) => (
                                  <span
                                    key={ordNo}
                                    className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-200 whitespace-nowrap"
                                  >
                                    {ordNo}
                                  </span>
                                ))}
                                {r.orderNumbers.length > 6 && (
                                  <span className="text-slate-500 font-bold">
                                    +{r.orderNumbers.length - 6} more
                                  </span>
                                )}
                              </div>
                            ) : (
                              <span className="text-slate-400">—</span>
                            )}
                          </td>
                          <td className="py-2.5 px-3.5 text-right font-mono font-extrabold text-blue-600 dark:text-blue-400 tabular-nums">
                            {r.totalDeliveries}
                          </td>
                          <td className="py-2.5 px-3.5 text-center font-mono text-[11px] text-slate-600 dark:text-slate-300 tabular-nums">
                            {r.pendingCount} / {r.outForDeliveryCount} / {r.deliveredCount}
                          </td>
                          <td className="py-2.5 px-3.5 text-right font-mono font-semibold text-slate-800 dark:text-slate-200 tabular-nums">
                            {formatMoney(r.totalDeliveryCharges, shop.currency)}
                          </td>
                          <td className="py-2.5 px-3.5 text-right font-mono text-emerald-700 dark:text-emerald-400 tabular-nums">
                            {formatMoney(r.cashCollected, shop.currency)}
                          </td>
                          <td className="py-2.5 px-3.5 text-right font-mono font-bold tabular-nums">
                            {r.unsettledCodTotal > 0 ? (
                              <span className="text-amber-600 dark:text-amber-400">
                                {formatMoney(r.unsettledCodTotal, shop.currency)} ({r.unsettledCodCount})
                              </span>
                            ) : (
                              <span className="text-emerald-600 dark:text-emerald-400">Settled</span>
                            )}
                          </td>
                          <td className="py-2.5 px-3.5 text-right font-mono font-bold text-slate-900 dark:text-white tabular-nums">
                            {formatMoney(r.totalSales, shop.currency)}
                          </td>
                          <td className="py-2.5 px-3.5 text-right" onClick={(e) => e.stopPropagation()}>
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => {
                                  playPosBeep('tap');
                                  setExpandedRider((prev) =>
                                    prev === r.riderName ? null : r.riderName
                                  );
                                }}
                                className="h-7 px-2.5 rounded-full btn-3d-surface text-[11px] font-bold inline-flex items-center gap-1 whitespace-nowrap"
                              >
                                {isExpanded ? (
                                  <ChevronUp className="h-3 w-3" />
                                ) : (
                                  <ChevronDown className="h-3 w-3" />
                                )}
                                <span>Orders ({riderOrders.length})</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => handlePrintRiderManifest(r)}
                                className="h-7 px-2.5 rounded-full btn-3d-surface text-[11px] font-bold inline-flex items-center gap-1 whitespace-nowrap"
                                title="Print thermal Rider Dispatch Manifest"
                              >
                                <Printer className="h-3 w-3 text-blue-600 dark:text-blue-400" />
                                <span>Manifest</span>
                              </button>
                              {onSettleRiderCod && r.unsettledCodTotal > 0 && r.riderName !== 'Unassigned' && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    const res = onSettleRiderCod(r.riderName);
                                    if (!res.ok) {
                                      playPosBeep('error');
                                      setRiderBanner(res.message);
                                      return;
                                    }
                                    playPosBeep('settle');
                                    setRiderBanner(res.message);
                                    const cols = printers.customerPrinter.paperWidth === '58mm' ? 32 : 42;
                                    const slip = formatDeliveryRiderSettlementSlipText(
                                      shop,
                                      { ...r, riderPhone: phoneDisplay || r.riderPhone },
                                      currentUser.name,
                                      res.totalAmount,
                                      res.count,
                                      cols
                                    );
                                    if (shouldRelayToCounter && onEnqueueRemotePrint) {
                                      void onEnqueueRemotePrint({
                                        jobType: 'delivery_slip',
                                        targetPrinter: 'customer',
                                        textPayload: slip,
                                      });
                                    } else {
                                      void dispatchThermalPrintJob(
                                        printers.customerPrinter,
                                        'rider_cod_settlement',
                                        slip
                                      );
                                    }
                                  }}
                                  className="h-7 px-2.5 rounded-full btn-3d-emerald text-[11px] font-bold inline-flex items-center gap-1 whitespace-nowrap"
                                  title="Mark rider's COD orders as settled & print thermal handover slip"
                                >
                                  <CheckCircle2 className="h-3 w-3" />
                                  <span>Settle COD</span>
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => handlePrintThermalDeliveryAnalytics(r.riderName)}
                                className="h-7 px-2.5 rounded-full btn-3d-surface text-[11px] font-bold inline-flex items-center gap-1"
                              >
                                <Printer className="h-3 w-3 text-blue-600 dark:text-blue-400" />
                                <span>Print</span>
                              </button>
                            </div>
                          </td>
                        </tr>
                        {isExpanded && (
                          <tr className="bg-slate-50/90 dark:bg-slate-900/70">
                            <td colSpan={9} className="px-4 py-3">
                              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950/70 overflow-hidden">
                                <div className="px-3 py-2 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-[11px] font-bold text-slate-700 dark:text-slate-200">
                                  <span>
                                    {r.riderName} · Assigned Delivery Orders ({riderOrders.length})
                                  </span>
                                  <span className="font-mono text-slate-500">
                                    Click status chip to advance Pending → Out → Delivered
                                  </span>
                                </div>
                                <div className="overflow-x-auto pos-scroll">
                                  <table className="w-full text-left border-collapse text-[11px]">
                                    <thead className="bg-slate-50 dark:bg-slate-900 text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                                      <tr>
                                        <th className="py-2 px-3">Order &amp; Time</th>
                                        <th className="py-2 px-3">Customer &amp; Phone</th>
                                        <th className="py-2 px-3">Zone / Address</th>
                                        <th className="py-2 px-3 text-right">Fee</th>
                                        <th className="py-2 px-3 text-right">Total</th>
                                        <th className="py-2 px-3">Dispatch / COD</th>
                                        <th className="py-2 px-3 text-right">Slip</th>
                                      </tr>
                                    </thead>
                                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                                      {riderOrders.map((ord) => {
                                        const st: DeliveryDispatchStatus =
                                          ord.deliveryInfo?.dispatchStatus ||
                                          (ord.status === 'settled' ? 'delivered' : 'pending');
                                        const custPhone =
                                          ord.deliveryInfo?.phone || ord.customerPhone || '';
                                        const custName =
                                          ord.deliveryInfo?.customerName ||
                                          ord.customerName ||
                                          'Walk-in / Phone';
                                        return (
                                          <tr key={ord.id}>
                                            <td className="py-2 px-3 whitespace-nowrap font-mono">
                                              <div className="font-bold text-slate-900 dark:text-white">
                                                {ord.orderNumber} #{String(ord.tokenNumber).padStart(3, '0')}
                                              </div>
                                              <div className="text-[10px] text-slate-500">
                                                {new Date(ord.settledAt || ord.createdAt).toLocaleTimeString([], {
                                                  hour: '2-digit',
                                                  minute: '2-digit',
                                                })}
                                              </div>
                                            </td>
                                            <td className="py-2 px-3">
                                              <div className="font-semibold text-slate-800 dark:text-slate-200">
                                                {custName}
                                              </div>
                                              {custPhone && (
                                                <a
                                                  href={`tel:${custPhone}`}
                                                  className="font-mono text-[10px] text-blue-600 dark:text-blue-400 hover:underline"
                                                >
                                                  {custPhone}
                                                </a>
                                              )}
                                            </td>
                                            <td className="py-2 px-3 max-w-[220px] truncate text-slate-600 dark:text-slate-300">
                                              {[ord.deliveryInfo?.zone, ord.deliveryInfo?.address]
                                                .filter(Boolean)
                                                .join(' · ') || '—'}
                                            </td>
                                            <td className="py-2 px-3 text-right font-mono tabular-nums">
                                              {formatMoney(ord.deliveryFeeAmount || 0, shop.currency)}
                                            </td>
                                            <td className="py-2 px-3 text-right font-mono font-bold tabular-nums text-slate-900 dark:text-white">
                                              {formatMoney(ord.grandTotal, shop.currency)}
                                            </td>
                                            <td className="py-2 px-3 whitespace-nowrap">
                                              <div className="flex items-center gap-1.5">
                                                {onUpdateDeliveryInfo ? (
                                                  <button
                                                    type="button"
                                                    onClick={() => {
                                                      const next: DeliveryDispatchStatus =
                                                        st === 'pending'
                                                          ? 'out_for_delivery'
                                                          : st === 'out_for_delivery'
                                                          ? 'delivered'
                                                          : 'pending';
                                                      playPosBeep('tap');
                                                      onUpdateDeliveryInfo(ord.id, {
                                                        dispatchStatus: next,
                                                      });
                                                    }}
                                                    className="px-2 py-0.5 rounded border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/60 font-bold uppercase text-[9.5px] text-blue-700 dark:text-blue-300"
                                                  >
                                                    {st.replace(/_/g, ' ')}
                                                  </button>
                                                ) : (
                                                  <span className="uppercase font-bold text-[10px]">
                                                    {st.replace(/_/g, ' ')}
                                                  </span>
                                                )}
                                                <span
                                                  className={`text-[10px] font-mono ${
                                                    ord.deliveryInfo?.codSettled
                                                      ? 'text-emerald-600 dark:text-emerald-400'
                                                      : 'text-amber-600 dark:text-amber-400'
                                                  }`}
                                                >
                                                  {ord.deliveryInfo?.codSettled ? 'COD Paid' : 'COD Due'}
                                                </span>
                                              </div>
                                            </td>
                                            <td className="py-2 px-3 text-right whitespace-nowrap">
                                              <button
                                                type="button"
                                                onClick={() => {
                                                  const cols =
                                                    printers.customerPrinter.paperWidth === '58mm'
                                                      ? 32
                                                      : 42;
                                                  const slip = formatDeliveryDispatchSlipText(
                                                    ord,
                                                    shop,
                                                    cols
                                                  );
                                                  if (shouldRelayToCounter && onEnqueueRemotePrint) {
                                                    void onEnqueueRemotePrint({
                                                      jobType: 'delivery_slip',
                                                      targetPrinter: 'customer',
                                                      order: ord,
                                                      textPayload: slip,
                                                    });
                                                  } else {
                                                    void dispatchThermalPrintJob(
                                                      printers.customerPrinter,
                                                      'delivery_slip',
                                                      slip
                                                    );
                                                  }
                                                }}
                                                className="h-6 px-2.5 rounded-full btn-3d-surface text-[10px] font-bold"
                                              >
                                                Slip
                                              </button>
                                            </td>
                                          </tr>
                                        );
                                      })}
                                    </tbody>
                                  </table>
                                </div>
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>

      {/* Orders Ledger */}
      <section className="glass-bubble-panel rounded-[24px] overflow-hidden flex flex-col">
        <div className="p-4 border-b border-slate-200/70 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-extrabold text-slate-900 dark:text-white">
              Orders Ledger &amp; Thermal Reprint
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {filteredOrders.length} matching records · {periodLabel}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="h-4 w-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search order, token, guest, rider..."
                className="h-10 pl-10 pr-4 rounded-full border border-slate-300/80 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs w-60 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>

            <div className="flex items-center gap-1 p-1 bubble-dock rounded-full">
              {(['all', 'settled', 'open', 'held', 'voided', 'refunded'] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => {
                    playPosBeep('tap');
                    setStatusFilter(st);
                  }}
                  className={`h-8 px-3 rounded-full text-[11px] font-bold capitalize whitespace-nowrap shrink-0 ${
                    statusFilter === st
                      ? 'btn-3d-primary'
                      : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  {st}
                </button>
              ))}
            </div>

            <select
              aria-label="Filter order channel"
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value as 'all' | OrderType)}
              className="h-10 px-3.5 rounded-full border border-slate-300/80 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-800 dark:text-slate-200"
            >
              <option value="all">All Channels</option>
              <option value="dine_in">Dine-In</option>
              <option value="takeaway">Takeaway</option>
              <option value="delivery">Delivery</option>
            </select>

            {deliveryAnalytics.riders.length > 0 && (
              <select
                aria-label="Filter by delivery boy"
                value={riderFilter}
                onChange={(e) => setRiderFilter(e.target.value)}
                className="h-10 px-3.5 rounded-full border border-slate-300/80 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-800 dark:text-slate-200"
              >
                <option value="all">All Riders</option>
                {deliveryAnalytics.riders.map((r) => (
                  <option key={r.riderName} value={r.riderName}>
                    {r.riderName} ({r.totalDeliveries})
                  </option>
                ))}
              </select>
            )}

            <select
              aria-label="Filter payment method"
              value={paymentFilter}
              onChange={(e) =>
                setPaymentFilter(e.target.value as 'all' | 'cash' | 'card' | 'bank' | 'online')
              }
              className="h-10 px-3.5 rounded-full border border-slate-300/80 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-800 dark:text-slate-200"
            >
              <option value="all">All Payments</option>
              <option value="cash">Cash</option>
              <option value="card">Card / POS</option>
              <option value="bank">Bank Transfer</option>
              <option value="online">Raast / Online</option>
            </select>

            <button
              type="button"
              onClick={handleExportCsv}
              className="h-10 px-4 rounded-full btn-3d-surface text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Download className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
              <span>Export CSV</span>
            </button>
          </div>
        </div>

        {refundFeedback && (
          <div className="px-4 py-2 bg-emerald-50/90 dark:bg-emerald-950/60 border-b border-emerald-200 dark:border-emerald-800 text-xs font-semibold text-emerald-800 dark:text-emerald-300">
            {refundFeedback}
          </div>
        )}

        <div className="overflow-x-auto pos-scroll">
          <table className="w-full min-w-[680px] text-left border-collapse text-xs">
            <thead className="bg-slate-50/95 dark:bg-slate-900/95 backdrop-blur-md border-b border-slate-200 dark:border-slate-800 text-[11px] font-bold text-slate-500 dark:text-slate-400">
              <tr>
                <th className="py-3 px-4">Order &amp; Token</th>
                <th className="py-3 px-4">Channel / Guest</th>
                <th className="py-3 px-4">Items</th>
                <th className="py-3 px-4">Tender</th>
                <th className="py-3 px-4 text-right">Total</th>
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
              {filteredOrders.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-slate-400">
                    No orders match the selected date range or filter criteria.
                  </td>
                </tr>
              ) : (
                filteredOrders.map((ord) => {
                  const statusBadge =
                    ord.status === 'settled'
                      ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                      : ord.status === 'refunded'
                      ? 'bg-violet-50 dark:bg-violet-950/60 text-violet-700 dark:text-violet-300 border-violet-200 dark:border-violet-800'
                      : ord.status === 'open'
                      ? 'bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 border-blue-200 dark:border-blue-800'
                      : ord.status === 'held'
                      ? 'bg-amber-50 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800'
                      : 'bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800';

                  const orderTickets = kdsTickets.filter((t) => t.orderId === ord.id);

                  return (
                    <tr
                      key={ord.id}
                      className="hover:bg-slate-50/70 dark:hover:bg-slate-900/40 transition-colors"
                    >
                      <td className="py-3 px-4 whitespace-nowrap">
                        <div className="font-mono font-bold text-slate-900 dark:text-white">
                          {ord.orderNumber}{' '}
                          <span className="text-blue-600 dark:text-blue-400">
                            #{String(ord.tokenNumber).padStart(3, '0')}
                          </span>
                        </div>
                        <div className="font-mono text-[10px] text-slate-500 dark:text-slate-400">
                          {new Date(ord.settledAt || ord.createdAt).toLocaleString()}
                        </div>
                      </td>
                      <td className="py-3 px-4">
                        <div className="font-semibold text-slate-800 dark:text-slate-200 capitalize">
                          {ord.orderType.replace('_', ' ')}
                          {ord.tableName ? ` · ${ord.tableName}` : ''}
                          {ord.guestCount ? ` (${ord.guestCount}p)` : ''}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                          {ord.customerName || ord.deliveryInfo?.customerName || `Staff: ${ord.createdByName}`}
                        </div>
                        {ord.orderType === 'delivery' && (
                          <div className="text-[10.5px] text-blue-700 dark:text-blue-300 flex flex-wrap items-center gap-1.5 mt-0.5">
                            <span>Rider: {ord.deliveryInfo?.riderName || 'Unassigned'}</span>
                            {(ord.deliveryFeeAmount || 0) > 0 && (
                              <span>· Fee: {formatMoney(ord.deliveryFeeAmount || 0, shop.currency)}</span>
                            )}
                            {onUpdateDeliveryInfo && ord.status !== 'voided' && ord.status !== 'refunded' && (
                              <button
                                type="button"
                                onClick={() => {
                                  const cur: DeliveryDispatchStatus =
                                    ord.deliveryInfo?.dispatchStatus ||
                                    (ord.status === 'settled' ? 'delivered' : 'pending');
                                  const next: DeliveryDispatchStatus =
                                    cur === 'pending'
                                      ? 'out_for_delivery'
                                      : cur === 'out_for_delivery'
                                      ? 'delivered'
                                      : 'pending';
                                  playPosBeep('tap');
                                  onUpdateDeliveryInfo(ord.id, { dispatchStatus: next });
                                }}
                                title="Cycle delivery dispatch status"
                                className="px-1.5 py-0.5 rounded border border-blue-200 dark:border-blue-800 bg-blue-50/80 dark:bg-blue-950/60 font-bold uppercase text-[9.5px]"
                              >
                                {(ord.deliveryInfo?.dispatchStatus || (ord.status === 'settled' ? 'delivered' : 'pending')).replace(/_/g, ' ')}
                              </button>
                            )}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-4 max-w-[240px]">
                        <div className="truncate text-slate-700 dark:text-slate-300">
                          {ord.items.map((i) => `${i.quantity}x ${i.name}`).join(', ')}
                        </div>
                        {ord.orderNote && (
                          <div className="text-[10px] text-amber-700 dark:text-amber-400 truncate">
                            Note: {ord.orderNote}
                          </div>
                        )}
                        {ord.refund && (
                          <div className="text-[10px] text-violet-700 dark:text-violet-300 truncate">
                            Refunded via {ord.refund.method.toUpperCase()}: {ord.refund.reason}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-4 font-mono text-[11px] text-slate-600 dark:text-slate-300 whitespace-nowrap">
                        {ord.payments.length > 0
                          ? ord.payments.map((p) => p.method.toUpperCase()).join(' + ')
                          : 'Unpaid / Open'}
                      </td>
                      <td className="py-3 px-4 text-right font-mono font-bold text-slate-900 dark:text-white whitespace-nowrap tabular-nums">
                        {formatMoney(ord.grandTotal, shop.currency)}
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <span
                          className={`inline-flex px-2 py-0.5 rounded-md border text-[10px] font-bold uppercase ${statusBadge}`}
                        >
                          {ord.status}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          {ord.orderType === 'delivery' && (
                            <button
                              type="button"
                              title="Print Rider Dispatch Slip"
                              onClick={() => {
                                const resolvedCols =
                                  printers.customerPrinter.paperWidth === '58mm' ? 32 : 42;
                                const slipText = formatDeliveryDispatchSlipText(
                                  ord,
                                  shop,
                                  resolvedCols
                                );
                                if (shouldRelayToCounter && onEnqueueRemotePrint) {
                                  void onEnqueueRemotePrint({
                                    jobType: 'delivery_slip',
                                    targetPrinter: 'customer',
                                    order: ord,
                                    textPayload: slipText,
                                  }).then((res) => {
                                    if (!res.ok) playPosBeep('error');
                                    setDeliveryFeedback(res.message);
                                    setTimeout(() => setDeliveryFeedback(''), 4000);
                                  });
                                } else {
                                  void dispatchThermalPrintJob(
                                    printers.customerPrinter,
                                    'delivery_slip',
                                    slipText
                                  ).then((res) => {
                                    if (!res.ok) playPosBeep('error');
                                    setDeliveryFeedback(
                                      res.ok
                                        ? `Printed Rider Dispatch Slip for ${ord.orderNumber}`
                                        : `Dispatch slip print failed: ${res.message}`
                                    );
                                    setTimeout(() => setDeliveryFeedback(''), 4000);
                                  });
                                }
                              }}
                              className="h-8 px-3 rounded-full btn-3d-surface text-[11px] font-bold inline-flex items-center gap-1"
                            >
                              <Bike className="h-3 w-3 text-blue-600 dark:text-blue-400" />
                              <span>Slip</span>
                            </button>
                          )}
                          {onReorderOrder && ord.items.length > 0 && (
                            <button
                              type="button"
                              title="Clone order items into active POS cart"
                              onClick={() => {
                                playPosBeep('add');
                                onReorderOrder(ord.items);
                              }}
                              className="h-8 px-3 rounded-full btn-3d-surface text-[11px] font-bold inline-flex items-center gap-1"
                            >
                              <RotateCcw className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
                              <span>Reorder</span>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              playPosBeep('tap');
                              setReprintTarget({ order: ord, tickets: orderTickets });
                            }}
                            className="h-8 px-3 rounded-full btn-3d-surface text-[11px] font-bold inline-flex items-center gap-1"
                          >
                            <Printer className="h-3 w-3 text-blue-600 dark:text-blue-400" />
                            <span>Reprint</span>
                          </button>
                          {canVoid && ord.status === 'settled' && onRefundOrder && (
                            <button
                              type="button"
                              onClick={() => {
                                playPosBeep('tap');
                                setRefundTarget(ord);
                                setRefundReason('');
                                setRefundMethod(ord.payments[0]?.method || 'cash');
                                setRefundRestock(true);
                                setRefundError('');
                              }}
                              className="h-8 px-3 rounded-full btn-3d-emerald text-[11px] font-bold inline-flex items-center gap-1"
                            >
                              <Undo2 className="h-3 w-3" />
                              <span>Refund</span>
                            </button>
                          )}
                          {canVoid && ord.status !== 'voided' && ord.status !== 'refunded' && (
                            <button
                              type="button"
                              onClick={() => {
                                setVoidTarget(ord);
                                setVoidReason('');
                              }}
                              className="h-8 px-3 rounded-full btn-3d-rose text-[11px] font-bold inline-flex items-center gap-1"
                            >
                              <XCircle className="h-3 w-3" />
                              <span>Void</span>
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* A4 Sheet & Excel Workbook Preview Modal */}
      {showA4Modal && (
        <A4ReportPreviewModal
          shop={shop}
          currentUser={currentUser}
          orders={filteredOrders}
          shifts={shiftsInRange}
          expenses={expensesInRange}
          categories={categories}
          menuItems={menuItems}
          periodLabel={periodLabel}
          initialSheet={a4InitialSheet}
          onClose={() => {
            setShowA4Modal(false);
            setA4InitialSheet('summary');
          }}
        />
      )}

      {/* Reprint Receipt & KOT Modal */}
      {reprintTarget && (
        <ReceiptPreviewModal
          order={reprintTarget.order}
          tickets={reprintTarget.tickets}
          shop={shop}
          printers={printers}
          cashierName={reprintTarget.order.settledByName || reprintTarget.order.createdByName}
          printStation={printStation}
          canRelayPrints={canRelayPrints}
          onSendRemotePrint={onEnqueueRemotePrint}
          onClose={() => setReprintTarget(null)}
        />
      )}

      {/* Void Order Reason Modal */}
      {voidTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-md flex items-center justify-center p-4">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!voidReason.trim()) return;
              playPosBeep('error');
              onVoidOrder(voidTarget.id, voidReason.trim());
              setVoidTarget(null);
            }}
            className="glass-bubble-panel rounded-[28px] w-full max-w-sm p-5 shadow-2xl space-y-4"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-rose-600 dark:text-rose-400">
                <AlertTriangle className="h-5 w-5" />
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                  Void Order {voidTarget.orderNumber}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setVoidTarget(null)}
                className="h-8 w-8 rounded-full btn-3d-surface flex items-center justify-center"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              Total: <strong className="font-mono">{formatMoney(voidTarget.grandTotal, shop.currency)}</strong>.
              Voiding is recorded permanently in the security audit trail.
            </p>
            <div>
              <label
                htmlFor="void-reason-input"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
              >
                Void Reason *
              </label>
              <input
                id="void-reason-input"
                type="text"
                required
                placeholder="e.g. Guest cancelled, wrong order punch"
                value={voidReason}
                onChange={(e) => setVoidReason(e.target.value)}
                className="w-full h-11 rounded-2xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-sm text-slate-900 dark:text-white"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setVoidTarget(null)}
                className="h-10 px-4 rounded-full btn-3d-surface text-xs font-bold"
              >
                Cancel
              </button>
              <button type="submit" className="h-10 px-4 rounded-full btn-3d-rose text-xs font-bold">
                Confirm Void
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Refund / Return Order Modal */}
      {refundTarget && onRefundOrder && (
        <div className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-md flex items-center justify-center p-4">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setRefundError('');
              if (!refundReason.trim()) {
                setRefundError('Please enter a reason for this refund.');
                return;
              }
              const res = onRefundOrder(refundTarget.id, {
                reason: refundReason.trim(),
                method: refundMethod,
                restock: refundRestock,
              });
              if (!res.ok) {
                playPosBeep('error');
                setRefundError(res.message);
                return;
              }
              playPosBeep('settle');
              setRefundFeedback(res.message);
              setTimeout(() => setRefundFeedback(''), 3500);
              setRefundTarget(null);
            }}
            className="glass-bubble-panel rounded-[28px] w-full max-w-md p-5 shadow-2xl space-y-4"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-emerald-700 dark:text-emerald-400">
                <Undo2 className="h-5 w-5" />
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                  Refund Order {refundTarget.orderNumber}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setRefundTarget(null)}
                className="h-8 w-8 rounded-full btn-3d-surface flex items-center justify-center"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/70 p-3 flex items-center justify-between text-xs">
              <span className="text-slate-600 dark:text-slate-400">Refund Amount</span>
              <span className="font-mono text-base font-extrabold text-slate-900 dark:text-white tabular-nums">
                {formatMoney(refundTarget.grandTotal, shop.currency)}
              </span>
            </div>

            <div>
              <label
                htmlFor="refund-reason-input"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
              >
                Refund Reason *
              </label>
              <input
                id="refund-reason-input"
                type="text"
                required
                placeholder="e.g. Wrong item delivered, customer return"
                value={refundReason}
                onChange={(e) => setRefundReason(e.target.value)}
                className="w-full h-11 rounded-2xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-sm text-slate-900 dark:text-white"
              />
            </div>

            <div>
              <label
                htmlFor="refund-method-select"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
              >
                Refund Via
              </label>
              <select
                id="refund-method-select"
                value={refundMethod}
                onChange={(e) => setRefundMethod(e.target.value as PaymentMethod)}
                className="w-full h-11 rounded-2xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-sm font-semibold text-slate-900 dark:text-white"
              >
                <option value="cash">Cash Drawer</option>
                <option value="card">Card / POS</option>
                <option value="raast">Raast QR</option>
                <option value="jazzcash">JazzCash</option>
                <option value="easypaisa">EasyPaisa</option>
                <option value="bank">Bank Transfer</option>
              </select>
            </div>

            <label className="flex items-center gap-2.5 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={refundRestock}
                onChange={(e) => setRefundRestock(e.target.checked)}
                className="h-4 w-4 rounded accent-emerald-600"
              />
              <span>Return items to inventory stock</span>
            </label>

            {refundError && (
              <div className="rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/60 px-3 py-2 text-xs font-medium text-rose-700 dark:text-rose-300">
                {refundError}
              </div>
            )}

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRefundTarget(null)}
                className="h-10 px-4 rounded-full btn-3d-surface text-xs font-bold"
              >
                Cancel
              </button>
              <button type="submit" className="h-10 px-5 rounded-full btn-3d-emerald text-xs font-bold">
                Confirm Refund
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
