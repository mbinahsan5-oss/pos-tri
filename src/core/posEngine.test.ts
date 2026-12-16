import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyKdsAutoServeSweep,
  computeActiveShiftTodaySummary,
  computeCartTotals,
  computeCustomRangeBreakdown,
  computeDailyExecutiveComparison,
  computeDeliveryAnalytics,
  computeSalesAnalytics,
  computeShiftFinancials,
  computeSplitByGuests,
  createBackupEnvelope,
  deductInventoryForOrder,
  filterRecordsByDateRange,
  findCatalogItemByScan,
  formatCustomerReceiptText,
  formatDeliveryAnalyticsReportText,
  formatDeliveryDispatchSlipText,
  formatDeliveryRiderSettlementSlipText,
  formatKitchenKotText,
  formatRiderManifestThermalText,
  formatShiftZReportText,
  formatTodayBillsSummaryText,
  formatWhatsAppInvoice,
  generateEan13Barcode,
  getBusinessDateKey,
  getBusinessDayWindowLabel,
  getKdsAutoServeCountdown,
  getKdsUrgencyLevel,
  hasPermission,
  isItemExpiringSoon,
  parseBusinessDateBounds,
  restockInventoryForOrder,
  validatePaymentSettlement,
  validateRestoreEnvelope,
} from './posEngine';
import { validateAndNormalizeApkUrl } from '../services/apkValidationService';
import { buildShopWebsiteUrl } from '../services/shopUrlService';
import {
  buildQrRasterEscPosBytes,
  buildStructuredCustomerReceiptEscPosBytes,
  isLegacyEscPosPrinter,
  isUnconfiguredPlaceholderPrinter,
  resolveEffectiveKotPrinter,
  resolveSafeThermalColumns,
} from '../services/printerService';
import { encodeCode128B } from '../utils/barcode128';
import {
  applyImportedMenuToDatabase,
  buildSampleMenuCsvTemplate,
  buildSampleMenuJsonTemplate,
  exportMenuAsJson,
  parseImportedMenuText,
} from '../services/menuImportService';
import {
  buildAutoLandedPosOrderAndTickets,
  buildWhatsAppConfirmationReply,
  parseWhatsAppOrderMessage,
} from '../services/whatsappOrderService';
import {
  applyShopVaultToDatabase,
  buildRestorableEnvelopeFromCloudBackup,
  mergeBackupEnvelopeIntoDatabase,
  type CloudBackupRecord,
  type ShopVaultRecord,
} from '../services/firebaseSyncService';
import { createSampleShopDatabase } from '../services/seedData';
import {
  checkOriginReachable,
  DEFAULT_HOSTED_POS_ORIGIN,
  formatCloudAuthError,
  getFirebaseConsoleAuthUrl,
  normalizeWebOrigin,
} from '../firebase';
import {
  enqueueShopBackup,
  pullSnapshotFromCloud,
  pushSnapshotToCloud,
} from '../services/backupService';
import { DEFAULT_AUTO_BACKUP_SETTINGS } from '../services/storageService';
import {
  base64UrlToUtf8,
  buildEmailBackupSubject,
  buildRfc2822BackupMimeMessage,
  parseEmailBackupSubject,
} from '../services/gmailBackupService';
import type { AutoBackupTriggerReason, Category, KdsTicket, MenuItem, Order, OrderItem, PrinterSettings, ShiftSession, ShopConfig, ShopDatabase } from '../types/pos';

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
  assert.ok(!txt42.includes('Shop ID:'));
  assert.ok(!txt42.includes(lfcShop.shop_id));
  for (const line of txt42.split('\n')) {
    assert.ok(line.length <= 40, `Line exceeded 40 safe cols on 42-col slip: "${line}" (${line.length})`);
  }

  const txt32 = formatCustomerReceiptText(ord, lfcShop, 'Hamza Tariq', 32);
  assert.ok(!txt32.includes('CHI\n'));
  assert.ok(!txt32.split('\n').some((l) => l.trim() === 'KEN'));
  assert.ok(txt32.includes('CHICKEN'));
  assert.ok(!txt32.includes('Shop ID:'));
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
  assert.ok(!esc42Str.includes('Shop ID:'));
  assert.ok(!esc42Str.includes(lfcShop.shop_id));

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

test('restockInventoryForOrder restores stock without overriding manually disabled stock > 0 and excludes refunded orders from revenue', () => {
  const menu: MenuItem[] = [
    {
      id: 'm-zero',
      categoryId: 'c1',
      name: 'Burger',
      sku: 'BGR-01',
      price: 1000,
      trackStock: true,
      stockQty: 0,
      lowStockThreshold: 5,
      available: false,
      variants: [],
      modifiers: [],
    },
    {
      id: 'm-disabled',
      categoryId: 'c1',
      name: 'Manual Out',
      sku: 'MAN-01',
      price: 500,
      trackStock: true,
      stockQty: 4,
      lowStockThreshold: 2,
      available: false,
      variants: [],
      modifiers: [],
    },
    {
      id: 'm-untracked',
      categoryId: 'c1',
      name: 'Service Water',
      sku: 'SRV-01',
      price: 100,
      trackStock: false,
      stockQty: 10,
      lowStockThreshold: 2,
      available: true,
      variants: [],
      modifiers: [],
    },
  ];

  const orderItems: OrderItem[] = [
    { ...sampleItems[0], menuItemId: 'm-zero', quantity: 1.333 },
    { ...sampleItems[0], lineId: 'l2', menuItemId: 'm-disabled', quantity: 2 },
    { ...sampleItems[0], lineId: 'l3', menuItemId: 'm-untracked', quantity: 3 },
  ];

  const restocked = restockInventoryForOrder(menu, orderItems);
  assert.equal(restocked[0].stockQty, 1.333);
  assert.equal(restocked[0].available, true);
  assert.equal(restocked[1].stockQty, 6);
  assert.equal(restocked[1].available, false);
  assert.equal(restocked[2].stockQty, 10);

  const nowIso = new Date().toISOString();
  const makeOrd = (id: string, status: Order['status'], total: number): Order => ({
    id,
    shop_id: 'SHOP-LHR-01',
    orderNumber: `ORD-${id}`,
    tokenNumber: 1,
    orderType: 'dine_in',
    status,
    items: sampleItems,
    subtotal: total,
    discountTotal: 0,
    taxTotal: 0,
    grandTotal: total,
    payments: [{ id: 'p1', method: 'cash', amount: total }],
    paidTotal: total,
    changeDue: 0,
    loyaltyPointsEarned: 0,
    loyaltyPointsRedeemed: 0,
    loyaltyDiscountAmount: 0,
    createdByUserId: 'u1',
    createdByName: 'Bilal',
    createdAt: nowIso,
    settledAt: nowIso,
  });

  const analytics = computeSalesAnalytics([
    makeOrd('1', 'settled', 2500),
    makeOrd('2', 'refunded', 1500),
    makeOrd('3', 'voided', 900),
  ]);
  assert.equal(analytics.settledCount, 1);
  assert.equal(analytics.refundedCount, 1);
  assert.equal(analytics.voidedCount, 1);
  assert.equal(analytics.totalRevenue, 2500);
});

test('Full-bleed ESC/POS receipt centering emits zero ESC a 0, exact 30-col rows on 58mm, and signed Round Off above GRAND TOTAL', () => {
  assert.equal(resolveSafeThermalColumns('58mm', 32, false), 30);
  assert.equal(resolveSafeThermalColumns('80mm', 42, false), 38);
  assert.equal(resolveSafeThermalColumns('80mm', 48, false), 46);
  assert.equal(resolveSafeThermalColumns('58mm', 32, true), 38);

  const ordRoundUp: Order = {
    id: 'o-rnd-up',
    shop_id: 'SHOP-LHR-01',
    orderNumber: 'ORD-5801',
    tokenNumber: 7,
    orderType: 'takeaway',
    status: 'settled',
    items: [
      {
        ...sampleItems[0],
        quantity: 1,
        unitPrice: 684.4,
        modifiers: [],
        kitchenNote: 'No Onion, Extra Crispy',
      },
    ],
    subtotal: 684.4,
    discountTotal: 0,
    taxTotal: 0,
    roundOffAmount: 0.6,
    grandTotal: 685,
    payments: [{ id: 'p1', method: 'cash', amount: 700 }],
    paidTotal: 700,
    changeDue: 15,
    loyaltyPointsEarned: 0,
    loyaltyPointsRedeemed: 0,
    loyaltyDiscountAmount: 0,
    createdByUserId: 'u1',
    createdByName: 'Bilal',
    createdAt: '2026-12-12T10:00:00.000Z',
    settledAt: '2026-12-12T10:05:00.000Z',
  };

  const esc58 = buildStructuredCustomerReceiptEscPosBytes(
    { order: ordRoundUp, shop: sampleShop, cashierName: 'Bilal' },
    '58mm',
    32
  );
  const esc58Arr = Array.from(esc58);
  const esc58Str = new TextDecoder().decode(esc58);

  // Full-bleed guarantee: never emit ESC a 0 (left align) on 58mm or 80mm
  const hasEscA0 = esc58Arr.some(
    (_, i) => esc58Arr[i] === 0x1b && esc58Arr[i + 1] === 0x61 && esc58Arr[i + 2] === 0x00
  );
  assert.equal(hasEscA0, false);

  // Round Off appears strictly above GRAND TOTAL with signed delta
  const roundIdx = esc58Str.indexOf('Round Off');
  const grandIdx = esc58Str.indexOf('GRAND TOTAL');
  assert.ok(roundIdx > 0 && grandIdx > roundIdx);
  assert.ok(esc58Str.includes('+PKR 0.60') || esc58Str.includes('+PKR 1'));
  assert.ok(esc58Str.includes('PKR 685'));

  // Plain-text receipt and KOT formatting checks for Round Off & cooking chips
  const txt58 = formatCustomerReceiptText(ordRoundUp, sampleShop, 'Bilal', 32);
  const txtRoundIdx = txt58.indexOf('Round Off');
  const txtGrandIdx = txt58.indexOf('GRAND TOTAL');
  assert.ok(txtRoundIdx > 0 && txtGrandIdx > txtRoundIdx);

  const ordRoundDown: Order = { ...ordRoundUp, roundOffAmount: -1.4, grandTotal: 683 };
  const txtDown = formatCustomerReceiptText(ordRoundDown, sampleShop, 'Bilal', 42);
  assert.ok(txtDown.includes('-PKR 1.40'));

  const kotWithNote = formatKitchenKotText(
    {
      id: 'k-note',
      orderId: ordRoundUp.id,
      orderNumber: ordRoundUp.orderNumber,
      tokenNumber: ordRoundUp.tokenNumber,
      orderType: 'takeaway',
      waiterName: 'Bilal',
      station: 'hot_kitchen',
      status: 'queued',
      items: ordRoundUp.items,
      createdAt: ordRoundUp.createdAt,
    },
    sampleShop
  );
  assert.ok(kotWithNote.includes('>> NOTE: No Onion, Extra Crispy'));
  assert.ok(!kotWithNote.includes('PKR'));
});

