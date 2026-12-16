import ExcelJS from 'exceljs';
import type {
  Category,
  CustomerProfile,
  ExpenseEntry,
  MenuItem,
  Order,
  ShiftSession,
  ShopConfig,
  StaffUser,
} from '../types/pos';
import {
  computeCustomRangeBreakdown,
  computeDeliveryAnalytics,
  computeSalesAnalytics,
  computeShiftFinancials,
  getBusinessDayWindowLabel,
  roundMoney,
  type ShiftFinancials,
} from '../core/posEngine';
import { exportBinaryFileWithAndroidSupport } from './backupService';

const BRAND_NAVY = 'FF0F172A';
const BRAND_BLUE = 'FF1E40AF';
const HEADER_DARK = 'FF1E293B';
const SUBHEADER_BG = 'FFE2E8F0';
const ZEBRA_BG = 'FFF8FAFC';
const TOTAL_BG = 'FFEFF6FF';
const BORDER_SLATE = 'FFCBD5E1';
const BORDER_DARK = 'FF64748B';

const THIN_BORDER: Partial<ExcelJS.Borders> = {
  top: { style: 'thin', color: { argb: BORDER_SLATE } },
  left: { style: 'thin', color: { argb: BORDER_SLATE } },
  bottom: { style: 'thin', color: { argb: BORDER_SLATE } },
  right: { style: 'thin', color: { argb: BORDER_SLATE } },
};

const TOTAL_BORDER: Partial<ExcelJS.Borders> = {
  top: { style: 'thin', color: { argb: BRAND_BLUE } },
  bottom: { style: 'double', color: { argb: BRAND_NAVY } },
  left: { style: 'thin', color: { argb: BORDER_SLATE } },
  right: { style: 'thin', color: { argb: BORDER_SLATE } },
};

function currencyFmt(currency: string): string {
  return `"${currency} "#,##0.00`;
}

function applyA4PageSetup(
  ws: ExcelJS.Worksheet,
  orientation: 'portrait' | 'landscape',
  shop: ShopConfig,
  reportTitle: string,
  fitToHeight = 0,
  printTitlesRow?: string
): void {
  ws.views = [{ showGridLines: true }];
  ws.pageSetup = {
    paperSize: 9, // ISO A4 (210 x 297 mm)
    orientation,
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight,
    horizontalCentered: true,
    margins: {
      left: 0.4,
      right: 0.4,
      top: 0.5,
      bottom: 0.55,
      header: 0.25,
      footer: 0.25,
    },
    ...(printTitlesRow ? { printTitlesRow } : {}),
  };
  ws.headerFooter = {
    oddHeader: `&L&B${shop.name}&R${reportTitle}`,
    oddFooter: `&LTrivox POS · ${shop.shop_id}&CA4 Print-Ready Accounting Sheet&RPage &P of &N`,
  };
}

function addCorporateBanner(
  ws: ExcelJS.Worksheet,
  totalCols: number,
  shop: ShopConfig,
  title: string,
  subtitle: string,
  preparedBy: string
): number {
  const lastCol = ws.getColumn(totalCols).letter;

  // Row 1: Main Shop & Title Banner
  ws.mergeCells(`A1:${lastCol}1`);
  const r1 = ws.getRow(1);
  r1.height = 30;
  const c1 = ws.getCell('A1');
  c1.value = `${shop.name.toUpperCase()} — ${title}`;
  c1.font = { name: 'Calibri', size: 15, bold: true, color: { argb: 'FFFFFFFF' } };
  c1.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BRAND_NAVY } };
  c1.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };

  // Row 2: Branch, NTN & Address Metadata
  ws.mergeCells(`A2:${lastCol}2`);
  const r2 = ws.getRow(2);
  r2.height = 20;
  const c2 = ws.getCell('A2');
  const ntnPart = shop.ntnTaxId ? `  |  NTN/Tax ID: ${shop.ntnTaxId}` : '';
  c2.value = `${shop.branch}, ${shop.city}  |  ${shop.address}  |  Tel: ${shop.phone}${ntnPart}`;
  c2.font = { name: 'Calibri', size: 9.5, color: { argb: 'FFE2E8F0' } };
  c2.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: HEADER_DARK } };
  c2.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };

  // Row 3: Report Period & Metadata Strip
  ws.mergeCells(`A3:${lastCol}3`);
  const r3 = ws.getRow(3);
  r3.height = 20;
  const c3 = ws.getCell('A3');
  c3.value = `${subtitle}   •   Currency: ${shop.currency} (${shop.taxRate}% ${shop.taxMode} tax)   •   Prepared By: ${preparedBy}   •   Generated: ${new Date().toLocaleString()}`;
  c3.font = { name: 'Calibri', size: 9.5, bold: true, color: { argb: BRAND_NAVY } };
  c3.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: SUBHEADER_BG } };
  c3.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  c3.border = { bottom: { style: 'medium', color: { argb: BRAND_BLUE } } };

  ws.getRow(4).height = 8; // Breathing space before table header
  return 5;
}

function styleSectionHeading(ws: ExcelJS.Worksheet, rowIdx: number, totalCols: number, text: string): void {
  const lastCol = ws.getColumn(totalCols).letter;
  ws.mergeCells(`A${rowIdx}:${lastCol}${rowIdx}`);
  const row = ws.getRow(rowIdx);
  row.height = 22;
  const cell = ws.getCell(`A${rowIdx}`);
  cell.value = text;
  cell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FFFFFFFF' } };
  cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BRAND_BLUE } };
  cell.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
}

function styleTableHeaderRow(row: ExcelJS.Row, colCount: number, rightAlignedCols: number[] = []): void {
  row.height = 24;
  for (let i = 1; i <= colCount; i++) {
    const cell = row.getCell(i);
    cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: HEADER_DARK } };
    cell.alignment = {
      vertical: 'middle',
      horizontal: rightAlignedCols.includes(i) ? 'right' : 'left',
      wrapText: true,
    };
    cell.border = {
      top: { style: 'thin', color: { argb: HEADER_DARK } },
      bottom: { style: 'medium', color: { argb: BRAND_BLUE } },
      left: { style: 'thin', color: { argb: BORDER_DARK } },
      right: { style: 'thin', color: { argb: BORDER_DARK } },
    };
  }
}

async function downloadWorkbook(wb: ExcelJS.Workbook, filename: string): Promise<void> {
  const buffer = await wb.xlsx.writeBuffer();
  const bytes = new Uint8Array(buffer);
  exportBinaryFileWithAndroidSupport(
    bytes,
    filename,
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    true
  );
}

export interface FullReportExportParams {
  shop: ShopConfig;
  currentUser: StaffUser;
  orders: Order[];
  shifts: ShiftSession[];
  expenses: ExpenseEntry[];
  categories: Category[];
  menuItems: MenuItem[];
  periodLabel: string;
}

