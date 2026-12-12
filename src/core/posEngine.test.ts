import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeCartTotals,
  computeCustomRangeBreakdown,
  computeDailyExecutiveComparison,
  computeSalesAnalytics,
  computeShiftFinancials,
  computeSplitByGuests,
  createBackupEnvelope,
  deductInventoryForOrder,
  filterRecordsByDateRange,
  findCatalogItemByScan,
  formatCustomerReceiptText,
  formatKitchenKotText,
  generateEan13Barcode,
  getKdsUrgencyLevel,
  hasPermission,
  isItemExpiringSoon,
  validatePaymentSettlement,
  validateRestoreEnvelope,
} from './posEngine';
import { buildShopWebsiteUrl } from '../services/shopUrlService';
import {
  buildQrRasterEscPosBytes,
  buildStructuredCustomerReceiptEscPosBytes,
  isLegacyEscPosPrinter,
  isUnconfiguredPlaceholderPrinter,
  resolveEffectiveKotPrinter,
} from '../services/printerService';
import { encodeCode128B } from '../utils/barcode128';
import type { KdsTicket, MenuItem, Order, OrderItem, PrinterSettings, ShiftSession, ShopConfig, ShopDatabase } from '../types/pos';

const sampleShop: ShopConfig = {
  shop_id: 'SHOP-LHR-01',
  name: 'Butter & Ember Kitchen',
  branch: 'Gulberg III',
  city: 'Lahore',
  address: '42-B MM Alam Road',
  phone: '+92 42 3575 1122',
  ntnTaxId: '4198204-8',
  currency: 'PKR',
  taxRate: 16,
  taxMode: 'exclusive',
  receiptHeader: 'Fresh off the flat-top',
  receiptFooter: 'Thank you for dining with us!',
  autoLockMinutes: 10,
  loyaltyEarnRate: 5,
  loyaltyPointValue: 1,
  createdAt: '2026-11-01T09:00:00.000Z',
};

const sampleItems: OrderItem[] = [
  {
    lineId: 'l1',
    menuItemId: 'm1',
    name: 'Double Wagyu Smash',
    categoryId: 'cat-burgers',
    kotStation: 'hot_kitchen',
    quantity: 2,
    unitPrice: 1200,
    variantName: 'Double',
    modifiers: [{ id: 'mod1', name: 'Extra Cheddar', priceDelta: 150 }],
  },
];

test('computeCartTotals handles exclusive tax and discounts accurately', () => {
  const totals = computeCartTotals(
    sampleItems,
    { type: 'percent', value: 10 },
    16,
    'exclusive',
    0
  );
  // (1200 + 150) * 2 = 2700; 10% bill discount = 270; net = 2430; 16% tax = 388.8; grand = 2818.8
  assert.equal(totals.subtotal, 2700);
  assert.equal(totals.billDiscountAmount, 270);
  assert.equal(totals.taxTotal, 388.8);
  assert.equal(totals.grandTotal, 2818.8);
});

test('computeCartTotals handles inclusive tax accurately', () => {
  const totals = computeCartTotals(sampleItems, undefined, 16, 'inclusive', 0);
  assert.equal(totals.grandTotal, 2700);
  assert.equal(totals.taxTotal, 372.41);
  assert.equal(totals.taxableAmount, 2327.59);
});

test('validatePaymentSettlement blocks unpaid credit/Udhaar and calculates change due', () => {
  const unpaid = validatePaymentSettlement(1500, [{ id: 'p1', method: 'cash', amount: 1000 }]);
  assert.equal(unpaid.valid, false);
  assert.equal(unpaid.shortfall, 500);

  const paid = validatePaymentSettlement(1500, [
    { id: 'p1', method: 'card', amount: 500 },
    { id: 'p2', method: 'cash', amount: 1500 },
  ]);
  assert.equal(paid.valid, true);
  assert.equal(paid.changeDue, 500);
});

test('computeSplitByGuests splits odd totals cleanly to the penny', () => {
  const shares = computeSplitByGuests(100, 3);
  assert.deepEqual(shares, [33.34, 33.33, 33.33]);
});

test('deductInventoryForOrder subtracts stock and flags out-of-stock at zero', () => {
  const menu: MenuItem[] = [
    {
      id: 'm1',
      categoryId: 'c1',
      name: 'Burger',
      sku: 'BGR-01',
      price: 1000,
      trackStock: true,
      stockQty: 2,
      lowStockThreshold: 5,
      available: true,
      variants: [],
      modifiers: [],
    },
  ];
  const updated = deductInventoryForOrder(menu, sampleItems);
  assert.equal(updated[0].stockQty, 0);
  assert.equal(updated[0].available, false);
});