test('menuImportService parses JSON and CSV menus with variants/modifiers, supports merge & replace, and round-trips export', () => {
  const jsonTemplate = buildSampleMenuJsonTemplate('restaurant');
  const parsedJson = parseImportedMenuText(jsonTemplate);
  assert.equal(parsedJson.format, 'json');
  assert.equal(parsedJson.categories.length, 2);
  assert.equal(parsedJson.items.length, 2);
  assert.equal(parsedJson.items[0].name, 'Crispy Zinger Burger');
  assert.equal(parsedJson.items[0].variants.length, 2);
  assert.equal(parsedJson.items[0].modifiers.length, 2);
  assert.equal(parsedJson.categories[1].kotStation, 'bar_cafe');

  const csvText = [
    'Name,Category,Price,SKU,Variants,Modifiers',
    '"Special Chicken Karahi, Half",Karahi & BBQ,"PKR 1,450",KRH-01,"Half:1450|Full:2700","Extra Butter:+150|Green Chili:+0"',
    'Fresh Lime Soda,Cold Drinks,220,DRK-09,,',
  ].join('\n');
  const parsedCsv = parseImportedMenuText(csvText);
  assert.equal(parsedCsv.format, 'csv');
  assert.equal(parsedCsv.items.length, 2);
  assert.equal(parsedCsv.items[0].name, 'Special Chicken Karahi, Half');
  assert.equal(parsedCsv.items[0].price, 1450);
  assert.equal(parsedCsv.items[0].variants[1].priceOverride, 2700);
  assert.equal(parsedCsv.items[0].modifiers[0].name, 'Extra Butter');
  assert.equal(parsedCsv.items[0].modifiers[0].priceDelta, 150);
  assert.equal(parsedCsv.categories[1].kotStation, 'bar_cafe');

  // Replace mode uses uploaded menu cleanly
  const replaced = applyImportedMenuToDatabase(
    [{ id: 'old-cat', name: 'Old', kotStation: 'hot_kitchen', sortOrder: 1 }],
    [],
    parsedCsv,
    'replace'
  );
  assert.equal(replaced.categories.length, 2);
  assert.equal(replaced.menuItems.length, 2);

  // Merge mode updates matching SKU and preserves unrelated existing items
  const sampleCsv = parseImportedMenuText(buildSampleMenuCsvTemplate('mart_grocery'));
  const merged = applyImportedMenuToDatabase(
    replaced.categories,
    replaced.menuItems,
    sampleCsv,
    'merge'
  );
  assert.equal(merged.menuItems.length, 4);
  assert.equal(merged.addedCount, 2);
  assert.equal(merged.updatedCount, 0);

  const updatedCsv = parseImportedMenuText(
    'Name,Category,Price,SKU\nUpdated Karahi,Karahi & BBQ,1600,KRH-01'
  );
  const mergedUpdate = applyImportedMenuToDatabase(
    merged.categories,
    merged.menuItems,
    updatedCsv,
    'merge'
  );
  assert.equal(mergedUpdate.updatedCount, 1);
  assert.equal(mergedUpdate.menuItems.find((m) => m.sku === 'KRH-01')?.price, 1600);

  // JSON export round-trip
  const exported = exportMenuAsJson(sampleShop, mergedUpdate.categories, mergedUpdate.menuItems);
  const reparsed = parseImportedMenuText(exported);
  assert.equal(reparsed.items.length, mergedUpdate.menuItems.length);
  assert.equal(reparsed.categories.length, mergedUpdate.categories.length);
});

test('parseWhatsAppOrderMessage parses multi-line & comma orders, metadata, delivery/dine-in routing, and unmatched lines', () => {
  const menu: MenuItem[] = [
    {
      id: 'm-zinger',
      categoryId: 'cat-fast',
      name: 'Crispy Zinger Burger',
      sku: 'ZNG-01',
      price: 650,
      trackStock: true,
      stockQty: 30,
      lowStockThreshold: 5,
      available: true,
      variants: [
        { id: 'v-reg', name: 'Regular', priceOverride: 650 },
        { id: 'v-lg', name: 'Large', priceOverride: 850 },
      ],
      modifiers: [],
    },
    {
      id: 'm-cola',
      categoryId: 'cat-drinks',
      name: 'Fresh Lime Soda',
      sku: 'DRK-02',
      price: 200,
      trackStock: false,
      stockQty: 0,
      lowStockThreshold: 0,
      available: true,
      variants: [],
      modifiers: [],
    },
  ];

  const multiLineMsg = [
    'New Order',
    '2x Crispy Zinger Burger (Large) -- extra spicy',
    'Fresh Lime Soda x3',
    'Unknown Mystery Dish',
    'Name: Ali Raza',
    'Phone: +923001112233',
    'Address: House 14, Block K, Gulberg',
    'Note: Ring bell twice',
  ].join('\n');

  const parsedDelivery = parseWhatsAppOrderMessage(multiLineMsg, menu, '+923000000000');
  assert.equal(parsedDelivery.items.length, 2);
  assert.equal(parsedDelivery.items[0].menuItemId, 'm-zinger');
  assert.equal(parsedDelivery.items[0].quantity, 2);
  assert.equal(parsedDelivery.items[0].variantName, 'Large');
  assert.equal(parsedDelivery.items[0].unitPrice, 850);
  assert.equal(parsedDelivery.items[0].kitchenNote, 'extra spicy');
  assert.equal(parsedDelivery.items[1].menuItemId, 'm-cola');
  assert.equal(parsedDelivery.items[1].quantity, 3);
  assert.equal(parsedDelivery.orderType, 'delivery');
  assert.equal(parsedDelivery.customerName, 'Ali Raza');
  assert.equal(parsedDelivery.customerPhone, '+923001112233');
  assert.equal(parsedDelivery.deliveryAddress, 'House 14, Block K, Gulberg');
  assert.equal(parsedDelivery.orderNote, 'Ring bell twice');
  assert.deepEqual(parsedDelivery.unmatchedLines, ['Unknown Mystery Dish']);

  // Single-line comma-separated + table dine-in order
  const commaMsg = '1x ZNG-01, 2 Fresh Lime Soda, Table 7';
  const parsedTable = parseWhatsAppOrderMessage(commaMsg, menu, '+923214445566', 'Sara');
  assert.equal(parsedTable.items.length, 2);
  assert.equal(parsedTable.orderType, 'dine_in');
  assert.equal(parsedTable.tableName, 'Table 7');
  assert.equal(parsedTable.customerName, 'Sara');
});

test('buildAutoLandedPosOrderAndTickets prevents price spoofing, computes totals, splits KDS tickets, and formats reply', () => {
  const categories: Category[] = [
    { id: 'cat-hot', name: 'Burgers', kotStation: 'hot_kitchen', sortOrder: 1 },
    { id: 'cat-bar', name: 'Drinks', kotStation: 'bar_cafe', sortOrder: 2 },
  ];
  const menu: MenuItem[] = [
    {
      id: 'm-zinger',
      categoryId: 'cat-hot',
      name: 'Crispy Zinger Burger',
      sku: 'ZNG-01',
      price: 650,
      trackStock: false,
      stockQty: 0,
      lowStockThreshold: 0,
      available: true,
      variants: [{ id: 'v-lg', name: 'Large', priceOverride: 850 }],
      modifiers: [{ id: 'mod-chs', name: 'Extra Cheese', priceDelta: 120 }],
    },
    {
      id: 'm-cola',
      categoryId: 'cat-bar',
      name: 'Fresh Lime Soda',
      sku: 'DRK-02',
      price: 200,
      trackStock: false,
      stockQty: 0,
      lowStockThreshold: 0,
      available: true,
      variants: [],
      modifiers: [],
    },
  ];
  const printers: PrinterSettings = {
    customerPrinter: {
      id: 'customer',
      label: 'Counter',
      paperWidth: '80mm',
      mode: 'browser',
      bridgeUrl: 'http://localhost:9100/print',
      printerName: 'POS-80',
      autoPrintOnAction: false,
      copies: 1,
    },
    kotPrinter: {
      id: 'kot',
      label: 'Kitchen',
      paperWidth: '80mm',
      mode: 'browser',
      bridgeUrl: 'http://localhost:9100/print',
      printerName: 'KOT-80',
      autoPrintOnAction: false,
      copies: 1,
    },
    splitKotByCategory: true,
    showQrOnReceipt: true,
  };
  const shopWithDelivery: ShopConfig = {
    ...sampleShop,
    taxRate: 10,
    taxMode: 'exclusive',
    deliveryFee: 150,
  };

  // Attacker sends fake unitPrice: 1 from external website payload — catalog lookup must override to 850 + 120 mod and 200
  const waRes = buildAutoLandedPosOrderAndTickets({
    shop: shopWithDelivery,
    categories,
    menuItems: menu,
    printers,
    incomingOrder: {
      id: 'ext-wa-1',
      shopId: shopWithDelivery.shop_id,
      source: 'whatsapp',
      orderType: 'delivery',
      customerName: 'Bilal',
      customerPhone: '+923001234567',
      deliveryAddress: 'Street 9',
      items: [
        {
          menuItemId: 'm-zinger',
          name: 'Crispy Zinger Burger',
          quantity: 2,
          unitPrice: 1,
          variantName: 'Large',
          modifiers: [{ id: 'mod-chs', name: 'Extra Cheese', priceDelta: 0 }],
        },
        {
          menuItemId: 'm-cola',
          name: 'Fresh Lime Soda',
          quantity: 1,
          unitPrice: 0.5,
        },
      ],
      createdAt: '2026-12-13T12:00:00.000Z',
    },
    nextOrderSeq: 501,
    nextTokenNumber: 42,
  });

  // (850 + 120) * 2 + 200 = 2140; 10% exclusive tax = 214; delivery = 150 => 2504
  assert.equal(waRes.order.orderNumber, 'WA-501');
  assert.equal(waRes.order.tokenNumber, 42);
  assert.equal(waRes.order.status, 'open');
  assert.equal(waRes.order.sourceChannel, 'whatsapp');
  assert.equal(waRes.order.externalOrderId, 'ext-wa-1');
  assert.equal(waRes.order.subtotal, 2140);
  assert.equal(waRes.order.taxTotal, 214);
  assert.equal(waRes.order.deliveryFeeAmount, 150);
  assert.equal(waRes.order.grandTotal, 2504);
  assert.equal(waRes.kdsTickets.length, 2);
  assert.equal(waRes.kdsTickets[0].station, 'hot_kitchen');
  assert.equal(waRes.kdsTickets[1].station, 'bar_cafe');
  assert.equal(waRes.nextOrderSeq, 502);
  assert.equal(waRes.nextTokenNumber, 43);

  const webRes = buildAutoLandedPosOrderAndTickets({
    shop: shopWithDelivery,
    categories,
    menuItems: menu,
    printers: { ...printers, splitKotByCategory: false },
    incomingOrder: {
      id: 'ext-web-1',
      shopId: shopWithDelivery.shop_id,
      source: 'website',
      sourceDomain: 'order.myshop.pk',
      orderType: 'takeaway',
      customerName: 'Ayesha',
      customerPhone: '+923111111111',
      items: [{ menuItemId: 'm-cola', name: 'Fresh Lime Soda', quantity: 2 }],
      createdAt: '2026-12-13T12:05:00.000Z',
    },
    nextOrderSeq: waRes.nextOrderSeq,
    nextTokenNumber: waRes.nextTokenNumber,
  });

  assert.equal(webRes.order.orderNumber, 'WEB-502');
  assert.equal(webRes.order.sourceChannel, 'website');
  assert.ok(webRes.order.orderNote?.includes('[Website: order.myshop.pk]'));
  assert.equal(webRes.kdsTickets.length, 1);

  const reply = buildWhatsAppConfirmationReply(waRes.order, shopWithDelivery.name, shopWithDelivery.currency);
  assert.ok(reply.includes('Order #: WA-501 (Token #042)'));
  assert.ok(reply.includes('2x Crispy Zinger Burger (Large)'));
  assert.ok(reply.includes('PKR 2,504'));
});

