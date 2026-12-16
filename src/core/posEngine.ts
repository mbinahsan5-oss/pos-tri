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

export function restockInventoryForOrder(menuItems: MenuItem[], orderItems: OrderItem[]): MenuItem[] {
  const qtyByMenuId = new Map<string, number>();
  for (const line of orderItems) {
    qtyByMenuId.set(line.menuItemId, (qtyByMenuId.get(line.menuItemId) || 0) + line.quantity);
  }

  return menuItems.map((item) => {
    const restored = qtyByMenuId.get(item.id);
    if (!restored || !item.trackStock) return item;
    const nextQty = Math.round((item.stockQty + restored) * 1000) / 1000;
    return {
      ...item,
      stockQty: nextQty,
      available: item.stockQty <= 0 ? nextQty > 0 : item.available,
    };
  });
}

export interface ShiftFinancials {
  settledOrderCount: number;
  voidedOrderCount: number;
  grossSales: number;
  discountsGiven: number;
  taxCollected: number;
  deliveryFees: number;
  cashSales: number;
  cardSales: number;
  bankSales: number;
  onlineSales: number;
  drawerExpenses: number;
  totalExpenses: number;
  netProfit: number;
  cashTopUps: number;
  expectedDrawerCash: number;
  openingPaymentsTotal: number;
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
  let deliveryFees = 0;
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
    deliveryFees = roundMoney(deliveryFees + (order.deliveryFeeAmount || 0));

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
  const cashTopUps = roundMoney(shift.cashTopUps || 0);
  const expectedDrawerCash = roundMoney(
    shift.openingFloat + cashTopUps + cashSales - shift.cashPayouts - drawerExpenses
  );
  const netProfit = roundMoney(grossSales - totalExpenses);
  const openingPaymentsTotal = shift.openingPayments
    ? roundMoney(
        (shift.openingPayments.cash ?? shift.openingFloat ?? 0) +
          (shift.openingPayments.bank || 0) +
          (shift.openingPayments.card || 0) +
          (shift.openingPayments.online || 0)
      )
    : roundMoney(shift.openingFloat || 0);

  return {
    settledOrderCount,
    voidedOrderCount,
    grossSales,
    discountsGiven,
    taxCollected,
    deliveryFees,
    cashSales,
    cardSales,
    bankSales,
    onlineSales,
    drawerExpenses,
    totalExpenses,
    netProfit,
    cashTopUps,
    expectedDrawerCash,
    openingPaymentsTotal,
  };
}

export interface ActiveShiftTodaySummary {
  isShiftOpen: boolean;
  activeShift?: ShiftSession;
  businessDateKey: string;
  todayOrders: Order[];
  billCount: number;
  totalRevenue: number;
  cashTotal: number;
  digitalTotal: number;
  deliveryTotal: number;
}

export function computeActiveShiftTodaySummary(
  orders: Order[],
  shifts: ShiftSession[],
  shop?: Pick<ShopConfig, 'openingTime' | 'closingTime'>
): ActiveShiftTodaySummary {
  const activeShift = shifts.find((s) => s.status === 'open');
  const businessDateKey = activeShift?.businessDateKey || getBusinessDateKey(new Date(), shop);
  if (!activeShift) {
    return {
      isShiftOpen: false,
      activeShift: undefined,
      businessDateKey,
      todayOrders: [],
      billCount: 0,
      totalRevenue: 0,
      cashTotal: 0,
      digitalTotal: 0,
      deliveryTotal: 0,
    };
  }

  const shiftStartMs = new Date(activeShift.openedAt).getTime();
  const todayOrders: Order[] = [];
  let totalRevenue = 0;
  let cashTotal = 0;
  let digitalTotal = 0;
  let deliveryTotal = 0;

  for (const o of orders) {
    if (o.status !== 'settled') continue;
    const tMs = new Date(o.settledAt || o.createdAt).getTime();
    if (Number.isNaN(tMs) || (!Number.isNaN(shiftStartMs) && tMs < shiftStartMs)) continue;
    todayOrders.push(o);
    totalRevenue = roundMoney(totalRevenue + o.grandTotal);
    const netCash = Math.max(
      0,
      roundMoney(o.payments.filter((p) => p.method === 'cash').reduce((s, p) => s + p.amount, 0) - o.changeDue)
    );
    const nonCash = roundMoney(Math.max(0, o.grandTotal - netCash));
    cashTotal = roundMoney(cashTotal + netCash);
    digitalTotal = roundMoney(digitalTotal + nonCash);
    if (o.orderType === 'delivery') {
      deliveryTotal = roundMoney(deliveryTotal + o.grandTotal);
    }
  }

  todayOrders.sort(
    (a, b) =>
      new Date(b.settledAt || b.createdAt).getTime() - new Date(a.settledAt || a.createdAt).getTime()
  );

  return {
    isShiftOpen: true,
    activeShift,
    businessDateKey,
    todayOrders,
    billCount: todayOrders.length,
    totalRevenue,
    cashTotal,
    digitalTotal,
    deliveryTotal,
  };
}

export interface SalesAnalyticsSummary {
  totalRevenue: number;
  settledCount: number;
  openCount: number;
  heldCount: number;
  voidedCount: number;
  refundedCount: number;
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
  let refundedCount = 0;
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
    else if (order.status === 'refunded') refundedCount += 1;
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
    refundedCount,
    avgTicket,
    totalTips,
    totalServiceCharges,
    byOrderType,
    byPaymentMethod,
    topItems,
    hourlySeries: buckets.map(({ label, revenue, count }) => ({ label, revenue, count })),
  };
}

export interface DeliveryRiderOrderRef {
  id: string;
  orderNumber: string;
  tokenNumber: number;
  customerName: string;
  zone?: string;
  deliveryFee: number;
  grandTotal: number;
  dispatchStatus: 'pending' | 'out_for_delivery' | 'delivered';
  createdAt: string;
}

export interface DeliveryRiderStats {
  riderName: string;
  riderPhone?: string;
  orderNumbers: string[];
  orderSummaries: DeliveryRiderOrderRef[];
  totalDeliveries: number;
  settledDeliveries: number;
  activeDeliveries: number;
  pendingCount: number;
  outForDeliveryCount: number;
  deliveredCount: number;
  totalSales: number;
  totalDeliveryCharges: number;
  allDeliveryCharges: number;
  cashCollected: number;
  digitalCollected: number;
  pendingCodTotal: number;
  unsettledCodCount: number;
  unsettledCodTotal: number;
  settledCodTotal: number;
  avgTicket: number;
}