test('Cross-Shop Restore Guard blocks mismatched shop_id and detects checksum tampering', () => {
  const db: ShopDatabase = {
    shop: sampleShop,
    users: [],
    categories: [],
    menuItems: [],
    tables: [],
    orders: [],
    kdsTickets: [],
    shifts: [],
    expenses: [],
    customers: [],
    printers: {
      customerPrinter: { id: 'customer', label: 'Counter 80mm', paperWidth: '80mm', mode: 'browser', bridgeUrl: 'http://localhost:9100/print', printerName: 'POS-80', autoPrintOnAction: true, copies: 1 },
      kotPrinter: { id: 'kot', label: 'Kitchen 80mm', paperWidth: '80mm', mode: 'browser', bridgeUrl: 'http://localhost:9100/print', printerName: 'KOT-80', autoPrintOnAction: true, copies: 1 },
      splitKotByCategory: true,
      showQrOnReceipt: true,
    },
    auditLogs: [],
    cloudSync: { provider: 'builtin_server', endpointUrl: '/api/sync', apiKey: '', autoSyncOnSettlement: false },
    nextTokenNumber: 1,
    nextOrderSeq: 1,
  };

  const envelope = createBackupEnvelope(db);
  const sameShopResult = validateRestoreEnvelope(envelope, 'SHOP-LHR-01');
  assert.equal(sameShopResult.validFormat, true);
  assert.equal(sameShopResult.checksumMatch, true);
  assert.equal(sameShopResult.requiresCrossShopConfirm, false);

  const crossShopResult = validateRestoreEnvelope(envelope, 'SHOP-KHI-02');
  assert.equal(crossShopResult.sameShop, false);
  assert.equal(crossShopResult.requiresCrossShopConfirm, true);

  const tampered = { ...envelope, data: { ...db, nextTokenNumber: 999 } };
  const tamperedResult = validateRestoreEnvelope(tampered, 'SHOP-LHR-01');
  assert.equal(tamperedResult.checksumMatch, false);
});

test('Kitchen KOT strictly omits all prices while Customer Receipt includes them', () => {
  const order: Order = {
    id: 'o1',
    shop_id: 'SHOP-LHR-01',
    orderNumber: 'ORD-1001',
    tokenNumber: 12,
    orderType: 'dine_in',
    tableName: 'T3',
    status: 'settled',
    items: sampleItems,
    subtotal: 2700,
    discountTotal: 0,
    taxTotal: 432,
    grandTotal: 3132,
    payments: [{ id: 'p1', method: 'cash', amount: 3500 }],
    paidTotal: 3500,
    changeDue: 368,
    loyaltyPointsEarned: 156,
    loyaltyPointsRedeemed: 0,
    loyaltyDiscountAmount: 0,
    createdByUserId: 'u1',
    createdByName: 'Zainab',
    createdAt: '2026-11-28T10:00:00.000Z',
    settledAt: '2026-11-28T10:15:00.000Z',
  };

  const ticket: KdsTicket = {
    id: 'k1',
    orderId: 'o1',
    orderNumber: 'ORD-1001',
    tokenNumber: 12,
    orderType: 'dine_in',
    tableName: 'T3',
    waiterName: 'Zainab',
    station: 'hot_kitchen',
    status: 'queued',
    items: sampleItems,
    createdAt: '2026-11-28T10:00:00.000Z',
  };

  const shopWithDomain: ShopConfig = {
    ...sampleShop,
    website: 'butterandember.pk',
    billPartnerDomain: 'trivoxsolutions.online',
  };
  const receipt = formatCustomerReceiptText(order, shopWithDomain, 'Bilal');
  const kot = formatKitchenKotText(ticket, shopWithDomain);

  assert.ok(receipt.includes('GRAND TOTAL'));
  assert.ok(receipt.includes('PKR 3,132'));
  assert.ok(receipt.includes('butterandember.pk'));
  assert.ok(receipt.includes('BARCODE: *ORD-1001*'));
  assert.ok(receipt.includes('Partner: trivoxsolutions.online'));
  assert.ok(!kot.includes('PKR'));
  assert.ok(!kot.includes('3,132'));
  assert.ok(!kot.includes('2,700'));
  assert.ok(!kot.includes('trivoxsolutions.online'));
  assert.ok(kot.includes('EXTRA CHEDDAR'));
});

