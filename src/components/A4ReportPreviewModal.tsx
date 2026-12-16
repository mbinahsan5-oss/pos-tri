import React, { useMemo, useState } from 'react';
import { FileSpreadsheet, Printer, X } from 'lucide-react';
import type {
  Category,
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
  formatMoney,
  getBusinessDayWindowLabel,
  roundMoney,
} from '../core/posEngine';
import { exportFullReportWorkbook } from '../services/excelExportService';
import { playPosBeep } from '../services/soundService';

type A4SheetTab = 'summary' | 'ledger' | 'shifts' | 'inventory' | 'delivery';

interface A4ReportPreviewModalProps {
  shop: ShopConfig;
  currentUser: StaffUser;
  orders: Order[];
  shifts: ShiftSession[];
  expenses: ExpenseEntry[];
  categories: Category[];
  menuItems: MenuItem[];
  periodLabel: string;
  initialSheet?: A4SheetTab;
  onClose: () => void;
}

export const A4ReportPreviewModal: React.FC<A4ReportPreviewModalProps> = ({
  shop,
  currentUser,
  orders,
  shifts,
  expenses,
  categories,
  menuItems,
  periodLabel,
  initialSheet = 'summary',
  onClose,
}) => {
  const [activeSheet, setActiveSheet] = useState<A4SheetTab>(initialSheet);
  const [exporting, setExporting] = useState(false);

  const analytics = useMemo(() => computeSalesAnalytics(orders), [orders]);
  const deliveryAnalytics = useMemo(() => computeDeliveryAnalytics(orders), [orders]);
  const rangeBreakdown = useMemo(
    () => computeCustomRangeBreakdown(orders, expenses, undefined, undefined, shop),
    [orders, expenses, shop]
  );
  const settledOrders = useMemo(() => orders.filter((o) => o.status === 'settled'), [orders]);
  const totalTax = useMemo(
    () => roundMoney(settledOrders.reduce((s, o) => s + o.taxTotal, 0)),
    [settledOrders]
  );
  const totalDiscounts = useMemo(
    () => roundMoney(settledOrders.reduce((s, o) => s + o.discountTotal, 0)),
    [settledOrders]
  );
  const totalExpenses = useMemo(
    () => roundMoney(expenses.reduce((s, e) => s + e.amount, 0)),
    [expenses]
  );
  const netProfit = roundMoney(analytics.totalRevenue - totalExpenses);
  const tenderSum = Math.max(
    1,
    analytics.byPaymentMethod.cash + analytics.byPaymentMethod.card + analytics.byPaymentMethod.online
  );

  const handleDownloadExcel = async () => {
    setExporting(true);
    playPosBeep('add');
    try {
      await exportFullReportWorkbook({
        shop,
        currentUser,
        orders,
        shifts,
        expenses,
        categories,
        menuItems,
        periodLabel,
      });
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/65 backdrop-blur-md flex items-center justify-center p-4">
      <div className="glass-bubble-panel rounded-[28px] w-full max-w-6xl max-h-[94vh] flex flex-col overflow-hidden shadow-2xl">
        {/* Top Modal Controls */}
        <div className="px-5 py-3.5 border-b border-slate-200/75 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-full btn-3d-emerald flex items-center justify-center shrink-0">
              <FileSpreadsheet className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-sm sm:text-base font-extrabold text-slate-900 dark:text-white">
                A4 Accounting Sheet &amp; Excel Workbook
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                ISO A4 (210 × 297 mm) print-ready layout · 5 formatted worksheets with SUM formulas
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex flex-wrap items-center gap-1 p-1 bubble-dock rounded-full">
              {(
                [
                  { id: 'summary', label: '1. Summary (A4)' },
                  { id: 'ledger', label: '2. Orders (Landscape)' },
                  { id: 'shifts', label: '3. Shifts & Exp' },
                  { id: 'inventory', label: '4. Inventory' },
                  { id: 'delivery', label: '5. Delivery & Riders' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    playPosBeep('tap');
                    setActiveSheet(tab.id);
                  }}
                  className={`h-8 px-3 rounded-full text-[11px] font-bold whitespace-nowrap ${
                    activeSheet === tab.id
                      ? 'btn-3d-primary'
                      : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              disabled={exporting}
              onClick={handleDownloadExcel}
              className="h-10 px-4 rounded-full btn-3d-emerald text-xs font-extrabold flex items-center gap-1.5 whitespace-nowrap"
            >
              <FileSpreadsheet className="h-4 w-4" />
              <span>{exporting ? 'Building .xlsx...' : 'Download Excel (.xlsx)'}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                playPosBeep('tap');
                window.print();
              }}
              className="h-10 px-4 rounded-full btn-3d-primary text-xs font-extrabold flex items-center gap-1.5 whitespace-nowrap"
            >
              <Printer className="h-4 w-4" />
              <span>Print A4 Paper</span>
            </button>

            <button
              type="button"
              aria-label="Close A4 report preview"
              onClick={onClose}
              className="h-10 w-10 rounded-full btn-3d-surface flex items-center justify-center shrink-0"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Scrollable Paper Sheet Viewport */}
        <div className="flex-1 overflow-y-auto pos-scroll bg-slate-200/75 dark:bg-slate-950/90 p-5 sm:p-8 flex justify-center">
          <div
            id="a4-print-area"
            className={`w-full bg-white text-slate-900 shadow-2xl border border-slate-300 p-6 sm:p-8 space-y-5 ${
              activeSheet === 'ledger' ? 'max-w-[1060px]' : 'max-w-[820px]'
            }`}
          >
            {/* Corporate Excel-Style Banner Header */}
            <div className="border border-slate-300 overflow-hidden">
              <div className="bg-[#0F172A] text-white px-4 py-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-3">
                  {shop.logoDataUrl && shop.showLogoOnReceipt !== false && (
                    <img
                      src={shop.logoDataUrl}
                      alt={`${shop.name} logo`}
                      className="h-9 w-9 rounded-lg object-contain bg-white p-0.5 shrink-0"
                    />
                  )}
                  <div className="text-base font-extrabold tracking-tight uppercase">
                    {shop.name} —{' '}
                    {activeSheet === 'summary'
                      ? 'Executive Sales & Profit Summary'
                      : activeSheet === 'ledger'
                      ? 'Itemized Orders Ledger'
                      : activeSheet === 'shifts'
                      ? 'Shift Register & Expenses'
                      : activeSheet === 'delivery'
                      ? 'Delivery & Rider Analytics Report'
                      : 'Menu & Stock Valuation'}
                  </div>
                </div>
                <span className="font-mono text-xs font-bold text-blue-200">
                  A4 REPORT · {shop.shop_id}
                </span>
              </div>
              <div className="bg-[#1E293B] text-slate-200 px-4 py-1.5 text-[11px] flex flex-wrap gap-x-4 gap-y-1">
                <span>
                  {shop.branch}, {shop.city}
                </span>
                <span>{shop.address}</span>
                <span>Tel: {shop.phone}</span>
                {(shop.websiteCustomDomain || shop.website) && (
                  <span className="font-semibold text-blue-200">
                    Web: {shop.websiteCustomDomain || shop.website}
                  </span>
                )}
                {shop.email && <span>{shop.email}</span>}
                {shop.ntnTaxId && <span className="font-mono">NTN/Tax ID: {shop.ntnTaxId}</span>}
              </div>
              <div className="bg-slate-100 border-b-2 border-[#1E40AF] px-4 py-1.5 text-[11px] font-bold text-slate-900 flex flex-wrap items-center justify-between gap-2">
                <span>
                  Period: {periodLabel} · Hours: {getBusinessDayWindowLabel(shop)} · Currency: {shop.currency} ({shop.taxRate}% {shop.taxMode})
                </span>
                <span className="font-mono font-semibold text-slate-700">
                  Prepared by {currentUser.name} · {new Date().toLocaleString()}
                </span>
              </div>
            </div>

            {/* SHEET 1: EXECUTIVE SUMMARY */}
            {activeSheet === 'summary' && (
              <div className="space-y-5 text-xs">
                <div>
                  <div className="bg-[#1E40AF] text-white font-bold px-3 py-1.5 text-[11px]">
                    1. Key Financial Performance
                  </div>
                  <table className="w-full border-collapse border border-slate-300">
                    <thead>
                      <tr className="bg-[#1E293B] text-white text-[11px]">
                        <th className="py-2 px-3 text-left border border-slate-600">Metric</th>
                        <th className="py-2 px-3 text-right border border-slate-600">Volume / Rate</th>
                        <th className="py-2 px-3 text-left border border-slate-600">Notes</th>
                        <th className="py-2 px-3 text-right border border-slate-600">
                          Amount ({shop.currency})
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {[
                        ['Settled Sales Revenue', `${analytics.settledCount} orders`, 'Gross collected', formatMoney(analytics.totalRevenue, shop.currency)],
                        ['Average Ticket Size', `${analytics.settledCount} receipts`, 'Revenue per ticket', formatMoney(analytics.avgTicket, shop.currency)],
                        ['Discounts & Loyalty', '—', 'Applied at counter', formatMoney(totalDiscounts, shop.currency)],
                        ['Tax Collected', `${shop.taxRate}% ${shop.taxMode}`, shop.ntnTaxId ? `NTN ${shop.ntnTaxId}` : 'POS tax pool', formatMoney(totalTax, shop.currency)],
                        ['Operational Expenses', `${expenses.length} entries`, 'Drawer & bank payouts', formatMoney(totalExpenses, shop.currency)],
                        ['Voided Tickets', `${analytics.voidedCount} voided`, 'Excluded from revenue', '—'],
                      ].map((row, idx) => (
                        <tr key={row[0]} className={idx % 2 === 1 ? 'bg-slate-50' : 'bg-white'}>
                          <td className="py-1.5 px-3 font-semibold border border-slate-300">{row[0]}</td>
                          <td className="py-1.5 px-3 text-right font-mono border border-slate-300">{row[1]}</td>
                          <td className="py-1.5 px-3 text-slate-600 border border-slate-300">{row[2]}</td>
                          <td className="py-1.5 px-3 text-right font-mono font-bold border border-slate-300">{row[3]}</td>
                        </tr>
                      ))}
                      <tr className="bg-blue-50 font-extrabold border-t-2 border-blue-700 border-b-2 border-slate-900">
                        <td className="py-2 px-3 border border-slate-300">
                          ESTIMATED NET PROFIT (SALES − EXPENSES)
                        </td>
                        <td className="py-2 px-3 border border-slate-300" />
                        <td className="py-2 px-3 text-slate-600 font-semibold border border-slate-300">
                          Net operating result
                        </td>
                        <td
                          className={`py-2 px-3 text-right font-mono border border-slate-300 ${
                            netProfit >= 0 ? 'text-emerald-800' : 'text-rose-800'
                          }`}
                        >
                          {formatMoney(netProfit, shop.currency)}
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <div className="bg-[#1E40AF] text-white font-bold px-3 py-1.5 text-[11px]">
                      2. Payment Tender Mix
                    </div>
                    <table className="w-full border-collapse border border-slate-300">
                      <thead>
                        <tr className="bg-[#1E293B] text-white text-[11px]">
                          <th className="py-1.5 px-2.5 text-left border border-slate-600">Method</th>
                          <th className="py-1.5 px-2.5 text-right border border-slate-600">Share</th>
                          <th className="py-1.5 px-2.5 text-right border border-slate-600">Amount</th>
                        </tr>
                      </thead>
                      <tbody>
                        {[
                          ['Cash Drawer', analytics.byPaymentMethod.cash],
                          ['Card / POS', analytics.byPaymentMethod.card],
                          ['Online / Raast', analytics.byPaymentMethod.online],
                        ].map(([lbl, amt], i) => (
                          <tr key={String(lbl)} className={i % 2 === 1 ? 'bg-slate-50' : ''}>
                            <td className="py-1.5 px-2.5 border border-slate-300 font-medium">{lbl}</td>
                            <td className="py-1.5 px-2.5 text-right font-mono border border-slate-300">
                              {Math.round((Number(amt) / tenderSum) * 100)}%
                            </td>
                            <td className="py-1.5 px-2.5 text-right font-mono font-bold border border-slate-300">
                              {formatMoney(Number(amt), shop.currency)}
                            </td>
                          </tr>
                        ))}
                        <tr className="bg-blue-50 font-bold">
                          <td className="py-1.5 px-2.5 border border-slate-300">TOTAL COLLECTED</td>
                          <td className="py-1.5 px-2.5 text-right font-mono border border-slate-300">100%</td>
                          <td className="py-1.5 px-2.5 text-right font-mono border border-slate-300">
                            {formatMoney(analytics.totalRevenue, shop.currency)}
                          </td>
                        </tr>
                      </tbody>
                    </table>
                  </div>

                  <div>
                    <div className="bg-[#1E40AF] text-white font-bold px-3 py-1.5 text-[11px]">
                      3. Channel Breakdown
                    </div>
                    <table className="w-full border-collapse border border-slate-300">
                      <thead>
                        <tr className="bg-[#1E293B] text-white text-[11px]">
                          <th className="py-1.5 px-2.5 text-left border border-slate-600">Channel</th>
                          <th className="py-1.5 px-2.5 text-right border border-slate-600">Orders</th>
                          <th className="py-1.5 px-2.5 text-right border border-slate-600">Revenue</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(
                          [
                            ['Dine-In', analytics.byOrderType.dine_in],
                            ['Takeaway', analytics.byOrderType.takeaway],
                            ['Delivery', analytics.byOrderType.delivery],
                          ] as ReadonlyArray<readonly [string, { count: number; revenue: number }]>
                        ).map(([lbl, stat], i) => (
                          <tr key={lbl} className={i % 2 === 1 ? 'bg-slate-50' : ''}>
                            <td className="py-1.5 px-2.5 border border-slate-300 font-medium">{lbl}</td>
                            <td className="py-1.5 px-2.5 text-right font-mono border border-slate-300">
                              {stat.count}
                            </td>
                            <td className="py-1.5 px-2.5 text-right font-mono font-bold border border-slate-300">
                              {formatMoney(stat.revenue, shop.currency)}
                            </td>
                          </tr>
                        ))}
                        <tr className="bg-blue-50 font-bold">
                          <td className="py-1.5 px-2.5 border border-slate-300">TOTAL</td>
                          <td className="py-1.5 px-2.5 text-right font-mono border border-slate-300">
                            {analytics.settledCount}
                          </td>
                          <td className="py-1.5 px-2.5 text-right font-mono border border-slate-300">
                            {formatMoney(analytics.totalRevenue, shop.currency)}
                          </td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                </div>

                <div>
                  <div className="bg-[#1E40AF] text-white font-bold px-3 py-1.5 text-[11px]">
                    4. Top Performing Menu SKUs
                  </div>
                  <table className="w-full border-collapse border border-slate-300">
                    <thead>
                      <tr className="bg-[#1E293B] text-white text-[11px]">
                        <th className="py-1.5 px-3 text-left border border-slate-600">Item</th>
                        <th className="py-1.5 px-3 text-right border border-slate-600">Qty Sold</th>
                        <th className="py-1.5 px-3 text-right border border-slate-600">Net Revenue</th>
                      </tr>
                    </thead>
                    <tbody>
                      {analytics.topItems.length === 0 ? (
                        <tr>
                          <td colSpan={3} className="py-3 px-3 text-center text-slate-500 border border-slate-300">
                            No settled items in {periodLabel}
                          </td>
                        </tr>
                      ) : (
                        analytics.topItems.map((it, idx) => (
                          <tr key={it.name} className={idx % 2 === 1 ? 'bg-slate-50' : ''}>
                            <td className="py-1.5 px-3 border border-slate-300 font-medium">
                              {idx + 1}. {it.name}
                            </td>
                            <td className="py-1.5 px-3 text-right font-mono border border-slate-300">
                              {it.quantity}
                            </td>
                            <td className="py-1.5 px-3 text-right font-mono font-bold border border-slate-300">
                              {formatMoney(it.revenue, shop.currency)}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>

                {rangeBreakdown.staffPerformance.length > 0 && (
                  <div>
                    <div className="bg-[#1E40AF] text-white font-bold px-3 py-1.5 text-[11px]">
                      5. Cashier &amp; Staff Performance ({periodLabel})
                    </div>
                    <table className="w-full border-collapse border border-slate-300">
                      <thead>
                        <tr className="bg-[#1E293B] text-white text-[11px]">
                          <th className="py-1.5 px-3 text-left border border-slate-600">Staff Member</th>
                          <th className="py-1.5 px-3 text-right border border-slate-600">Orders Settled</th>
                          <th className="py-1.5 px-3 text-right border border-slate-600">Net Sales</th>
                        </tr>
                      </thead>
                      <tbody>
                        {rangeBreakdown.staffPerformance.map((st, idx) => (
                          <tr key={st.name} className={idx % 2 === 1 ? 'bg-slate-50' : ''}>
                            <td className="py-1.5 px-3 border border-slate-300 font-medium">
                              {idx + 1}. {st.name}
                            </td>
                            <td className="py-1.5 px-3 text-right font-mono border border-slate-300">
                              {st.ordersCount}
                            </td>
                            <td className="py-1.5 px-3 text-right font-mono font-bold border border-slate-300">
                              {formatMoney(st.revenue, shop.currency)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                <div className="pt-8 grid grid-cols-3 gap-6 text-[11px] text-slate-600 font-semibold">
                  <div className="border-t border-slate-400 pt-1.5">
                    Prepared By: {currentUser.name}
                  </div>
                  <div className="border-t border-slate-400 pt-1.5">Manager Verification</div>
                  <div className="border-t border-slate-400 pt-1.5 text-right">
                    Owner Approval &amp; Date
                  </div>
                </div>
              </div>
            )}

            {/* SHEET 2: ORDERS LEDGER */}
            {activeSheet === 'ledger' && (
              <div className="text-[11px]">
                <table className="w-full border-collapse border border-slate-300">
                  <thead>
                    <tr className="bg-[#1E293B] text-white">
                      <th className="py-2 px-2 text-left border border-slate-600">Order #</th>
                      <th className="py-2 px-2 text-center border border-slate-600">Token</th>
                      <th className="py-2 px-2 text-left border border-slate-600">Status</th>
                      <th className="py-2 px-2 text-left border border-slate-600">Channel / Guest</th>
                      <th className="py-2 px-2 text-left border border-slate-600">Items</th>
                      <th className="py-2 px-2 text-right border border-slate-600">Subtotal</th>
                      <th className="py-2 px-2 text-right border border-slate-600">Tax</th>
                      <th className="py-2 px-2 text-right border border-slate-600">Total</th>
                      <th className="py-2 px-2 text-left border border-slate-600">Tender</th>
                    </tr>
                  </thead>
                  <tbody>
                    {orders.map((o, idx) => (
                      <tr key={o.id} className={idx % 2 === 1 ? 'bg-slate-50' : ''}>
                        <td className="py-1.5 px-2 font-mono font-bold border border-slate-300">
                          {o.orderNumber}
                        </td>
                        <td className="py-1.5 px-2 font-mono text-center border border-slate-300">
                          #{String(o.tokenNumber).padStart(3, '0')}
                        </td>
                        <td className="py-1.5 px-2 font-bold uppercase border border-slate-300">
                          {o.status}
                        </td>
                        <td className="py-1.5 px-2 border border-slate-300">
                          {o.orderType.replace('_', ' ')} ·{' '}
                          {o.tableName || o.customerName || o.createdByName}
                        </td>
                        <td className="py-1.5 px-2 border border-slate-300">
                          {o.items.map((i) => `${i.quantity}x ${i.name}`).join(', ')}
                        </td>
                        <td className="py-1.5 px-2 text-right font-mono border border-slate-300">
                          {formatMoney(o.subtotal, shop.currency)}
                        </td>
                        <td className="py-1.5 px-2 text-right font-mono border border-slate-300">
                          {formatMoney(o.taxTotal, shop.currency)}
                        </td>
                        <td className="py-1.5 px-2 text-right font-mono font-bold border border-slate-300">
                          {formatMoney(o.grandTotal, shop.currency)}
                        </td>
                        <td className="py-1.5 px-2 font-mono border border-slate-300">
                          {o.payments.length > 0
                            ? o.payments.map((p) => p.method.toUpperCase()).join('+')
                            : 'OPEN'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {/* SHEET 3: SHIFTS & EXPENSES */}
            {activeSheet === 'shifts' && (
              <div className="space-y-5 text-xs">
                <div>
                  <div className="bg-[#1E40AF] text-white font-bold px-3 py-1.5 text-[11px]">
                    1. Cash Register Shifts
                  </div>
                  <table className="w-full border-collapse border border-slate-300">
                    <thead>
                      <tr className="bg-[#1E293B] text-white text-[11px]">
                        <th className="py-1.5 px-2.5 text-left border border-slate-600">Opened By</th>
                        <th className="py-1.5 px-2.5 text-center border border-slate-600">Status</th>
                        <th className="py-1.5 px-2.5 text-right border border-slate-600">Float</th>
                        <th className="py-1.5 px-2.5 text-right border border-slate-600">Gross Sales</th>
                        <th className="py-1.5 px-2.5 text-right border border-slate-600">Expected Drawer</th>
                      </tr>
                    </thead>
                    <tbody>
                      {shifts.map((sh, i) => {
                        const fin = computeShiftFinancials(sh, orders, expenses);
                        return (
                          <tr key={sh.id} className={i % 2 === 1 ? 'bg-slate-50' : ''}>
                            <td className="py-1.5 px-2.5 border border-slate-300 font-medium">
                              {sh.openedByName} · {new Date(sh.openedAt).toLocaleDateString()}
                            </td>
                            <td className="py-1.5 px-2.5 text-center font-bold uppercase border border-slate-300">
                              {sh.status}
                            </td>
                            <td className="py-1.5 px-2.5 text-right font-mono border border-slate-300">
                              {formatMoney(sh.openingFloat, shop.currency)}
                            </td>
                            <td className="py-1.5 px-2.5 text-right font-mono border border-slate-300">
                              {formatMoney(fin.grossSales, shop.currency)}
                            </td>
                            <td className="py-1.5 px-2.5 text-right font-mono font-bold border border-slate-300">
                              {formatMoney(fin.expectedDrawerCash, shop.currency)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                <div>
                  <div className="bg-[#1E40AF] text-white font-bold px-3 py-1.5 text-[11px]">
                    2. Operational Expenses
                  </div>
                  <table className="w-full border-collapse border border-slate-300">
                    <thead>
                      <tr className="bg-[#1E293B] text-white text-[11px]">
                        <th className="py-1.5 px-2.5 text-left border border-slate-600">Description</th>
                        <th className="py-1.5 px-2.5 text-left border border-slate-600">Category</th>
                        <th className="py-1.5 px-2.5 text-left border border-slate-600">Source</th>
                        <th className="py-1.5 px-2.5 text-right border border-slate-600">Amount</th>
                      </tr>
                    </thead>
                    <tbody>
                      {expenses.map((ex, i) => (
                        <tr key={ex.id} className={i % 2 === 1 ? 'bg-slate-50' : ''}>
                          <td className="py-1.5 px-2.5 border border-slate-300 font-medium">
                            {ex.description}
                          </td>
                          <td className="py-1.5 px-2.5 border border-slate-300">{ex.category}</td>
                          <td className="py-1.5 px-2.5 border border-slate-300">
                            {ex.paidFromDrawer ? 'Cash Drawer' : 'Owner / Bank'}
                          </td>
                          <td className="py-1.5 px-2.5 text-right font-mono font-bold border border-slate-300">
                            {formatMoney(ex.amount, shop.currency)}
                          </td>
                        </tr>
                      ))}
                      <tr className="bg-blue-50 font-bold">
                        <td colSpan={3} className="py-1.5 px-2.5 border border-slate-300">
                          TOTAL EXPENSES
                        </td>
                        <td className="py-1.5 px-2.5 text-right font-mono border border-slate-300 text-rose-800">
                          {formatMoney(totalExpenses, shop.currency)}
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* SHEET 4: INVENTORY VALUATION */}
            {activeSheet === 'inventory' && (
              <div className="text-xs">
                <table className="w-full border-collapse border border-slate-300">
                  <thead>
                    <tr className="bg-[#1E293B] text-white text-[11px]">
                      <th className="py-2 px-2.5 text-left border border-slate-600">SKU</th>
                      <th className="py-2 px-2.5 text-left border border-slate-600">Item Name</th>
                      <th className="py-2 px-2.5 text-left border border-slate-600">Category</th>
                      <th className="py-2 px-2.5 text-right border border-slate-600">Unit Price</th>
                      <th className="py-2 px-2.5 text-right border border-slate-600">Stock Qty</th>
                      <th className="py-2 px-2.5 text-right border border-slate-600">Stock Value</th>
                    </tr>
                  </thead>
                  <tbody>
                    {menuItems.map((m, idx) => {
                      const cat = categories.find((c) => c.id === m.categoryId)?.name || 'General';
                      const val = m.trackStock ? roundMoney(m.price * m.stockQty) : 0;
                      return (
                        <tr key={m.id} className={idx % 2 === 1 ? 'bg-slate-50' : ''}>
                          <td className="py-1.5 px-2.5 font-mono border border-slate-300">{m.sku}</td>
                          <td className="py-1.5 px-2.5 font-semibold border border-slate-300">{m.name}</td>
                          <td className="py-1.5 px-2.5 border border-slate-300">{cat}</td>
                          <td className="py-1.5 px-2.5 text-right font-mono border border-slate-300">
                            {formatMoney(m.price, shop.currency)}
                          </td>
                          <td className="py-1.5 px-2.5 text-right font-mono border border-slate-300">
                            {m.trackStock ? m.stockQty : '—'}
                          </td>
                          <td className="py-1.5 px-2.5 text-right font-mono font-bold border border-slate-300">
                            {formatMoney(val, shop.currency)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            {/* SHEET 5: DELIVERY & RIDERS ANALYTICS */}
            {activeSheet === 'delivery' && (
              <div className="space-y-5 text-xs">
                <div>
                  <div className="bg-[#1E40AF] text-white font-bold px-3 py-1.5 text-[11px]">
                    1. Delivery Operations Overview
                  </div>
                  <table className="w-full border-collapse border border-slate-300">
                    <tbody>
                      <tr>
                        <td className="py-1.5 px-2.5 border border-slate-300 font-semibold">Total Delivery Orders</td>
                        <td className="py-1.5 px-2.5 border border-slate-300 font-mono font-bold text-right">
                          {deliveryAnalytics.totalOrders} ({deliveryAnalytics.settledCount} settled / {deliveryAnalytics.activeCount} active)
                        </td>
                        <td className="py-1.5 px-2.5 border border-slate-300 font-semibold">Gross Delivery Sales</td>
                        <td className="py-1.5 px-2.5 border border-slate-300 font-mono font-bold text-right">
                          {formatMoney(deliveryAnalytics.grossSales, shop.currency)}
                        </td>
                      </tr>
                      <tr className="bg-slate-50">
                        <td className="py-1.5 px-2.5 border border-slate-300 font-semibold">Delivery Charges Collected</td>
                        <td className="py-1.5 px-2.5 border border-slate-300 font-mono font-bold text-right">
                          {formatMoney(deliveryAnalytics.totalDeliveryFees, shop.currency)}
                        </td>
                        <td className="py-1.5 px-2.5 border border-slate-300 font-semibold">Avg Delivery Ticket</td>
                        <td className="py-1.5 px-2.5 border border-slate-300 font-mono font-bold text-right">
                          {formatMoney(deliveryAnalytics.avgTicket, shop.currency)}
                        </td>
                      </tr>
                      <tr>
                        <td className="py-1.5 px-2.5 border border-slate-300 font-semibold">Cash Collected (COD)</td>
                        <td className="py-1.5 px-2.5 border border-slate-300 font-mono font-bold text-right">
                          {formatMoney(deliveryAnalytics.cashCollected, shop.currency)}
                        </td>
                        <td className="py-1.5 px-2.5 border border-slate-300 font-semibold">Digital / Open COD Due</td>
                        <td className="py-1.5 px-2.5 border border-slate-300 font-mono font-bold text-right">
                          {formatMoney(deliveryAnalytics.digitalCollected, shop.currency)} / {formatMoney(deliveryAnalytics.pendingCodTotal, shop.currency)}
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>

                <div>
                  <div className="bg-[#1E40AF] text-white font-bold px-3 py-1.5 text-[11px]">
                    2. Delivery Boy / Rider Performance Breakdown
                  </div>
                  <table className="w-full border-collapse border border-slate-300">
                    <thead>
                      <tr className="bg-[#1E293B] text-white text-[11px]">
                        <th className="py-1.5 px-2.5 text-left border border-slate-600">Delivery Boy</th>
                        <th className="py-1.5 px-2.5 text-left border border-slate-600">Order Numbers</th>
                        <th className="py-1.5 px-2.5 text-right border border-slate-600">Deliveries</th>
                        <th className="py-1.5 px-2.5 text-center border border-slate-600">Pend / Out / Done</th>
                        <th className="py-1.5 px-2.5 text-right border border-slate-600">Deliv Fees</th>
                        <th className="py-1.5 px-2.5 text-right border border-slate-600">Cash (COD)</th>
                        <th className="py-1.5 px-2.5 text-right border border-slate-600">Digital</th>
                        <th className="py-1.5 px-2.5 text-right border border-slate-600">Total Sales</th>
                      </tr>
                    </thead>
                    <tbody>
                      {deliveryAnalytics.riders.length === 0 ? (
                        <tr>
                          <td colSpan={8} className="py-4 text-center text-slate-500 border border-slate-300">
                            No delivery orders in selected period.
                          </td>
                        </tr>
                      ) : (
                        <>
                          {deliveryAnalytics.riders.map((r, i) => (
                            <tr key={r.riderName} className={i % 2 === 1 ? 'bg-slate-50' : ''}>
                              <td className="py-1.5 px-2.5 border border-slate-300 font-bold">{r.riderName}</td>
                              <td className="py-1.5 px-2.5 border border-slate-300 font-mono text-[10px] text-slate-700 max-w-[200px]">
                                {r.orderNumbers.length > 0 ? r.orderNumbers.join(', ') : '—'}
                              </td>
                              <td className="py-1.5 px-2.5 border border-slate-300 text-right font-mono font-bold">
                                {r.totalDeliveries}
                              </td>
                              <td className="py-1.5 px-2.5 border border-slate-300 text-center font-mono">
                                {r.pendingCount} / {r.outForDeliveryCount} / {r.deliveredCount}
                              </td>
                              <td className="py-1.5 px-2.5 border border-slate-300 text-right font-mono">
                                {formatMoney(r.totalDeliveryCharges, shop.currency)}
                              </td>
                              <td className="py-1.5 px-2.5 border border-slate-300 text-right font-mono">
                                {formatMoney(r.cashCollected, shop.currency)}
                              </td>
                              <td className="py-1.5 px-2.5 border border-slate-300 text-right font-mono">
                                {formatMoney(r.digitalCollected, shop.currency)}
                              </td>
                              <td className="py-1.5 px-2.5 border border-slate-300 text-right font-mono font-bold">
                                {formatMoney(r.totalSales, shop.currency)}
                              </td>
                            </tr>
                          ))}
                          <tr className="bg-blue-50 font-bold">
                            <td className="py-1.5 px-2.5 border border-slate-300">TOTAL</td>
                            <td className="py-1.5 px-2.5 border border-slate-300 font-mono text-[10px]">
                              {deliveryAnalytics.totalOrders} orders
                            </td>
                            <td className="py-1.5 px-2.5 border border-slate-300 text-right font-mono">
                              {deliveryAnalytics.totalOrders}
                            </td>
                            <td className="py-1.5 px-2.5 border border-slate-300 text-center font-mono">
                              {deliveryAnalytics.pendingCount} / {deliveryAnalytics.outForDeliveryCount} / {deliveryAnalytics.deliveredCount}
                            </td>
                            <td className="py-1.5 px-2.5 border border-slate-300 text-right font-mono">
                              {formatMoney(deliveryAnalytics.totalDeliveryFees, shop.currency)}
                            </td>
                            <td className="py-1.5 px-2.5 border border-slate-300 text-right font-mono">
                              {formatMoney(deliveryAnalytics.cashCollected, shop.currency)}
                            </td>
                            <td className="py-1.5 px-2.5 border border-slate-300 text-right font-mono">
                              {formatMoney(deliveryAnalytics.digitalCollected, shop.currency)}
                            </td>
                            <td className="py-1.5 px-2.5 border border-slate-300 text-right font-mono">
                              {formatMoney(deliveryAnalytics.grossSales, shop.currency)}
                            </td>
                          </tr>
                        </>
                      )}
                    </tbody>
                  </table>
                </div>

                <div>
                  <div className="bg-[#1E40AF] text-white font-bold px-3 py-1.5 text-[11px]">
                    3. Delivery Orders Dispatch Log ({deliveryAnalytics.orders.length})
                  </div>
                  <table className="w-full border-collapse border border-slate-300 text-[10.5px]">
                    <thead>
                      <tr className="bg-[#1E293B] text-white">
                        <th className="py-1.5 px-2 text-left border border-slate-600">Order #</th>
                        <th className="py-1.5 px-2 text-left border border-slate-600">Customer &amp; Phone</th>
                        <th className="py-1.5 px-2 text-left border border-slate-600">Zone / Address</th>
                        <th className="py-1.5 px-2 text-left border border-slate-600">Rider</th>
                        <th className="py-1.5 px-2 text-center border border-slate-600">Status</th>
                        <th className="py-1.5 px-2 text-right border border-slate-600">Deliv Fee</th>
                        <th className="py-1.5 px-2 text-right border border-slate-600">Total</th>
                      </tr>
                    </thead>
                    <tbody>
                      {deliveryAnalytics.orders.map((ord, idx) => (
                        <tr key={ord.id} className={idx % 2 === 1 ? 'bg-slate-50' : ''}>
                          <td className="py-1.5 px-2 font-mono font-bold border border-slate-300">
                            {ord.orderNumber} #{String(ord.tokenNumber).padStart(3, '0')}
                          </td>
                          <td className="py-1.5 px-2 border border-slate-300">
                            {ord.deliveryInfo?.customerName || ord.customerName || 'Guest'}
                            {(ord.deliveryInfo?.phone || ord.customerPhone) ? ` · ${ord.deliveryInfo?.phone || ord.customerPhone}` : ''}
                          </td>
                          <td className="py-1.5 px-2 border border-slate-300">
                            {[ord.deliveryInfo?.zone, ord.deliveryInfo?.address].filter(Boolean).join(' · ') || '—'}
                          </td>
                          <td className="py-1.5 px-2 border border-slate-300 font-semibold">
                            {ord.deliveryInfo?.riderName || 'Unassigned'}
                          </td>
                          <td className="py-1.5 px-2 border border-slate-300 text-center uppercase font-bold">
                            {(ord.deliveryInfo?.dispatchStatus || (ord.status === 'settled' ? 'delivered' : 'pending')).replace(/_/g, ' ')}
                          </td>
                          <td className="py-1.5 px-2 border border-slate-300 text-right font-mono">
                            {formatMoney(ord.deliveryFeeAmount || 0, shop.currency)}
                          </td>
                          <td className="py-1.5 px-2 border border-slate-300 text-right font-mono font-bold">
                            {formatMoney(ord.grandTotal, shop.currency)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
            <div className="pt-3 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono text-slate-500">
              <span>
                {(shop.websiteCustomDomain || shop.website)
                  ? `Shop Website: ${shop.websiteCustomDomain || shop.website}`
                  : `Shop ID: ${shop.shop_id}`}
              </span>
              <span className="font-bold text-slate-700 uppercase">
                Partner: {shop.billPartnerDomain || 'trivoxsolutions.online'}
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