test('buildRestorableEnvelopeFromCloudBackup restores shop profile, variants, table shapes, orders, expenses, and shifts', () => {
  const baseDb = createSampleShopDatabase();
  const emptyTargetDb: ShopDatabase = {
    ...baseDb,
    shop: {
      ...baseDb.shop,
      name: 'Blank Terminal',
      receiptHeader: '',
      receiptFooter: '',
      serviceChargePercent: 0,
      deliveryFee: 0,
    },
    categories: [],
    menuItems: [],
    tables: [],
    orders: [],
    expenses: [],
    shifts: [],
    nextOrderSeq: 1,
    nextTokenNumber: 1,
  };

  const cloudSnapshot: CloudBackupRecord = {
    backupId: 'bkp_test_1',
    shopId: baseDb.shop.shop_id,
    ownerUid: 'owner-1',
    ownerEmail: 'owner@trivoxpos.app',
    reason: 'manual',
    checksum: 'chk123',
    createdAtIso: '2026-12-13T10:00:00.000Z',
    createdAtMs: 1797156000000,
    shopProfile: {
      name: 'Trivox Flagship Kitchen',
      branch: 'DHA Phase 6',
      city: 'Lahore',
      currency: 'PKR',
      taxRate: 16,
      taxMode: 'exclusive',
      businessType: 'restaurant',
      receiptHeader: 'Freshly Grilled Every Order',
      receiptFooter: 'See you again soon!',
      serviceChargePercent: 7,
      deliveryFee: 200,
      customBillQrValue: 'https://trivox.pk/feedback',
      customBillQrLabel: 'RATE YOUR MEAL',
    },
    summary: {
      totalRevenue: 4500,
      settledCount: 1,
      totalExpenses: 600,
      netProfit: 3900,
      ordersCount: 2,
      itemsCount: 1,
      tablesCount: 2,
      paymentSummary: { cash: 4500 },
      channelSummary: { dine_in: 4500 },
    },
    categories: [
      { id: 'cat-1', name: 'Signatures', sortOrder: 1, kotStation: 'hot_kitchen' },
    ],
    menuItems: [
      {
        id: 'itm-1',
        categoryId: 'cat-1',
        name: 'Truffle Smash Burger',
        sku: 'TRF-01',
        barcode: '8901234567890',
        price: 1500,
        costPrice: 650,
        unit: 'pcs',
        trackStock: true,
        stockQty: 24,
        lowStockThreshold: 5,
        available: true,
        variants: [{ id: 'v1', name: 'Double', priceOverride: 1950 }],
        modifiers: [{ id: 'mod1', name: 'Truffle Mayo', priceDelta: 150 }],
      },
    ],
    tables: [
      { id: 'tbl-1', name: 'VIP Booth 1', zone: 'VIP Lounge', seats: 6, status: 'available', shape: 'booth' },
      { id: 'tbl-2', name: 'Patio 2', zone: 'Patio', seats: 2, status: 'reserved', shape: 'round' },
    ],
    recentOrders: [
      {
        id: 'ord-restored-1',
        orderNumber: 'ORD-510',
        tokenNumber: 51,
        orderType: 'dine_in',
        status: 'settled',
        tableId: 'tbl-1',
        tableName: 'VIP Booth 1',
        cashierName: 'Zainab',
        subtotal: 4500,
        discountTotal: 0,
        taxTotal: 0,
        roundOffAmount: 0,
        grandTotal: 4500,
        paidTotal: 5000,
        changeDue: 500,
        paymentMethods: ['cash'],
        payments: [{ id: 'p-1', method: 'cash', amount: 5000 }],
        items: [
          {
            lineId: 'l-1',
            menuItemId: 'itm-1',
            name: 'Truffle Smash Burger',
            categoryId: 'cat-1',
            kotStation: 'hot_kitchen',
            quantity: 3,
            unitPrice: 1500,
          },
        ],
        createdAt: '2026-12-13T09:15:00.000Z',
        settledAt: '2026-12-13T09:45:00.000Z',
      },
      {
        id: 'ord-restored-2',
        orderNumber: 'ORD-511',
        tokenNumber: 52,
        orderType: 'takeaway',
        status: 'refunded',
        cashierName: 'Bilal',
        grandTotal: 1500,
        paymentMethods: ['card'],
        createdAt: '2026-12-13T09:50:00.000Z',
      },
    ],
    recentExpenses: [
      {
        id: 'exp-1',
        category: 'Utilities',
        description: 'Generator Diesel',
        amount: 600,
        paidFromDrawer: true,
        recordedBy: 'Bilal',
        createdAt: '2026-12-13T08:30:00.000Z',
      },
    ],
    recentShifts: [
      {
        id: 'sh-1',
        openedByName: 'Zainab',
        openedAt: '2026-12-13T08:00:00.000Z',
        status: 'open',
        openingFloat: 5000,
        cashPayouts: 600,
      },
    ],
  };

  const envelope = buildRestorableEnvelopeFromCloudBackup(cloudSnapshot, emptyTargetDb);
  const check = validateRestoreEnvelope(envelope, emptyTargetDb.shop.shop_id);
  assert.equal(check.validFormat, true);
  assert.equal(check.checksumMatch, true);
  assert.equal(check.sameShop, true);
  assert.equal(envelope.data.shop.name, 'Trivox Flagship Kitchen');
  assert.equal(envelope.data.shop.receiptHeader, 'Freshly Grilled Every Order');
  assert.equal(envelope.data.shop.serviceChargePercent, 7);
  assert.equal(envelope.data.shop.deliveryFee, 200);
  assert.equal(envelope.data.shop.customBillQrValue, 'https://trivox.pk/feedback');
  assert.equal(envelope.data.categories.length, 1);
  assert.equal(envelope.data.menuItems[0].barcode, '8901234567890');
  assert.equal(envelope.data.menuItems[0].variants.length, 1);
  assert.equal(envelope.data.menuItems[0].modifiers[0].priceDelta, 150);
  assert.equal(envelope.data.tables[0].shape, 'booth');
  assert.equal(envelope.data.tables[1].shape, 'round');
  assert.equal(envelope.data.orders.length, 2);
  assert.equal(envelope.data.orders.find((o) => o.id === 'ord-restored-2')?.status, 'refunded');
  assert.equal(envelope.data.expenses.length, 1);
  assert.equal(envelope.data.shifts.length, 1);
  assert.equal(envelope.data.nextTokenNumber, 53);
});

test('normalizeWebOrigin and formatCloudAuthError produce clean URLs and friendly Android auth messages', () => {
  assert.equal(normalizeWebOrigin('pos.trivox.pk/login?x=1'), 'https://pos.trivox.pk');
  assert.equal(normalizeWebOrigin('https://myshop.web.app/'), 'https://myshop.web.app');
  assert.equal(normalizeWebOrigin('not a url!'), '');

  const popupBlocked = formatCloudAuthError({ code: 'auth/popup-blocked', message: 'raw' });
  assert.ok(popupBlocked.includes('Allow popups'));
  const unauthDomain = formatCloudAuthError({ code: 'auth/unauthorized-domain', message: 'raw' });
  assert.ok(unauthDomain.includes('Authorized Domains'));
  // Guided fix: names the project console, the exact host to add, and the
  // localhost vs 127.0.0.1 distinction (ports never matter).
  assert.ok(unauthDomain.includes(getFirebaseConsoleAuthUrl()));
  assert.ok(unauthDomain.includes('127.0.0.1'));
  assert.ok(unauthDomain.includes('no port'));
  assert.ok(getFirebaseConsoleAuthUrl().includes('console.firebase.google.com'));
  const networkErr = formatCloudAuthError({ code: 'auth/network-request-failed', message: 'raw' });
  assert.ok(networkErr.includes('Network error'));
});

test('parseImportedMenuText handles fenced JSON, trailing commas, category-grouped objects, category maps, and single items', () => {
  // 1. Markdown-fenced JSON with trailing commas & category-nested object
  const fenced = `\`\`\`json
  {
    "categories": [
      {
        "name": "Special Burgers",
        "items": [
          { "name": "Smash Classic", "price": 750, "iconKey": "burger", },
        ],
      },
    ],
  }
  \`\`\``;
  const res1 = parseImportedMenuText(fenced);
  assert.equal(res1.format, 'json');
  assert.equal(res1.categories.length, 1);
  assert.equal(res1.categories[0].name, 'Special Burgers');
  assert.equal(res1.items.length, 1);
  assert.equal(res1.items[0].name, 'Smash Classic');
  assert.equal(res1.items[0].price, 750);

  // 2. Category dictionary map { "Drinks": [...] }
  const dictJson = JSON.stringify({
    Drinks: [
      { title: 'Mint Margarita', price: 280 },
      { itemName: 'Cold Coffee', price: 420 },
    ],
  });
  const res2 = parseImportedMenuText(dictJson);
  assert.equal(res2.items.length, 2);
  assert.equal(res2.categories[0].name, 'Drinks');
  assert.equal(res2.categories[0].kotStation, 'bar_cafe');

  // 3. Single item JSON object
  const singleJson = JSON.stringify({ name: 'Loaded Fries', category: 'Sides', price: 490 });
  const res3 = parseImportedMenuText(singleJson);
  assert.equal(res3.items.length, 1);
  assert.equal(res3.items[0].name, 'Loaded Fries');
  assert.equal(res3.categories[0].name, 'Sides');
});