test('RBAC & KDS urgency & Shift Net Profit formulas enforce rules', () => {
  assert.equal(hasPermission('waiter', 'pos_settle_bill'), false);
  assert.equal(hasPermission('waiter', 'pos_discount_high'), false);
  assert.equal(hasPermission('kitchen', 'pos_create_order'), false);
  assert.equal(hasPermission('kitchen', 'kds_operate'), true);
  assert.equal(hasPermission('cashier', 'settings_tax_users'), false);
  assert.equal(hasPermission('owner', 'settings_tax_users'), true);

  const now = new Date('2026-11-28T12:20:00.000Z').getTime();
  assert.equal(getKdsUrgencyLevel('2026-11-28T12:17:00.000Z', now).level, 'emerald');
  assert.equal(getKdsUrgencyLevel('2026-11-28T12:12:00.000Z', now).level, 'amber');
  assert.equal(getKdsUrgencyLevel('2026-11-28T12:05:00.000Z', now).level, 'rose');

  const shift: ShiftSession = {
    id: 'sh1',
    openedByUserId: 'u1',
    openedByName: 'Bilal',
    openedAt: '2026-11-28T08:00:00.000Z',
    openingFloat: 10000,
    cashPayouts: 500,
    status: 'open',
  };
  const settledOrder: Order = {
    id: 'o2',
    shop_id: 'SHOP-LHR-01',
    orderNumber: 'ORD-1002',
    tokenNumber: 1,
    orderType: 'takeaway',
    status: 'settled',
    items: sampleItems,
    subtotal: 2700,
    discountTotal: 0,
    taxTotal: 432,
    grandTotal: 3132,
    payments: [{ id: 'p1', method: 'cash', amount: 3132 }],
    paidTotal: 3132,
    changeDue: 0,
    loyaltyPointsEarned: 150,
    loyaltyPointsRedeemed: 0,
    loyaltyDiscountAmount: 0,
    createdByUserId: 'u1',
    createdByName: 'Bilal',
    createdAt: '2026-11-28T09:00:00.000Z',
    settledAt: '2026-11-28T09:05:00.000Z',
  };
  const expenses = [
    { id: 'e1', category: 'Raw Materials' as const, description: 'Buns', amount: 1200, paidFromDrawer: true, recordedBy: 'Bilal', createdAt: '2026-11-28T09:30:00.000Z' },
  ];
  const fin = computeShiftFinancials(shift, [settledOrder], expenses);
  assert.equal(fin.grossSales, 3132);
  assert.equal(fin.totalExpenses, 1200);
  assert.equal(fin.netProfit, 1932);
  assert.equal(fin.expectedDrawerCash, 10000 + 3132 - 500 - 1200);
});

test('computeCartTotals handles service charges, delivery fee, tips and computeSalesAnalytics summarizes orders', () => {
  const totals = computeCartTotals(sampleItems, undefined, 10, 'exclusive', 0, 5, 150, 100);
  // netSales = 2700; 10% tax = 270; 5% service = 135; delivery = 150; tip = 100 => 3355
  assert.equal(totals.serviceChargeAmount, 135);
  assert.equal(totals.deliveryFeeAmount, 150);
  assert.equal(totals.tipAmount, 100);
  assert.equal(totals.grandTotal, 3355);

  const summary = computeSalesAnalytics([
    {
      id: 'o-a1',
      shop_id: 'SHOP-LHR-01',
      orderNumber: 'ORD-1',
      tokenNumber: 1,
      orderType: 'dine_in',
      status: 'settled',
      items: sampleItems,
      subtotal: 2700,
      discountTotal: 0,
      serviceChargeAmount: 135,
      tipAmount: 100,
      taxTotal: 270,
      grandTotal: 3205,
      payments: [{ id: 'p1', method: 'card', amount: 3205 }],
      paidTotal: 3205,
      changeDue: 0,
      loyaltyPointsEarned: 0,
      loyaltyPointsRedeemed: 0,
      loyaltyDiscountAmount: 0,
      createdByUserId: 'u1',
      createdByName: 'Bilal',
      createdAt: new Date().toISOString(),
      settledAt: new Date().toISOString(),
    },
  ]);

  assert.equal(summary.settledCount, 1);
  assert.equal(summary.totalRevenue, 3205);
  assert.equal(summary.totalTips, 100);
  assert.equal(summary.totalServiceCharges, 135);
  assert.equal(summary.byPaymentMethod.card, 3205);
  assert.equal(summary.topItems[0].name, 'Double Wagyu Smash');
});