export interface DeliveryZoneStats {
  zone: string;
  count: number;
  revenue: number;
  deliveryFees: number;
}

export interface DeliveryAnalyticsSummary {
  totalOrders: number;
  settledCount: number;
  activeCount: number;
  pendingCount: number;
  outForDeliveryCount: number;
  deliveredCount: number;
  grossSales: number;
  totalDeliveryFees: number;
  allDeliveryFees: number;
  avgTicket: number;
  cashCollected: number;
  digitalCollected: number;
  pendingCodTotal: number;
  unsettledCodTotal: number;
  riders: DeliveryRiderStats[];
  zones: DeliveryZoneStats[];
  orders: Order[];
}

export function computeDeliveryAnalytics(orders: Order[]): DeliveryAnalyticsSummary {
  const deliveryOrders = orders.filter(
    (o) => o.orderType === 'delivery' && o.status !== 'voided' && o.status !== 'refunded'
  );

  let settledCount = 0;
  let activeCount = 0;
  let pendingCount = 0;
  let outForDeliveryCount = 0;
  let deliveredCount = 0;
  let grossSales = 0;
  let totalDeliveryFees = 0;
  let allDeliveryFees = 0;
  let cashCollected = 0;
  let digitalCollected = 0;
  let pendingCodTotal = 0;
  let unsettledCodTotal = 0;

  const riderMap = new Map<string, DeliveryRiderStats>();
  const zoneMap = new Map<string, DeliveryZoneStats>();

  for (const order of deliveryOrders) {
    const riderName = (order.deliveryInfo?.riderName || '').trim() || 'Unassigned';
    const riderPhone = (order.deliveryInfo?.riderPhone || '').trim() || undefined;
    const zoneName = (order.deliveryInfo?.zone || '').trim() || 'General';
    const dispatchStatus =
      order.deliveryInfo?.dispatchStatus ||
      (order.status === 'settled' ? 'delivered' : 'pending');
    const isSettled = order.status === 'settled';
    const isActive = order.status === 'open' || order.status === 'held';
    const fee = roundMoney(order.deliveryFeeAmount || 0);

    const netCash = isSettled
      ? Math.max(
          0,
          roundMoney(
            order.payments.filter((p) => p.method === 'cash').reduce((s, p) => s + p.amount, 0) -
              order.changeDue
          )
        )
      : 0;
    const digitalAmt = isSettled
      ? roundMoney(
          order.payments.filter((p) => p.method !== 'cash').reduce((s, p) => s + p.amount, 0)
        )
      : 0;
    const codDue = !isSettled ? roundMoney(order.grandTotal) : 0;
    const isCodSettled = Boolean(order.deliveryInfo?.codSettled);

    if (isSettled) {
      settledCount += 1;
      grossSales = roundMoney(grossSales + order.grandTotal);
      totalDeliveryFees = roundMoney(totalDeliveryFees + fee);
      cashCollected = roundMoney(cashCollected + netCash);
      digitalCollected = roundMoney(digitalCollected + digitalAmt);
      if (netCash > 0 && !isCodSettled) {
        unsettledCodTotal = roundMoney(unsettledCodTotal + netCash);
      }
    } else if (isActive) {
      activeCount += 1;
      pendingCodTotal = roundMoney(pendingCodTotal + codDue);
    }
    allDeliveryFees = roundMoney(allDeliveryFees + fee);

    if (dispatchStatus === 'pending') pendingCount += 1;
    else if (dispatchStatus === 'out_for_delivery') outForDeliveryCount += 1;
    else deliveredCount += 1;

    const rStat = riderMap.get(riderName) || {
      riderName,
      riderPhone,
      orderNumbers: [],
      orderSummaries: [],
      totalDeliveries: 0,
      settledDeliveries: 0,
      activeDeliveries: 0,
      pendingCount: 0,
      outForDeliveryCount: 0,
      deliveredCount: 0,
      totalSales: 0,
      totalDeliveryCharges: 0,
      allDeliveryCharges: 0,
      cashCollected: 0,
      digitalCollected: 0,
      pendingCodTotal: 0,
      unsettledCodCount: 0,
      unsettledCodTotal: 0,
      settledCodTotal: 0,
      avgTicket: 0,
    };

    if (!rStat.riderPhone && riderPhone) {
      rStat.riderPhone = riderPhone;
    }

    rStat.orderNumbers.push(order.orderNumber);
    rStat.orderSummaries.push({
      id: order.id,
      orderNumber: order.orderNumber,
      tokenNumber: order.tokenNumber,
      customerName: order.deliveryInfo?.customerName || order.customerName || 'Guest',
      zone: order.deliveryInfo?.zone,
      deliveryFee: fee,
      grandTotal: order.grandTotal,
      dispatchStatus,
      createdAt: order.createdAt,
    });
    rStat.totalDeliveries += 1;
    if (isSettled) {
      rStat.settledDeliveries += 1;
      rStat.totalSales = roundMoney(rStat.totalSales + order.grandTotal);
      rStat.totalDeliveryCharges = roundMoney(rStat.totalDeliveryCharges + fee);
      rStat.cashCollected = roundMoney(rStat.cashCollected + netCash);
      rStat.digitalCollected = roundMoney(rStat.digitalCollected + digitalAmt);
      if (netCash > 0) {
        if (isCodSettled) {
          rStat.settledCodTotal = roundMoney(rStat.settledCodTotal + netCash);
        } else {
          rStat.unsettledCodCount += 1;
          rStat.unsettledCodTotal = roundMoney(rStat.unsettledCodTotal + netCash);
        }
      }
    } else if (isActive) {
      rStat.activeDeliveries += 1;
      rStat.pendingCodTotal = roundMoney(rStat.pendingCodTotal + codDue);
    }
    rStat.allDeliveryCharges = roundMoney(rStat.allDeliveryCharges + fee);

    if (dispatchStatus === 'pending') rStat.pendingCount += 1;
    else if (dispatchStatus === 'out_for_delivery') rStat.outForDeliveryCount += 1;
    else rStat.deliveredCount += 1;

    rStat.avgTicket =
      rStat.settledDeliveries > 0 ? roundMoney(rStat.totalSales / rStat.settledDeliveries) : 0;
    riderMap.set(riderName, rStat);

    const zStat = zoneMap.get(zoneName) || {
      zone: zoneName,
      count: 0,
      revenue: 0,
      deliveryFees: 0,
    };
    zStat.count += 1;
    if (isSettled) {
      zStat.revenue = roundMoney(zStat.revenue + order.grandTotal);
    }
    zStat.deliveryFees = roundMoney(zStat.deliveryFees + fee);
    zoneMap.set(zoneName, zStat);
  }

  const riders = Array.from(riderMap.values()).sort((a, b) => {
    if (a.riderName === 'Unassigned' && b.riderName !== 'Unassigned') return 1;
    if (b.riderName === 'Unassigned' && a.riderName !== 'Unassigned') return -1;
    if (b.totalDeliveries !== a.totalDeliveries) return b.totalDeliveries - a.totalDeliveries;
    return b.totalSales - a.totalSales;
  });

  const zones = Array.from(zoneMap.values()).sort((a, b) => {
    if (b.count !== a.count) return b.count - a.count;
    return b.revenue - a.revenue;
  });

  return {
    totalOrders: deliveryOrders.length,
    settledCount,
    activeCount,
    pendingCount,
    outForDeliveryCount,
    deliveredCount,
    grossSales,
    totalDeliveryFees,
    allDeliveryFees,
    avgTicket: settledCount > 0 ? roundMoney(grossSales / settledCount) : 0,
    cashCollected,
    digitalCollected,
    pendingCodTotal,
    unsettledCodTotal,
    riders,
    zones,
    orders: deliveryOrders,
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

export function parseTimeHmToMinutes(hhmm?: string): number | null {
  if (!hhmm || !/^\d{1,2}:\d{2}$/.test(hhmm.trim())) return null;
  const [hStr, mStr] = hhmm.trim().split(':');
  const h = Number(hStr);
  const m = Number(mStr);
  if (Number.isNaN(h) || Number.isNaN(m) || h < 0 || h > 23 || m < 0 || m > 59) return null;
  return h * 60 + m;
}

export function formatTimeHm12h(hhmm?: string): string {
  const mins = parseTimeHmToMinutes(hhmm);
  if (mins === null) return '';
  const h24 = Math.floor(mins / 60);
  const m = mins % 60;
  const ampm = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${String(m).padStart(2, '0')} ${ampm}`;
}

/**
 * Returns the minute-of-day cutoff (0..1439) at which a Business Day rolls over.
 * For overnight shops (e.g. opening 16:00, closing 04:00 next calendar day), the cutoff sits
 * safely in the closed gap between closingTime and openingTime (10:00 AM for 4 PM -> 4 AM) so
 * both 4:00 PM Day N and 4:00 AM (+ slight late close) Day N+1 belong strictly to Business Day N.
 */
export function getBusinessRolloverMinutes(
  shop?: Pick<ShopConfig, 'openingTime' | 'closingTime'>
): number {
  if (!shop?.openingTime || !shop?.closingTime) return 0;
  const openM = parseTimeHmToMinutes(shop.openingTime);
  const closeM = parseTimeHmToMinutes(shop.closingTime);
  if (openM === null || closeM === null || openM === closeM) return 0;
  if (closeM < openM) {
    // Overnight window: e.g. 16:00 (960) -> 04:00 (240)
    const gap = openM - closeM;
    return gap >= 120 ? Math.floor((closeM + openM) / 2) : closeM;
  }
  return 0;
}

export function getBusinessDayWindowLabel(
  shop?: Pick<ShopConfig, 'openingTime' | 'closingTime'>
): string {
  if (shop?.openingTime && shop?.closingTime) {
    const oLabel = formatTimeHm12h(shop.openingTime);
    const cLabel = formatTimeHm12h(shop.closingTime);
    if (oLabel && cLabel) {
      const overnight = getBusinessRolloverMinutes(shop) > 0;
      return overnight
        ? `${oLabel} → ${cLabel} (Same 1 Business Day)`
        : `${oLabel} → ${cLabel}`;
    }
  }
  return '12:00 AM → 11:59 PM (Standard Day)';
}

export function getBusinessDateKey(
  dateInput: Date | string = new Date(),
  shop?: Pick<ShopConfig, 'openingTime' | 'closingTime'>
): string {
  const d = typeof dateInput === 'string' ? new Date(dateInput) : dateInput;
  if (Number.isNaN(d.getTime())) return '';
  const rollover = getBusinessRolloverMinutes(shop);
  if (rollover <= 0) return toLocalDateKey(d);
  const shifted = new Date(d.getTime() - rollover * 60000);
  return toLocalDateKey(shifted);
}

export function getPreviousBusinessDateKey(businessDateKey: string): string {
  const [y, m, d] = businessDateKey.split('-').map(Number);
  if (!y || !m || !d) return toLocalDateKey(new Date(Date.now() - 86400000));
  return toLocalDateKey(new Date(y, m - 1, d - 1));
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

export function parseBusinessDateBounds(
  startDateStr?: string,
  endDateStr?: string,
  shop?: Pick<ShopConfig, 'openingTime' | 'closingTime'>
): { startMs: number | null; endMs: number | null } {
  const rollover = getBusinessRolloverMinutes(shop);
  if (rollover <= 0) {
    return parseLocalDateBounds(startDateStr, endDateStr);
  }
  const parsePart = (str: string | undefined, endOfDay: boolean): number | null => {
    if (!str || !/^\d{4}-\d{2}-\d{2}$/.test(str)) return null;
    const [y, m, d] = str.split('-').map(Number);
    const dt = endOfDay
      ? new Date(y, m - 1, d + 1, 0, rollover, 0, -1)
      : new Date(y, m - 1, d, 0, rollover, 0, 0);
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
  endDateStr?: string,
  shop?: Pick<ShopConfig, 'openingTime' | 'closingTime'>
): T[] {
  const { startMs, endMs } = parseBusinessDateBounds(startDateStr, endDateStr, shop);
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
  endDateStr?: string,
  shop?: Pick<ShopConfig, 'openingTime' | 'closingTime'>
): CustomRangeBreakdown {
  const scopedOrders = filterRecordsByDateRange(
    orders,
    (o) => o.settledAt || o.createdAt,
    startDateStr,
    endDateStr,
    shop
  );
  const scopedExpenses = filterRecordsByDateRange(
    expenses,
    (e) => e.createdAt,
    startDateStr,
    endDateStr,
    shop
  );

  const dayMap = new Map<string, DailyTrendPoint>();
  const { startMs, endMs } = parseBusinessDateBounds(startDateStr, endDateStr, shop);
  if (startMs !== null && endMs !== null) {
    const startKey = getBusinessDateKey(new Date(startMs), shop);
    const endKey = getBusinessDateKey(new Date(endMs), shop);
    const [sy, sm, sd] = startKey.split('-').map(Number);
    const [ey, em, ed] = endKey.split('-').map(Number);
    const startMidnight = new Date(sy, sm - 1, sd).getTime();
    const endMidnight = new Date(ey, em - 1, ed).getTime();
    const dayCount = Math.round((endMidnight - startMidnight) / 86400000);
    if (dayCount >= 0 && dayCount <= 31) {
      for (let i = 0; i <= dayCount; i++) {
        const cur = new Date(sy, sm - 1, sd + i);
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

    const key = getBusinessDateKey(ord.settledAt || ord.createdAt, shop);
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
    const key = getBusinessDateKey(exp.createdAt, shop);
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
  todayDateKey?: string,
  yesterdayDateKey?: string,
  shop?: Pick<ShopConfig, 'openingTime' | 'closingTime'>
): DailyExecutiveComparison {
  const resolvedToday = todayDateKey || getBusinessDateKey(new Date(), shop);
  const resolveYesterday = (): string => {
    if (yesterdayDateKey) return yesterdayDateKey;
    return getPreviousBusinessDateKey(resolvedToday);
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
      dayKey,
      shop
    );
    const dayExpenses = filterRecordsByDateRange(
      expenses,
      (e) => e.createdAt,
      dayKey,
      dayKey,
      shop
    );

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

  const today = computeForDay(resolvedToday);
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
    'Rider',
    'DispatchStatus',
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
      escape(o.deliveryInfo?.riderName || ''),
      escape(o.deliveryInfo?.dispatchStatus || (o.orderType === 'delivery' && o.status === 'settled' ? 'delivered' : '')),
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

export function getKdsAutoServeCountdown(
  createdAtIso: string,
  autoServeMinutes = 40,
  nowMs = Date.now()
): { remainingMinutes: number; isDue: boolean; label: string } {
  if (!autoServeMinutes || autoServeMinutes <= 0) {
    return { remainingMinutes: 0, isDue: false, label: 'Manual serve' };
  }
  const createdMs = new Date(createdAtIso).getTime();
  if (Number.isNaN(createdMs)) {
    return { remainingMinutes: autoServeMinutes, isDue: false, label: `Auto-serves in ${autoServeMinutes}m` };
  }
  const elapsedMs = Math.max(0, nowMs - createdMs);
  const thresholdMs = autoServeMinutes * 60000;
  const remainingMs = Math.max(0, thresholdMs - elapsedMs);
  const remainingMinutes = Math.ceil(remainingMs / 60000);
  const isDue = elapsedMs >= thresholdMs;
  return {
    remainingMinutes,
    isDue,
    label: isDue ? 'Auto-serving now' : `Auto-serves in ${remainingMinutes}m`,
  };
}

export function applyKdsAutoServeSweep(
  tickets: KdsTicket[],
  autoServeMinutes = 40,
  nowMs = Date.now()
): { tickets: KdsTicket[]; changed: boolean; autoServedCount: number; autoServedOrders: string[] } {
  if (!autoServeMinutes || autoServeMinutes <= 0 || tickets.length === 0) {
    return { tickets, changed: false, autoServedCount: 0, autoServedOrders: [] };
  }
  const thresholdMs = autoServeMinutes * 60000;
  const servedIso = new Date(nowMs).toISOString();
  let changed = false;
  let autoServedCount = 0;
  const autoServedOrders: string[] = [];

  const nextTickets = tickets.map((t) => {
    if (t.status === 'served') return t;
    const createdMs = new Date(t.createdAt).getTime();
    if (Number.isNaN(createdMs) || nowMs - createdMs < thresholdMs) {
      return t;
    }
    changed = true;
    autoServedCount += 1;
    if (!autoServedOrders.includes(t.orderNumber)) {
      autoServedOrders.push(t.orderNumber);
    }
    return {
      ...t,
      status: 'served' as const,
      servedAt: servedIso,
      autoServed: true,
      items: t.items.map((it) => ({ ...it, kdsChecked: true })),
    };
  });

  return {
    tickets: changed ? nextTickets : tickets,
    changed,
    autoServedCount,
    autoServedOrders,
  };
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
  const custDisplay = order.deliveryInfo?.customerName || order.customerName || '';
  const custPhone = (order.deliveryInfo?.phone || order.customerPhone || '').trim();
  out.push(
    ...lr(
      `CASHIER: ${cashierName}`,
      custDisplay ? `GUEST: ${custDisplay}` : ''
    )
  );
  if (custPhone && order.orderType !== 'delivery') {
    out.push(...wrapWords(`CUST TEL: ${custPhone}`, safeWidth));
  }
  if (order.orderType === 'delivery' || order.deliveryInfo) {
    out.push(line);
    out.push(...centerLines('DELIVERY DETAILS'));
    if (custDisplay) {
      out.push(...wrapWords(`CUSTOMER: ${custDisplay}`, safeWidth));
    }
    if (custPhone) {
      out.push(...wrapWords(`CUST TEL: ${custPhone}`, safeWidth));
    }
    if (order.deliveryInfo?.address) {
      out.push(...wrapWords(`ADDRESS: ${order.deliveryInfo.address}`, safeWidth));
    }
    if (order.deliveryInfo?.landmark) {
      out.push(...wrapWords(`LANDMARK: ${order.deliveryInfo.landmark}`, safeWidth));
    }
    if (order.deliveryInfo?.zone) {
      out.push(...wrapWords(`ZONE/AREA: ${order.deliveryInfo.zone}`, safeWidth));
    }
    if (order.deliveryInfo?.deliveryPriority === 'scheduled' && order.deliveryInfo.scheduledTime) {
      out.push(...wrapWords(`SCHEDULED: ${order.deliveryInfo.scheduledTime}`, safeWidth));
    }
    if (order.deliveryInfo?.deliveryInstructions) {
      out.push(...wrapWords(`DROP NOTE: ${order.deliveryInfo.deliveryInstructions}`, safeWidth));
    }
    if (order.deliveryInfo?.riderName) {
      out.push(...wrapWords(`RIDER: ${order.deliveryInfo.riderName}`, safeWidth));
    }
    if (order.deliveryInfo?.riderPhone) {
      out.push(...wrapWords(`RIDER TEL: ${order.deliveryInfo.riderPhone}`, safeWidth));
    }
    if (order.deliveryInfo?.dispatchStatus) {
      out.push(
        ...wrapWords(
          `STATUS: ${order.deliveryInfo.dispatchStatus.replace(/_/g, ' ').toUpperCase()}`,
          safeWidth
        )
      );
    }
    const isPaidDelivery = order.status === 'settled' && order.payments.length > 0;
    out.push(
      ...wrapWords(
        isPaidDelivery
          ? `PAYMENT: PAID IN FULL`
          : `COD DUE: ${formatMoney(order.grandTotal, shop.currency)}`,
        safeWidth
      )
    );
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
  if (order.roundOffAmount && Math.abs(order.roundOffAmount) > 0.0001) {
    const delta = order.roundOffAmount;
    const signedRoundOff = `${delta > 0 ? '+' : '-'}${formatMoney(Math.abs(delta), shop.currency)}`;
    out.push(...lr('Round Off', signedRoundOff));
  }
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
  const custDisplay = order.deliveryInfo?.customerName || order.customerName;
  const custPhone = order.deliveryInfo?.phone || order.customerPhone;
  if (order.orderType === 'delivery' || order.deliveryInfo || custPhone) {
    lines.push('------------------------');
    if (order.orderType === 'delivery') lines.push('*Delivery Details:*');
    if (custDisplay) lines.push(`Customer: ${custDisplay}`);
    if (custPhone) lines.push(`Phone: ${custPhone}`);
    if (order.deliveryInfo?.address) {
      lines.push(`Address: ${order.deliveryInfo.address}${order.deliveryInfo.zone ? ` (${order.deliveryInfo.zone})` : ''}`);
    }
    if (order.deliveryInfo?.riderName) {
      lines.push(`Rider: ${order.deliveryInfo.riderName}${order.deliveryInfo.riderPhone ? ` (${order.deliveryInfo.riderPhone})` : ''}`);
    }
  }
  if (domainText) {
    const cleanUrl = domainText.startsWith('http') ? domainText : `https://${domainText}`;
    lines.push(`Order Online: ${cleanUrl}`);
  }
  lines.push(`Partner: ${partnerDomain}`);
  if (shop.receiptFooter) lines.push(`\n_${shop.receiptFooter}_`);
  return lines.join('\n');
}

function createThermalLineHelper(width = 42) {
  const requestedWidth = Math.max(30, width);
  const safeWidth =
    requestedWidth <= 32 ? 30 : requestedWidth === 42 ? 40 : requestedWidth - 2;
  const line = '-'.repeat(safeWidth);
  const dblLine = '='.repeat(safeWidth);

  const wrapWords = (txt: string, maxLen = safeWidth): string[] => {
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
    const cleanL = (left || '').trim();
    const cleanR = (right || '').trim();
    if (!cleanR) return wrapWords(cleanL, safeWidth);
    if (cleanL.length + 1 + cleanR.length <= safeWidth) {
      const gap = safeWidth - cleanL.length - cleanR.length;
      return [`${cleanL}${' '.repeat(gap)}${cleanR}`];
    }
    return [
      cleanL.slice(0, safeWidth),
      `${' '.repeat(Math.max(0, safeWidth - cleanR.length))}${cleanR.slice(0, safeWidth)}`,
    ];
  };

  return { safeWidth, line, dblLine, wrapWords, centerLines, lr };
}

export function formatDeliveryDispatchSlipText(
  order: Order,
  shop: ShopConfig,
  width = 42
): string {
  const { safeWidth, line, dblLine, wrapWords, centerLines, lr } = createThermalLineHelper(width);
  const out: string[] = [];

  out.push(...centerLines(shop.name.toUpperCase()));
  out.push(...centerLines(`${shop.branch} · ${shop.city}`));
  out.push(dblLine);
  out.push(...centerLines('*** RIDER DISPATCH SLIP ***'));
  out.push(...centerLines(`TOKEN #${String(order.tokenNumber).padStart(3, '0')}`));
  out.push(line);

  const rider = (order.deliveryInfo?.riderName || '').trim() || 'Unassigned';
  const dispatchStatus = (order.deliveryInfo?.dispatchStatus || 'pending')
    .replace(/_/g, ' ')
    .toUpperCase();
  const timeStr = new Date(order.settledAt || order.createdAt).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

  out.push(...lr(`ORDER: ${order.orderNumber}`, timeStr));
  out.push(...lr(`RIDER: ${rider}`, dispatchStatus));
  if (order.deliveryInfo?.riderPhone) {
    out.push(...wrapWords(`RIDER TEL: ${order.deliveryInfo.riderPhone}`, safeWidth));
  }
  out.push(line);
  out.push(...wrapWords(`CUSTOMER: ${order.deliveryInfo?.customerName || order.customerName || 'Guest'}`, safeWidth));
  const custPhone = order.deliveryInfo?.phone || order.customerPhone;
  if (custPhone) out.push(...wrapWords(`PHONE: ${custPhone}`, safeWidth));
  if (order.deliveryInfo?.zone) out.push(...wrapWords(`AREA/ZONE: ${order.deliveryInfo.zone}`, safeWidth));
  if (order.deliveryInfo?.address) out.push(...wrapWords(`ADDRESS: ${order.deliveryInfo.address}`, safeWidth));
  if (order.deliveryInfo?.landmark) out.push(...wrapWords(`LANDMARK: ${order.deliveryInfo.landmark}`, safeWidth));
  if (order.deliveryInfo?.deliveryPriority === 'scheduled' && order.deliveryInfo.scheduledTime) {
    out.push(...wrapWords(`SCHEDULED FOR: ${order.deliveryInfo.scheduledTime}`, safeWidth));
  }
  if (order.deliveryInfo?.deliveryInstructions) {
    out.push(...wrapWords(`DROP NOTE: ${order.deliveryInfo.deliveryInstructions}`, safeWidth));
  }
  if (order.orderNote) out.push(...wrapWords(`NOTE: ${order.orderNote}`, safeWidth));

  out.push(line);
  out.push('ITEMS:');
  for (const item of order.items) {
    const lineTotals = computeItemLineTotals(item);
    const title = `${item.quantity}x ${item.name}${item.variantName ? ` (${item.variantName})` : ''}`;
    out.push(...lr(title, formatMoney(lineTotals.netLine, shop.currency)));
    if (item.modifiers.length > 0) {
      out.push(...wrapWords(`  + ${item.modifiers.map((m) => m.name).join(', ')}`, safeWidth));
    }
    if (item.kitchenNote) {
      out.push(...wrapWords(`  Note: ${item.kitchenNote}`, safeWidth));
    }
  }

  out.push(line);
  out.push(...lr('Subtotal', formatMoney(order.subtotal, shop.currency)));
  if (order.discountTotal > 0) {
    out.push(...lr('Discount', `-${formatMoney(order.discountTotal, shop.currency)}`));
  }
  if ((order.deliveryFeeAmount || 0) > 0) {
    out.push(...lr('Delivery Charge', formatMoney(order.deliveryFeeAmount || 0, shop.currency)));
  }
  if (order.taxTotal > 0) {
    out.push(...lr('Tax', formatMoney(order.taxTotal, shop.currency)));
  }
  out.push(dblLine);
  out.push(...lr('ORDER TOTAL', formatMoney(order.grandTotal, shop.currency)));
  out.push(dblLine);

  const paidAmt = roundMoney(order.payments.reduce((s, p) => s + p.amount, 0));
  if (order.status === 'settled' && paidAmt > 0) {
    const methods = order.payments.map((p) => p.method.toUpperCase()).join('+');
    out.push(...centerLines(`PAID (${methods}) - NO CASH DUE`));
  } else {
    out.push(...centerLines(`COLLECT CASH (COD): ${formatMoney(order.grandTotal, shop.currency)}`));
  }
  out.push(...centerLines(`Tel: ${shop.phone}`));
  return out.join('\n');
}

export function formatDeliveryAnalyticsReportText(
  shop: ShopConfig,
  orders: Order[],
  periodLabel: string,
  width = 42,
  riderFilter?: string
): string {
  const { safeWidth, line, dblLine, wrapWords, centerLines, lr } = createThermalLineHelper(width);
  const filteredByRider = riderFilter
    ? orders.filter(
        (o) =>
          o.orderType === 'delivery' &&
          ((o.deliveryInfo?.riderName || '').trim() || 'Unassigned') === riderFilter
      )
    : orders;
  const summary = computeDeliveryAnalytics(filteredByRider);
  const out: string[] = [];

  out.push(...centerLines(shop.name.toUpperCase()));
  out.push(...centerLines(`${shop.branch} · ${shop.city}`));
  out.push(dblLine);
  out.push(...centerLines('DELIVERY & RIDER ANALYTICS'));
  out.push(...centerLines(periodLabel));
  if (riderFilter) {
    out.push(...centerLines(`RIDER FILTER: ${riderFilter.toUpperCase()}`));
  }
  out.push(...centerLines(`Printed: ${new Date().toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}`));
  out.push(dblLine);

  out.push(...lr('Delivery Orders', String(summary.totalOrders)));
  out.push(...lr('Settled / Active', `${summary.settledCount} / ${summary.activeCount}`));
  out.push(
    ...lr(
      'Pend / Out / Done',
      `${summary.pendingCount}/${summary.outForDeliveryCount}/${summary.deliveredCount}`
    )
  );
  out.push(...lr('Delivery Sales', formatMoney(summary.grossSales, shop.currency)));
  out.push(...lr('Delivery Charges', formatMoney(summary.totalDeliveryFees, shop.currency)));
  out.push(...lr('Avg Delivery Bill', formatMoney(summary.avgTicket, shop.currency)));
  out.push(...lr('Cash Collected', formatMoney(summary.cashCollected, shop.currency)));
  out.push(...lr('Digital / Bank', formatMoney(summary.digitalCollected, shop.currency)));
  if (summary.pendingCodTotal > 0) {
    out.push(...lr('Open COD Pending', formatMoney(summary.pendingCodTotal, shop.currency)));
  }

  out.push(dblLine);
  out.push(...centerLines('DELIVERY BOY SUMMARY'));
  out.push(line);

  if (summary.riders.length === 0) {
    out.push(...centerLines('No delivery orders in period'));
  } else {
    for (const r of summary.riders) {
      out.push(...lr(r.riderName.toUpperCase(), `${r.totalDeliveries} deliv`));
      if (r.riderPhone) {
        out.push(...wrapWords(`  Phone: ${r.riderPhone}`, safeWidth));
      }
      if (r.orderNumbers.length > 0) {
        out.push(...wrapWords(`  Orders: ${r.orderNumbers.join(', ')}`, safeWidth));
      }
      out.push(...lr('  Settled / Active', `${r.settledDeliveries} / ${r.activeDeliveries}`));
      out.push(...lr('  Sales', formatMoney(r.totalSales, shop.currency)));
      out.push(...lr('  Deliv Charges', formatMoney(r.totalDeliveryCharges, shop.currency)));
      out.push(...lr('  Cash / Digital', `${formatMoney(r.cashCollected, shop.currency)}`));
      if (r.pendingCodTotal > 0) {
        out.push(...lr('  Open COD Due', formatMoney(r.pendingCodTotal, shop.currency)));
      }
      if (r.unsettledCodTotal > 0) {
        out.push(...lr('  Unsettled COD', formatMoney(r.unsettledCodTotal, shop.currency)));
      }
      out.push(line);
    }
  }

  if (summary.zones.length > 0 && !(summary.zones.length === 1 && summary.zones[0].zone === 'General')) {
    out.push(...centerLines('ZONE BREAKDOWN'));
    out.push(line);
    for (const z of summary.zones.slice(0, 8)) {
      out.push(...lr(`${z.zone} (${z.count})`, formatMoney(z.revenue, shop.currency)));
    }
    out.push(line);
  }

  if (summary.orders.length > 0) {
    out.push(...centerLines(`DELIVERY ORDERS (${Math.min(12, summary.orders.length)}/${summary.orders.length})`));
    out.push(line);
    for (const ord of summary.orders.slice(0, 12)) {
      const rName = (ord.deliveryInfo?.riderName || '').trim() || 'Unassigned';
      const cust = ord.deliveryInfo?.customerName || ord.customerName || 'Guest';
      out.push(...lr(`${ord.orderNumber} #${String(ord.tokenNumber).padStart(3, '0')}`, formatMoney(ord.grandTotal, shop.currency)));
      out.push(...wrapWords(`  ${cust} | Rider: ${rName}`, safeWidth));
      if ((ord.deliveryFeeAmount || 0) > 0) {
        out.push(...lr('  Deliv Fee', formatMoney(ord.deliveryFeeAmount || 0, shop.currency)));
      }
    }
    out.push(dblLine);
  }

  const partnerDomain = (shop.billPartnerDomain || 'trivoxsolutions.online').trim();
  out.push(...centerLines(`Partner: ${partnerDomain}`));
  return out.join('\n');
}

export function formatShiftZReportText(
  shop: ShopConfig,
  shift: ShiftSession,
  financials: ShiftFinancials,
  width = 42
): string {
  const { safeWidth, line, dblLine, wrapWords, centerLines, lr } = createThermalLineHelper(width);
  const out: string[] = [];

  out.push(...centerLines(shop.name.toUpperCase()));
  out.push(...centerLines(`${shop.branch} · ${shop.city}`));
  out.push(dblLine);
  out.push(...centerLines('SHIFT Z-REPORT & REVENUE'));
  out.push(...centerLines(shift.status === 'open' ? '*** ACTIVE SHIFT ***' : '*** CLOSED SHIFT ***'));
  out.push(dblLine);

  const bDayKey = shift.businessDateKey || getBusinessDateKey(shift.openedAt, shop);
  out.push(...lr('Business Day', bDayKey));
  if (shift.shiftLabel) {
    out.push(...lr('Shift', shift.shiftLabel));
  }
  if (shift.registerName) {
    out.push(...lr('Register', shift.registerName));
  }
  if (shop.openingTime && shop.closingTime) {
    out.push(...wrapWords(`Shop Hours: ${getBusinessDayWindowLabel(shop)}`, safeWidth));
  }
  out.push(...lr('Opened By', shift.openedByName));
  out.push(
    ...lr(
      'Opened At',
      new Date(shift.openedAt).toLocaleString([], {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
    )
  );
  if (shift.closedAt) {
    out.push(...lr('Closed By', shift.closedByName || shift.openedByName));
    out.push(
      ...lr(
        'Closed At',
        new Date(shift.closedAt).toLocaleString([], {
          month: 'short',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
        })
      )
    );
  }
  out.push(line);

  out.push(...centerLines('OPENING PAYMENTS'));
  out.push(...lr('Opening Cash Float', formatMoney(shift.openingFloat, shop.currency)));
  if (shift.openingPayments) {
    if (shift.openingPayments.bank > 0) {
      out.push(...lr('Opening Bank Bal', formatMoney(shift.openingPayments.bank, shop.currency)));
    }
    if (shift.openingPayments.card > 0) {
      out.push(...lr('Opening Card Bal', formatMoney(shift.openingPayments.card, shop.currency)));
    }
    if (shift.openingPayments.online > 0) {
      out.push(...lr('Opening Online Bal', formatMoney(shift.openingPayments.online, shop.currency)));
    }
  }
  if (shift.openingNote) {
    out.push(...wrapWords(`Note: ${shift.openingNote}`, safeWidth));
  }
  out.push(line);

  out.push(...centerLines('REVENUE & SALES MIX'));
  out.push(...lr('Settled Orders', String(financials.settledOrderCount)));
  out.push(...lr('Voided Orders', String(financials.voidedOrderCount)));
  out.push(...lr('Cash Sales', formatMoney(financials.cashSales, shop.currency)));
  out.push(...lr('Card / POS Sales', formatMoney(financials.cardSales, shop.currency)));
  out.push(...lr('Bank Transfer', formatMoney(financials.bankSales, shop.currency)));
  out.push(...lr('Online / Raast', formatMoney(financials.onlineSales, shop.currency)));
  if (financials.deliveryFees > 0) {
    out.push(...lr('Delivery Charges', formatMoney(financials.deliveryFees, shop.currency)));
  }
  if (financials.discountsGiven > 0) {
    out.push(...lr('Discounts Given', formatMoney(financials.discountsGiven, shop.currency)));
  }
  out.push(...lr('Tax Collected', formatMoney(financials.taxCollected, shop.currency)));
  out.push(dblLine);
  out.push(...lr('TOTAL REVENUE', formatMoney(financials.grossSales, shop.currency)));
  out.push(dblLine);

  out.push(...lr('Drawer Expenses', formatMoney(financials.drawerExpenses, shop.currency)));
  out.push(...lr('Total Expenses', formatMoney(financials.totalExpenses, shop.currency)));
  if ((financials.cashTopUps || 0) > 0) {
    out.push(...lr('Cash Top-Ups (In)', formatMoney(financials.cashTopUps, shop.currency)));
  }
  out.push(...lr('Cash Payouts (Out)', formatMoney(shift.cashPayouts, shop.currency)));
  out.push(...lr('NET PROFIT', formatMoney(financials.netProfit, shop.currency)));
  out.push(line);

  out.push(...centerLines('CASH DRAWER RECONCILIATION'));
  out.push(...lr('Expected Cash', formatMoney(financials.expectedDrawerCash, shop.currency)));
  if (typeof shift.countedCash === 'number') {
    out.push(...lr('Counted Cash', formatMoney(shift.countedCash, shop.currency)));
    const variance = shift.variance ?? roundMoney(shift.countedCash - financials.expectedDrawerCash);
    out.push(
      ...lr(
        'Variance',
        `${variance >= 0 ? '+' : '-'}${formatMoney(Math.abs(variance), shop.currency)}`
      )
    );
  }
  if (shift.closingNote) {
    out.push(...wrapWords(`Closing Note: ${shift.closingNote}`, safeWidth));
  }
  out.push(dblLine);
  const partnerDomain = (shop.billPartnerDomain || 'trivoxsolutions.online').trim();
  out.push(...centerLines(`Partner: ${partnerDomain}`));
  return out.join('\n');
}

export function formatTodayBillsSummaryText(
  shop: ShopConfig,
  summary: ActiveShiftTodaySummary,
  width = 42
): string {
  const { safeWidth, line, dblLine, wrapWords, centerLines, lr } = createThermalLineHelper(width);
  const out: string[] = [];

  out.push(...centerLines(shop.name.toUpperCase()));
  out.push(...centerLines(`${shop.branch} · ${shop.city}`));
  out.push(dblLine);
  out.push(...centerLines('TODAY SHIFT BILLS SUMMARY'));
  out.push(...lr('Business Day', summary.businessDateKey));
  if (summary.activeShift?.shiftLabel) {
    out.push(...lr('Shift', summary.activeShift.shiftLabel));
  }
  out.push(...lr('Total Bills', String(summary.billCount)));
  out.push(...lr('Cash Bills Total', formatMoney(summary.cashTotal, shop.currency)));
  out.push(...lr('Digital / Bank', formatMoney(summary.digitalTotal, shop.currency)));
  out.push(dblLine);
  out.push(...lr('TODAY REVENUE', formatMoney(summary.totalRevenue, shop.currency)));
  out.push(dblLine);

  for (const ord of summary.todayOrders.slice(0, 35)) {
    const ch = ord.orderType === 'dine_in' ? 'DI' : ord.orderType === 'delivery' ? 'DL' : 'TA';
    out.push(...lr(`${ord.orderNumber} (${ch})`, formatMoney(ord.grandTotal, shop.currency)));
    if (ord.orderType === 'delivery' && ord.deliveryInfo?.riderName) {
      out.push(...wrapWords(`  Rider: ${ord.deliveryInfo.riderName}`, safeWidth));
    }
  }
  if (summary.todayOrders.length > 35) {
    out.push(...centerLines(`... +${summary.todayOrders.length - 35} earlier bill(s)`));
  }
  out.push(line);
  out.push(...centerLines(`Printed: ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`));
  return out.join('\n');
}

export function formatRiderManifestThermalText(
  shop: ShopConfig,
  riderStat: DeliveryRiderStats,
  orders: Order[],
  periodLabel: string,
  width = 42
): string {
  const { safeWidth, line, dblLine, wrapWords, centerLines, lr } = createThermalLineHelper(width);
  const out: string[] = [];

  out.push(...centerLines(shop.name.toUpperCase()));
  out.push(dblLine);
  out.push(...centerLines('RIDER DISPATCH MANIFEST'));
  out.push(...centerLines(periodLabel));
  out.push(dblLine);
  out.push(...lr('Rider', riderStat.riderName));
  if (riderStat.riderPhone) out.push(...lr('Phone', riderStat.riderPhone));
  out.push(...lr('Total Orders', String(riderStat.totalDeliveries)));
  out.push(...lr('Delivery Charges', formatMoney(riderStat.allDeliveryCharges, shop.currency)));
  out.push(...lr('Pending COD', formatMoney(riderStat.pendingCodTotal, shop.currency)));
  out.push(...lr('Unsettled COD', formatMoney(riderStat.unsettledCodTotal, shop.currency)));
  out.push(line);

  const riderOrders = orders.filter(
    (o) =>
      o.orderType === 'delivery' &&
      o.status !== 'voided' &&
      o.status !== 'refunded' &&
      ((o.deliveryInfo?.riderName || '').trim() || 'Unassigned') === riderStat.riderName
  );
  for (const ord of riderOrders) {
    const cust = ord.deliveryInfo?.customerName || ord.customerName || 'Guest';
    const ph = ord.deliveryInfo?.phone || ord.customerPhone || '';
    const st = (ord.deliveryInfo?.dispatchStatus || (ord.status === 'settled' ? 'delivered' : 'pending')).replace(
      /_/g,
      ' '
    );
    out.push(...lr(`${ord.orderNumber} [${st.toUpperCase()}]`, formatMoney(ord.grandTotal, shop.currency)));
    out.push(...wrapWords(`  ${cust}${ph ? ` · ${ph}` : ''}`, safeWidth));
    if (ord.deliveryInfo?.zone || ord.deliveryInfo?.address) {
      out.push(
        ...wrapWords(
          `  ${[ord.deliveryInfo?.zone, ord.deliveryInfo?.address].filter(Boolean).join(' - ')}`,
          safeWidth
        )
      );
    }
  }
  out.push(dblLine);
  out.push(...lr('TOTAL SALES', formatMoney(riderStat.totalSales, shop.currency)));
  return out.join('\n');
}

export function formatDeliveryRiderSettlementSlipText(
  shop: ShopConfig,
  riderStat: DeliveryRiderStats,
  settledBy: string,
  amountSettled: number,
  orderCount: number,
  width = 42
): string {
  const { safeWidth, line, dblLine, wrapWords, centerLines, lr } = createThermalLineHelper(width);
  const out: string[] = [];

  out.push(...centerLines(shop.name.toUpperCase()));
  out.push(...centerLines(`${shop.branch} · ${shop.city}`));
  out.push(dblLine);
  out.push(...centerLines('RIDER COD SETTLEMENT SLIP'));
  out.push(
    ...centerLines(
      new Date().toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
    )
  );
  out.push(dblLine);
  out.push(...lr('Delivery Boy', riderStat.riderName));
  if (riderStat.riderPhone) out.push(...lr('Rider Phone', riderStat.riderPhone));
  out.push(...lr('Settled By', settledBy));
  out.push(line);
  out.push(...lr('Total Deliveries', String(riderStat.totalDeliveries)));
  out.push(...lr('Orders Handed Over', String(orderCount)));
  if (riderStat.orderNumbers.length > 0) {
    out.push(...wrapWords(`Orders: ${riderStat.orderNumbers.join(', ')}`, safeWidth));
  }
  out.push(...lr('Delivery Charges', formatMoney(riderStat.totalDeliveryCharges, shop.currency)));
  out.push(...lr('Digital / Paid', formatMoney(riderStat.digitalCollected, shop.currency)));
  out.push(dblLine);
  out.push(...lr('COD CASH SETTLED', formatMoney(amountSettled, shop.currency)));
  out.push(dblLine);
  out.push('');
  out.push(...lr('Rider Sign: _________', 'Cashier: _________'));
  return out.join('\n');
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

