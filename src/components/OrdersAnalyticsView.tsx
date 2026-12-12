import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Award,
  BarChart3,
  Calendar,
  CalendarRange,
  Download,
  FileSpreadsheet,
  Printer,
  RotateCcw,
  Search,
  Sparkles,
  TrendingUp,
  Users,
  Wallet,
  X,
  XCircle,
} from 'lucide-react';
import type {
  Category,
  ExpenseEntry,
  KdsTicket,
  MenuItem,
  Order,
  OrderItem,
  OrderStatus,
  OrderType,
  PrinterSettings,
  ShiftSession,
  ShopConfig,
  StaffUser,
} from '../types/pos';
import {
  computeCustomRangeBreakdown,
  computeDailyExecutiveComparison,
  computeItemLineTotals,
  computeSalesAnalytics,
  filterRecordsByDateRange,
  formatMoney,
  formatOrdersCsv,
  hasPermission,
  parseLocalDateBounds,
  roundMoney,
  toLocalDateKey,
} from '../core/posEngine';
import { exportFullReportWorkbook } from '../services/excelExportService';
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
  onVoidOrder: (orderId: string, reason: string) => void;
  onReorderOrder?: (items: OrderItem[]) => void;
}

type DateRangeFilter = 'today' | 'yesterday' | 'week' | '30d' | 'all' | 'custom';
type ChartViewMode = 'auto' | 'daily' | 'hourly';
type RankingTab = 'items' | 'staff';

function shiftDays(daysOffset: number): string {
  const now = new Date();
  const target = new Date(now.getFullYear(), now.getMonth(), now.getDate() + daysOffset);
  return toLocalDateKey(target);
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
  onVoidOrder,
  onReorderOrder,
}) => {
  const todayStr = toLocalDateKey(new Date());
  const yesterdayDateStr = shiftDays(-1);
  const [search, setSearch] = useState('');
  const [dateRange, setDateRange] = useState<DateRangeFilter>('today');
  const [customStartDate, setCustomStartDate] = useState<string>(() => shiftDays(-6));
  const [customEndDate, setCustomEndDate] = useState<string>(() => todayStr);
  const [chartMode, setChartMode] = useState<ChartViewMode>('auto');
  const [rankingTab, setRankingTab] = useState<RankingTab>('items');
  const [statusFilter, setStatusFilter] = useState<'all' | OrderStatus>('all');
  const [typeFilter, setTypeFilter] = useState<'all' | OrderType>('all');
  const [paymentFilter, setPaymentFilter] = useState<'all' | 'cash' | 'card' | 'bank' | 'online'>('all');
  const [showA4Modal, setShowA4Modal] = useState(false);
  const [exportingExcel, setExportingExcel] = useState(false);
  const [reprintTarget, setReprintTarget] = useState<{
    order: Order;
    tickets: KdsTicket[];
  } | null>(null);
  const [voidTarget, setVoidTarget] = useState<Order | null>(null);
  const [voidReason, setVoidReason] = useState('');

  const canVoid = hasPermission(currentUser.role, 'pos_void_order');

  const { activeStartStr, activeEndStr, periodLabel, isMultiDay } = useMemo(() => {
    const yesterdayStr = shiftDays(-1);
    const weekAgoStr = shiftDays(-6);
    const monthAgoStr = shiftDays(-29);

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
        activeEndStr
      ),
    [orders, activeStartStr, activeEndStr]
  );

  const expensesInRange = useMemo(
    () => filterRecordsByDateRange(expenses, (e) => e.createdAt, activeStartStr, activeEndStr),
    [expenses, activeStartStr, activeEndStr]
  );

  const shiftsInRange = useMemo(() => {
    if (!activeStartStr && !activeEndStr) return shifts;
    const { startMs, endMs } = parseLocalDateBounds(activeStartStr, activeEndStr);
    return shifts.filter((sh) => {
      const opened = new Date(sh.openedAt).getTime();
      const closed = sh.closedAt ? new Date(sh.closedAt).getTime() : Date.now();
      return (endMs === null || opened <= endMs) && (startMs === null || closed >= startMs);
    });
  }, [shifts, activeStartStr, activeEndStr]);

  const analytics = useMemo(() => computeSalesAnalytics(ordersInRange), [ordersInRange]);

  const rangeBreakdown = useMemo(
    () => computeCustomRangeBreakdown(ordersInRange, expensesInRange, activeStartStr, activeEndStr),
    [ordersInRange, expensesInRange, activeStartStr, activeEndStr]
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
        o.createdByName.toLowerCase().includes(q)
      );
    });
  }, [ordersInRange, search, statusFilter, typeFilter, paymentFilter]);

  const dailyComparison = useMemo(
    () =>
      computeDailyExecutiveComparison(
        orders,
        expenses,
        menuItems,
        todayStr,
        yesterdayDateStr
      ),
    [orders, expenses, menuItems, todayStr, yesterdayDateStr]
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
    const { startMs, endMs } = parseLocalDateBounds(activeStartStr, activeEndStr);
    if (startMs === null || endMs === null) return 1;
    return Math.max(1, Math.round((endMs - startMs) / 86400000));
  }, [activeStartStr, activeEndStr, rangeBreakdown.dailySeries.length]);

  const handleExportCsv = () => {
    playPosBeep('add');
    const csv = formatOrdersCsv(filteredOrders);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `TrivoxPOS_${shop.shop_id}_Orders_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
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
    setCustomStartDate(shiftDays(-daysBack));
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
    <div className="flex-1 min-h-0 overflow-y-auto pos-scroll p-5 space-y-5">
      {/* Executive Command Header & Custom Date Analytics Bar */}
      <div className="glass-bubble-panel rounded-[24px] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-lg font-extrabold text-slate-900 dark:text-white tracking-tight">
              Sales Analytics &amp; A4 Accounting Reports
            </h1>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {shop.name} · {ordersInRange.length} orders · {expensesInRange.length} expenses in{' '}
              <span className="font-semibold text-slate-700 dark:text-slate-200">{periodLabel}</span>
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
                placeholder="Search order, token, guest..."
                className="h-10 pl-10 pr-4 rounded-full border border-slate-300/80 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs w-60 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>

            <div className="flex items-center gap-1 p-1 bubble-dock rounded-full">
              {(['all', 'settled', 'open', 'held', 'voided'] as const).map((st) => (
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

        <div className="overflow-x-auto pos-scroll">
          <table className="w-full text-left border-collapse text-xs">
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
                      </td>
                      <td className="py-3 px-4 font-mono text-[11px] text-slate-600 dark:text-slate-300 whitespace-nowrap">
                        {ord.payments.length > 0
                          ? ord.payments.map((p) => p.method.toUpperCase()).join(' + ')
                          : 'Unpaid / Open'}
                      </td>
                      <td className="py-3 px-4 text-right font-mono font-bold text-slate-900 dark:text-white whitespace-nowrap">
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
                          {canVoid && ord.status !== 'voided' && (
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
          onClose={() => setShowA4Modal(false)}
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
    </div>
  );
};