test('filterRecordsByDateRange and computeCustomRangeBreakdown aggregate daily sales, expenses, and staff performance', () => {
  const day1 = new Date(2026, 11, 1, 14, 0, 0).toISOString();
  const day2 = new Date(2026, 11, 2, 18, 30, 0).toISOString();
  const dayOutside = new Date(2026, 10, 25, 11, 0, 0).toISOString();

  const makeOrd = (id: string, total: number, tax: number, staff: string, iso: string): Order => ({
    id,
    shop_id: 'SHOP-LHR-01',
    orderNumber: `ORD-${id}`,
    tokenNumber: 1,
    orderType: 'dine_in',
    status: 'settled',
    items: sampleItems,
    subtotal: total - tax,
    discountTotal: 50,
    taxTotal: tax,
    grandTotal: total,
    payments: [{ id: 'p1', method: 'cash', amount: total }],
    paidTotal: total,
    changeDue: 0,
    loyaltyPointsEarned: 0,
    loyaltyPointsRedeemed: 0,
    loyaltyDiscountAmount: 0,
    createdByUserId: 'u1',
    createdByName: staff,
    settledByName: staff,
    createdAt: iso,
    settledAt: iso,
  });

  const orders: Order[] = [
    makeOrd('1', 2500, 300, 'Bilal', day1),
    makeOrd('2', 1500, 180, 'Ayesha', day2),
    makeOrd('3', 900, 100, 'Bilal', day2),
    makeOrd('4', 5000, 600, 'Zainab', dayOutside),
  ];

  const expenses = [
    { id: 'ex1', category: 'Utilities' as const, description: 'Gas', amount: 600, paidFromDrawer: false, recordedBy: 'Bilal', createdAt: day2 },
    { id: 'ex2', category: 'Utilities' as const, description: 'Old', amount: 10000, paidFromDrawer: false, recordedBy: 'Bilal', createdAt: dayOutside },
  ];

  const filtered = filterRecordsByDateRange(orders, (o) => o.settledAt || o.createdAt, '2026-12-01', '2026-12-03');
  assert.equal(filtered.length, 3);

  const breakdown = computeCustomRangeBreakdown(orders, expenses, '2026-12-01', '2026-12-03');
  assert.equal(breakdown.grossRevenue, 4900);
  assert.equal(breakdown.taxCollected, 580);
  assert.equal(breakdown.discountTotal, 150);
  assert.equal(breakdown.filteredExpensesTotal, 600);
  assert.equal(breakdown.netProfit, 4300);
  assert.equal(breakdown.dailySeries.length, 3); // Dec 1, Dec 2, Dec 3
  assert.equal(breakdown.dailySeries[0].revenue, 2500);
  assert.equal(breakdown.dailySeries[1].revenue, 2400);
  assert.equal(breakdown.dailySeries[1].expenses, 600);
  assert.equal(breakdown.dailySeries[2].revenue, 0);
  assert.equal(breakdown.staffPerformance[0].name, 'Bilal');
  assert.equal(breakdown.staffPerformance[0].revenue, 3400);
  assert.equal(breakdown.staffPerformance[1].name, 'Ayesha');
});

test('findCatalogItemByScan supports EAN-13, SKU, Nx multiplier, scale weight EAN-13, and decimal stock deduction', () => {
  const martItems: MenuItem[] = [
    {
      id: 'g-milk',
      categoryId: 'cat-dairy',
      name: 'Fresh Milk 1L',
      sku: 'DRY-101',
      barcode: '8964000101012',
      price: 320,
      unit: 'ltr',
      trackStock: true,
      stockQty: 40,
      lowStockThreshold: 10,
      available: true,
      variants: [],
      modifiers: [],
    },
    {
      id: 'g-rice',
      categoryId: 'cat-pantry',
      name: 'Super Kernel Basmati Rice',
      sku: 'PAN-00301',
      barcode: '8964000301016',
      price: 420,
      unit: 'kg',
      allowDecimalQty: true,
      trackStock: true,
      stockQty: 50,
      lowStockThreshold: 8,
      available: true,
      variants: [],
      modifiers: [],
    },
  ];

  const exactScan = findCatalogItemByScan(martItems, '8964000101012');
  assert.equal(exactScan?.item.id, 'g-milk');
  assert.equal(exactScan?.quantity, 1);
  assert.equal(exactScan?.matchedBy, 'barcode');

  const multScan = findCatalogItemByScan(martItems, '4*8964000101012');
  assert.equal(multScan?.item.id, 'g-milk');
  assert.equal(multScan?.quantity, 4);

  const skuScan = findCatalogItemByScan(martItems, 'dry-101');
  assert.equal(skuScan?.item.id, 'g-milk');
  assert.equal(skuScan?.matchedBy, 'sku');

  // Scale EAN-13: 20 + PLU 00301 + 01500 grams (1.5 kg) + check 7
  const scaleScan = findCatalogItemByScan(martItems, '2000301015007');
  assert.equal(scaleScan?.item.id, 'g-rice');
  assert.equal(scaleScan?.quantity, 1.5);
  assert.equal(scaleScan?.matchedBy, 'scale_plu');

  const ean = generateEan13Barcode('101012');
  assert.equal(ean.length, 13);
  assert.ok(/^\d{13}$/.test(ean));

  const deducted = deductInventoryForOrder(martItems, [
    {
      lineId: 'ln-w1',
      menuItemId: 'g-rice',
      name: 'Super Kernel Basmati Rice',
      categoryId: 'cat-pantry',
      kotStation: 'hot_kitchen',
      quantity: 1.5,
      unitPrice: 420,
      modifiers: [],
    },
  ]);
  assert.equal(deducted[1].stockQty, 48.5);
});