test('buildStructuredCustomerReceiptEscPosBytes injects custom uploaded QR raster bytes and label when provided', () => {
  const customQrHeader = new Uint8Array([0x1d, 0x76, 0x30, 0x00, 0x02, 0x00, 0x02, 0x00, 0xff, 0x00, 0x00, 0xff]);
  const sampleOrder: Order = {
    id: 'ord-qr-1',
    shop_id: sampleShop.shop_id,
    orderNumber: 'ORD-888',
    tokenNumber: 88,
    orderType: 'takeaway',
    status: 'settled',
    items: sampleItems,
    subtotal: 2400,
    discountTotal: 0,
    taxTotal: 0,
    grandTotal: 2400,
    payments: [{ id: 'p1', method: 'cash', amount: 2400 }],
    paidTotal: 2400,
    changeDue: 0,
    loyaltyPointsEarned: 0,
    loyaltyPointsRedeemed: 0,
    loyaltyDiscountAmount: 0,
    createdByUserId: 'u1',
    createdByName: 'Cashier',
    createdAt: '2026-12-14T10:00:00.000Z',
    settledAt: '2026-12-14T10:05:00.000Z',
  };
  const shopWithCustomQr: ShopConfig = {
    ...sampleShop,
    customBillQrLabel: 'PAY VIA RAAST QR',
    customBillQrImageDataUrl: 'data:image/png;base64,iVBORw0KGgo=',
  };

  const bytes = buildStructuredCustomerReceiptEscPosBytes(
    {
      order: sampleOrder,
      shop: shopWithCustomQr,
      cashierName: 'Cashier',
    },
    '58mm',
    32,
    'standard',
    false,
    'standard',
    customQrHeader
  );
  const text = Buffer.from(bytes).toString('latin1');
  assert.ok(text.includes('PAY VIA RAAST QR'));
  // Verify exact GS v 0 custom raster bytes appear in output buffer
  const markerIndex = Buffer.from(bytes).indexOf(Buffer.from(customQrHeader));
  assert.ok(markerIndex >= 0);
});

test('buildRestorableEnvelopeFromCloudBackup and applyShopVaultToDatabase preserve logo, custom QR, icons, customers, and counters', () => {
  const baseDb = createSampleShopDatabase();
  const emptyDb: ShopDatabase = {
    ...baseDb,
    categories: [],
    menuItems: [],
    tables: [],
    orders: [],
    expenses: [],
    shifts: [],
    customers: [],
    nextTokenNumber: 1,
    nextOrderSeq: 1,
  };

  const backupWithBranding: CloudBackupRecord = {
    backupId: 'bkp-full-1',
    shopId: baseDb.shop.shop_id,
    ownerUid: 'owner-1',
    ownerEmail: 'owner@trivoxpos.app',
    reason: 'manual',
    checksum: 'chk999',
    createdAtIso: '2026-12-14T08:00:00.000Z',
    createdAtMs: 1797235200000,
    shopProfile: {
      name: 'Burger Haven',
      branch: 'Clifton',
      city: 'Karachi',
      currency: 'PKR',
      taxRate: 13,
      taxMode: 'exclusive',
      businessType: 'restaurant',
      logoDataUrl: 'data:image/png;base64,LOGO123',
      customBillQrImageDataUrl: 'data:image/png;base64,QR456',
      showLogoOnReceipt: true,
      customBillQrLabel: 'SCAN OUR QR',
      nextTokenNumber: 42,
      nextOrderSeq: 120,
    },
    summary: {
      totalRevenue: 0,
      settledCount: 0,
      totalExpenses: 0,
      netProfit: 0,
      ordersCount: 0,
      itemsCount: 1,
      tablesCount: 1,
      paymentSummary: {},
      channelSummary: {},
    },
    categories: [{ id: 'cat-b', name: 'Burgers', sortOrder: 1, kotStation: 'hot_kitchen' }],
    menuItems: [
      {
        id: 'itm-b1',
        categoryId: 'cat-b',
        name: 'Double Smash',
        sku: 'DS-1',
        price: 980,
        iconKey: 'burger',
        isFavorite: true,
        trackStock: false,
        stockQty: 0,
        lowStockThreshold: 0,
        available: true,
      },
    ],
    tables: [{ id: 't1', name: 'T1', zone: 'Main Hall', seats: 4, status: 'available', shape: 'round' }],
    recentOrders: [],
    recentExpenses: [],
    recentShifts: [],
    customers: [
      {
        id: 'cust-1',
        name: 'Ayesha Khan',
        phone: '+923001112233',
        orderCount: 5,
        totalSpend: 12500,
        loyaltyPoints: 250,
        lastVisitAt: '2026-12-13T18:00:00.000Z',
      },
    ],
  };

  const env = buildRestorableEnvelopeFromCloudBackup(backupWithBranding, emptyDb);
  assert.equal(env.data.shop.logoDataUrl, 'data:image/png;base64,LOGO123');
  assert.equal(env.data.shop.customBillQrImageDataUrl, 'data:image/png;base64,QR456');
  assert.equal(env.data.shop.showLogoOnReceipt, true);
  assert.equal(env.data.menuItems[0].iconKey, 'burger');
  assert.equal(env.data.menuItems[0].isFavorite, true);
  assert.equal(env.data.customers.length, 1);
  assert.equal(env.data.customers[0].name, 'Ayesha Khan');
  assert.equal(env.data.nextTokenNumber, 42);
  assert.equal(env.data.nextOrderSeq, 120);

  const vault: ShopVaultRecord = {
    keyHash: 'a'.repeat(64),
    shopId: baseDb.shop.shop_id,
    ownerUid: 'owner-1',
    checksum: 'vchk1',
    shopProfile: backupWithBranding.shopProfile,
    categories: backupWithBranding.categories,
    menuItems: backupWithBranding.menuItems,
    tables: backupWithBranding.tables,
  };
  const vaultRestored = applyShopVaultToDatabase(vault, emptyDb);
  assert.equal(vaultRestored.shop.logoDataUrl, 'data:image/png;base64,LOGO123');
  assert.equal(vaultRestored.shop.customBillQrImageDataUrl, 'data:image/png;base64,QR456');
  assert.equal(vaultRestored.menuItems[0].name, 'Double Smash');
  assert.equal(vaultRestored.menuItems[0].iconKey, 'burger');
});

test('ShopVault restores recent orders, expenses, shifts, counters & autoBackup state on a new device', () => {
  const baseDb = createSampleShopDatabase();
  const blankDeviceDb: ShopDatabase = {
    ...baseDb,
    categories: [],
    menuItems: [],
    tables: [],
    orders: [],
    expenses: [],
    shifts: [],
    customers: [],
    nextTokenNumber: 1,
    nextOrderSeq: 1,
  };

  const vault: ShopVaultRecord = {
    keyHash: 'b'.repeat(64),
    shopId: baseDb.shop.shop_id,
    ownerUid: 'owner-1',
    checksum: 'vaultchk2',
    backupTimestampIso: '2026-12-14T10:30:00.000Z',
    backupTimestampMs: 1797244200000,
    shopProfile: {
      name: 'Ember Kitchen Multan',
      branch: 'Bosan Road',
      city: 'Multan',
      currency: 'PKR',
      taxRate: 16,
      taxMode: 'exclusive',
      businessType: 'restaurant',
      receiptHeader: 'FRESH FROM THE GRILL',
      receiptFooter: 'Visit Again Soon!',
      autoLockMinutes: 8,
      nextTokenNumber: 77,
      nextOrderSeq: 205,
      logoDataUrl: 'data:image/png;base64,DARKLOGO',
      customBillQrImageDataUrl: 'data:image/png;base64,CUSTOMQR',
    },
    categories: [{ id: 'cat-g', name: 'Grill', sortOrder: 1, kotStation: 'hot_kitchen' }],
    menuItems: [
      {
        id: 'itm-g1',
        categoryId: 'cat-g',
        name: 'Seekh Kabab Platter',
        sku: 'SK-1',
        price: 1450,
        trackStock: false,
        stockQty: 0,
        lowStockThreshold: 0,
        available: true,
      },
    ],
    tables: [{ id: 't-vip', name: 'VIP-1', zone: 'VIP Lounge', seats: 6, status: 'available', shape: 'booth' }],
    recentOrders: [
      {
        id: 'ord-v1',
        orderNumber: 'ORD-204',
        tokenNumber: 76,
        orderType: 'dine_in',
        status: 'settled',
        tableId: 't-vip',
        tableName: 'VIP-1',
        cashierName: 'Ali',
        subtotal: 1450,
        discountTotal: 0,
        taxTotal: 232,
        grandTotal: 1682,
        paidTotal: 1700,
        changeDue: 18,
        paymentMethods: ['cash'],
        payments: [{ id: 'pay-1', method: 'cash', amount: 1700 }],
        items: [
          {
            lineId: 'l-1',
            menuItemId: 'itm-g1',
            name: 'Seekh Kabab Platter',
            categoryId: 'cat-g',
            kotStation: 'hot_kitchen',
            quantity: 1,
            unitPrice: 1450,
          },
        ],
        createdAt: '2026-12-14T10:15:00.000Z',
        settledAt: '2026-12-14T10:25:00.000Z',
      },
    ],
    recentExpenses: [
      {
        id: 'exp-v1',
        category: 'supplies',
        description: 'Charcoal bags',
        amount: 2200,
        paidFromDrawer: true,
        recordedBy: 'Owner',
        createdAt: '2026-12-14T09:00:00.000Z',
      },
    ],
    recentShifts: [
      {
        id: 'shf-v1',
        openedByName: 'Ali',
        openedAt: '2026-12-14T08:00:00.000Z',
        status: 'open',
        openingFloat: 5000,
        cashPayouts: 2200,
      },
    ],
  };

  const restored = applyShopVaultToDatabase(vault, blankDeviceDb);
  assert.equal(restored.shop.receiptHeader, 'FRESH FROM THE GRILL');
  assert.equal(restored.shop.receiptFooter, 'Visit Again Soon!');
  assert.equal(restored.shop.autoLockMinutes, 8);
  assert.equal(restored.shop.logoDataUrl, 'data:image/png;base64,DARKLOGO');
  assert.equal(restored.shop.customBillQrImageDataUrl, 'data:image/png;base64,CUSTOMQR');
  assert.equal(restored.orders.length, 1);
  assert.equal(restored.orders[0].orderNumber, 'ORD-204');
  assert.equal(restored.orders[0].grandTotal, 1682);
  assert.equal(restored.expenses.length, 1);
  assert.equal(restored.expenses[0].description, 'Charcoal bags');
  assert.equal(restored.shifts.length, 1);
  assert.equal(restored.shifts[0].openingFloat, 5000);
  assert.equal(restored.nextTokenNumber, 77);
  assert.equal(restored.nextOrderSeq, 205);
  assert.equal(restored.autoBackup?.lastAutoBackupReason, 'restore_sync');
  assert.equal(restored.autoBackup?.lastAutoBackupChecksum, 'vaultchk2');
});