export async function exportFullReportWorkbook({
  shop,
  currentUser,
  orders,
  shifts,
  expenses,
  categories,
  menuItems,
  periodLabel,
}: FullReportExportParams): Promise<void> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Trivox POS';
  wb.created = new Date();

  const currFmt = currencyFmt(shop.currency);
  const analytics = computeSalesAnalytics(orders);
  const rangeBreakdown = computeCustomRangeBreakdown(orders, expenses, undefined, undefined, shop);
  const settledOrders = orders.filter((o) => o.status === 'settled');
  const totalTax = roundMoney(settledOrders.reduce((s, o) => s + o.taxTotal, 0));
  const totalDiscount = roundMoney(settledOrders.reduce((s, o) => s + o.discountTotal, 0));
  const totalDeliveryFees = roundMoney(
    settledOrders.reduce((s, o) => s + (o.deliveryFeeAmount || 0), 0)
  );
  const totalExpenses = roundMoney(expenses.reduce((s, e) => s + e.amount, 0));
  const estimatedNetProfit = roundMoney(analytics.totalRevenue - totalExpenses);

  // =========================================================================
  // SHEET 1: EXECUTIVE SUMMARY (A4 PORTRAIT - FITS ON 1 CLEAN A4 PAGE)
  // =========================================================================
  const wsSummary = wb.addWorksheet('Executive Summary');
  wsSummary.columns = [
    { width: 32 },
    { width: 18 },
    { width: 22 },
    { width: 22 },
  ];
  applyA4PageSetup(wsSummary, 'portrait', shop, 'Executive Sales Summary', 1);
  let rowPtr = addCorporateBanner(
    wsSummary,
    4,
    shop,
    'EXECUTIVE SALES & PROFIT SUMMARY (A4)',
    `Reporting Period: ${periodLabel} · Hours: ${getBusinessDayWindowLabel(shop)}`,
    `${currentUser.name} (${currentUser.role})`
  );

  // Section 1: Financial Highlights
  styleSectionHeading(wsSummary, rowPtr++, 4, '1. Key Financial Performance');
  const kpiHeader = wsSummary.getRow(rowPtr++);
  kpiHeader.values = ['Metric', 'Count / Rate', 'Notes', `Amount (${shop.currency})`];
  styleTableHeaderRow(kpiHeader, 4, [2, 4]);

  const kpiRows: Array<[string, string | number, string, number | null]> = [
    ['Settled Sales Revenue', `${analytics.settledCount} orders`, 'Gross collected revenue', analytics.totalRevenue],
    ['Average Ticket Size', `${analytics.settledCount} receipts`, 'Revenue / settled orders', analytics.avgTicket],
    ['Discounts & Loyalty Redeemed', '-', 'Promotions & point value', totalDiscount],
    ['Tax Collected', `${shop.taxRate}% ${shop.taxMode}`, shop.ntnTaxId ? `NTN ${shop.ntnTaxId}` : 'POS tax summary', totalTax],
    ['Service Charges & Delivery Fees', '-', `Tips: ${shop.currency} ${analytics.totalTips.toLocaleString()}`, roundMoney(analytics.totalServiceCharges + totalDeliveryFees + analytics.totalTips)],
    ['Operational Expenses', `${expenses.length} entries`, 'Drawer & bank payouts', totalExpenses],
    ['Voided Tickets', `${analytics.voidedCount} voided`, 'Excluded from sales revenue', null],
  ];

  kpiRows.forEach((data, idx) => {
    const r = wsSummary.getRow(rowPtr++);
    r.height = 20;
    r.values = [data[0], data[1], data[2], data[3] ?? 'N/A'];
    for (let c = 1; c <= 4; c++) {
      const cell = r.getCell(c);
      cell.font = { name: 'Calibri', size: 10, color: { argb: BRAND_NAVY }, bold: c === 1 || c === 4 };
      if (idx % 2 === 1) {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: ZEBRA_BG } };
      }
      cell.border = THIN_BORDER;
      cell.alignment = { vertical: 'middle', horizontal: c === 2 || c === 4 ? 'right' : 'left' };
      if (c === 4 && typeof data[3] === 'number') cell.numFmt = currFmt;
    }
  });

  // Net Profit Highlight Row
  const netRow = wsSummary.getRow(rowPtr++);
  netRow.height = 24;
  netRow.values = ['ESTIMATED NET PROFIT (SALES − EXPENSES)', '', 'After operational costs', estimatedNetProfit];
  for (let c = 1; c <= 4; c++) {
    const cell = netRow.getCell(c);
    cell.font = { name: 'Calibri', size: 10.5, bold: true, color: { argb: estimatedNetProfit >= 0 ? 'FF065F46' : 'FF9F1239' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: TOTAL_BG } };
    cell.border = TOTAL_BORDER;
    cell.alignment = { vertical: 'middle', horizontal: c === 4 ? 'right' : 'left' };
    if (c === 4) cell.numFmt = currFmt;
  }

  rowPtr++;

  // Section 2: Payment Tender Mix
  styleSectionHeading(wsSummary, rowPtr++, 4, '2. Payment Tender Reconciliation');
  const tenderHdr = wsSummary.getRow(rowPtr++);
  tenderHdr.values = ['Payment Method', 'Share %', 'Settlement Status', `Collected (${shop.currency})`];
  styleTableHeaderRow(tenderHdr, 4, [2, 4]);

  const tenderSum = Math.max(
    1,
    analytics.byPaymentMethod.cash + analytics.byPaymentMethod.card + analytics.byPaymentMethod.online
  );
  const tenderData: Array<[string, number, string]> = [
    ['Cash Drawer (Net of Change)', analytics.byPaymentMethod.cash, 'Physical Cash Register'],
    ['Card / POS Terminal', analytics.byPaymentMethod.card, 'Merchant Bank Settlement'],
    ['Online / Raast / Mobile Wallet', analytics.byPaymentMethod.online, 'Digital Transfer Verified'],
  ];

  const tenderStartRow = rowPtr;
  tenderData.forEach(([label, amt, status], idx) => {
    const r = wsSummary.getRow(rowPtr++);
    r.height = 20;
    r.values = [label, roundMoney((amt / tenderSum) * 100) / 100, status, amt];
    for (let c = 1; c <= 4; c++) {
      const cell = r.getCell(c);
      cell.font = { name: 'Calibri', size: 10, color: { argb: BRAND_NAVY }, bold: c === 4 };
      if (idx % 2 === 1) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: ZEBRA_BG } };
      cell.border = THIN_BORDER;
      cell.alignment = { vertical: 'middle', horizontal: c === 2 || c === 4 ? 'right' : 'left' };
      if (c === 2) cell.numFmt = '0.0%';
      if (c === 4) cell.numFmt = currFmt;
    }
  });
  const tenderEndRow = rowPtr - 1;
  const tenderTotalRow = wsSummary.getRow(rowPtr++);
  tenderTotalRow.height = 22;
  tenderTotalRow.values = [
    'TOTAL SETTLED COLLECTIONS',
    1,
    'Paid 100% Upfront',
    { formula: `SUM(D${tenderStartRow}:D${tenderEndRow})`, result: analytics.totalRevenue },
  ];
  for (let c = 1; c <= 4; c++) {
    const cell = tenderTotalRow.getCell(c);
    cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: BRAND_NAVY } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: TOTAL_BG } };
    cell.border = TOTAL_BORDER;
    cell.alignment = { vertical: 'middle', horizontal: c === 2 || c === 4 ? 'right' : 'left' };
    if (c === 2) cell.numFmt = '0.0%';
    if (c === 4) cell.numFmt = currFmt;
  }

  rowPtr++;

  // Section 3: Order Channel Breakdown
  styleSectionHeading(wsSummary, rowPtr++, 4, '3. Sales Channel Breakdown');
  const chHdr = wsSummary.getRow(rowPtr++);
  chHdr.values = ['Order Channel', 'Settled Orders', 'Avg Order Value', `Revenue (${shop.currency})`];
  styleTableHeaderRow(chHdr, 4, [2, 3, 4]);

  const channelStart = rowPtr;
  (
    [
      ['Dine-In Service', analytics.byOrderType.dine_in],
      ['Takeaway Counter', analytics.byOrderType.takeaway],
      ['Delivery Dispatch', analytics.byOrderType.delivery],
    ] as const
  ).forEach(([label, stat], idx) => {
    const r = wsSummary.getRow(rowPtr++);
    r.height = 20;
    const avg = stat.count > 0 ? roundMoney(stat.revenue / stat.count) : 0;
    r.values = [label, stat.count, avg, stat.revenue];
    for (let c = 1; c <= 4; c++) {
      const cell = r.getCell(c);
      cell.font = { name: 'Calibri', size: 10, color: { argb: BRAND_NAVY }, bold: c === 4 };
      if (idx % 2 === 1) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: ZEBRA_BG } };
      cell.border = THIN_BORDER;
      cell.alignment = { vertical: 'middle', horizontal: c >= 2 ? 'right' : 'left' };
      if (c === 2) cell.numFmt = '#,##0';
      if (c >= 3) cell.numFmt = currFmt;
    }
  });
  const channelEnd = rowPtr - 1;
  const chTotal = wsSummary.getRow(rowPtr++);
  chTotal.height = 22;
  chTotal.values = [
    'ALL CHANNELS TOTAL',
    { formula: `SUM(B${channelStart}:B${channelEnd})`, result: analytics.settledCount },
    analytics.avgTicket,
    { formula: `SUM(D${channelStart}:D${channelEnd})`, result: analytics.totalRevenue },
  ];
  for (let c = 1; c <= 4; c++) {
    const cell = chTotal.getCell(c);
    cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: BRAND_NAVY } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: TOTAL_BG } };
    cell.border = TOTAL_BORDER;
    cell.alignment = { vertical: 'middle', horizontal: c >= 2 ? 'right' : 'left' };
    if (c === 2) cell.numFmt = '#,##0';
    if (c >= 3) cell.numFmt = currFmt;
  }

  rowPtr++;

  // Section 4: Top Selling SKUs
  styleSectionHeading(wsSummary, rowPtr++, 4, '4. Top Performing Menu Items');
  const skuHdr = wsSummary.getRow(rowPtr++);
  skuHdr.values = ['Item Name', 'Units Sold', 'Share of Sales', `Net Revenue (${shop.currency})`];
  styleTableHeaderRow(skuHdr, 4, [2, 3, 4]);

  const topItemsList = analytics.topItems.length > 0 ? analytics.topItems : [];
  if (topItemsList.length === 0) {
    const emptyR = wsSummary.getRow(rowPtr++);
    emptyR.values = ['No settled items in selected period', 0, 0, 0];
  } else {
    topItemsList.forEach((item, idx) => {
      const r = wsSummary.getRow(rowPtr++);
      r.height = 19;
      const share = analytics.totalRevenue > 0 ? item.revenue / analytics.totalRevenue : 0;
      r.values = [`${idx + 1}. ${item.name}`, item.quantity, share, item.revenue];
      for (let c = 1; c <= 4; c++) {
        const cell = r.getCell(c);
        cell.font = { name: 'Calibri', size: 10, color: { argb: BRAND_NAVY }, bold: c === 4 };
        if (idx % 2 === 1) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: ZEBRA_BG } };
        cell.border = THIN_BORDER;
        cell.alignment = { vertical: 'middle', horizontal: c >= 2 ? 'right' : 'left' };
        if (c === 2) cell.numFmt = '#,##0';
        if (c === 3) cell.numFmt = '0.0%';
        if (c === 4) cell.numFmt = currFmt;
      }
    });
  }

  if (rangeBreakdown.staffPerformance.length > 0) {
    rowPtr++;
    styleSectionHeading(wsSummary, rowPtr++, 4, '5. Cashier & Staff Sales Performance');
    const stHdr = wsSummary.getRow(rowPtr++);
    stHdr.values = ['Staff Member', 'Orders Settled', 'Share of Sales', `Net Revenue (${shop.currency})`];
    styleTableHeaderRow(stHdr, 4, [2, 3, 4]);

    rangeBreakdown.staffPerformance.forEach((member, idx) => {
      const r = wsSummary.getRow(rowPtr++);
      r.height = 19;
      const share = analytics.totalRevenue > 0 ? member.revenue / analytics.totalRevenue : 0;
      r.values = [`${idx + 1}. ${member.name}`, member.ordersCount, share, member.revenue];
      for (let c = 1; c <= 4; c++) {
        const cell = r.getCell(c);
        cell.font = { name: 'Calibri', size: 10, color: { argb: BRAND_NAVY }, bold: c === 4 };
        if (idx % 2 === 1) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: ZEBRA_BG } };
        cell.border = THIN_BORDER;
        cell.alignment = { vertical: 'middle', horizontal: c >= 2 ? 'right' : 'left' };
        if (c === 2) cell.numFmt = '#,##0';
        if (c === 3) cell.numFmt = '0.0%';
        if (c === 4) cell.numFmt = currFmt;
      }
    });
  }

  rowPtr += 2;
  // Executive Sign-off Row for Physical A4 Filing
  const sigRow = wsSummary.getRow(rowPtr);
  sigRow.height = 24;
  sigRow.values = [
    `Prepared By: ${currentUser.name}`,
    'Manager Signature: _______________',
    'Owner Verification: _______________',
    `Date: ${new Date().toLocaleDateString()}`,
  ];
  for (let c = 1; c <= 4; c++) {
    const cell = sigRow.getCell(c);
    cell.font = { name: 'Calibri', size: 9, bold: true, color: { argb: BORDER_DARK } };
    cell.border = { top: { style: 'thin', color: { argb: BORDER_DARK } } };
    cell.alignment = { vertical: 'bottom', horizontal: c === 4 ? 'right' : 'left' };
  }

  // =========================================================================
  // SHEET 2: ORDERS LEDGER (A4 LANDSCAPE - FIT 1 PAGE WIDE, REPEATING HEADERS)
  // =========================================================================
  const wsOrders = wb.addWorksheet('Orders Ledger');
  wsOrders.columns = [
    { width: 13 }, // Order #
    { width: 9 },  // Token
    { width: 19 }, // Timestamp
    { width: 11 }, // Status
    { width: 12 }, // Channel
    { width: 18 }, // Table / Guest
    { width: 32 }, // Line Items
    { width: 8 },  // Qty
    { width: 13 }, // Subtotal
    { width: 12 }, // Discount
    { width: 12 }, // Tax
    { width: 14 }, // Grand Total
    { width: 16 }, // Tender
  ];
  applyA4PageSetup(wsOrders, 'landscape', shop, 'Itemized Orders Ledger', 0, '5:5');
  const orderStartRow = addCorporateBanner(
    wsOrders,
    13,
    shop,
    'ITEMIZED ORDERS LEDGER (A4 LANDSCAPE)',
    `Filter: ${periodLabel} · ${orders.length} Orders Listed`,
    `${currentUser.name} (${currentUser.role})`
  );
  wsOrders.views = [{ state: 'frozen', ySplit: orderStartRow, showGridLines: true }];

  const ordHdr = wsOrders.getRow(orderStartRow);
  ordHdr.values = [
    'Order #',
    'Token',
    'Date & Time',
    'Status',
    'Channel',
    'Table / Guest',
    'Items Ordered',
    'Qty',
    'Subtotal',
    'Discount',
    'Tax',
    'Grand Total',
    'Tender / Staff',
  ];
  styleTableHeaderRow(ordHdr, 13, [8, 9, 10, 11, 12]);

  let ordRowIdx = orderStartRow + 1;
  const ordDataStart = ordRowIdx;
  orders.forEach((o, idx) => {
    const r = wsOrders.getRow(ordRowIdx++);
    const itemSummary = o.items.map((i) => `${i.quantity}x ${i.name}`).join(', ');
    const qtySum = o.items.reduce((s, i) => s + i.quantity, 0);
    const guestCol =
      o.tableName || o.customerName || o.deliveryInfo?.customerName || o.createdByName;
    const tenderText =
      o.payments.length > 0
        ? o.payments.map((p) => p.method.toUpperCase()).join('+')
        : 'OPEN';

    r.values = [
      o.orderNumber,
      `#${String(o.tokenNumber).padStart(3, '0')}`,
      new Date(o.settledAt || o.createdAt).toLocaleString(),
      o.status.toUpperCase(),
      o.orderType.replace('_', ' ').toUpperCase(),
      guestCol,
      itemSummary,
      qtySum,
      o.subtotal,
      o.discountTotal,
      o.taxTotal,
      o.grandTotal,
      `${tenderText} · ${o.settledByName || o.createdByName}`,
    ];
    r.height = itemSummary.length > 42 ? 28 : 20;

    for (let c = 1; c <= 13; c++) {
      const cell = r.getCell(c);
      cell.font = {
        name: 'Calibri',
        size: 9.5,
        bold: c === 1 || c === 12 || c === 4,
        color: {
          argb:
            c === 4
              ? o.status === 'settled'
                ? 'FF065F46'
                : o.status === 'voided'
                ? 'FF9F1239'
                : o.status === 'held'
                ? 'FF92400E'
                : 'FF1E40AF'
              : BRAND_NAVY,
        },
      };
      if (c === 4) {
        cell.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: {
            argb:
              o.status === 'settled'
                ? 'FFD1FAE5'
                : o.status === 'voided'
                ? 'FFFFE4E6'
                : o.status === 'held'
                ? 'FFFEF3C7'
                : 'FFDBEAFE',
          },
        };
      } else if (idx % 2 === 1) {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: ZEBRA_BG } };
      }
      cell.border = THIN_BORDER;
      cell.alignment = {
        vertical: 'middle',
        horizontal: c >= 8 && c <= 12 ? 'right' : c === 2 || c === 4 ? 'center' : 'left',
        wrapText: c === 7 || c === 13,
      };
      if (c === 8) cell.numFmt = '#,##0';
      if (c >= 9 && c <= 12) cell.numFmt = currFmt;
    }
  });

  const ordDataEnd = Math.max(ordDataStart, ordRowIdx - 1);
  if (orders.length > 0) {
    const totR = wsOrders.getRow(ordRowIdx);
    totR.height = 24;
    totR.values = [
      'TOTALS',
      `${orders.length} rec`,
      '',
      '',
      '',
      '',
      'All Listed Orders',
      { formula: `SUM(H${ordDataStart}:H${ordDataEnd})`, result: orders.reduce((s, o) => s + o.items.reduce((a, i) => a + i.quantity, 0), 0) },
      { formula: `SUM(I${ordDataStart}:I${ordDataEnd})`, result: roundMoney(orders.reduce((s, o) => s + o.subtotal, 0)) },
      { formula: `SUM(J${ordDataStart}:J${ordDataEnd})`, result: roundMoney(orders.reduce((s, o) => s + o.discountTotal, 0)) },
      { formula: `SUM(K${ordDataStart}:K${ordDataEnd})`, result: roundMoney(orders.reduce((s, o) => s + o.taxTotal, 0)) },
      { formula: `SUM(L${ordDataStart}:L${ordDataEnd})`, result: roundMoney(orders.reduce((s, o) => s + o.grandTotal, 0)) },
      '',
    ];
    for (let c = 1; c <= 13; c++) {
      const cell = totR.getCell(c);
      cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: BRAND_NAVY } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: TOTAL_BG } };
      cell.border = TOTAL_BORDER;
      cell.alignment = { vertical: 'middle', horizontal: c >= 8 && c <= 12 ? 'right' : 'left' };
      if (c === 8) cell.numFmt = '#,##0';
      if (c >= 9 && c <= 12) cell.numFmt = currFmt;
    }
  }

  // =========================================================================
  // SHEET 3: SHIFTS & EXPENSES (A4 PORTRAIT)
  // =========================================================================
  const wsShift = wb.addWorksheet('Shifts & Expenses');
  wsShift.columns = [
    { width: 22 },
    { width: 16 },
    { width: 20 },
    { width: 16 },
    { width: 16 },
    { width: 16 },
  ];
  applyA4PageSetup(wsShift, 'portrait', shop, 'Shift & Expense Reconciliation', 0);
  let sRow = addCorporateBanner(
    wsShift,
    6,
    shop,
    'SHIFT REGISTER & EXPENSE RECONCILIATION (A4)',
    `Period: ${periodLabel} · ${shifts.length} Shift Sessions · ${expenses.length} Operational Expenses`,
    currentUser.name
  );

  styleSectionHeading(wsShift, sRow++, 6, '1. Cash Drawer Shift Sessions');
  const shHdr = wsShift.getRow(sRow++);
  shHdr.values = ['Opened By / At', 'Status', 'Opening Float', 'Gross Sales', 'Expected Drawer', 'Variance'];
  styleTableHeaderRow(shHdr, 6, [3, 4, 5, 6]);

  shifts.forEach((sh, idx) => {
    const fin = computeShiftFinancials(sh, orders, expenses);
    const r = wsShift.getRow(sRow++);
    r.height = 22;
    r.values = [
      `${sh.openedByName} (${new Date(sh.openedAt).toLocaleDateString()})`,
      sh.status.toUpperCase(),
      sh.openingFloat,
      fin.grossSales,
      fin.expectedDrawerCash,
      sh.variance ?? 0,
    ];
    for (let c = 1; c <= 6; c++) {
      const cell = r.getCell(c);
      cell.font = { name: 'Calibri', size: 9.5, color: { argb: BRAND_NAVY }, bold: c === 5 };
      if (idx % 2 === 1) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: ZEBRA_BG } };
      cell.border = THIN_BORDER;
      cell.alignment = { vertical: 'middle', horizontal: c >= 3 ? 'right' : c === 2 ? 'center' : 'left' };
      if (c >= 3) cell.numFmt = currFmt;
    }
  });

  sRow++;
  styleSectionHeading(wsShift, sRow++, 6, '2. Itemized Operational Expenses');
  const exHdr = wsShift.getRow(sRow++);
  exHdr.values = ['Description', 'Category', 'Date & Time', 'Payment Source', 'Recorded By', `Amount (${shop.currency})`];
  styleTableHeaderRow(exHdr, 6, [6]);

  const expStart = sRow;
  expenses.forEach((e, idx) => {
    const r = wsShift.getRow(sRow++);
    r.height = 20;
    r.values = [
      e.description,
      e.category,
      new Date(e.createdAt).toLocaleString(),
      e.paidFromDrawer ? 'Cash Drawer' : 'Owner / Bank',
      e.recordedBy,
      e.amount,
    ];
    for (let c = 1; c <= 6; c++) {
      const cell = r.getCell(c);
      cell.font = { name: 'Calibri', size: 9.5, color: { argb: BRAND_NAVY }, bold: c === 6 };
      if (idx % 2 === 1) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: ZEBRA_BG } };
      cell.border = THIN_BORDER;
      cell.alignment = { vertical: 'middle', horizontal: c === 6 ? 'right' : 'left' };
      if (c === 6) cell.numFmt = currFmt;
    }
  });
  const expEnd = Math.max(expStart, sRow - 1);
  if (expenses.length > 0) {
    const expTot = wsShift.getRow(sRow);
    expTot.height = 22;
    expTot.values = [
      'TOTAL OPERATIONAL EXPENSES',
      `${expenses.length} entries`,
      '',
      '',
      '',
      { formula: `SUM(F${expStart}:F${expEnd})`, result: totalExpenses },
    ];
    for (let c = 1; c <= 6; c++) {
      const cell = expTot.getCell(c);
      cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF9F1239' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: TOTAL_BG } };
      cell.border = TOTAL_BORDER;
      cell.alignment = { vertical: 'middle', horizontal: c === 6 ? 'right' : 'left' };
      if (c === 6) cell.numFmt = currFmt;
    }
  }

  // =========================================================================
  // SHEET 4: MENU & INVENTORY (A4 PORTRAIT)
  // =========================================================================
  const wsInv = wb.addWorksheet('Inventory & Stock');
  wsInv.columns = [
    { width: 12 },
    { width: 28 },
    { width: 18 },
    { width: 14 },
    { width: 10 },
    { width: 16 },
    { width: 14 },
  ];
  applyA4PageSetup(wsInv, 'portrait', shop, 'Menu & Stock Valuation', 0, '5:5');
  const invStart = addCorporateBanner(
    wsInv,
    7,
    shop,
    'MENU CATALOG & STOCK VALUATION (A4)',
    `${menuItems.length} SKUs across ${categories.length} Categories`,
    currentUser.name
  );
  const invHdr = wsInv.getRow(invStart);
  invHdr.values = ['SKU', 'Item Name', 'Category', 'Unit Price', 'Stock Qty', 'Stock Value', 'Status'];
  styleTableHeaderRow(invHdr, 7, [4, 5, 6]);

  let invRow = invStart + 1;
  const invDataStart = invRow;
  let totalStockValue = 0;

  menuItems.forEach((item, idx) => {
    const catName = categories.find((c) => c.id === item.categoryId)?.name || 'General';
    const qty = item.trackStock ? item.stockQty : 0;
    const stockVal = roundMoney(item.price * qty);
    totalStockValue = roundMoney(totalStockValue + stockVal);
    const statusText = !item.available || (item.trackStock && item.stockQty <= 0)
      ? 'OUT OF STOCK'
      : item.trackStock && item.stockQty <= item.lowStockThreshold
      ? 'LOW STOCK'
      : item.trackStock
      ? 'IN STOCK'
      : 'MADE TO ORDER';

    const r = wsInv.getRow(invRow++);
    r.height = 20;
    r.values = [
      item.sku,
      item.name,
      catName,
      item.price,
      item.trackStock ? item.stockQty : '-',
      item.trackStock ? { formula: `D${invRow - 1}*E${invRow - 1}`, result: stockVal } : 0,
      statusText,
    ];
    for (let c = 1; c <= 7; c++) {
      const cell = r.getCell(c);
      cell.font = {
        name: 'Calibri',
        size: 9.5,
        bold: c === 1 || c === 6 || c === 7,
        color: {
          argb:
            c === 7
              ? statusText === 'OUT OF STOCK'
                ? 'FF9F1239'
                : statusText === 'LOW STOCK'
                ? 'FF92400E'
                : 'FF065F46'
              : BRAND_NAVY,
        },
      };
      if (idx % 2 === 1) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: ZEBRA_BG } };
      cell.border = THIN_BORDER;
      cell.alignment = {
        vertical: 'middle',
        horizontal: c >= 4 && c <= 6 ? 'right' : c === 7 ? 'center' : 'left',
      };
      if (c === 4 || c === 6) cell.numFmt = currFmt;
      if (c === 5 && typeof item.stockQty === 'number' && item.trackStock) cell.numFmt = '#,##0';
    }
  });
  const invDataEnd = Math.max(invDataStart, invRow - 1);
  if (menuItems.length > 0) {
    const invTot = wsInv.getRow(invRow);
    invTot.height = 22;
    invTot.values = [
      'TOTAL',
      `${menuItems.length} SKUs`,
      '',
      '',
      '',
      { formula: `SUM(F${invDataStart}:F${invDataEnd})`, result: totalStockValue },
      '',
    ];
    for (let c = 1; c <= 7; c++) {
      const cell = invTot.getCell(c);
      cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: BRAND_NAVY } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: TOTAL_BG } };
      cell.border = TOTAL_BORDER;
      cell.alignment = { vertical: 'middle', horizontal: c === 6 ? 'right' : 'left' };
      if (c === 6) cell.numFmt = currFmt;
    }
  }

  // ===========================================================================
  // WORKSHEET 5: DELIVERY & RIDERS ANALYTICS (Landscape)
  // ===========================================================================
  const deliveryStats = computeDeliveryAnalytics(orders);
  const wsDel = wb.addWorksheet('Delivery & Riders', {
    views: [{ state: 'frozen', ySplit: 5 }],
  });
  wsDel.columns = [
    { width: 22 },
    { width: 15 },
    { width: 28 },
    { width: 13 },
    { width: 11 },
    { width: 11 },
    { width: 17 },
    { width: 17 },
    { width: 16 },
    { width: 17 },
  ];
  applyA4PageSetup(wsDel, 'landscape', shop, 'Delivery & Riders Analytics', 0, '5:5');

  let delRow = addCorporateBanner(
    wsDel,
    10,
    shop,
    'DELIVERY & RIDER PERFORMANCE REPORT (A4)',
    `Period: ${periodLabel} · Hours: ${getBusinessDayWindowLabel(shop)} · Currency: ${shop.currency}`,
    currentUser.name
  );

  styleSectionHeading(wsDel, delRow++, 10, '1. Delivery Boy / Rider Leaderboard');
  const riderHdr = wsDel.getRow(delRow++);
  riderHdr.values = [
    'Delivery Boy / Rider',
    'Rider Phone',
    'Order Numbers',
    'Total Deliveries',
    'Settled',
    'Active',
    `Deliv Charges (${shop.currency})`,
    `Open COD Due (${shop.currency})`,
    `Digital (${shop.currency})`,
    `Total Sales (${shop.currency})`,
  ];
  styleTableHeaderRow(riderHdr, 10, [4, 5, 6, 7, 8, 9, 10]);

  const riderDataStart = delRow;
  deliveryStats.riders.forEach((r, idx) => {
    const row = wsDel.getRow(delRow++);
    row.height = r.orderNumbers.length > 3 ? 28 : 20;
    row.values = [
      r.riderName,
      r.riderPhone || '—',
      r.orderNumbers.length > 0 ? r.orderNumbers.join(', ') : '—',
      r.totalDeliveries,
      r.settledDeliveries,
      r.activeDeliveries,
      r.totalDeliveryCharges,
      r.unsettledCodTotal,
      r.digitalCollected,
      r.totalSales,
    ];
    for (let c = 1; c <= 10; c++) {
      const cell = row.getCell(c);
      cell.font = { name: 'Calibri', size: 10, bold: c === 1 || c === 10, color: { argb: BRAND_NAVY } };
      if (idx % 2 === 1) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: ZEBRA_BG } };
      cell.border = THIN_BORDER;
      cell.alignment = { vertical: 'middle', horizontal: c <= 3 ? 'left' : 'right', wrapText: c === 3 };
      if (c >= 4 && c <= 6) cell.numFmt = '#,##0';
      if (c >= 7) cell.numFmt = currFmt;
    }
  });
  const riderDataEnd = Math.max(riderDataStart, delRow - 1);
  if (deliveryStats.riders.length > 0) {
    const rTot = wsDel.getRow(delRow++);
    rTot.height = 22;
    rTot.values = [
      'TOTAL',
      '',
      `${deliveryStats.totalOrders} orders`,
      { formula: `SUM(D${riderDataStart}:D${riderDataEnd})`, result: deliveryStats.totalOrders },
      { formula: `SUM(E${riderDataStart}:E${riderDataEnd})`, result: deliveryStats.settledCount },
      { formula: `SUM(F${riderDataStart}:F${riderDataEnd})`, result: deliveryStats.activeCount },
      { formula: `SUM(G${riderDataStart}:G${riderDataEnd})`, result: deliveryStats.totalDeliveryFees },
      {
        formula: `SUM(H${riderDataStart}:H${riderDataEnd})`,
        result: roundMoney(deliveryStats.riders.reduce((s, r) => s + r.unsettledCodTotal, 0)),
      },
      { formula: `SUM(I${riderDataStart}:I${riderDataEnd})`, result: deliveryStats.digitalCollected },
      { formula: `SUM(J${riderDataStart}:J${riderDataEnd})`, result: deliveryStats.grossSales },
    ];
    for (let c = 1; c <= 10; c++) {
      const cell = rTot.getCell(c);
      cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: BRAND_NAVY } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: TOTAL_BG } };
      cell.border = TOTAL_BORDER;
      cell.alignment = { vertical: 'middle', horizontal: c <= 3 ? 'left' : 'right' };
      if (c >= 4 && c <= 6) cell.numFmt = '#,##0';
      if (c >= 7) cell.numFmt = currFmt;
    }
  }

  delRow += 1;
  styleSectionHeading(wsDel, delRow++, 8, '2. Delivery Orders Dispatch Log');
  const delOrdHdr = wsDel.getRow(delRow++);
  delOrdHdr.values = [
    'Order #',
    'Customer',
    'Phone',
    'Zone / Area',
    'Address',
    'Rider',
    `Deliv Fee (${shop.currency})`,
    `Order Total (${shop.currency})`,
  ];
  styleTableHeaderRow(delOrdHdr, 8, [7, 8]);

  deliveryStats.orders.forEach((ord, idx) => {
    const row = wsDel.getRow(delRow++);
    row.height = 20;
    row.values = [
      `${ord.orderNumber} (#${String(ord.tokenNumber).padStart(3, '0')})`,
      ord.deliveryInfo?.customerName || ord.customerName || 'Guest',
      ord.deliveryInfo?.phone || ord.customerPhone || '',
      ord.deliveryInfo?.zone || '',
      ord.deliveryInfo?.address || '',
      ord.deliveryInfo?.riderName || 'Unassigned',
      ord.deliveryFeeAmount || 0,
      ord.grandTotal,
    ];
    for (let c = 1; c <= 8; c++) {
      const cell = row.getCell(c);
      cell.font = { name: 'Calibri', size: 9.5, bold: c === 1 || c === 8, color: { argb: BRAND_NAVY } };
      if (idx % 2 === 1) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: ZEBRA_BG } };
      cell.border = THIN_BORDER;
      cell.alignment = { vertical: 'middle', horizontal: c >= 7 ? 'right' : 'left' };
      if (c >= 7) cell.numFmt = currFmt;
    }
  });

  const dateStamp = new Date().toISOString().slice(0, 10);
  await downloadWorkbook(wb, `TrivoxPOS_${shop.shop_id}_A4_Executive_Report_${dateStamp}.xlsx`);
}