test('isItemExpiringSoon detects expired and soon-to-expire grocery items', () => {
  const refNow = new Date(2026, 11, 5, 12, 0, 0).getTime();
  assert.equal(isItemExpiringSoon('2026-12-01', 14, refNow).expired, true);
  assert.equal(isItemExpiringSoon('2026-12-10', 14, refNow).expiring, true);
  assert.equal(isItemExpiringSoon('2026-12-10', 14, refNow).daysLeft, 5);
  assert.equal(isItemExpiringSoon('2027-02-01', 14, refNow).expiring, false);
});

test('buildShopWebsiteUrl constructs valid https redirect URLs for QR codes and tables', () => {
  const customDomainUrl = buildShopWebsiteUrl(
    {
      ...sampleShop,
      websiteCustomDomain: 'order.butterember.pk',
      websiteSlug: 'butter-ember',
    },
    { tableName: 'Table 3', orderNumber: 'ORD-105' }
  );
  assert.equal(
    customDomainUrl,
    'https://order.butterember.pk/?table=Table+3&order=ORD-105'
  );

  const slugUrl = buildShopWebsiteUrl(
    {
      ...sampleShop,
      websiteCustomDomain: undefined,
      website: 'butterember.pk',
      websiteSlug: 'butter-ember',
    },
    { preferSlugLink: true, tableName: 'VIP 1' }
  );
  assert.ok(slugUrl.startsWith('https://'));
  assert.ok(slugUrl.includes('website=butter-ember'));
  assert.ok(slugUrl.includes('table=VIP+1'));
});

test('computeDailyExecutiveComparison computes today vs yesterday revenue, COGS profit, deltas, and peak hour', () => {
  const yestIso = new Date(2026, 11, 10, 14, 0, 0).toISOString();
  const todayPeakIso = new Date(2026, 11, 11, 20, 15, 0).toISOString();
  const todayEarlyIso = new Date(2026, 11, 11, 11, 30, 0).toISOString();

  const menu: MenuItem[] = [
    {
      id: 'm1',
      categoryId: 'cat-burgers',
      name: 'Double Wagyu Smash',
      sku: 'BGR-01',
      price: 1200,
      costPrice: 500,
      trackStock: true,
      stockQty: 20,
      lowStockThreshold: 5,
      available: true,
      variants: [],
      modifiers: [],
    },
  ];

  const makeOrd = (id: string, total: number, iso: string, method: 'cash' | 'raast'): Order => ({
    id,
    shop_id: 'SHOP-LHR-01',
    orderNumber: `ORD-${id}`,
    tokenNumber: 1,
    orderType: method === 'raast' ? 'delivery' : 'dine_in',
    status: 'settled',
    items: sampleItems, // quantity: 2 -> COGS 1000
    subtotal: total,
    discountTotal: 0,
    taxTotal: 0,
    grandTotal: total,
    payments: [{ id: 'p1', method, amount: total }],
    paidTotal: total,
    changeDue: 0,
    loyaltyPointsEarned: 0,
    loyaltyPointsRedeemed: 0,
    loyaltyDiscountAmount: 0,
    createdByUserId: id.startsWith('ord-web-') ? 'web-customer' : 'u1',
    createdByName: 'Bilal',
    createdAt: iso,
    settledAt: iso,
  });

  const orders: Order[] = [
    makeOrd('y1', 2000, yestIso, 'cash'),
    makeOrd('t1', 1500, todayEarlyIso, 'cash'),
    makeOrd('ord-web-2', 2500, todayPeakIso, 'raast'),
  ];

  const expenses = [
    {
      id: 'e1',
      category: 'Utilities' as const,
      description: 'Power',
      amount: 500,
      paidFromDrawer: false,
      recordedBy: 'Bilal',
      createdAt: todayEarlyIso,
    },
  ];

  const cmp = computeDailyExecutiveComparison(orders, expenses, menu, '2026-12-11', '2026-12-10');
  assert.equal(cmp.today.revenue, 4000);
  assert.equal(cmp.today.ordersCount, 2);
  assert.equal(cmp.today.estimatedCogs, 2000); // 2 orders * 2 items * 500 costPrice
  assert.equal(cmp.today.netProfit, 1500); // 4000 - 2000 COGS - 500 exp
  assert.equal(cmp.today.websiteOrdersCount, 1);
  assert.equal(cmp.today.cashSales, 1500);
  assert.equal(cmp.today.onlineSales, 2500);
  assert.equal(cmp.today.peakHour.label, '20:00');
  assert.equal(cmp.yesterday.revenue, 2000);
  assert.equal(cmp.deltas.revenuePct, 100);
  assert.equal(cmp.deltas.ordersPct, 100);
});