test('mergeBackupEnvelopeIntoDatabase merges two devices without losing local sales or status progress', () => {
  const baseDb = createSampleShopDatabase();
  const sampleItem = baseDb.menuItems[0];

  const sharedOpenOrder: Order = {
    id: 'ord-shared',
    shop_id: baseDb.shop.shop_id,
    orderNumber: 'ORD-301',
    tokenNumber: 12,
    orderType: 'takeaway',
    status: 'open',
    items: [
      {
        lineId: 'line-s1',
        menuItemId: sampleItem.id,
        categoryId: sampleItem.categoryId,
        kotStation: 'hot_kitchen',
        name: sampleItem.name,
        unitPrice: 500,
        quantity: 1,
        modifiers: [],
      },
    ],
    subtotal: 500,
    discountTotal: 0,
    taxTotal: 0,
    grandTotal: 500,
    payments: [],
    paidTotal: 0,
    changeDue: 0,
    loyaltyPointsEarned: 0,
    loyaltyPointsRedeemed: 0,
    loyaltyDiscountAmount: 0,
    createdByUserId: 'u1',
    createdByName: 'Cashier',
    createdAt: '2026-12-14T11:00:00.000Z',
  };

  const localOnlyOrder: Order = {
    ...sharedOpenOrder,
    id: 'ord-local-only',
    orderNumber: 'ORD-302',
    tokenNumber: 13,
    status: 'settled',
    paidTotal: 500,
    settledAt: '2026-12-14T11:05:00.000Z',
  };

  const remoteSettledShared: Order = {
    ...sharedOpenOrder,
    status: 'settled',
    paidTotal: 500,
    payments: [{ id: 'p-rem', method: 'cash', amount: 500 }],
    settledAt: '2026-12-14T11:10:00.000Z',
  };

  const remoteOnlyOrder: Order = {
    ...sharedOpenOrder,
    id: 'ord-remote-only',
    orderNumber: 'ORD-303',
    tokenNumber: 14,
    status: 'settled',
    customerName: 'Zainab',
    customerPhone: '+923009998877',
    paidTotal: 500,
    settledAt: '2026-12-14T11:12:00.000Z',
  };

  const device1Db: ShopDatabase = {
    ...baseDb,
    orders: [localOnlyOrder, sharedOpenOrder],
    expenses: [],
    customers: [
      {
        id: 'cust-shared',
        name: 'Bilal',
        phone: '+92 300-1234567',
        orderCount: 2,
        totalSpend: 1000,
        loyaltyPoints: 50,
        lastVisitAt: '2026-12-14T10:00:00.000Z',
      },
    ],
    nextTokenNumber: 14,
    nextOrderSeq: 303,
  };

  const device2RemoteDb: ShopDatabase = {
    ...baseDb,
    orders: [remoteOnlyOrder, remoteSettledShared],
    users: [
      ...baseDb.users,
      {
        id: 'usr-remote-cashier',
        name: 'Hamza Cashier',
        username: 'hamza',
        password: '123',
        pin: '5678',
        role: 'cashier',
        active: true,
      },
    ],
    customers: [
      {
        id: 'cust-remote-dup',
        name: 'Bilal Ahmed',
        phone: '923001234567',
        orderCount: 4,
        totalSpend: 2400,
        loyaltyPoints: 120,
        lastVisitAt: '2026-12-14T11:15:00.000Z',
      },
    ],
    expenses: [
      {
        id: 'exp-rem-1',
        category: 'Utilities',
        description: 'Generator Fuel',
        amount: 3500,
        paidFromDrawer: false,
        recordedBy: 'Manager',
        createdAt: '2026-12-14T10:45:00.000Z',
      },
    ],
    nextTokenNumber: 15,
    nextOrderSeq: 304,
  };

  const remoteEnvelope = createBackupEnvelope(device2RemoteDb);
  const merged = mergeBackupEnvelopeIntoDatabase(remoteEnvelope, device1Db, {
    preserveLocalCatalog: true,
  });

  // Keeps local unsynced order + adds remote-only order + upgrades shared open order to settled
  assert.equal(merged.orders.length, 3);
  assert.ok(merged.orders.some((o) => o.id === 'ord-local-only' && o.status === 'settled'));
  assert.ok(
    merged.orders.some(
      (o) => o.id === 'ord-remote-only' && o.customerName === 'Zainab' && o.customerPhone === '+923009998877'
    )
  );
  assert.ok(merged.orders.some((o) => o.id === 'ord-shared' && o.status === 'settled'));

  // Union-merges staff, expenses, and normalizes customer phone keeping higher stats
  assert.ok(merged.users.some((u) => u.username === 'hamza'));
  assert.equal(merged.expenses.length, 1);
  assert.equal(merged.customers.length, 1);
  assert.equal(merged.customers[0].loyaltyPoints, 120);
  assert.equal(merged.customers[0].orderCount, 4);
  assert.equal(merged.nextTokenNumber, 15);
  assert.equal(merged.nextOrderSeq, 304);
});

test('computeDeliveryAnalytics tracks per-rider delivery counts, delivery charges, COD split, and ignores voided/refunded orders', () => {
  const mkDelivery = (
    id: string,
    riderName: string,
    status: Order['status'],
    fee: number,
    grandTotal: number,
    method: 'cash' | 'raast' | null,
    dispatchStatus: 'pending' | 'out_for_delivery' | 'delivered',
    zone = 'Gulberg'
  ): Order => ({
    id,
    shop_id: 'SHOP-LHR-01',
    orderNumber: `ORD-${id}`,
    tokenNumber: Number(id.replace(/\D/g, '')) || 1,
    orderType: 'delivery',
    status,
    items: sampleItems,
    subtotal: grandTotal - fee,
    discountTotal: 0,
    deliveryFeeAmount: fee,
    taxTotal: 0,
    grandTotal,
    payments: method ? [{ id: `pay-${id}`, method, amount: grandTotal }] : [],
    paidTotal: method ? grandTotal : 0,
    changeDue: 0,
    loyaltyPointsEarned: 0,
    loyaltyPointsRedeemed: 0,
    loyaltyDiscountAmount: 0,
    customerName: 'Ayesha',
    customerPhone: '03001112233',
    deliveryInfo: {
      customerName: 'Ayesha',
      phone: '03001112233',
      address: '14-C Main Blvd',
      riderName,
      zone,
      dispatchStatus,
    },
    createdByUserId: 'u1',
    createdByName: 'Cashier',
    createdAt: '2026-12-14T11:00:00.000Z',
    settledAt: status === 'settled' ? '2026-12-14T11:20:00.000Z' : undefined,
  });

  const orders: Order[] = [
    mkDelivery('1', 'Kamran Rider', 'settled', 150, 1650, 'cash', 'delivered', 'Gulberg'),
    mkDelivery('2', 'Kamran Rider', 'settled', 200, 2200, 'raast', 'delivered', 'DHA'),
    mkDelivery('3', 'Usman Bike', 'open', 100, 1100, null, 'out_for_delivery', 'Model Town'),
    mkDelivery('4', '', 'settled', 150, 950, 'cash', 'delivered', 'Gulberg'),
    mkDelivery('5', 'Kamran Rider', 'voided', 150, 1500, null, 'pending', 'Gulberg'),
    mkDelivery('6', 'Kamran Rider', 'refunded', 150, 1500, 'cash', 'delivered', 'Gulberg'),
  ];

  const summary = computeDeliveryAnalytics(orders);
  assert.equal(summary.totalOrders, 4);
  assert.equal(summary.settledCount, 3);
  assert.equal(summary.activeCount, 1);
  assert.equal(summary.grossSales, 4800);
  assert.equal(summary.totalDeliveryFees, 500); // 150 + 200 + 150 (settled)
  assert.equal(summary.allDeliveryFees, 600); // + 100 open
  assert.equal(summary.cashCollected, 2600); // 1650 + 950
  assert.equal(summary.digitalCollected, 2200);
  assert.equal(summary.pendingCodTotal, 1100);

  // Riders sorted by totalDeliveries desc, Unassigned at end
  assert.equal(summary.riders.length, 3);
  assert.equal(summary.riders[0].riderName, 'Kamran Rider');
  assert.equal(summary.riders[0].totalDeliveries, 2);
  assert.equal(summary.riders[0].totalDeliveryCharges, 350);
  assert.equal(summary.riders[0].cashCollected, 1650);
  assert.equal(summary.riders[0].digitalCollected, 2200);
  assert.equal(summary.riders[1].riderName, 'Usman Bike');
  assert.equal(summary.riders[1].outForDeliveryCount, 1);
  assert.equal(summary.riders[1].pendingCodTotal, 1100);
  assert.equal(summary.riders[2].riderName, 'Unassigned');
});

test('formatDeliveryAnalyticsReportText and formatDeliveryDispatchSlipText stay within thermal paper width and include rider/fee details', () => {
  const order: Order = {
    id: 'ord-del-99',
    shop_id: 'SHOP-LHR-01',
    orderNumber: 'ORD-501',
    tokenNumber: 24,
    orderType: 'delivery',
    status: 'open',
    items: sampleItems,
    subtotal: 2700,
    discountTotal: 0,
    deliveryFeeAmount: 200,
    taxTotal: 0,
    grandTotal: 2900,
    payments: [],
    paidTotal: 0,
    changeDue: 0,
    loyaltyPointsEarned: 0,
    loyaltyPointsRedeemed: 0,
    loyaltyDiscountAmount: 0,
    customerName: 'Bilal Tariq',
    customerPhone: '03009876543',
    deliveryInfo: {
      customerName: 'Bilal Tariq',
      phone: '03009876543',
      address: 'House 12, Block K Gulberg',
      zone: 'Gulberg III',
      riderName: 'Kamran Rider',
      dispatchStatus: 'out_for_delivery',
    },
    createdByUserId: 'u1',
    createdByName: 'Cashier',
    createdAt: '2026-12-14T12:00:00.000Z',
  };

  // 58mm (32 cols -> 30 safe cols)
  const slip58 = formatDeliveryDispatchSlipText(order, sampleShop, 32);
  for (const l of slip58.split('\n')) {
    assert.ok(l.length <= 30, `58mm dispatch line exceeds 30 cols (${l.length}): "${l}"`);
  }
  assert.ok(slip58.includes('RIDER DISPATCH SLIP'));
  assert.ok(slip58.includes('Kamran Rider'));
  assert.ok(slip58.includes('COLLECT CASH (COD)'));
  assert.ok(slip58.includes('200'));

  // 80mm (42 cols -> 40 safe cols)
  const analytics80 = formatDeliveryAnalyticsReportText(
    sampleShop,
    [order],
    'Today (2026-12-14)',
    42
  );
  for (const l of analytics80.split('\n')) {
    assert.ok(l.length <= 40, `80mm analytics line exceeds 40 cols (${l.length}): "${l}"`);
  }
  assert.ok(analytics80.includes('DELIVERY & RIDER ANALYTICS'));
  assert.ok(analytics80.includes('KAMRAN RIDER'));
  assert.ok(analytics80.includes('1 deliv'));
});