export async function exportShiftZWorkbook(params: {
  shop: ShopConfig;
  shift: ShiftSession;
  financials: ShiftFinancials;
  expenses: ExpenseEntry[];
}): Promise<void> {
  const { shop, shift, financials, expenses } = params;
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Shift Z-Report');
  ws.columns = [{ width: 32 }, { width: 22 }, { width: 20 }, { width: 20 }];
  applyA4PageSetup(ws, 'portrait', shop, 'Shift Z-Report', 1);

  let rowPtr = addCorporateBanner(
    ws,
    4,
    shop,
    'OFFICIAL SHIFT Z-REPORT (A4)',
    `Opened By: ${shift.openedByName} · Status: ${shift.status.toUpperCase()}`,
    shift.closedByName || shift.openedByName
  );

  styleSectionHeading(ws, rowPtr++, 4, 'Shift Cash & Tender Reconciliation');
  const hdr = ws.getRow(rowPtr++);
  hdr.values = ['Line Item', 'Reference', 'Category', `Amount (${shop.currency})`];
  styleTableHeaderRow(hdr, 4, [4]);

  const totalRev = shift.totalRevenueAtClose ?? financials.grossSales;
  const rows: Array<{ row: [string, string, string, number]; highlight?: boolean }> = [
    { row: ['Opening Cash Float', 'Counter Drawer', 'Opening', shift.openingFloat] },
    { row: ['Opening Bank Balance', 'Start of Shift', 'Opening', shift.openingPayments?.bank || 0] },
    { row: ['Opening Card Balance', 'Start of Shift', 'Opening', shift.openingPayments?.card || 0] },
    { row: ['Opening Online Wallet', 'Start of Shift', 'Opening', shift.openingPayments?.online || 0] },
    { row: ['Opening Payments Total', shift.openingNote || 'All opening balances', 'Opening', financials.openingPaymentsTotal] },
    { row: ['Settled Orders Count', `${financials.settledOrderCount} paid`, 'Volume', totalRev] },
    { row: ['Cash Sales (Net)', 'Counter Drawer', 'Tender', financials.cashSales] },
    { row: ['Card / POS Terminal Sales', 'Bank Settlement', 'Tender', financials.cardSales] },
    { row: ['Bank Transfer Sales', 'Direct Bank', 'Tender', financials.bankSales] },
    { row: ['Online / Raast Transfers', 'Digital Wallet', 'Tender', financials.onlineSales] },
    { row: ['Delivery Charges Collected', 'Courier Fees', 'Delivery', financials.deliveryFees] },
    { row: ['Tax Collected', `${shop.taxRate}% ${shop.taxMode}`, 'Tax', financials.taxCollected] },
    { row: ['Drawer Petty Payouts', 'Cash Drops', 'Deduction', -shift.cashPayouts] },
    { row: ['Drawer Expenses Paid', `${expenses.filter((e) => e.paidFromDrawer).length} items`, 'Expense', -financials.drawerExpenses] },
    { row: ['Total Revenue (Shift Close)', `${financials.settledOrderCount} settled`, 'Revenue', totalRev], highlight: true },
    { row: ['Expected Drawer Cash', 'Reconciliation Target', 'Balance', financials.expectedDrawerCash], highlight: true },
    ...(typeof shift.countedCash === 'number'
      ? [
          { row: ['Counted Drawer Cash', shift.closedByName || 'Cashier', 'Balance', shift.countedCash] as [string, string, string, number] },
          {
            row: [
              'Cash Drawer Variance',
              (shift.variance ?? roundMoney(shift.countedCash - financials.expectedDrawerCash)) >= 0
                ? 'Overage / Balanced'
                : 'Shortage',
              'Variance',
              shift.variance ?? roundMoney(shift.countedCash - financials.expectedDrawerCash),
            ] as [string, string, string, number],
            highlight: true,
          },
        ]
      : []),
    { row: ['Net Profit (Sales − Expenses)', `${expenses.length} total exp`, 'Bottom Line', financials.netProfit], highlight: true },
  ];

  rows.forEach((entry, idx) => {
    const r = ws.getRow(rowPtr++);
    r.height = 21;
    r.values = entry.row;
    for (let c = 1; c <= 4; c++) {
      const cell = r.getCell(c);
      cell.font = { name: 'Calibri', size: 10, bold: Boolean(entry.highlight) || c === 4, color: { argb: BRAND_NAVY } };
      if (entry.highlight) {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: TOTAL_BG } };
        cell.border = TOTAL_BORDER;
      } else {
        if (idx % 2 === 1) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: ZEBRA_BG } };
        cell.border = THIN_BORDER;
      }
      cell.alignment = { vertical: 'middle', horizontal: c === 4 ? 'right' : 'left' };
      if (c === 4) cell.numFmt = currencyFmt(shop.currency);
    }
  });

  await downloadWorkbook(
    wb,
    `TrivoxPOS_${shop.shop_id}_Shift_ZReport_${new Date().toISOString().slice(0, 10)}.xlsx`
  );
}