test('Code 128B barcode and structured ESC/POS thermal bytes emit native barcode, QR, alignment, and cut commands', () => {
  const encoded = encodeCode128B('ORD-202612-0024');
  assert.equal(encoded.text, 'ORD-202612-0024');
  // 1 (Start B) + 15 chars + 1 (checksum) + 1 (Stop) = 18 symbols * 3 bars + 1 extra bar on Stop = 55 bars
  assert.equal(encoded.bars.length, 55);
  assert.ok(encoded.totalWidth > 180);

  const ord: Order = {
    id: 'o-esc',
    shop_id: 'SHOP-LHR-01',
    orderNumber: 'ORD-202612-0024',
    tokenNumber: 24,
    orderType: 'dine_in',
    tableName: 'T2',
    status: 'settled',
    items: sampleItems,
    subtotal: 2700,
    discountTotal: 0,
    taxTotal: 432,
    grandTotal: 3132,
    payments: [{ id: 'p1', method: 'cash', amount: 3500 }],
    paidTotal: 3500,
    changeDue: 368,
    loyaltyPointsEarned: 156,
    loyaltyPointsRedeemed: 0,
    loyaltyDiscountAmount: 0,
    createdByUserId: 'u1',
    createdByName: 'Zainab',
    createdAt: '2026-12-11T10:00:00.000Z',
    settledAt: '2026-12-11T10:15:00.000Z',
  };

  const esc80 = buildStructuredCustomerReceiptEscPosBytes(
    {
      order: ord,
      shop: { ...sampleShop, website: 'butterandember.pk' },
      cashierName: 'Bilal',
      showQr: true,
      showBarcode: true,
    },
    '80mm'
  );
  const escArr = Array.from(esc80);
  const escStr = new TextDecoder().decode(esc80);

  // Starts with ESC @ (0x1B 0x40) and ends with GS V 66 0 (0x1D 0x56 0x42 0x00)
  assert.equal(escArr[0], 0x1b);
  assert.equal(escArr[1], 0x40);
  assert.deepEqual(escArr.slice(-4), [0x1d, 0x56, 0x42, 0x00]);

  // Contains Code 128B command (GS k 73) and QR print command (GS ( k ... Q 0)
  const hasCode128 = escArr.some((_, i) => escArr[i] === 0x1d && escArr[i + 1] === 0x6b && escArr[i + 2] === 73);
  const hasQrPrint = escArr.some(
    (_, i) =>
      escArr[i] === 0x1d &&
      escArr[i + 1] === 0x28 &&
      escArr[i + 2] === 0x6b &&
      escArr[i + 5] === 0x31 &&
      escArr[i + 6] === 0x51
  );
  assert.equal(hasCode128, true);
  assert.equal(hasQrPrint, true);
  assert.ok(escStr.includes('BUTTER & EMBER KITCHEN'));
  assert.ok(escStr.includes('GRAND TOTAL'));
  assert.ok(escStr.includes('SCAN QR TO VISIT OUR WEBSITE'));

  // Verify 42-column alignment & custom QR label
  const customQrEsc = buildStructuredCustomerReceiptEscPosBytes(
    {
      order: {
        ...ord,
        payments: [{ id: 'p-bank', method: 'bank', amount: 3132 }],
      },
      shop: {
        ...sampleShop,
        customBillQrValue: 'https://pay.trivox.pk/lahore',
        customBillQrLabel: 'SCAN FOR BANK & MENU',
      },
      cashierName: 'Bilal',
      showQr: true,
      showBarcode: true,
    },
    '80mm',
    42
  );
  const customStr = new TextDecoder().decode(customQrEsc);
  assert.ok(customStr.includes('SCAN FOR BANK & MENU'));
  assert.ok(customStr.includes('https://pay.trivox.pk/lahore'));
  assert.ok(customStr.includes('BANK'));

  const bankSummary = computeSalesAnalytics([
    {
      ...ord,
      payments: [{ id: 'p-bank', method: 'bank', amount: 3132 }],
    },
  ]);
  assert.equal(bankSummary.byPaymentMethod.bank, 3132);
  assert.equal(bankSummary.byPaymentMethod.cash, 0);

  const receipt42 = formatCustomerReceiptText(
    ord,
    {
      ...sampleShop,
      customBillQrValue: 'https://trivoxsolutions.online/qr',
      customBillQrLabel: 'PAY VIA RAAST / BANK',
    },
    'Bilal'
  );
  assert.ok(receipt42.includes('PAY VIA RAAST / BANK'));
});

