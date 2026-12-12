import type {
  BackupEnvelope,
  DiscountRule,
  ExpenseEntry,
  KdsTicket,
  MenuItem,
  NavTab,
  Order,
  OrderItem,
  OrderType,
  PaymentSplit,
  ShiftSession,
  ShopConfig,
  ShopDatabase,
  StaffRole,
  TaxMode,
} from '../types/pos';

export function roundMoney(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function formatMoney(amount: number, currency = 'PKR'): string {
  const rounded = roundMoney(amount);
  const formatted = rounded.toLocaleString('en-US', {
    minimumFractionDigits: rounded % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  });
  return `${currency} ${formatted}`;
}

export function computeItemUnitTotal(item: OrderItem): number {
  const modifiersSum = item.modifiers.reduce((sum, mod) => sum + mod.priceDelta, 0);
  return roundMoney(item.unitPrice + modifiersSum);
}

export function computeItemLineTotals(item: OrderItem): {
  grossLine: number;
  itemDiscountAmount: number;
  netLine: number;
} {
  const unitWithMods = computeItemUnitTotal(item);
  const grossLine = roundMoney(unitWithMods * item.quantity);
  let itemDiscountAmount = 0;

  if (item.itemDiscount && item.itemDiscount.value > 0) {
    if (item.itemDiscount.type === 'percent') {
      const pct = Math.min(100, Math.max(0, item.itemDiscount.value));
      itemDiscountAmount = roundMoney((grossLine * pct) / 100);
    } else {
      itemDiscountAmount = roundMoney(Math.min(grossLine, Math.max(0, item.itemDiscount.value)));
    }
  }

  return {
    grossLine,
    itemDiscountAmount,
    netLine: roundMoney(Math.max(0, grossLine - itemDiscountAmount)),
  };
}

export interface CartTotals {
  subtotal: number;
  itemDiscountTotal: number;
  billDiscountAmount: number;
  loyaltyDiscountAmount: number;
  discountTotal: number;
  serviceChargeAmount: number;
  deliveryFeeAmount: number;
  tipAmount: number;
  taxableAmount: number;
  taxTotal: number;
  grandTotal: number;
}

export function computeCartTotals(
  items: OrderItem[],
  billDiscount: DiscountRule | undefined,
  taxRatePercent: number,
  taxMode: TaxMode,
  loyaltyDiscountAmount = 0,
  serviceChargePercent = 0,
  deliveryFeeAmount = 0,
  tipAmount = 0
): CartTotals {
  let subtotal = 0;
  let itemDiscountTotal = 0;
  let afterItemDiscounts = 0;

  for (const item of items) {
    const line = computeItemLineTotals(item);
    subtotal = roundMoney(subtotal + line.grossLine);
    itemDiscountTotal = roundMoney(itemDiscountTotal + line.itemDiscountAmount);
    afterItemDiscounts = roundMoney(afterItemDiscounts + line.netLine);
  }

  let billDiscountAmount = 0;
  if (billDiscount && billDiscount.value > 0 && afterItemDiscounts > 0) {
    if (billDiscount.type === 'percent') {
      const pct = Math.min(100, Math.max(0, billDiscount.value));
      billDiscountAmount = roundMoney((afterItemDiscounts * pct) / 100);
    } else {
      billDiscountAmount = roundMoney(Math.min(afterItemDiscounts, Math.max(0, billDiscount.value)));
    }
  }

  const afterBillDiscount = roundMoney(Math.max(0, afterItemDiscounts - billDiscountAmount));
  const clampedLoyaltyDiscount = roundMoney(Math.min(afterBillDiscount, Math.max(0, loyaltyDiscountAmount)));
  const netSales = roundMoney(Math.max(0, afterBillDiscount - clampedLoyaltyDiscount));
  const discountTotal = roundMoney(itemDiscountTotal + billDiscountAmount + clampedLoyaltyDiscount);

  const safeServiceRate = Math.max(0, serviceChargePercent);
  const serviceChargeAmount =
    netSales > 0 && safeServiceRate > 0 ? roundMoney((netSales * safeServiceRate) / 100) : 0;
  const safeDeliveryFee = netSales > 0 ? roundMoney(Math.max(0, deliveryFeeAmount)) : 0;
  const safeTip = netSales > 0 ? roundMoney(Math.max(0, tipAmount)) : 0;

  const safeTaxRate = Math.max(0, taxRatePercent);
  let taxTotal = 0;
  let taxableAmount = netSales;
  let baseGrandTotal = netSales;

  if (safeTaxRate > 0 && netSales > 0) {
    if (taxMode === 'exclusive') {
      taxTotal = roundMoney((netSales * safeTaxRate) / 100);
      taxableAmount = netSales;
      baseGrandTotal = roundMoney(netSales + taxTotal);
    } else {
      taxTotal = roundMoney(netSales - netSales / (1 + safeTaxRate / 100));
      taxableAmount = roundMoney(netSales - taxTotal);
      baseGrandTotal = netSales;
    }
  }

  const grandTotal = roundMoney(baseGrandTotal + serviceChargeAmount + safeDeliveryFee + safeTip);

  return {
    subtotal,
    itemDiscountTotal,
    billDiscountAmount,
    loyaltyDiscountAmount: clampedLoyaltyDiscount,
    discountTotal,
    serviceChargeAmount,
    deliveryFeeAmount: safeDeliveryFee,
    tipAmount: safeTip,
    taxableAmount,
    taxTotal,
    grandTotal,
  };
}

export function computeSplitByGuests(grandTotal: number, guestCount: number): number[] {
  const safeCount = Math.max(1, Math.floor(guestCount));
  const baseShare = Math.floor((grandTotal / safeCount) * 100) / 100;
  const shares = Array.from({ length: safeCount }, () => baseShare);
  const sumBase = roundMoney(baseShare * safeCount);
  const remainder = roundMoney(grandTotal - sumBase);
  if (remainder > 0) {
    shares[0] = roundMoney(shares[0] + remainder);
  }
  return shares;
}

export function validatePaymentSettlement(
  grandTotal: number,
  payments: PaymentSplit[]
): {
  valid: boolean;
  paidTotal: number;
  changeDue: number;
  shortfall: number;
  error?: string;
} {
  const positivePayments = payments.filter((p) => p.amount > 0);
  const paidTotal = roundMoney(positivePayments.reduce((sum, p) => sum + p.amount, 0));

  if (grandTotal <= 0) {
    return { valid: true, paidTotal: 0, changeDue: 0, shortfall: 0 };
  }

  if (positivePayments.length === 0) {
    return {
      valid: false,
      paidTotal: 0,
      changeDue: 0,
      shortfall: grandTotal,
      error: 'Full payment is required upfront. Credit/Udhaar settlement is disabled.',
    };
  }

  if (paidTotal + 0.001 < grandTotal) {
    return {
      valid: false,
      paidTotal,
      changeDue: 0,
      shortfall: roundMoney(grandTotal - paidTotal),
      error: `Payment short by ${roundMoney(grandTotal - paidTotal)}. Partial unpaid credit tabs are not permitted.`,
    };
  }

  const nonCashTotal = roundMoney(
    positivePayments.filter((p) => p.method !== 'cash').reduce((sum, p) => sum + p.amount, 0)
  );
  if (nonCashTotal > grandTotal + 0.01) {
    return {
      valid: false,
      paidTotal,
      changeDue: 0,
      shortfall: 0,
      error: 'Card and online transfer amounts cannot exceed the grand total.',
    };
  }

  const changeDue = roundMoney(Math.max(0, paidTotal - grandTotal));
  return { valid: true, paidTotal, changeDue, shortfall: 0 };
}

export function deductInventoryForOrder(menuItems: MenuItem[], orderItems: OrderItem[]): MenuItem[] {
  const qtyByMenuId = new Map<string, number>();
  for (const line of orderItems) {
    qtyByMenuId.set(line.menuItemId, (qtyByMenuId.get(line.menuItemId) || 0) + line.quantity);
  }

  return menuItems.map((item) => {
    const used = qtyByMenuId.get(item.id);
    if (!used || !item.trackStock) return item;
    const nextQty = Math.round(Math.max(0, item.stockQty - used) * 1000) / 1000;
    return {
      ...item,
      stockQty: nextQty,
      available: nextQty > 0 ? item.available : false,
    };
  });
}

export interface ShiftFinancials {
  settledOrderCount: number;
  voidedOrderCount: number;
  grossSales: number;
  discountsGiven: number;
  taxCollected: number;
  cashSales: number;
  cardSales: number;
  bankSales: number;
  onlineSales: number;
  drawerExpenses: number;
  totalExpenses: number;
  netProfit: number;
  expectedDrawerCash: number;
}

export function computeShiftFinancials(
  shift: ShiftSession,
  orders: Order[],
  expenses: ExpenseEntry[]
): ShiftFinancials {
  const shiftStartMs = new Date(shift.openedAt).getTime();
  const shiftEndMs = shift.closedAt ? new Date(shift.closedAt).getTime() : Date.now() + 86400000;

  const shiftOrders = orders.filter((o) => {
    if (o.status === 'settled' && o.settledAt) {
      const t = new Date(o.settledAt).getTime();
      return t >= shiftStartMs && t <= shiftEndMs;
    }
    if (o.status === 'voided') {
      const t = new Date(o.createdAt).getTime();
      return t >= shiftStartMs && t <= shiftEndMs;
    }
    return false;
  });

  const shiftExpenses = expenses.filter((e) => {
    const t = new Date(e.createdAt).getTime();
    return t >= shiftStartMs && t <= shiftEndMs;
  });

  let grossSales = 0;
  let discountsGiven = 0;
  let taxCollected = 0;
  let cashSales = 0;
  let cardSales = 0;
  let bankSales = 0;
  let onlineSales = 0;
  let settledOrderCount = 0;
  let voidedOrderCount = 0;

  for (const order of shiftOrders) {
    if (order.status === 'voided') {
      voidedOrderCount += 1;
      continue;
    }
    settledOrderCount += 1;
    grossSales = roundMoney(grossSales + order.grandTotal);
    discountsGiven = roundMoney(discountsGiven + order.discountTotal);
    taxCollected = roundMoney(taxCollected + order.taxTotal);

    const netCashForOrder = Math.max(
      0,
      order.payments.filter((p) => p.method === 'cash').reduce((s, p) => s + p.amount, 0) - order.changeDue
    );
    const cardForOrder = order.payments.filter((p) => p.method === 'card').reduce((s, p) => s + p.amount, 0);
    const bankForOrder = order.payments.filter((p) => p.method === 'bank').reduce((s, p) => s + p.amount, 0);
    const onlineForOrder = order.payments
      .filter((p) => p.method !== 'cash' && p.method !== 'card' && p.method !== 'bank')
      .reduce((s, p) => s + p.amount, 0);

    cashSales = roundMoney(cashSales + netCashForOrder);
    cardSales = roundMoney(cardSales + cardForOrder);
    bankSales = roundMoney(bankSales + bankForOrder);
    onlineSales = roundMoney(onlineSales + onlineForOrder);
  }

  const totalExpenses = roundMoney(shiftExpenses.reduce((s, e) => s + e.amount, 0));
  const drawerExpenses = roundMoney(
    shiftExpenses.filter((e) => e.paidFromDrawer).reduce((s, e) => s + e.amount, 0)
  );
  const expectedDrawerCash = roundMoney(
    shift.openingFloat + cashSales - shift.cashPayouts - drawerExpenses
  );
  const netProfit = roundMoney(grossSales - totalExpenses);

  return {
    settledOrderCount,
    voidedOrderCount,
    grossSales,
    discountsGiven,
    taxCollected,
    cashSales,
    cardSales,
    bankSales,
    onlineSales,
    drawerExpenses,
    totalExpenses,
    netProfit,
    expectedDrawerCash,
  };
}

export interface SalesAnalyticsSummary {
  totalRevenue: number;
  settledCount: number;
  openCount: number;
  heldCount: number;
  voidedCount: number;
  avgTicket: number;
  totalTips: number;
  totalServiceCharges: number;
  byOrderType: Record<OrderType, { count: number; revenue: number }>;
  byPaymentMethod: { cash: number; card: number; bank: number; online: number };
  topItems: Array<{ name: string; quantity: number; revenue: number }>;
  hourlySeries: Array<{ label: string; revenue: number; count: number }>;
}

export function computeSalesAnalytics(orders: Order[], nowMs = Date.now()): SalesAnalyticsSummary {
  let totalRevenue = 0;
  let settledCount = 0;
  let openCount = 0;
  let heldCount = 0;
  let voidedCount = 0;
  let totalTips = 0;
  let totalServiceCharges = 0;

  const byOrderType: Record<OrderType, { count: number; revenue: number }> = {
    dine_in: { count: 0, revenue: 0 },
    takeaway: { count: 0, revenue: 0 },
    delivery: { count: 0, revenue: 0 },
  };
  const byPaymentMethod = { cash: 0, card: 0, bank: 0, online: 0 };
  const itemStats = new Map<string, { name: string; quantity: number; revenue: number }>();

  // Build 8 rolling 2-hour buckets ending at current hour for visual sales curve
  const currentDate = new Date(nowMs);
  const currentHour = currentDate.getHours();
  const buckets = Array.from({ length: 8 }, (_, idx) => {
    const h = (currentHour - (7 - idx) + 24) % 24;
    return {
      hour: h,
      label: `${String(h).padStart(2, '0')}:00`,
      revenue: 0,
      count: 0,
    };
  });

  for (const order of orders) {
    if (order.status === 'open') openCount += 1;
    else if (order.status === 'held') heldCount += 1;
    else if (order.status === 'voided') voidedCount += 1;
    else if (order.status === 'settled') {
      settledCount += 1;
      totalRevenue = roundMoney(totalRevenue + order.grandTotal);
      totalTips = roundMoney(totalTips + (order.tipAmount || 0));
      totalServiceCharges = roundMoney(totalServiceCharges + (order.serviceChargeAmount || 0));

      byOrderType[order.orderType].count += 1;
      byOrderType[order.orderType].revenue = roundMoney(
        byOrderType[order.orderType].revenue + order.grandTotal
      );

      const netCash = Math.max(
        0,
        order.payments.filter((p) => p.method === 'cash').reduce((s, p) => s + p.amount, 0) -
          order.changeDue
      );
      const cardAmt = order.payments.filter((p) => p.method === 'card').reduce((s, p) => s + p.amount, 0);
      const bankAmt = order.payments.filter((p) => p.method === 'bank').reduce((s, p) => s + p.amount, 0);
      const onlineAmt = order.payments
        .filter((p) => p.method !== 'cash' && p.method !== 'card' && p.method !== 'bank')
        .reduce((s, p) => s + p.amount, 0);

      byPaymentMethod.cash = roundMoney(byPaymentMethod.cash + netCash);
      byPaymentMethod.card = roundMoney(byPaymentMethod.card + cardAmt);
      byPaymentMethod.bank = roundMoney(byPaymentMethod.bank + bankAmt);
      byPaymentMethod.online = roundMoney(byPaymentMethod.online + onlineAmt);

      for (const item of order.items) {
        const line = computeItemLineTotals(item);
        const existing = itemStats.get(item.menuItemId) || {
          name: item.name,
          quantity: 0,
          revenue: 0,
        };
        existing.quantity += item.quantity;
        existing.revenue = roundMoney(existing.revenue + line.netLine);
        itemStats.set(item.menuItemId, existing);
      }

      const settledHour = new Date(order.settledAt || order.createdAt).getHours();
      const targetBucket = buckets.find((b) => b.hour === settledHour);
      if (targetBucket) {
        targetBucket.revenue = roundMoney(targetBucket.revenue + order.grandTotal);
        targetBucket.count += 1;
      }
    }
  }

  const avgTicket = settledCount > 0 ? roundMoney(totalRevenue / settledCount) : 0;
  const topItems = Array.from(itemStats.values())
    .sort((a, b) => b.revenue - a.revenue)
    .slice(0, 6);

  return {
    totalRevenue,
    settledCount,
    openCount,
    heldCount,
    voidedCount,
    avgTicket,
    totalTips,
    totalServiceCharges,
    byOrderType,
    byPaymentMethod,
    topItems,
    hourlySeries: buckets.map(({ label, revenue, count }) => ({ label, revenue, count })),
  };
}

export function toLocalDateKey(dateInput: Date | string = new Date()): string {
  const d = typeof dateInput === 'string' ? new Date(dateInput) : dateInput;
  if (Number.isNaN(d.getTime())) return '';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function parseLocalDateBounds(
  startDateStr?: string,
  endDateStr?: string
): { startMs: number | null; endMs: number | null } {
  const parsePart = (str: string | undefined, endOfDay: boolean): number | null => {
    if (!str || !/^\d{4}-\d{2}-\d{2}$/.test(str)) return null;
    const [y, m, d] = str.split('-').map(Number);
    const dt = endOfDay
      ? new Date(y, m - 1, d, 23, 59, 59, 999)
      : new Date(y, m - 1, d, 0, 0, 0, 0);
    return Number.isNaN(dt.getTime()) ? null : dt.getTime();
  };

  let startMs = parsePart(startDateStr, false);
  let endMs = parsePart(endDateStr, true);
  if (startMs !== null && endMs !== null && startMs > endMs) {
    startMs = parsePart(endDateStr, false);
    endMs = parsePart(startDateStr, true);
  }
  return { startMs, endMs };
}

export function filterRecordsByDateRange<T>(
  items: T[],
  getDateIso: (item: T) => string,
  startDateStr?: string,
  endDateStr?: string
): T[] {
  const { startMs, endMs } = parseLocalDateBounds(startDateStr, endDateStr);
  if (startMs === null && endMs === null) return items;

  return items.filter((item) => {
    const t = new Date(getDateIso(item)).getTime();
    if (Number.isNaN(t)) return false;
    if (startMs !== null && t < startMs) return false;
    if (endMs !== null && t > endMs) return false;
    return true;
  });
}

export interface DailyTrendPoint {
  dateKey: string;
  label: string;
  revenue: number;
  count: number;
  expenses: number;
}

export interface StaffPerformanceRow {
  name: string;
  ordersCount: number;
  revenue: number;
}

export interface CustomRangeBreakdown {
  dailySeries: DailyTrendPoint[];
  staffPerformance: StaffPerformanceRow[];
  filteredExpensesTotal: number;
  netProfit: number;
  taxCollected: number;
  discountTotal: number;
  grossRevenue: number;
}

function formatShortDayLabel(dateKey: string): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  if (!y || !m || !d) return dateKey;
  const dt = new Date(y, m - 1, d);
  return dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

export function computeCustomRangeBreakdown(
  orders: Order[],
  expenses: ExpenseEntry[],
  startDateStr?: string,
  endDateStr?: string
): CustomRangeBreakdown {
  const scopedOrders = filterRecordsByDateRange(
    orders,
    (o) => o.settledAt || o.createdAt,
    startDateStr,
    endDateStr
  );
  const scopedExpenses = filterRecordsByDateRange(
    expenses,
    (e) => e.createdAt,
    startDateStr,
    endDateStr
  );

  const dayMap = new Map<string, DailyTrendPoint>();
  const { startMs, endMs } = parseLocalDateBounds(startDateStr, endDateStr);
  if (startMs !== null && endMs !== null) {
    const startDt = new Date(startMs);
    const endDt = new Date(endMs);
    const startMidnight = new Date(startDt.getFullYear(), startDt.getMonth(), startDt.getDate()).getTime();
    const endMidnight = new Date(endDt.getFullYear(), endDt.getMonth(), endDt.getDate()).getTime();
    const dayCount = Math.round((endMidnight - startMidnight) / 86400000);
    if (dayCount >= 0 && dayCount <= 31) {
      for (let i = 0; i <= dayCount; i++) {
        const cur = new Date(startDt.getFullYear(), startDt.getMonth(), startDt.getDate() + i);
        const key = toLocalDateKey(cur);
        dayMap.set(key, {
          dateKey: key,
          label: formatShortDayLabel(key),
          revenue: 0,
          count: 0,
          expenses: 0,
        });
      }
    }
  }

  let grossRevenue = 0;
  let taxCollected = 0;
  let discountTotal = 0;
  const staffMap = new Map<string, StaffPerformanceRow>();

  for (const ord of scopedOrders) {
    if (ord.status !== 'settled') continue;
    grossRevenue = roundMoney(grossRevenue + ord.grandTotal);
    taxCollected = roundMoney(taxCollected + ord.taxTotal);
    discountTotal = roundMoney(discountTotal + ord.discountTotal);

    const key = toLocalDateKey(ord.settledAt || ord.createdAt);
    if (key) {
      const existing = dayMap.get(key) || {
        dateKey: key,
        label: formatShortDayLabel(key),
        revenue: 0,
        count: 0,
        expenses: 0,
      };
      existing.revenue = roundMoney(existing.revenue + ord.grandTotal);
      existing.count += 1;
      dayMap.set(key, existing);
    }

    const staffName = ord.settledByName || ord.createdByName || 'Counter';
    const staffEntry = staffMap.get(staffName) || {
      name: staffName,
      ordersCount: 0,
      revenue: 0,
    };
    staffEntry.ordersCount += 1;
    staffEntry.revenue = roundMoney(staffEntry.revenue + ord.grandTotal);
    staffMap.set(staffName, staffEntry);
  }

  let filteredExpensesTotal = 0;
  for (const exp of scopedExpenses) {
    filteredExpensesTotal = roundMoney(filteredExpensesTotal + exp.amount);
    const key = toLocalDateKey(exp.createdAt);
    if (key) {
      const existing = dayMap.get(key) || {
        dateKey: key,
        label: formatShortDayLabel(key),
        revenue: 0,
        count: 0,
        expenses: 0,
      };
      existing.expenses = roundMoney(existing.expenses + exp.amount);
      dayMap.set(key, existing);
    }
  }

  const allDays = Array.from(dayMap.values()).sort((a, b) => a.dateKey.localeCompare(b.dateKey));
  const dailySeries = allDays.length > 14 ? allDays.slice(allDays.length - 14) : allDays;
  const staffPerformance = Array.from(staffMap.values()).sort((a, b) => b.revenue - a.revenue);

  return {
    dailySeries,
    staffPerformance,
    filteredExpensesTotal,
    netProfit: roundMoney(grossRevenue - filteredExpensesTotal),
    taxCollected,
    discountTotal,
    grossRevenue,
  };
}

export interface DailyExecutiveMetrics {
  dateKey: string;
  revenue: number;
  netProfit: number;
  grossProfit: number;
  estimatedCogs: number;
  ordersCount: number;
  voidedCount: number;
  avgTicket: number;
  discountTotal: number;
  taxTotal: number;
  expensesTotal: number;
  cashSales: number;
  cardSales: number;
  bankSales: number;
  onlineSales: number;
  websiteOrdersCount: number;
  dineInRev: number;
  takeawayRev: number;
  deliveryRev: number;
  peakHour: { label: string; revenue: number; count: number };
  hourly24: Array<{ hour: number; label: string; revenue: number; count: number }>;
  paymentBreakdown: Array<{
    method: 'cash' | 'card' | 'raast' | 'jazzcash' | 'easypaisa' | 'bank';
    label: string;
    amount: number;
    count: number;
  }>;
}

export interface DailyExecutiveComparison {
  today: DailyExecutiveMetrics;
  yesterday: DailyExecutiveMetrics;
  deltas: {
    revenuePct: number | null;
    ordersPct: number | null;
    netProfitPct: number | null;
    avgTicketPct: number | null;
  };
}

function calcPctDelta(current: number, previous: number): number | null {
  if (previous <= 0) {
    return current > 0 ? 100 : null;
  }
  return Math.round(((current - previous) / previous) * 1000) / 10;
}

export function computeDailyExecutiveComparison(
  orders: Order[],
  expenses: ExpenseEntry[],
  menuItems: MenuItem[],
  todayDateKey = toLocalDateKey(new Date()),
  yesterdayDateKey?: string
): DailyExecutiveComparison {
  const resolveYesterday = (): string => {
    if (yesterdayDateKey) return yesterdayDateKey;
    const [y, m, d] = todayDateKey.split('-').map(Number);
    if (!y || !m || !d) return toLocalDateKey(new Date(Date.now() - 86400000));
    return toLocalDateKey(new Date(y, m - 1, d - 1));
  };
  const yestKey = resolveYesterday();
  const costMap = new Map<string, number>();
  for (const m of menuItems) {
    if (m.costPrice && m.costPrice > 0) {
      costMap.set(m.id, m.costPrice);
    }
  }

  const computeForDay = (dayKey: string): DailyExecutiveMetrics => {
    const dayOrders = filterRecordsByDateRange(
      orders,
      (o) => o.settledAt || o.createdAt,
      dayKey,
      dayKey
    );
    const dayExpenses = filterRecordsByDateRange(expenses, (e) => e.createdAt, dayKey, dayKey);

    let revenue = 0;
    let estimatedCogs = 0;
    let ordersCount = 0;
    let voidedCount = 0;
    let discountTotal = 0;
    let taxTotal = 0;
    let cashSales = 0;
    let cardSales = 0;
    let bankSales = 0;
    let onlineSales = 0;
    let websiteOrdersCount = 0;
    let dineInRev = 0;
    let takeawayRev = 0;
    let deliveryRev = 0;

    const hourly24 = Array.from({ length: 24 }, (_, hour) => ({
      hour,
      label: `${String(hour).padStart(2, '0')}:00`,
      revenue: 0,
      count: 0,
    }));

    const payMethods: Record<
      'cash' | 'card' | 'raast' | 'jazzcash' | 'easypaisa' | 'bank',
      { label: string; amount: number; count: number }
    > = {
      cash: { label: 'Cash Drawer', amount: 0, count: 0 },
      card: { label: 'Card / POS', amount: 0, count: 0 },
      raast: { label: 'Raast QR', amount: 0, count: 0 },
      jazzcash: { label: 'JazzCash', amount: 0, count: 0 },
      easypaisa: { label: 'EasyPaisa', amount: 0, count: 0 },
      bank: { label: 'Bank Transfer', amount: 0, count: 0 },
    };

    for (const o of dayOrders) {
      if (o.status === 'voided') {
        voidedCount += 1;
        continue;
      }
      if (o.status !== 'settled') continue;

      ordersCount += 1;
      revenue = roundMoney(revenue + o.grandTotal);
      discountTotal = roundMoney(discountTotal + o.discountTotal);
      taxTotal = roundMoney(taxTotal + o.taxTotal);

      if (o.id.startsWith('ord-web-') || o.createdByUserId === 'web-customer') {
        websiteOrdersCount += 1;
      }

      if (o.orderType === 'dine_in') dineInRev = roundMoney(dineInRev + o.grandTotal);
      else if (o.orderType === 'takeaway') takeawayRev = roundMoney(takeawayRev + o.grandTotal);
      else deliveryRev = roundMoney(deliveryRev + o.grandTotal);

      for (const item of o.items) {
        const unitCost = costMap.get(item.menuItemId);
        if (unitCost) {
          estimatedCogs = roundMoney(estimatedCogs + unitCost * item.quantity);
        }
      }

      const netCash = Math.max(
        0,
        o.payments.filter((p) => p.method === 'cash').reduce((s, p) => s + p.amount, 0) -
          o.changeDue
      );
      const cardAmt = o.payments.filter((p) => p.method === 'card').reduce((s, p) => s + p.amount, 0);
      const bankAmt = o.payments.filter((p) => p.method === 'bank').reduce((s, p) => s + p.amount, 0);
      const onlineAmt = o.payments
        .filter((p) => p.method !== 'cash' && p.method !== 'card' && p.method !== 'bank')
        .reduce((s, p) => s + p.amount, 0);

      cashSales = roundMoney(cashSales + netCash);
      cardSales = roundMoney(cardSales + cardAmt);
      bankSales = roundMoney(bankSales + bankAmt);
      onlineSales = roundMoney(onlineSales + onlineAmt);

      const seenMethodInOrder = new Set<string>();
      for (const p of o.payments) {
        const amt = p.method === 'cash' ? Math.max(0, p.amount - o.changeDue) : p.amount;
        if (payMethods[p.method]) {
          payMethods[p.method].amount = roundMoney(payMethods[p.method].amount + amt);
          if (!seenMethodInOrder.has(p.method) && amt > 0) {
            payMethods[p.method].count += 1;
            seenMethodInOrder.add(p.method);
          }
        }
      }

      const hr = new Date(o.settledAt || o.createdAt).getHours();
      if (hourly24[hr]) {
        hourly24[hr].revenue = roundMoney(hourly24[hr].revenue + o.grandTotal);
        hourly24[hr].count += 1;
      }
    }

    const expensesTotal = roundMoney(dayExpenses.reduce((s, e) => s + e.amount, 0));
    const grossProfit = roundMoney(revenue - estimatedCogs);
    const netProfit = roundMoney(revenue - estimatedCogs - expensesTotal);
    const avgTicket = ordersCount > 0 ? roundMoney(revenue / ordersCount) : 0;
    const peakHour = hourly24.reduce(
      (best, cur) => (cur.revenue > best.revenue ? cur : best),
      hourly24[12] || { hour: 12, label: '12:00', revenue: 0, count: 0 }
    );

    return {
      dateKey: dayKey,
      revenue,
      netProfit,
      grossProfit,
      estimatedCogs,
      ordersCount,
      voidedCount,
      avgTicket,
      discountTotal,
      taxTotal,
      expensesTotal,
      cashSales,
      cardSales,
      bankSales,
      onlineSales,
      websiteOrdersCount,
      dineInRev,
      takeawayRev,
      deliveryRev,
      peakHour: { label: peakHour.label, revenue: peakHour.revenue, count: peakHour.count },
      hourly24,
      paymentBreakdown: (Object.keys(payMethods) as Array<keyof typeof payMethods>).map((method) => ({
        method,
        label: payMethods[method].label,
        amount: payMethods[method].amount,
        count: payMethods[method].count,
      })),
    };
  };

  const today = computeForDay(todayDateKey);
  const yesterday = computeForDay(yestKey);

  return {
    today,
    yesterday,
    deltas: {
      revenuePct: calcPctDelta(today.revenue, yesterday.revenue),
      ordersPct: calcPctDelta(today.ordersCount, yesterday.ordersCount),
      netProfitPct: calcPctDelta(today.netProfit, yesterday.netProfit),
      avgTicketPct: calcPctDelta(today.avgTicket, yesterday.avgTicket),
    },
  };
}


export function formatOrdersCsv(orders: Order[]): string {
  const header = [
    'OrderNumber',
    'Token',
    'Status',
    'Type',
    'Table',
    'Guest',
    'Items',
    'Subtotal',
    'Discount',
    'ServiceCharge',
    'DeliveryFee',
    'Tip',
    'Tax',
    'GrandTotal',
    'Payments',
    'Cashier',
    'Timestamp',
  ].join(',');

  const escape = (val: string | number | undefined) => {
    const str = String(val ?? '');
    if (str.includes(',') || str.includes('"') || str.includes('\n')) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };

  const rows = orders.map((o) =>
    [
      escape(o.orderNumber),
      escape(`#${String(o.tokenNumber).padStart(3, '0')}`),
      escape(o.status),
      escape(o.orderType),
      escape(o.tableName || ''),
      escape(o.customerName || o.deliveryInfo?.customerName || ''),
      escape(o.items.reduce((s, i) => s + i.quantity, 0)),
      o.subtotal,
      o.discountTotal,
      o.serviceChargeAmount || 0,
      o.deliveryFeeAmount || 0,
      o.tipAmount || 0,
      o.taxTotal,
      o.grandTotal,
      escape(o.payments.map((p) => `${p.method}:${p.amount}`).join('; ')),
      escape(o.settledByName || o.createdByName),
      escape(o.settledAt || o.createdAt),
    ].join(',')
  );

  return [header, ...rows].join('\n');
}

export function computeChecksum(input: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const combined = 4294967296 * (2097151 & h2) + (h1 >>> 0);
  return `BP-${combined.toString(16).toUpperCase().padStart(12, '0')}`;
}

export const BACKUP_SCHEMA_VERSION = '2.1.0';

export function createBackupEnvelope(data: ShopDatabase): BackupEnvelope {
  const serializedData = JSON.stringify(data);
  return {
    schema_version: BACKUP_SCHEMA_VERSION,
    shop_id: data.shop.shop_id,
    shop_name: data.shop.name,
    exported_at: new Date().toISOString(),
    checksum: computeChecksum(serializedData),
    data,
  };
}

export function validateRestoreEnvelope(
  envelope: BackupEnvelope,
  currentShopId: string
): {
  validFormat: boolean;
  checksumMatch: boolean;
  sameShop: boolean;
  requiresCrossShopConfirm: boolean;
  error?: string;
} {
  if (!envelope || typeof envelope !== 'object' || !envelope.shop_id || !envelope.data || !envelope.data.shop) {
    return {
      validFormat: false,
      checksumMatch: false,
      sameShop: false,
      requiresCrossShopConfirm: false,
      error: 'Invalid Trivox POS backup file structure.',
    };
  }

  const expectedChecksum = computeChecksum(JSON.stringify(envelope.data));
  const checksumMatch = envelope.checksum === expectedChecksum;
  const sameShop = envelope.shop_id === currentShopId;

  return {
    validFormat: true,
    checksumMatch,
    sameShop,
    requiresCrossShopConfirm: !sameShop,
    error: checksumMatch ? undefined : 'Backup checksum mismatch — file may be modified or corrupted.',
  };
}

export type PermissionAction =
  | 'pos_create_order'
  | 'pos_settle_bill'
  | 'pos_void_order'
  | 'pos_discount_high' // > 10%
  | 'tables_manage'
  | 'kds_operate'
  | 'orders_view'
  | 'inventory_edit'
  | 'inventory_delete'
  | 'shift_operate'
  | 'expenses_manage'
  | 'customers_manage'
  | 'printers_config'
  | 'backup_export'
  | 'backup_restore'
  | 'settings_tax_users';

export function hasPermission(role: StaffRole, action: PermissionAction): boolean {
  if (role === 'owner') return true;

  if (role === 'cashier') {
    const denied: PermissionAction[] = ['inventory_delete', 'backup_restore', 'settings_tax_users', 'pos_void_order'];
    return !denied.includes(action);
  }

  if (role === 'waiter') {
    const allowed: PermissionAction[] = ['pos_create_order', 'tables_manage'];
    return allowed.includes(action);
  }

  if (role === 'kitchen') {
    return action === 'kds_operate';
  }

  return false;
}

export function getAllowedTabsForRole(role: StaffRole): NavTab[] {
  if (role === 'kitchen') return ['kds'];
  if (role === 'waiter') return ['pos', 'tables', 'kds'];
  if (role === 'cashier') return ['pos', 'tables', 'kds', 'orders', 'inventory', 'shift_expenses', 'customers', 'printers'];
  return ['pos', 'tables', 'kds', 'orders', 'inventory', 'shift_expenses', 'customers', 'printers', 'backups', 'settings'];
}

export function getKdsUrgencyLevel(
  createdAtIso: string,
  nowMs = Date.now()
): { elapsedMinutes: number; level: 'emerald' | 'amber' | 'rose'; label: string } {
  const diffMs = Math.max(0, nowMs - new Date(createdAtIso).getTime());
  const elapsedMinutes = Math.floor(diffMs / 60000);
  if (elapsedMinutes >= 12) {
    return { elapsedMinutes, level: 'rose', label: `${elapsedMinutes}m URGENT` };
  }
  if (elapsedMinutes >= 5) {
    return { elapsedMinutes, level: 'amber', label: `${elapsedMinutes}m` };
  }
  return { elapsedMinutes, level: 'emerald', label: `${elapsedMinutes}m` };
}

export function formatCustomerReceiptText(
  order: Order,
  shop: ShopConfig,
  cashierName: string,
  width = 42
): string {
  // Keep a 2-column safety margin on 42-col BIXOLON / 32-col 58mm rolls so lines never hardware-wrap
  const requestedWidth = Math.max(30, width);
  const safeWidth =
    requestedWidth <= 32 ? 30 : requestedWidth === 42 ? 40 : requestedWidth - 2;
  const line = '-'.repeat(safeWidth);
  const dblLine = '='.repeat(safeWidth);

  const wrapWords = (txt: string, maxLen: number): string[] => {
    const clean = (txt || '').trim();
    if (!clean) return [];
    const words = clean.split(/\s+/);
    const lines: string[] = [];
    let current = '';
    for (const word of words) {
      if (!current) {
        current = word.slice(0, maxLen);
      } else if (current.length + 1 + word.length <= maxLen) {
        current += ` ${word}`;
      } else {
        lines.push(current);
        current = word.slice(0, maxLen);
      }
    }
    if (current) lines.push(current);
    return lines;
  };

  const centerLines = (txt: string): string[] =>
    wrapWords(txt, safeWidth).map((chunk) => {
      const pad = Math.max(0, Math.floor((safeWidth - chunk.length) / 2));
      return ' '.repeat(pad) + chunk;
    });

  const lr = (left: string, right: string): string[] => {
    const cleanL = left.trim();
    const cleanR = right.trim();
    if (!cleanR) return wrapWords(cleanL, safeWidth);
    if (cleanL.length + 1 + cleanR.length <= safeWidth) {
      const gap = safeWidth - cleanL.length - cleanR.length;
      return [`${cleanL}${' '.repeat(gap)}${cleanR}`];
    }
    // Split cleanly across 2 aligned lines instead of clipping mid-word or overflowing
    return [cleanL.slice(0, safeWidth), `${' '.repeat(Math.max(0, safeWidth - cleanR.length))}${cleanR.slice(0, safeWidth)}`];
  };

  const padRight = (txt: string, len: number) =>
    txt.length >= len ? txt.slice(0, len) : txt + ' '.repeat(len - txt.length);
  const padLeft = (txt: string, len: number) =>
    txt.length >= len ? txt.slice(0, len) : ' '.repeat(len - txt.length) + txt;

  const out: string[] = [];
  out.push(...centerLines(shop.name.toUpperCase()));
  if (shop.tagline) out.push(...centerLines(shop.tagline));
  out.push(...centerLines(`${shop.branch} · ${shop.city}`));
  out.push(...centerLines(shop.address));
  out.push(...centerLines(`Tel: ${shop.phone}`));
  const domainText =
    shop.websiteCustomDomain ||
    shop.website ||
    (shop.websiteSlug ? `pos-web/${shop.websiteSlug}` : '');
  if (domainText) out.push(...centerLines(`Web: ${domainText}`));
  if (shop.ntnTaxId) out.push(...centerLines(`NTN / Tax ID: ${shop.ntnTaxId}`));
  if (shop.receiptHeader) out.push(...centerLines(shop.receiptHeader));
  out.push(dblLine);
  out.push(...centerLines(`TOKEN #${String(order.tokenNumber).padStart(3, '0')}`));
  out.push(
    ...lr(
      `INV: ${order.orderNumber}`,
      new Date(order.settledAt || order.createdAt).toLocaleString([], {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
    )
  );
  out.push(
    ...lr(
      `TYPE: ${order.orderType.replace('_', ' ').toUpperCase()}`,
      order.tableName
        ? `TBL: ${order.tableName}${order.guestCount ? ` (${order.guestCount}p)` : ''}`
        : 'COUNTER'
    )
  );
  out.push(
    ...lr(
      `CASHIER: ${cashierName}`,
      order.customerName ? `GUEST: ${order.customerName}` : ''
    )
  );
  if (order.deliveryInfo?.address) {
    out.push(...wrapWords(`DELIVERY: ${order.deliveryInfo.address}`, safeWidth));
  }
  if (order.orderNote) out.push(...wrapWords(`NOTE: ${order.orderNote}`, safeWidth));
  out.push(line);

  // Exact column budgets that always stay <= safeWidth
  const itemCol = safeWidth <= 30 ? 13 : safeWidth <= 40 ? 17 : 21;
  const qtyCol = 3;
  const rateCol = safeWidth <= 30 ? 0 : 7;
  const amtCol = safeWidth <= 30 ? 12 : safeWidth <= 40 ? 10 : 12;

  if (rateCol > 0) {
    out.push(
      `${padRight('ITEM', itemCol)} ${padLeft('QTY', qtyCol)} ${padLeft('RATE', rateCol)} ${padLeft('AMOUNT', amtCol)}`
    );
  } else {
    out.push(`${padRight('ITEM', itemCol)} ${padLeft('QTY', qtyCol)} ${padLeft('AMOUNT', amtCol)}`);
  }
  out.push(line);

  for (const item of order.items) {
    const unitRate = computeItemUnitTotal(item);
    const totals = computeItemLineTotals(item);
    const itemTitle = `${item.name}${item.variantName ? ` (${item.variantName})` : ''}`;
    const wrappedItem = wrapWords(itemTitle, itemCol);
    const firstChunk = wrappedItem[0] || itemTitle.slice(0, itemCol);
    const qtyStr = String(item.quantity);
    const rateStr = roundMoney(unitRate).toLocaleString('en-US');
    const amtStr = roundMoney(totals.netLine).toLocaleString('en-US');
    if (rateCol > 0) {
      out.push(
        `${padRight(firstChunk, itemCol)} ${padLeft(qtyStr, qtyCol)} ${padLeft(rateStr, rateCol)} ${padLeft(amtStr, amtCol)}`
      );
    } else {
      out.push(
        `${padRight(firstChunk, itemCol)} ${padLeft(qtyStr, qtyCol)} ${padLeft(amtStr, amtCol)}`
      );
    }
    for (let i = 1; i < wrappedItem.length; i++) {
      out.push(`  ${wrappedItem[i]}`);
    }
    if (item.modifiers.length > 0) {
      for (const mLine of wrapWords(`+ ${item.modifiers.map((m) => m.name).join(', ')}`, safeWidth - 2)) {
        out.push(`  ${mLine}`);
      }
    }
  }

  out.push(line);
  out.push(...lr('Subtotal', formatMoney(order.subtotal, shop.currency)));
  if (order.discountTotal > 0) {
    out.push(...lr('Discount', `-${formatMoney(order.discountTotal, shop.currency)}`));
  }
  if ((order.serviceChargeAmount || 0) > 0) {
    out.push(...lr('Service Charge', formatMoney(order.serviceChargeAmount || 0, shop.currency)));
  }
  if ((order.deliveryFeeAmount || 0) > 0) {
    out.push(...lr('Delivery Fee', formatMoney(order.deliveryFeeAmount || 0, shop.currency)));
  }
  if ((order.tipAmount || 0) > 0) {
    out.push(...lr('Staff Tip', formatMoney(order.tipAmount || 0, shop.currency)));
  }
  out.push(...lr(`Tax (${shop.taxRate}% ${shop.taxMode})`, formatMoney(order.taxTotal, shop.currency)));
  out.push(dblLine);
  out.push(...lr('GRAND TOTAL', formatMoney(order.grandTotal, shop.currency)));
  out.push(dblLine);

  for (const p of order.payments) {
    out.push(...lr(`Paid (${p.method.toUpperCase()})`, formatMoney(p.amount, shop.currency)));
  }
  if (order.changeDue > 0) {
    out.push(...lr('Change Due', formatMoney(order.changeDue, shop.currency)));
  }
  if (order.loyaltyPointsEarned > 0 || order.loyaltyPointsRedeemed > 0) {
    out.push(
      ...lr(
        'Loyalty Points',
        `+${order.loyaltyPointsEarned} earned${order.loyaltyPointsRedeemed > 0 ? ` / -${order.loyaltyPointsRedeemed}` : ''}`
      )
    );
  }
  out.push(line);
  out.push(...centerLines(`BARCODE: *${order.orderNumber}*`));
  if (shop.receiptFooter) out.push(...centerLines(shop.receiptFooter));
  const qrVal = shop.customBillQrValue?.trim() || domainText;
  if (qrVal) {
    out.push(
      ...centerLines(
        shop.customBillQrValue?.trim()
          ? `[QR: ${shop.customBillQrLabel?.trim() || 'Scan Custom QR'}]`
          : `Order Online: ${domainText}`
      )
    );
  }
  const partnerDomain = (shop.billPartnerDomain || 'trivoxsolutions.online').trim();
  out.push(...centerLines(`Partner: ${partnerDomain}`));
  out.push(...centerLines(`Shop ID: ${shop.shop_id}`));
  return out.join('\n');
}

export function formatKitchenKotText(ticket: KdsTicket, shop: ShopConfig): string {
  const width = 42;
  const line = '='.repeat(width);
  const center = (txt: string) => {
    const trimmed = txt.slice(0, width);
    const pad = Math.max(0, Math.floor((width - trimmed.length) / 2));
    return ' '.repeat(pad) + trimmed;
  };

  const out: string[] = [];
  out.push(center(`*** KITCHEN KOT · ${ticket.station.replace('_', ' ').toUpperCase()} ***`));
  out.push(center(shop.name.toUpperCase()));
  out.push(line);
  out.push(`TOKEN: #${String(ticket.tokenNumber).padStart(3, '0')}    ORDER: ${ticket.orderNumber}`);
  out.push(`TYPE : ${ticket.orderType.replace('_', ' ').toUpperCase()}${ticket.tableName ? `  |  TABLE: ${ticket.tableName}` : ''}`);
  out.push(`SERVER: ${ticket.waiterName}  |  ${new Date(ticket.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`);
  out.push(line);

  for (const item of ticket.items) {
    out.push(`[ ${item.quantity}x ] ${item.name.toUpperCase()}${item.variantName ? ` [${item.variantName.toUpperCase()}]` : ''}`);
    if (item.modifiers.length > 0) {
      out.push(`   >> MOD: ${item.modifiers.map((m) => m.name.toUpperCase()).join(', ')}`);
    }
    if (item.kitchenNote) {
      out.push(`   >> NOTE: ${item.kitchenNote}`);
    }
  }

  out.push(line);
  out.push(center('NO PRICES ON KITCHEN SLIP'));
  return out.join('\n');
}

export function formatWhatsAppInvoice(order: Order, shop: ShopConfig): string {
  const lines: string[] = [];
  lines.push(`*${shop.name}* (${shop.branch})`);
  lines.push(`Invoice: *${order.orderNumber}* · Token #${String(order.tokenNumber).padStart(3, '0')}`);
  lines.push(`Date: ${new Date(order.settledAt || order.createdAt).toLocaleString()}`);
  lines.push('------------------------');
  for (const item of order.items) {
    const totals = computeItemLineTotals(item);
    lines.push(`${item.quantity}x ${item.name}${item.variantName ? ` (${item.variantName})` : ''} — ${formatMoney(totals.netLine, shop.currency)}`);
  }
  lines.push('------------------------');
  lines.push(`Subtotal: ${formatMoney(order.subtotal, shop.currency)}`);
  if (order.discountTotal > 0) {
    lines.push(`Discount: -${formatMoney(order.discountTotal, shop.currency)}`);
  }
  if ((order.serviceChargeAmount || 0) > 0) {
    lines.push(`Service Charge: ${formatMoney(order.serviceChargeAmount || 0, shop.currency)}`);
  }
  if ((order.deliveryFeeAmount || 0) > 0) {
    lines.push(`Delivery Fee: ${formatMoney(order.deliveryFeeAmount || 0, shop.currency)}`);
  }
  if ((order.tipAmount || 0) > 0) {
    lines.push(`Tip: ${formatMoney(order.tipAmount || 0, shop.currency)}`);
  }
  lines.push(`Tax (${shop.taxRate}%): ${formatMoney(order.taxTotal, shop.currency)}`);
  lines.push(`*Total Paid: ${formatMoney(order.grandTotal, shop.currency)}*`);
  lines.push(`Method: ${order.payments.map((p) => p.method.toUpperCase()).join(' + ')}`);
  const domainText =
    shop.websiteCustomDomain ||
    shop.website ||
    (shop.websiteSlug ? `pos-web/${shop.websiteSlug}` : '');
  const partnerDomain = (shop.billPartnerDomain || 'trivoxsolutions.online').trim();
  if (domainText) {
    const cleanUrl = domainText.startsWith('http') ? domainText : `https://${domainText}`;
    lines.push(`Order Online: ${cleanUrl}`);
  }
  lines.push(`Partner: ${partnerDomain}`);
  if (shop.receiptFooter) lines.push(`\n_${shop.receiptFooter}_`);
  return lines.join('\n');
}

export function generateEan13Barcode(seedDigits?: string): string {
  const digitsOnly = (seedDigits || `${Date.now()}`).replace(/\D/g, '');
  const body12 = (`896400${digitsOnly}`.slice(0, 12)).padEnd(12, '0');
  let sum = 0;
  for (let i = 0; i < 12; i++) {
    const num = Number(body12[i]);
    sum += i % 2 === 0 ? num : num * 3;
  }
  const checkDigit = (10 - (sum % 10)) % 10;
  return `${body12}${checkDigit}`;
}

export interface ScanLookupResult {
  item: MenuItem;
  quantity: number;
  code: string;
  matchedBy: 'barcode' | 'sku' | 'scale_plu';
}

export function findCatalogItemByScan(
  menuItems: MenuItem[],
  rawInput: string
): ScanLookupResult | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  let quantity = 1;
  let code = trimmed;

  const multMatch = trimmed.match(/^(\d+(?:\.\d+)?)\s*[*xX]\s*(.+)$/);
  if (multMatch) {
    const parsedQty = parseFloat(multMatch[1]);
    if (Number.isFinite(parsedQty) && parsedQty > 0 && parsedQty <= 999) {
      quantity = Math.round(parsedQty * 1000) / 1000;
      code = multMatch[2].trim();
    }
  }

  const normalized = code.toLowerCase();

  // 1. Exact barcode match
  const byBarcode = menuItems.find(
    (m) => m.barcode && m.barcode.trim().toLowerCase() === normalized
  );
  if (byBarcode) {
    return { item: byBarcode, quantity, code, matchedBy: 'barcode' };
  }

  // 2. Exact SKU match
  const bySku = menuItems.find((m) => m.sku.trim().toLowerCase() === normalized);
  if (bySku) {
    return { item: bySku, quantity, code, matchedBy: 'sku' };
  }

  // 3. Scale weight-embedded EAN-13 (20/21 + 5-digit PLU + 5-digit grams + check digit)
  if (/^(20|21)\d{11}$/.test(code)) {
    const plu = code.slice(2, 7);
    const grams = parseInt(code.slice(7, 12), 10);
    const scaleItem = menuItems.find((m) => {
      const skuDigits = m.sku.replace(/\D/g, '').padStart(5, '0').slice(-5);
      const barcodePluMatch = m.barcode && m.barcode.includes(plu);
      return skuDigits === plu || Boolean(barcodePluMatch);
    });
    if (scaleItem && Number.isFinite(grams) && grams > 0) {
      const weightQty = scaleItem.unit === 'g' ? grams : Math.round((grams / 1000) * 1000) / 1000;
      return { item: scaleItem, quantity: weightQty, code, matchedBy: 'scale_plu' };
    }
  }

  return null;
}

export function isItemExpiringSoon(
  expiryDate?: string,
  thresholdDays = 14,
  nowMs = Date.now()
): { expiring: boolean; expired: boolean; daysLeft: number | null } {
  if (!expiryDate || !/^\d{4}-\d{2}-\d{2}$/.test(expiryDate)) {
    return { expiring: false, expired: false, daysLeft: null };
  }
  const [y, m, d] = expiryDate.split('-').map(Number);
  const expDayMs = new Date(y, m - 1, d, 0, 0, 0, 0).getTime();
  const nowDt = new Date(nowMs);
  const todayMs = new Date(nowDt.getFullYear(), nowDt.getMonth(), nowDt.getDate(), 0, 0, 0, 0).getTime();
  const daysLeft = Math.round((expDayMs - todayMs) / 86400000);
  if (daysLeft < 0) {
    return { expiring: true, expired: true, daysLeft };
  }
  return {
    expiring: daysLeft <= thresholdDays,
    expired: false,
    daysLeft,
  };
}