export async function exportCustomersWorkbook(params: {
  shop: ShopConfig;
  customers: CustomerProfile[];
}): Promise<void> {
  const { shop, customers } = params;
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('VIP Loyalty Directory');
  ws.columns = [{ width: 24 }, { width: 18 }, { width: 14 }, { width: 18 }, { width: 14 }, { width: 20 }];
  applyA4PageSetup(ws, 'portrait', shop, 'VIP Loyalty Directory', 0, '5:5');

  let rowPtr = addCorporateBanner(
    ws,
    6,
    shop,
    'VIP CUSTOMER LOYALTY DIRECTORY (A4)',
    `${customers.length} Active VIP Profiles · Earn ${shop.loyaltyEarnRate} pts / 100 ${shop.currency}`,
    shop.name
  );

  const hdr = ws.getRow(rowPtr++);
  hdr.values = ['Customer Name', 'Phone Number', 'Orders', `Lifetime Spend`, 'Points Balance', 'Last Visit'];
  styleTableHeaderRow(hdr, 6, [3, 4, 5]);

  const startRow = rowPtr;
  customers.forEach((cust, idx) => {
    const r = ws.getRow(rowPtr++);
    r.height = 20;
    r.values = [
      cust.name,
      cust.phone,
      cust.orderCount,
      cust.totalSpend,
      cust.loyaltyPoints,
      new Date(cust.lastVisitAt).toLocaleDateString(),
    ];
    for (let c = 1; c <= 6; c++) {
      const cell = r.getCell(c);
      cell.font = { name: 'Calibri', size: 9.5, color: { argb: BRAND_NAVY }, bold: c === 1 || c === 4 };
      if (idx % 2 === 1) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: ZEBRA_BG } };
      cell.border = THIN_BORDER;
      cell.alignment = { vertical: 'middle', horizontal: c >= 3 && c <= 5 ? 'right' : 'left' };
      if (c === 3 || c === 5) cell.numFmt = '#,##0';
      if (c === 4) cell.numFmt = currencyFmt(shop.currency);
    }
  });
  const endRow = Math.max(startRow, rowPtr - 1);
  if (customers.length > 0) {
    const tot = ws.getRow(rowPtr);
    tot.height = 22;
    tot.values = [
      'TOTAL VIP MEMBERS',
      `${customers.length} profiles`,
      { formula: `SUM(C${startRow}:C${endRow})`, result: customers.reduce((s, c) => s + c.orderCount, 0) },
      { formula: `SUM(D${startRow}:D${endRow})`, result: roundMoney(customers.reduce((s, c) => s + c.totalSpend, 0)) },
      { formula: `SUM(E${startRow}:E${endRow})`, result: customers.reduce((s, c) => s + c.loyaltyPoints, 0) },
      '',
    ];
    for (let c = 1; c <= 6; c++) {
      const cell = tot.getCell(c);
      cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: BRAND_NAVY } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: TOTAL_BG } };
      cell.border = TOTAL_BORDER;
      cell.alignment = { vertical: 'middle', horizontal: c >= 3 && c <= 5 ? 'right' : 'left' };
      if (c === 3 || c === 5) cell.numFmt = '#,##0';
      if (c === 4) cell.numFmt = currencyFmt(shop.currency);
    }
  }

  await downloadWorkbook(
    wb,
    `TrivoxPOS_${shop.shop_id}_VIP_Loyalty_A4_${new Date().toISOString().slice(0, 10)}.xlsx`
  );
}