test('Thermal receipt text & ESC/POS bytes prevent mid-word brand splits and respect safe column widths', () => {
  const lfcShop: ShopConfig = {
    ...sampleShop,
    name: 'Lahore Fried Chicken',
    branch: 'Main Rampura Road',
    city: 'Lahore',
  };
  const ord: Order = {
    id: 'o-lfc',
    shop_id: 'SHOP-LHR-01',
    orderNumber: 'ORD-1045',
    tokenNumber: 18,
    orderType: 'takeaway',
    status: 'settled',
    items: [
      {
        lineId: 'l1',
        menuItemId: 'm1',
        name: 'Buttermilk Crispy Fillet (Classic Crunch)',
        categoryId: 'c1',
        kotStation: 'hot_kitchen',
        quantity: 1,
        unitPrice: 950,
        modifiers: [{ id: 'd1', name: 'Garlic Herb Dip', priceDelta: 0 }],
      },
    ],
    subtotal: 950,
    discountTotal: 0,
    taxTotal: 152,
    grandTotal: 1102,
    payments: [{ id: 'p1', method: 'cash', amount: 1102 }],
    paidTotal: 1102,
    changeDue: 0,
    loyaltyPointsEarned: 55,
    loyaltyPointsRedeemed: 0,
    loyaltyDiscountAmount: 0,
    createdByUserId: 'u1',
    createdByName: 'Hamza Tariq',
    createdAt: '2026-12-11T10:03:00.000Z',
    settledAt: '2026-12-11T10:03:00.000Z',
  };

  // Plain text 42-col (safeCols = 40) & 32-col (safeCols = 30)
  const txt42 = formatCustomerReceiptText(ord, lfcShop, 'Hamza Tariq', 42);
  assert.ok(txt42.includes('LAHORE FRIED CHICKEN'));
  assert.ok(!txt42.includes('CHI\n'));
  for (const line of txt42.split('\n')) {
    assert.ok(line.length <= 40, `Line exceeded 40 safe cols on 42-col slip: "${line}" (${line.length})`);
  }

  const txt32 = formatCustomerReceiptText(ord, lfcShop, 'Hamza Tariq', 32);
  assert.ok(!txt32.includes('CHI\n'));
  assert.ok(!txt32.split('\n').some((l) => l.trim() === 'KEN'));
  assert.ok(txt32.includes('CHICKEN'));
  for (const line of txt32.split('\n')) {
    assert.ok(line.length <= 30, `Line exceeded 30 safe cols on 32-col slip: "${line}" (${line.length})`);
  }

  // BIXOLON 42-col standard ESC/POS must select Font A (ESC M 0) and wrap brand cleanly
  const esc42 = buildStructuredCustomerReceiptEscPosBytes(
    { order: ord, shop: lfcShop, cashierName: 'Hamza Tariq', textSize: 'standard' },
    '80mm',
    42
  );
  const esc42Arr = Array.from(esc42);
  const hasFontA = esc42Arr.some((_, i) => esc42Arr[i] === 0x1b && esc42Arr[i + 1] === 0x4d && esc42Arr[i + 2] === 0x00);
  const esc42Str = new TextDecoder().decode(esc42);
  assert.equal(hasFontA, true);
  assert.ok(esc42Str.includes('LAHORE FRIED CHICKEN'));
  assert.ok(!esc42Str.includes('LAHORE FRIED CHI\n'));

  // Compact mode selects Font B (ESC M 1)
  const escCompact = buildStructuredCustomerReceiptEscPosBytes(
    { order: ord, shop: lfcShop, cashierName: 'Hamza Tariq', textSize: 'compact', useFontB: true },
    '80mm',
    48
  );
  const escCompactArr = Array.from(escCompact);
  const hasFontB = escCompactArr.some(
    (_, i) => escCompactArr[i] === 0x1b && escCompactArr[i + 1] === 0x4d && escCompactArr[i + 2] === 0x01
  );
  assert.equal(hasFontB, true);
});