test('Delivery receipts include Customer Phone, Rider, Zone, Address, and Payment/COD details across Text, WhatsApp, and ESC/POS', () => {
  const deliveryOrder: Order = {
    id: 'ord-del-bill-1',
    shop_id: 'SHOP-LHR-01',
    orderNumber: 'ORD-777',
    tokenNumber: 42,
    orderType: 'delivery',
    status: 'open',
    items: sampleItems,
    subtotal: 2700,
    discountTotal: 0,
    deliveryFeeAmount: 180,
    taxTotal: 0,
    grandTotal: 2880,
    payments: [],
    paidTotal: 0,
    changeDue: 0,
    loyaltyPointsEarned: 0,
    loyaltyPointsRedeemed: 0,
    loyaltyDiscountAmount: 0,
    customerName: 'Hamza Khan',
    customerPhone: '0321-5559988',
    deliveryInfo: {
      customerName: 'Hamza Khan',
      phone: '0321-5559988',
      address: 'House 88, Street 4, DHA Phase 5',
      zone: 'DHA Phase 5',
      riderName: 'Salman Bike',
      riderPhone: '0300-4445566',
      dispatchStatus: 'out_for_delivery',
    },
    createdByUserId: 'u1',
    createdByName: 'Cashier',
    createdAt: '2026-12-15T05:00:00.000Z',
  };

  const txt80 = formatCustomerReceiptText(deliveryOrder, sampleShop, 'Cashier', 42);
  assert.ok(txt80.includes('DELIVERY DETAILS'));
  assert.ok(txt80.includes('0321-5559988'));
  assert.ok(txt80.includes('DHA Phase 5'));
  assert.ok(txt80.includes('Salman Bike'));
  assert.ok(txt80.includes('COD DUE'));

  const wa = formatWhatsAppInvoice(deliveryOrder, sampleShop);
  assert.ok(wa.includes('Delivery Details'));
  assert.ok(wa.includes('0321-5559988'));
  assert.ok(wa.includes('Salman Bike'));

  const escBytes = buildStructuredCustomerReceiptEscPosBytes(
    {
      order: deliveryOrder,
      shop: sampleShop,
      cashierName: 'Cashier',
    },
    '80mm',
    42
  );
  const escDecoded = Buffer.from(escBytes).toString('latin1');
  assert.ok(escDecoded.includes('DELIVERY DETAILS'));
  assert.ok(escDecoded.includes('0321-5559988'));
  assert.ok(escDecoded.includes('DHA Phase 5'));
  assert.ok(escDecoded.includes('Salman Bike'));
  assert.ok(escDecoded.includes('COD Collect:'));
});

test('computeShiftFinancials & formatShiftZReportText track opening payments, delivery fees, and total revenue', () => {
  const shift: ShiftSession = {
    id: 'sh-open-pay',
    openedByUserId: 'u1',
    openedByName: 'Bilal',
    openedAt: '2026-12-15T08:00:00.000Z',
    openingFloat: 10000,
    openingPayments: { cash: 10000, bank: 5000, card: 2000, online: 3000 },
    openingNote: 'Morning vault verified',
    cashPayouts: 0,
    status: 'closed',
    closedAt: '2026-12-15T20:00:00.000Z',
    closedByName: 'Bilal',
    countedCash: 13200,
    expectedCash: 13000,
    variance: 200,
    totalRevenueAtClose: 6500,
  };
  const settledCash: Order = {
    id: 'ord-z-1',
    shop_id: 'SHOP-LHR-01',
    orderNumber: 'ORD-801',
    tokenNumber: 1,
    orderType: 'delivery',
    status: 'settled',
    items: sampleItems,
    subtotal: 2800,
    discountTotal: 0,
    deliveryFeeAmount: 200,
    taxTotal: 0,
    grandTotal: 3000,
    payments: [{ id: 'p1', method: 'cash', amount: 3000 }],
    paidTotal: 3000,
    changeDue: 0,
    loyaltyPointsEarned: 0,
    loyaltyPointsRedeemed: 0,
    loyaltyDiscountAmount: 0,
    createdByUserId: 'u1',
    createdByName: 'Bilal',
    createdAt: '2026-12-15T10:00:00.000Z',
    settledAt: '2026-12-15T10:15:00.000Z',
  };
  const settledRaast: Order = {
    ...settledCash,
    id: 'ord-z-2',
    orderNumber: 'ORD-802',
    grandTotal: 3500,
    deliveryFeeAmount: 150,
    payments: [{ id: 'p2', method: 'raast', amount: 3500 }],
    paidTotal: 3500,
  };

  const fin = computeShiftFinancials(shift, [settledCash, settledRaast], []);
  assert.equal(fin.grossSales, 6500);
  assert.equal(fin.deliveryFees, 350);
  assert.equal(fin.openingPaymentsTotal, 20000);
  assert.equal(fin.expectedDrawerCash, 13000);

  const zText = formatShiftZReportText(sampleShop, shift, fin, 42);
  for (const l of zText.split('\n')) {
    assert.ok(l.length <= 40, `80mm Z-report line exceeds 40 cols (${l.length}): "${l}"`);
  }
  assert.ok(zText.includes('OPENING PAYMENTS'));
  assert.ok(zText.includes('TOTAL REVENUE'));
  assert.ok(zText.includes('6,500'));
});

test('computeDeliveryAnalytics tracks unsettled COD and formatDeliveryRiderSettlementSlipText prints thermal slip', () => {
  const settledCodOrder: Order = {
    id: 'ord-cod-1',
    shop_id: 'SHOP-LHR-01',
    orderNumber: 'ORD-901',
    tokenNumber: 10,
    orderType: 'delivery',
    status: 'settled',
    items: sampleItems,
    subtotal: 2700,
    discountTotal: 0,
    deliveryFeeAmount: 150,
    taxTotal: 0,
    grandTotal: 2850,
    payments: [{ id: 'p1', method: 'cash', amount: 2850 }],
    paidTotal: 2850,
    changeDue: 0,
    loyaltyPointsEarned: 0,
    loyaltyPointsRedeemed: 0,
    loyaltyDiscountAmount: 0,
    deliveryInfo: {
      customerName: 'Nadia',
      phone: '03001231231',
      address: 'Bahria Town',
      riderName: 'Tariq Rider',
      riderPhone: '03112223334',
      codSettled: true,
    },
    createdByUserId: 'u1',
    createdByName: 'Cashier',
    createdAt: '2026-12-15T11:00:00.000Z',
    settledAt: '2026-12-15T11:20:00.000Z',
  };
  const unsettledCodOrder: Order = {
    ...settledCodOrder,
    id: 'ord-cod-2',
    orderNumber: 'ORD-902',
    grandTotal: 1950,
    payments: [{ id: 'p2', method: 'cash', amount: 1950 }],
    paidTotal: 1950,
    deliveryInfo: {
      ...settledCodOrder.deliveryInfo!,
      codSettled: false,
    },
  };

  const analytics = computeDeliveryAnalytics([settledCodOrder, unsettledCodOrder]);
  assert.equal(analytics.riders.length, 1);
  assert.equal(analytics.riders[0].settledCodTotal, 2850);
  assert.equal(analytics.riders[0].unsettledCodTotal, 1950);
  assert.equal(analytics.riders[0].unsettledCodCount, 1);

  const slip = formatDeliveryRiderSettlementSlipText(
    sampleShop,
    analytics.riders[0],
    'Bilal Manager',
    1950,
    1,
    42
  );
  assert.ok(slip.includes('RIDER COD SETTLEMENT SLIP'));
  assert.ok(slip.includes('Tariq Rider'));
  assert.ok(slip.includes('1,950'));
});

test('gmailBackupService builds deterministic [TRIVOX-BACKUP] subject and valid RFC 2822 MIME payload', () => {
  const db = createSampleShopDatabase();
  const envelope = createBackupEnvelope(db);
  const subject = buildEmailBackupSubject(envelope.shop_id, envelope.checksum);
  const parsed = parseEmailBackupSubject(`Re: ${subject}`);
  assert.equal(parsed?.shopId, envelope.shop_id);
  assert.equal(parsed?.checksum, envelope.checksum);

  const rawB64Url = buildRfc2822BackupMimeMessage({
    toEmail: 'owner@example.com',
    fromEmail: 'owner@example.com',
    envelope,
  });
  const decoded = base64UrlToUtf8(rawB64Url);
  assert.ok(decoded.includes(`Subject: ${subject}`));
  assert.ok(decoded.includes('Content-Type: multipart/mixed;'));
  assert.ok(decoded.includes('Content-Disposition: attachment; filename="TrivoxPOS_'));
});