export async function exportInventoryWorkbook(params: {
  shop: ShopConfig;
  categories: Category[];
  menuItems: MenuItem[];
  preparedBy: string;
}): Promise<void> {
  const { shop, categories, menuItems, preparedBy } = params;
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Inventory Valuation');
  ws.columns = [
    { width: 13 },
    { width: 28 },
    { width: 18 },
    { width: 14 },
    { width: 10 },
    { width: 17 },
    { width: 15 },
  ];
  applyA4PageSetup(ws, 'portrait', shop, 'Menu & Inventory Valuation', 0, '5:5');
  const startRow = addCorporateBanner(
    ws,
    7,
    shop,
    'MENU CATALOG & STOCK VALUATION (A4)',
    `${menuItems.length} SKUs across ${categories.length} Categories`,
    preparedBy
  );
  const hdr = ws.getRow(startRow);
  hdr.values = ['SKU', 'Item Name', 'Category', 'Unit Price', 'Stock Qty', 'Stock Value', 'Status'];
  styleTableHeaderRow(hdr, 7, [4, 5, 6]);

  let rIdx = startRow + 1;
  const dataStart = rIdx;
  let totalStockVal = 0;

  menuItems.forEach((item, idx) => {
    const catName = categories.find((c) => c.id === item.categoryId)?.name || 'General';
    const qty = item.trackStock ? item.stockQty : 0;
    const stockVal = roundMoney(item.price * qty);
    totalStockVal = roundMoney(totalStockVal + stockVal);
    const statusText =
      !item.available || (item.trackStock && item.stockQty <= 0)
        ? 'OUT OF STOCK'
        : item.trackStock && item.stockQty <= item.lowStockThreshold
        ? 'LOW STOCK'
        : item.trackStock
        ? 'IN STOCK'
        : 'MADE TO ORDER';

    const r = ws.getRow(rIdx++);
    r.height = 20;
    r.values = [
      item.sku,
      item.name,
      catName,
      item.price,
      item.trackStock ? item.stockQty : '-',
      item.trackStock ? { formula: `D${rIdx - 1}*E${rIdx - 1}`, result: stockVal } : 0,
      statusText,
    ];
    for (let c = 1; c <= 7; c++) {
      const cell = r.getCell(c);
      cell.font = {
        name: 'Calibri',
        size: 9.5,
        bold: c === 1 || c === 6 || c === 7,
        color: {
          argb:
            c === 7
              ? statusText === 'OUT OF STOCK'
                ? 'FF9F1239'
                : statusText === 'LOW STOCK'
                ? 'FF92400E'
                : 'FF065F46'
              : BRAND_NAVY,
        },
      };
      if (idx % 2 === 1) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: ZEBRA_BG } };
      cell.border = THIN_BORDER;
      cell.alignment = {
        vertical: 'middle',
        horizontal: c >= 4 && c <= 6 ? 'right' : c === 7 ? 'center' : 'left',
      };
      if (c === 4 || c === 6) cell.numFmt = currencyFmt(shop.currency);
      if (c === 5 && item.trackStock) cell.numFmt = '#,##0';
    }
  });
  const dataEnd = Math.max(dataStart, rIdx - 1);
  if (menuItems.length > 0) {
    const tot = ws.getRow(rIdx);
    tot.height = 22;
    tot.values = [
      'TOTAL',
      `${menuItems.length} SKUs`,
      '',
      '',
      '',
      { formula: `SUM(F${dataStart}:F${dataEnd})`, result: totalStockVal },
      '',
    ];
    for (let c = 1; c <= 7; c++) {
      const cell = tot.getCell(c);
      cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: BRAND_NAVY } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: TOTAL_BG } };
      cell.border = TOTAL_BORDER;
      cell.alignment = { vertical: 'middle', horizontal: c === 6 ? 'right' : 'left' };
      if (c === 6) cell.numFmt = currencyFmt(shop.currency);
    }
  }

  await downloadWorkbook(
    wb,
    `TrivoxPOS_${shop.shop_id}_Inventory_A4_${new Date().toISOString().slice(0, 10)}.xlsx`
  );
}