test('Fujitsu DTP-220 legacy_safe ESC/POS emits Raster QR (GS v 0), Code 39, and GS V 1 cut without GS ( k', () => {
  assert.equal(isLegacyEscPosPrinter('Fujitsu DTP-220'), true);
  assert.equal(isLegacyEscPosPrinter('DTP 220 USB'), true);
  assert.equal(isLegacyEscPosPrinter('BIXOLON SRP-352plusIII'), false);
  assert.equal(isLegacyEscPosPrinter('DTP 220', 'standard'), false);

  const qrRaster = buildQrRasterEscPosBytes('https://trivoxsolutions.online', 4);
  assert.ok(qrRaster && qrRaster.length > 20);
  assert.deepEqual(Array.from(qrRaster.slice(0, 7)), [0x1b, 0x61, 0x01, 0x1d, 0x76, 0x30, 0x00]);

  const ord: Order = {
    id: 'o-dtp',
    shop_id: 'SHOP-LHR-01',
    orderNumber: 'ORD-2201',
    tokenNumber: 9,
    orderType: 'takeaway',
    status: 'settled',
    items: sampleItems,
    subtotal: 2700,
    discountTotal: 0,
    taxTotal: 432,
    grandTotal: 3132,
    payments: [{ id: 'p1', method: 'cash', amount: 3132 }],
    paidTotal: 3132,
    changeDue: 0,
    loyaltyPointsEarned: 0,
    loyaltyPointsRedeemed: 0,
    loyaltyDiscountAmount: 0,
    createdByUserId: 'u1',
    createdByName: 'Bilal',
    createdAt: '2026-12-12T10:00:00.000Z',
    settledAt: '2026-12-12T10:05:00.000Z',
  };

  const dtpBytes = buildStructuredCustomerReceiptEscPosBytes(
    {
      order: ord,
      shop: { ...sampleShop, website: 'butterandember.pk' },
      cashierName: 'Bilal',
      showQr: true,
      showBarcode: true,
    },
    '80mm',
    42,
    'standard',
    false,
    'legacy_safe'
  );
  const arr = Array.from(dtpBytes);

  const hasRasterQr = arr.some(
    (_, i) => arr[i] === 0x1d && arr[i + 1] === 0x76 && arr[i + 2] === 0x30
  );
  const hasNativeQr = arr.some(
    (_, i) => arr[i] === 0x1d && arr[i + 1] === 0x28 && arr[i + 2] === 0x6b
  );
  const hasCode39 = arr.some(
    (_, i) => arr[i] === 0x1d && arr[i + 1] === 0x6b && arr[i + 2] === 0x04
  );
  const hasCode128 = arr.some(
    (_, i) => arr[i] === 0x1d && arr[i + 1] === 0x6b && arr[i + 2] === 73
  );

  assert.equal(hasRasterQr, true);
  assert.equal(hasNativeQr, false);
  assert.equal(hasCode39, true);
  assert.equal(hasCode128, false);
  assert.deepEqual(arr.slice(-3), [0x1d, 0x56, 0x01]);
});

test('resolveEffectiveKotPrinter routes unconfigured seed KOT to active USB Counter printer while preserving dedicated KOT configs', () => {
  assert.equal(isLegacyEscPosPrinter('USB Thermal Printer (04C5:0028)'), true);

  const seedKotOnly: PrinterSettings = {
    customerPrinter: {
      id: 'customer',
      label: 'Fujitsu DTP-220 USB',
      paperWidth: '80mm',
      mode: 'browser',
      connectionType: 'usb',
      usbVendorId: 0x04c5,
      usbProductId: 0x0028,
      bridgeUrl: 'http://localhost:9100/print',
      printerName: 'DTP-220',
      autoPrintOnAction: true,
      copies: 1,
    },
    kotPrinter: {
      id: 'kot',
      label: 'Kitchen KOT 80mm',
      paperWidth: '80mm',
      mode: 'bridge',
      bridgeUrl: 'http://localhost:9100/print',
      printerName: 'XPRINTER-KOT-80',
      autoPrintOnAction: true,
      copies: 1,
    },
    splitKotByCategory: true,
    showQrOnReceipt: true,
  };

  assert.equal(isUnconfiguredPlaceholderPrinter(seedKotOnly.kotPrinter), true);
  assert.equal(isUnconfiguredPlaceholderPrinter(seedKotOnly.customerPrinter), false);

  const effective = resolveEffectiveKotPrinter(seedKotOnly);
  assert.equal(effective.connectionType, 'usb');
  assert.equal(effective.usbVendorId, 0x04c5);
  assert.equal(effective.printerName, 'DTP-220');

  const dedicatedLanKot: PrinterSettings = {
    ...seedKotOnly,
    kotPrinter: {
      ...seedKotOnly.kotPrinter,
      connectionType: 'network',
      ipAddress: '192.168.1.188',
      port: 9100,
      printerName: '192.168.1.188:9100',
    },
  };
  assert.equal(isUnconfiguredPlaceholderPrinter(dedicatedLanKot.kotPrinter), false);
  const keptKot = resolveEffectiveKotPrinter(dedicatedLanKot);
  assert.equal(keptKot.connectionType, 'network');
  assert.equal(keptKot.ipAddress, '192.168.1.188');
});