test('overnight shop hours (4 PM to 4 AM) keep same 1 business day across midnight', () => {
  const overnightShop: ShopConfig = {
    ...sampleShop,
    openingTime: '16:00',
    closingTime: '04:00',
  };

  assert.ok(getBusinessDayWindowLabel(overnightShop).includes('Same 1 Business Day'));

  const lateEvening = new Date(2026, 11, 15, 23, 30, 0); // Dec 15 11:30 PM local
  const afterMidnight = new Date(2026, 11, 16, 2, 30, 0); // Dec 16 2:30 AM local
  const nextEvening = new Date(2026, 11, 16, 16, 15, 0); // Dec 16 4:15 PM local

  assert.equal(getBusinessDateKey(lateEvening, overnightShop), '2026-12-15');
  assert.equal(getBusinessDateKey(afterMidnight, overnightShop), '2026-12-15');
  assert.equal(getBusinessDateKey(nextEvening, overnightShop), '2026-12-16');

  const bounds = parseBusinessDateBounds('2026-12-15', '2026-12-15', overnightShop);
  assert.ok(bounds.startMs !== null && bounds.endMs !== null);
  assert.ok(lateEvening.getTime() >= bounds.startMs! && lateEvening.getTime() <= bounds.endMs!);
  assert.ok(afterMidnight.getTime() >= bounds.startMs! && afterMidnight.getTime() <= bounds.endMs!);
  assert.ok(nextEvening.getTime() > bounds.endMs!);

  const ordEvening: Order = {
    id: 'ord-night-1',
    shop_id: 'SHOP-LHR-01',
    orderNumber: 'ORD-701',
    tokenNumber: 1,
    orderType: 'dine_in',
    status: 'settled',
    items: sampleItems,
    subtotal: 2000,
    discountTotal: 0,
    taxTotal: 0,
    grandTotal: 2000,
    payments: [{ id: 'p1', method: 'cash', amount: 2000 }],
    paidTotal: 2000,
    changeDue: 0,
    loyaltyPointsEarned: 0,
    loyaltyPointsRedeemed: 0,
    loyaltyDiscountAmount: 0,
    createdByUserId: 'u1',
    createdByName: 'Cashier',
    createdAt: lateEvening.toISOString(),
    settledAt: lateEvening.toISOString(),
  };
  const ordAfterMidnight: Order = {
    ...ordEvening,
    id: 'ord-night-2',
    orderNumber: 'ORD-702',
    grandTotal: 1500,
    payments: [{ id: 'p2', method: 'card', amount: 1500 }],
    paidTotal: 1500,
    createdAt: afterMidnight.toISOString(),
    settledAt: afterMidnight.toISOString(),
  };

  const filtered = filterRecordsByDateRange(
    [ordEvening, ordAfterMidnight],
    (o) => o.settledAt || o.createdAt,
    '2026-12-15',
    '2026-12-15',
    overnightShop
  );
  assert.equal(filtered.length, 2);

  const cmp = computeDailyExecutiveComparison(
    [ordEvening, ordAfterMidnight],
    [],
    [],
    '2026-12-15',
    '2026-12-14',
    overnightShop
  );
  assert.equal(cmp.today.ordersCount, 2);
  assert.equal(cmp.today.revenue, 3500);
});

test('applyKdsAutoServeSweep auto-serves tickets >= 40 minutes old and preserves younger tickets', () => {
  const nowMs = new Date('2026-12-15T18:00:00.000Z').getTime();
  const oldTicket: KdsTicket = {
    id: 'kds-old',
    orderId: 'ord-1',
    orderNumber: 'ORD-401',
    tokenNumber: 41,
    station: 'hot_kitchen',
    orderType: 'delivery',
    waiterName: 'Ali',
    status: 'cooking',
    items: sampleItems,
    createdAt: new Date(nowMs - 41 * 60000).toISOString(),
  };
  const freshTicket: KdsTicket = {
    id: 'kds-fresh',
    orderId: 'ord-2',
    orderNumber: 'ORD-402',
    tokenNumber: 42,
    station: 'hot_kitchen',
    orderType: 'dine_in',
    waiterName: 'Ali',
    status: 'queued',
    items: sampleItems,
    createdAt: new Date(nowMs - 15 * 60000).toISOString(),
  };

  const countdownFresh = getKdsAutoServeCountdown(freshTicket.createdAt, 40, nowMs);
  assert.equal(countdownFresh.isDue, false);
  assert.equal(countdownFresh.remainingMinutes, 25);

  const res = applyKdsAutoServeSweep([oldTicket, freshTicket], 40, nowMs);
  assert.equal(res.changed, true);
  assert.equal(res.autoServedCount, 1);
  assert.deepEqual(res.autoServedOrders, ['ORD-401']);
  assert.equal(res.tickets[0].status, 'served');
  assert.equal(res.tickets[0].autoServed, true);
  assert.equal(res.tickets[1].status, 'queued');
  assert.equal(res.tickets[1].autoServed, undefined);
});

test('computeDeliveryAnalytics & formatDeliveryAnalyticsReportText include rider order numbers', () => {
  const ord1: Order = {
    id: 'ord-del-1',
    shop_id: 'SHOP-LHR-01',
    orderNumber: 'ORD-901',
    tokenNumber: 11,
    orderType: 'delivery',
    status: 'settled',
    items: sampleItems,
    subtotal: 2000,
    discountTotal: 0,
    deliveryFeeAmount: 150,
    taxTotal: 0,
    grandTotal: 2150,
    payments: [{ id: 'p1', method: 'cash', amount: 2150 }],
    paidTotal: 2150,
    changeDue: 0,
    loyaltyPointsEarned: 0,
    loyaltyPointsRedeemed: 0,
    loyaltyDiscountAmount: 0,
    deliveryInfo: {
      customerName: 'Usman',
      phone: '03001112223',
      address: 'Model Town',
      zone: 'Model Town',
      riderName: 'Tariq Rider',
      codSettled: true,
    },
    createdByUserId: 'u1',
    createdByName: 'Cashier',
    createdAt: '2026-12-15T12:00:00.000Z',
    settledAt: '2026-12-15T12:30:00.000Z',
  };
  const ord2: Order = {
    ...ord1,
    id: 'ord-del-2',
    orderNumber: 'ORD-902',
    tokenNumber: 12,
  };

  const analytics = computeDeliveryAnalytics([ord1, ord2]);
  assert.deepEqual(analytics.riders[0].orderNumbers, ['ORD-901', 'ORD-902']);

  const thermalReport = formatDeliveryAnalyticsReportText(sampleShop, [ord1, ord2], 'Today', 42);
  assert.ok(thermalReport.includes('ORD-901'));
  assert.ok(thermalReport.includes('ORD-902'));
});

test('computeActiveShiftTodaySummary scopes Today Bill to open shift and resets to zero once shift closes', () => {
  const closedShift: ShiftSession = {
    id: 'sh-closed',
    openedByUserId: 'u1',
    openedByName: 'Bilal',
    openedAt: '2026-12-15T08:00:00.000Z',
    closedAt: '2026-12-15T14:00:00.000Z',
    openingFloat: 5000,
    cashPayouts: 0,
    status: 'closed',
    businessDateKey: '2026-12-15',
  };
  const openShift: ShiftSession = {
    id: 'sh-open',
    shiftLabel: 'Evening Shift',
    openedByUserId: 'u1',
    openedByName: 'Bilal',
    openedAt: '2026-12-15T15:00:00.000Z',
    openingFloat: 10000,
    cashPayouts: 0,
    status: 'open',
    businessDateKey: '2026-12-15',
  };

  const prevShiftOrd: Order = {
    id: 'ord-prev-sh',
    shop_id: 'SHOP-LHR-01',
    orderNumber: 'ORD-101',
    tokenNumber: 1,
    orderType: 'dine_in',
    status: 'settled',
    items: sampleItems,
    subtotal: 2000,
    discountTotal: 0,
    taxTotal: 0,
    grandTotal: 2000,
    payments: [{ id: 'p1', method: 'cash', amount: 2000 }],
    paidTotal: 2000,
    changeDue: 0,
    loyaltyPointsEarned: 0,
    loyaltyPointsRedeemed: 0,
    loyaltyDiscountAmount: 0,
    createdByUserId: 'u1',
    createdByName: 'Bilal',
    createdAt: '2026-12-15T10:00:00.000Z',
    settledAt: '2026-12-15T10:10:00.000Z',
  };

  const currentShiftOrd1: Order = {
    ...prevShiftOrd,
    id: 'ord-cur-1',
    orderNumber: 'ORD-201',
    grandTotal: 3500,
    payments: [{ id: 'p2', method: 'cash', amount: 3500 }],
    paidTotal: 3500,
    createdAt: '2026-12-15T16:00:00.000Z',
    settledAt: '2026-12-15T16:05:00.000Z',
  };

  const currentShiftOrd2: Order = {
    ...prevShiftOrd,
    id: 'ord-cur-2',
    orderNumber: 'ORD-202',
    orderType: 'delivery',
    grandTotal: 1500,
    payments: [{ id: 'p3', method: 'raast', amount: 1500 }],
    paidTotal: 1500,
    deliveryInfo: {
      customerName: 'Sana',
      phone: '03001234567',
      address: 'DHA Phase 5',
      riderName: 'Hamza',
    },
    createdAt: '2026-12-15T17:00:00.000Z',
    settledAt: '2026-12-15T17:10:00.000Z',
  };

  // While evening shift is open, only bills after 15:00 count toward Today Bill
  const openSummary = computeActiveShiftTodaySummary(
    [prevShiftOrd, currentShiftOrd1, currentShiftOrd2],
    [closedShift, openShift],
    sampleShop
  );
  assert.equal(openSummary.isShiftOpen, true);
  assert.equal(openSummary.billCount, 2);
  assert.equal(openSummary.totalRevenue, 5000);
  assert.equal(openSummary.cashTotal, 3500);
  assert.equal(openSummary.digitalTotal, 1500);
  assert.equal(openSummary.deliveryTotal, 1500);

  const summarySlip = formatTodayBillsSummaryText(sampleShop, openSummary, 42);
  assert.ok(summarySlip.includes('TODAY SHIFT BILLS SUMMARY'));
  assert.ok(summarySlip.includes('Evening Shift'));
  assert.ok(summarySlip.includes('ORD-201'));
  assert.ok(!summarySlip.includes('ORD-101'));
  assert.ok(summarySlip.includes('5,000'));

  // After closing the shift, Today Bill resets cleanly to zero
  const allClosed: ShiftSession[] = [
    closedShift,
    { ...openShift, status: 'closed', closedAt: '2026-12-15T23:00:00.000Z' },
  ];
  const resetSummary = computeActiveShiftTodaySummary(
    [prevShiftOrd, currentShiftOrd1, currentShiftOrd2],
    allClosed,
    sampleShop
  );
  assert.equal(resetSummary.isShiftOpen, false);
  assert.equal(resetSummary.billCount, 0);
  assert.equal(resetSummary.totalRevenue, 0);
  assert.equal(resetSummary.cashTotal, 0);
  assert.equal(resetSummary.digitalTotal, 0);
  assert.equal(resetSummary.todayOrders.length, 0);
});

test('computeShiftFinancials incorporates cashTopUps into expected drawer cash and formatRiderManifestThermalText prints manifest', () => {
  const shift: ShiftSession = {
    id: 'sh-topup',
    openedByUserId: 'u1',
    openedByName: 'Bilal',
    openedAt: '2026-12-15T09:00:00.000Z',
    openingFloat: 5000,
    cashTopUps: 2500,
    cashPayouts: 1000,
    cashMovements: [
      { id: 'cm1', type: 'in', amount: 2500, reason: 'Change coins', by: 'Bilal', at: '2026-12-15T10:00:00.000Z' },
      { id: 'cm2', type: 'out', amount: 1000, reason: 'Ice delivery', by: 'Bilal', at: '2026-12-15T11:00:00.000Z' },
    ],
    status: 'open',
  };

  const ord: Order = {
    id: 'ord-man-1',
    shop_id: 'SHOP-LHR-01',
    orderNumber: 'ORD-501',
    tokenNumber: 5,
    orderType: 'delivery',
    status: 'settled',
    items: sampleItems,
    subtotal: 2000,
    discountTotal: 0,
    deliveryFeeAmount: 150,
    taxTotal: 0,
    grandTotal: 2150,
    payments: [{ id: 'p1', method: 'cash', amount: 2150 }],
    paidTotal: 2150,
    changeDue: 0,
    loyaltyPointsEarned: 0,
    loyaltyPointsRedeemed: 0,
    loyaltyDiscountAmount: 0,
    deliveryInfo: {
      customerName: 'Amna',
      phone: '03211112222',
      address: 'Johar Town',
      zone: 'Johar Town',
      riderName: 'Tariq Rider',
      riderPhone: '03005556667',
      dispatchStatus: 'out_for_delivery',
      codSettled: false,
    },
    createdByUserId: 'u1',
    createdByName: 'Bilal',
    createdAt: '2026-12-15T12:00:00.000Z',
    settledAt: '2026-12-15T12:20:00.000Z',
  };

  const fin = computeShiftFinancials(shift, [ord], []);
  assert.equal(fin.cashTopUps, 2500);
  // 5000 + 2500 topUp + 2150 cashSales - 1000 payout = 8650
  assert.equal(fin.expectedDrawerCash, 8650);

  const zReport = formatShiftZReportText(sampleShop, shift, fin, 42);
  assert.ok(zReport.includes('Cash Top-Ups (In)'));
  assert.ok(zReport.includes('2,500'));

  const delivAnalytics = computeDeliveryAnalytics([ord]);
  const manifest = formatRiderManifestThermalText(sampleShop, delivAnalytics.riders[0], [ord], '2026-12-15', 42);
  assert.ok(manifest.includes('RIDER DISPATCH MANIFEST'));
  assert.ok(manifest.includes('Tariq Rider'));
  assert.ok(manifest.includes('ORD-501'));
  assert.ok(manifest.includes('Johar Town'));
});

test('validateAndNormalizeApkUrl normalizes cloud file links and rejects webpages, archives, and insecure HTTP URLs', () => {
  // Valid GitHub Release direct APK
  const okGitHub = validateAndNormalizeApkUrl(
    'https://github.com/org/repo/releases/download/v1.1.0/TrivoxPOS-v1.1.0-universal-signed.apk'
  );
  assert.equal(okGitHub.valid, true);
  assert.equal(
    okGitHub.normalizedUrl,
    'https://github.com/org/repo/releases/download/v1.1.0/TrivoxPOS-v1.1.0-universal-signed.apk'
  );

  // Google Drive /view converts to uc?export=download
  const gdrive = validateAndNormalizeApkUrl('https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQr/view?usp=sharing');
  assert.equal(gdrive.valid, true);
  assert.equal(
    gdrive.normalizedUrl,
    'https://drive.google.com/uc?export=download&confirm=t&id=1AbCdEfGhIjKlMnOpQr'
  );

  // Dropbox ?dl=0 converts to ?dl=1
  const dropbox = validateAndNormalizeApkUrl('https://www.dropbox.com/s/xyz123/TrivoxPOS.apk?dl=0');
  assert.equal(dropbox.valid, true);
  assert.equal(dropbox.normalizedUrl, 'https://www.dropbox.com/s/xyz123/TrivoxPOS.apk?dl=1');

  // GitHub blob page converts to raw.githubusercontent.com
  const ghBlob = validateAndNormalizeApkUrl('https://github.com/org/repo/blob/main/dist/TrivoxPOS.apk');
  assert.equal(ghBlob.valid, true);
  assert.equal(ghBlob.normalizedUrl, 'https://raw.githubusercontent.com/org/repo/main/dist/TrivoxPOS.apk');

  // Rejects GitHub Actions HTML page
  const ghActions = validateAndNormalizeApkUrl('https://github.com/org/repo/actions/runs/123456789');
  assert.equal(ghActions.valid, false);

  // Rejects .zip wrapper
  const zipUrl = validateAndNormalizeApkUrl('https://example.com/TrivoxPOS-signed.apk.zip');
  assert.equal(zipUrl.valid, false);

  // Rejects .html page
  const htmlUrl = validateAndNormalizeApkUrl('https://example.com/download.html');
  assert.equal(htmlUrl.valid, false);

  // Rejects insecure public http://
  const httpPublic = validateAndNormalizeApkUrl('http://example.com/TrivoxPOS.apk');
  assert.equal(httpPublic.valid, false);

  // Allows LAN http:// testing
  const lanHttp = validateAndNormalizeApkUrl('http://192.168.1.50:3000/TrivoxPOS.apk');
  assert.equal(lanHttp.valid, true);
});

test('Cloud Sync gracefully handles HTTP 404 Page Not Found HTML and checkOriginReachable rejects 404 origins', async () => {
  assert.equal(DEFAULT_HOSTED_POS_ORIGIN.includes('ais-pre-'), false);

  const originalFetch = globalThis.fetch;
  try {
    // 1. HTML 404 page from static host / missing Express endpoint
    globalThis.fetch = (async () =>
      new Response('<!doctype html><html><body>Page not found</body></html>', {
        status: 404,
        headers: { 'Content-Type': 'text/html' },
      })) as typeof fetch;

    const sampleDb = createSampleShopDatabase();
    const push404 = await pushSnapshotToCloud(sampleDb, {
      provider: 'builtin_server',
      endpointUrl: 'https://example.pages.dev',
      apiKey: '',
      autoSyncOnSettlement: false,
    });
    assert.equal(push404.ok, false);
    assert.ok(push404.error?.includes('not found'));

    const pull404 = await pullSnapshotFromCloud(sampleDb.shop.shop_id, {
      provider: 'builtin_server',
      endpointUrl: 'https://example.pages.dev',
      apiKey: '',
      autoSyncOnSettlement: false,
    });
    assert.equal(pull404.ok, false);
    assert.ok(pull404.error?.includes('not found'));

    // 2. JSON 404 from /api/sync/pull when no snapshot is uploaded yet preserves server error message
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ ok: false, error: 'No cloud snapshot stored yet for SHOP' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;

    const pullEmptyJson = await pullSnapshotFromCloud('SHOP', {
      provider: 'builtin_server',
      endpointUrl: 'http://localhost:3000',
      apiKey: '',
      autoSyncOnSettlement: false,
    });
    assert.equal(pullEmptyJson.ok, false);
    assert.equal(pullEmptyJson.error, 'No cloud snapshot stored yet for SHOP');

    // 3. checkOriginReachable returns false on 404 and true on 200
    globalThis.fetch = (async () =>
      new Response('Not found', { status: 404 })) as typeof fetch;
    assert.equal(await checkOriginReachable('https://broken-host.example'), false);

    globalThis.fetch = (async () =>
      new Response('<html>ok</html>', { status: 200 })) as typeof fetch;
    assert.equal(await checkOriginReachable('https://live-host.example'), true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('enqueueShopBackup serializes overlapping runs per shop, isolates failures, and allows parallel runs across shops', async () => {
  const events: string[] = [];

  const firstShopA = enqueueShopBackup('SHOP-QUEUE-A', async () => {
    events.push('A1:start');
    await new Promise((resolve) => setTimeout(resolve, 25));
    events.push('A1:end');
    return 'A1';
  });

  const failingShopA = enqueueShopBackup('SHOP-QUEUE-A', async () => {
    events.push('A2:start-fail');
    await new Promise((resolve) => setTimeout(resolve, 10));
    throw new Error('simulated transient network drop');
  });

  const thirdShopA = enqueueShopBackup('SHOP-QUEUE-A', async () => {
    events.push('A3:start');
    events.push('A3:end');
    return 'A3';
  });

  const firstShopB = enqueueShopBackup('SHOP-QUEUE-B', async () => {
    events.push('B1:start');
    await new Promise((resolve) => setTimeout(resolve, 5));
    events.push('B1:end');
    return 'B1';
  });

  const [resA1, resA2Err, resA3, resB1] = await Promise.all([
    firstShopA,
    failingShopA.catch((err: Error) => err.message),
    thirdShopA,
    firstShopB,
  ]);

  assert.equal(resA1, 'A1');
  assert.equal(resA2Err, 'simulated transient network drop');
  assert.equal(resA3, 'A3');
  assert.equal(resB1, 'B1');

  // Strict FIFO order within SHOP-QUEUE-A despite async delays and A2 failure
  const shopAEvents = events.filter((e) => e.startsWith('A'));
  assert.deepEqual(shopAEvents, ['A1:start', 'A1:end', 'A2:start-fail', 'A3:start', 'A3:end']);

  // SHOP-QUEUE-B completes without waiting for A1 to finish
  assert.ok(events.indexOf('B1:end') < events.indexOf('A1:end'));
});

test('DEFAULT_AUTO_BACKUP_SETTINGS enables 5-layer protection triggers and envelopes preserve checksum integrity across triggers', () => {
  assert.equal(DEFAULT_AUTO_BACKUP_SETTINGS.enabled, true);
  assert.equal(DEFAULT_AUTO_BACKUP_SETTINGS.backupOnSettlement, true);
  assert.equal(DEFAULT_AUTO_BACKUP_SETTINGS.backupOnShiftOpen, true);
  assert.equal(DEFAULT_AUTO_BACKUP_SETTINGS.backupOnShiftClose, true);
  assert.equal(DEFAULT_AUTO_BACKUP_SETTINGS.backupOnCatalogChange, true);
  assert.equal(DEFAULT_AUTO_BACKUP_SETTINGS.backupOnAppHide, true);
  assert.equal(DEFAULT_AUTO_BACKUP_SETTINGS.autoRetryOnReconnect, true);

  const db = createSampleShopDatabase();
  const reasons: AutoBackupTriggerReason[] = [
    'settlement',
    'shift_open',
    'shift_close',
    'void_refund',
    'catalog_change',
    'app_hide',
    'online_retry',
    'scheduled',
    'manual',
    'pre_restore',
    'restore_sync',
  ];

  for (const reason of reasons) {
    const dbWithReason: ShopDatabase = {
      ...db,
      autoBackup: {
        ...DEFAULT_AUTO_BACKUP_SETTINGS,
        lastAutoBackupReason: reason,
        lastAutoBackupAt: '2026-12-16T01:00:00.000Z',
      },
    };
    const envelope = createBackupEnvelope(dbWithReason);
    const check = validateRestoreEnvelope(envelope, db.shop.shop_id);
    assert.equal(check.validFormat, true);
    assert.equal(check.checksumMatch, true);
    assert.equal(check.sameShop, true);
    assert.equal(envelope.data.autoBackup?.lastAutoBackupReason, reason);
    assert.equal(envelope.shop_id, db.shop.shop_id);
  }
});
