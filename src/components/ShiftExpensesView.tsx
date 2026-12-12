import React, { useMemo, useState } from 'react';
import { Banknote, Calculator, FileSpreadsheet, KeyRound, Plus, Printer, ReceiptText, TrendingDown, TrendingUp, X } from 'lucide-react';
import type { ExpenseCategory, ExpenseEntry, Order, PrinterSettings, ShiftSession, ShopConfig } from '../types/pos';
import { computeShiftFinancials, formatMoney, roundMoney } from '../core/posEngine';
import { exportShiftZWorkbook } from '../services/excelExportService';
import { dispatchCashDrawerKick } from '../services/printerService';
import { playPosBeep } from '../services/soundService';

interface ShiftExpensesViewProps {
  shop: ShopConfig;
  shifts: ShiftSession[];
  orders: Order[];
  expenses: ExpenseEntry[];
  printers?: PrinterSettings;
  onOpenShift: (openingFloat: number) => void;
  onCloseShift: (shiftId: string, countedCash: number, expectedCash: number) => void;
  onAddCashPayout: (shiftId: string, amount: number) => void;
  onAddExpense: (payload: {
    category: ExpenseCategory;
    description: string;
    amount: number;
    paidFromDrawer: boolean;
  }) => void;
}

const EXPENSE_CATEGORIES: ExpenseCategory[] = [
  'Raw Materials',
  'Gas/Fuel',
  'Packaging',
  'Staff',
  'Utilities',
];

export const ShiftExpensesView: React.FC<ShiftExpensesViewProps> = ({
  shop,
  shifts,
  orders,
  expenses,
  printers,
  onOpenShift,
  onCloseShift,
  onAddCashPayout,
  onAddExpense,
}) => {
  const activeShift = shifts.find((s) => s.status === 'open') || shifts[0];
  const [openingFloatInput, setOpeningFloatInput] = useState('15000');
  const [countedCashInput, setCountedCashInput] = useState('');
  const [payoutInput, setPayoutInput] = useState('');

  const [expCategory, setExpCategory] = useState<ExpenseCategory>('Raw Materials');
  const [expDesc, setExpDesc] = useState('');
  const [expAmount, setExpAmount] = useState('');
  const [expFromDrawer, setExpFromDrawer] = useState(true);
  const [showZReport, setShowZReport] = useState(false);
  const [drawerMsg, setDrawerMsg] = useState('');

  const financials = useMemo(() => {
    if (!activeShift) return null;
    return computeShiftFinancials(activeShift, orders, expenses);
  }, [activeShift, orders, expenses]);

  const countedCashNum = Number(countedCashInput) || 0;
  const liveVariance =
    financials && countedCashInput !== ''
      ? roundMoney(countedCashNum - financials.expectedDrawerCash)
      : 0;

  return (
    <div className="flex-1 min-h-0 overflow-y-auto pos-scroll p-5 space-y-5">
      {/* Top KPI Row: Gross Sales - Expenses = Net Profit */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="glass-bubble-panel rounded-[22px] p-4">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500 dark:text-slate-400">
            <span>Gross Sales (Shift)</span>
            <TrendingUp className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
          </div>
          <div className="mt-2 font-mono text-2xl font-extrabold text-slate-900 dark:text-white">
            {formatMoney(financials?.grossSales || 0, shop.currency)}
          </div>
          <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            {financials?.settledOrderCount || 0} settled · {financials?.voidedOrderCount || 0} voided
          </div>
        </div>

        <div className="glass-bubble-panel rounded-[22px] p-4">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500 dark:text-slate-400">
            <span>Operational Expenses</span>
            <TrendingDown className="h-4 w-4 text-rose-600 dark:text-rose-400" />
          </div>
          <div className="mt-2 font-mono text-2xl font-extrabold text-rose-700 dark:text-rose-400">
            {formatMoney(financials?.totalExpenses || 0, shop.currency)}
          </div>
          <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Drawer cash: {formatMoney(financials?.drawerExpenses || 0, shop.currency)}
          </div>
        </div>

        <div className="glass-bubble-panel rounded-[22px] p-4">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500 dark:text-slate-400">
            <span>Net Profit (Sales − Expenses)</span>
            <Calculator className="h-4 w-4 text-blue-600 dark:text-blue-400" />
          </div>
          <div className="mt-2 font-mono text-2xl font-extrabold text-blue-700 dark:text-blue-400">
            {formatMoney(financials?.netProfit || 0, shop.currency)}
          </div>
          <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Tax collected: {formatMoney(financials?.taxCollected || 0, shop.currency)}
          </div>
        </div>

        <div className="glass-bubble-panel rounded-[22px] p-4">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500 dark:text-slate-400">
            <span>Expected Drawer Cash</span>
            <Banknote className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
          </div>
          <div className="mt-2 font-mono text-2xl font-extrabold text-emerald-700 dark:text-emerald-400">
            {formatMoney(financials?.expectedDrawerCash || 0, shop.currency)}
          </div>
          <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Float: {formatMoney(activeShift?.openingFloat || 0, shop.currency)}
          </div>
        </div>
      </div>

      {/* Main Split: Shift Control & Expense Logger */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Left: Shift Register Control */}
        <section className="lg:col-span-6 glass-bubble-panel rounded-[24px] p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/70 dark:border-slate-800 pb-3">
            <div>
              <h2 className="text-base font-extrabold text-slate-900 dark:text-white">
                Cash Register &amp; Shift Control
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {activeShift?.status === 'open'
                  ? `Open since ${new Date(activeShift.openedAt).toLocaleTimeString()} · ${activeShift.openedByName}`
                  : 'No active shift open'}
              </p>
            </div>
            {activeShift && financials && (
              <div className="flex flex-wrap items-center gap-2">
                {printers && (
                  <button
                    type="button"
                    onClick={async () => {
                      playPosBeep('tap');
                      const res = await dispatchCashDrawerKick(
                        printers.customerPrinter,
                        printers.cashDrawer?.pin ?? 2
                      );
                      setDrawerMsg(res.message);
                      setTimeout(() => setDrawerMsg(''), 4000);
                    }}
                    className="h-10 px-3.5 rounded-full btn-3d-amber text-xs font-bold flex items-center gap-1.5 whitespace-nowrap"
                    title="Send ESC/POS cash drawer kick pulse to counter thermal printer"
                  >
                    <KeyRound className="h-3.5 w-3.5" />
                    <span>Open Drawer</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    playPosBeep('add');
                    exportShiftZWorkbook({
                      shop,
                      shift: activeShift,
                      financials,
                      expenses,
                    });
                  }}
                  className="h-10 px-3.5 rounded-full btn-3d-emerald text-xs font-bold flex items-center gap-1.5 whitespace-nowrap"
                >
                  <FileSpreadsheet className="h-3.5 w-3.5" />
                  <span>Excel (A4)</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    playPosBeep('tap');
                    setShowZReport(true);
                  }}
                  className="h-10 px-3.5 rounded-full btn-3d-surface text-xs font-bold flex items-center gap-1.5 whitespace-nowrap"
                >
                  <ReceiptText className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                  <span>80mm Z-Report</span>
                </button>
              </div>
            )}
          </div>

          {drawerMsg && (
            <div className="rounded-xl border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/50 px-3 py-2 text-[11px] font-semibold text-amber-800 dark:text-amber-200">
              {drawerMsg}
            </div>
          )}

          {!activeShift || activeShift.status === 'closed' ? (
            <div className="space-y-3 pt-2">
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                Opening Cash Float ({shop.currency})
              </label>
              <div className="flex gap-2">
                <input
                  type="number"
                  min="0"
                  value={openingFloatInput}
                  onChange={(e) => setOpeningFloatInput(e.target.value)}
                  className="flex-1 h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 font-mono text-sm font-bold text-slate-900 dark:text-white"
                />
                <button
                  type="button"
                  onClick={() => {
                    playPosBeep('add');
                    onOpenShift(Math.max(0, Number(openingFloatInput) || 0));
                  }}
                  className="h-11 px-5 rounded-full btn-3d-primary text-xs font-bold"
                >
                  Open New Shift
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                  <div className="text-slate-500 dark:text-slate-400">Cash Sales</div>
                  <div className="font-mono font-bold text-slate-900 dark:text-white mt-0.5">
                    {formatMoney(financials?.cashSales || 0, shop.currency)}
                  </div>
                </div>
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                  <div className="text-slate-500 dark:text-slate-400">Card Sales</div>
                  <div className="font-mono font-bold text-slate-900 dark:text-white mt-0.5">
                    {formatMoney(financials?.cardSales || 0, shop.currency)}
                  </div>
                </div>
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                  <div className="text-slate-500 dark:text-slate-400">Bank Transfer</div>
                  <div className="font-mono font-bold text-slate-900 dark:text-white mt-0.5">
                    {formatMoney(financials?.bankSales || 0, shop.currency)}
                  </div>
                </div>
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                  <div className="text-slate-500 dark:text-slate-400">Online / Raast</div>
                  <div className="font-mono font-bold text-slate-900 dark:text-white mt-0.5">
                    {formatMoney(financials?.onlineSales || 0, shop.currency)}
                  </div>
                </div>
              </div>

              {/* Record Cash Payout */}
              <div className="pt-2 border-t border-slate-100 dark:border-slate-800">
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                  Drawer Cash Payout (Petty Drop)
                </label>
                <div className="flex gap-2">
                  <input
                    type="number"
                    min="0"
                    placeholder="Amount"
                    value={payoutInput}
                    onChange={(e) => setPayoutInput(e.target.value)}
                    className="flex-1 h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 font-mono text-sm text-slate-900 dark:text-white"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const amt = Number(payoutInput) || 0;
                      if (amt > 0) {
                        playPosBeep('tap');
                        onAddCashPayout(activeShift.id, amt);
                        setPayoutInput('');
                      }
                    }}
                    className="h-11 px-4 rounded-full btn-3d-surface text-xs font-bold"
                  >
                    Record Payout
                  </button>
                </div>
              </div>

              {/* Close Shift Reconciliation */}
              <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2.5">
                <label
                  htmlFor="counted-cash-input"
                  className="block text-xs font-bold text-slate-800 dark:text-slate-200"
                >
                  Close Shift · Actual Counted Drawer Cash ({shop.currency})
                </label>
                <div className="flex gap-2">
                  <input
                    id="counted-cash-input"
                    type="number"
                    min="0"
                    placeholder="Enter physical cash counted"
                    value={countedCashInput}
                    onChange={(e) => setCountedCashInput(e.target.value)}
                    className="flex-1 h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 font-mono text-sm font-bold text-slate-900 dark:text-white"
                  />
                  <button
                    type="button"
                    disabled={countedCashInput === ''}
                    onClick={() => {
                      if (financials) {
                        playPosBeep('settle');
                        onCloseShift(activeShift.id, countedCashNum, financials.expectedDrawerCash);
                        setCountedCashInput('');
                        setShowZReport(true);
                      }
                    }}
                    className="h-11 px-5 rounded-full btn-3d-dark text-xs font-bold"
                  >
                    Close Shift
                  </button>
                </div>
                {countedCashInput !== '' && (
                  <div className="text-xs font-mono font-semibold">
                    Variance:{' '}
                    <span
                      className={
                        liveVariance < 0
                          ? 'text-rose-600 dark:text-rose-400'
                          : 'text-emerald-700 dark:text-emerald-400'
                      }
                    >
                      {liveVariance >= 0 ? '+' : ''}
                      {formatMoney(liveVariance, shop.currency)}
                    </span>
                  </div>
                )}
              </div>
            </div>
          )}
        </section>

        {/* Right: Operational Expense Tracker */}
        <section className="lg:col-span-6 glass-bubble-panel rounded-[24px] p-5 flex flex-col space-y-4">
          <div className="border-b border-slate-200/70 dark:border-slate-800 pb-3">
            <h2 className="text-base font-extrabold text-slate-900 dark:text-white">
              Operational Expense Tracker
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Logs daily shop expenses and updates Net Profit &amp; Drawer Cash in real time
            </p>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              const amt = Number(expAmount) || 0;
              if (!expDesc.trim() || amt <= 0) return;
              playPosBeep('add');
              onAddExpense({
                category: expCategory,
                description: expDesc.trim(),
                amount: amt,
                paidFromDrawer: expFromDrawer,
              });
              setExpDesc('');
              setExpAmount('');
            }}
            className="grid grid-cols-1 sm:grid-cols-12 gap-2.5"
          >
            <select
              aria-label="Expense Category"
              value={expCategory}
              onChange={(e) => setExpCategory(e.target.value as ExpenseCategory)}
              className="sm:col-span-4 h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs font-semibold text-slate-900 dark:text-white"
            >
              {EXPENSE_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
            <input
              type="text"
              required
              aria-label="Expense Description"
              placeholder="Expense description (e.g. Cooking oil)"
              value={expDesc}
              onChange={(e) => setExpDesc(e.target.value)}
              className="sm:col-span-5 h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs text-slate-900 dark:text-white"
            />
            <input
              type="number"
              required
              min="1"
              aria-label="Expense Amount"
              placeholder="Amount"
              value={expAmount}
              onChange={(e) => setExpAmount(e.target.value)}
              className="sm:col-span-3 h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 font-mono text-xs font-bold text-slate-900 dark:text-white"
            />
            <label className="sm:col-span-8 flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
              <input
                type="checkbox"
                checked={expFromDrawer}
                onChange={(e) => setExpFromDrawer(e.target.checked)}
                className="h-4 w-4 rounded"
              />
              <span>Paid from Counter Cash Drawer</span>
            </label>
            <button
              type="submit"
              className="sm:col-span-4 h-11 rounded-full btn-3d-primary text-xs font-bold"
            >
              <Plus className="h-4 w-4" />
              <span>Log Expense</span>
            </button>
          </form>

          <div className="flex-1 max-h-64 overflow-y-auto pos-scroll divide-y divide-slate-100 dark:divide-slate-800 border-t border-slate-100 dark:border-slate-800">
            {expenses.map((exp) => (
              <div key={exp.id} className="py-2.5 flex items-center justify-between text-xs">
                <div>
                  <div className="font-semibold text-slate-900 dark:text-white">{exp.description}</div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    {exp.category} · {exp.paidFromDrawer ? 'Cash Drawer' : 'Owner / Bank'} ·{' '}
                    {exp.recordedBy}
                  </div>
                </div>
                <span className="font-mono font-bold text-rose-700 dark:text-rose-400">
                  -{formatMoney(exp.amount, shop.currency)}
                </span>
              </div>
            ))}
          </div>
        </section>
      </div>

      {/* 80mm Shift Z-Report Modal */}
      {showZReport && activeShift && financials && (
        <div className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-md flex items-center justify-center p-4">
          <div className="glass-bubble-panel rounded-[28px] w-full max-w-md max-h-[92vh] flex flex-col p-5 shadow-2xl space-y-4">
            <div className="flex items-center justify-between shrink-0">
              <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">80mm Shift Z-Report</h3>
              <button
                type="button"
                onClick={() => setShowZReport(false)}
                className="h-9 w-9 rounded-full btn-3d-surface flex items-center justify-center"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto pos-scroll flex justify-center bg-slate-100/80 dark:bg-slate-950/40 p-3 rounded-2xl">
              <div
                id="thermal-print-area"
                data-paper-width="80mm"
                className="w-[340px] bg-white text-slate-950 border border-slate-300 shadow-md p-5 font-mono text-[10.5px] leading-[1.45] tabular-nums space-y-1.5"
              >
                <div className="border-t-2 border-b-[1.5px] border-slate-950 py-2.5 text-center space-y-0.5">
                  <div className="font-black text-[14px] tracking-wide">{shop.name.toUpperCase()}</div>
                  <div className="text-[9.5px] text-slate-700">{shop.branch} · {shop.city}</div>
                  <div className="mt-1 inline-block px-2 py-0.5 bg-slate-950 text-white text-[9.5px] font-extrabold uppercase tracking-wider rounded">
                    SHIFT Z-REPORT · {shop.shop_id}
                  </div>
                </div>

                <div className="py-1.5 border-b border-dashed border-slate-400 text-[10px] space-y-0.5">
                  <div className="flex justify-between">
                    <span className="text-slate-600">Cashier:</span>
                    <span className="font-bold">{activeShift.openedByName}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-600">Status:</span>
                    <span className="font-extrabold uppercase">{activeShift.status}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-600">Printed:</span>
                    <span>{new Date().toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</span>
                  </div>
                </div>

                <div className="space-y-1">
                  <div className="flex justify-between">
                    <span>Settled Orders</span>
                    <span className="font-bold">{financials.settledOrderCount}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Gross Sales</span>
                    <span className="font-bold">{formatMoney(financials.grossSales, shop.currency)}</span>
                  </div>
                  <div className="flex justify-between text-slate-700">
                    <span>Cash Sales</span>
                    <span>{formatMoney(financials.cashSales, shop.currency)}</span>
                  </div>
                  <div className="flex justify-between text-slate-700">
                    <span>Card / POS Sales</span>
                    <span>{formatMoney(financials.cardSales, shop.currency)}</span>
                  </div>
                  <div className="flex justify-between text-slate-700">
                    <span>Bank Transfer</span>
                    <span>{formatMoney(financials.bankSales, shop.currency)}</span>
                  </div>
                  <div className="flex justify-between text-slate-700">
                    <span>Online / Raast</span>
                    <span>{formatMoney(financials.onlineSales, shop.currency)}</span>
                  </div>
                  <div className="flex justify-between text-slate-700">
                    <span>Expenses</span>
                    <span>-{formatMoney(financials.totalExpenses, shop.currency)}</span>
                  </div>
                  <div className="my-1.5 py-1.5 border-y-2 border-slate-950 flex justify-between font-black text-[12px]">
                    <span>NET PROFIT</span>
                    <span>{formatMoney(financials.netProfit, shop.currency)}</span>
                  </div>
                </div>

                <div className="pt-1 space-y-1">
                  <div className="flex justify-between">
                    <span>Opening Float</span>
                    <span>{formatMoney(activeShift.openingFloat, shop.currency)}</span>
                  </div>
                  <div className="flex justify-between font-extrabold">
                    <span>Expected Drawer</span>
                    <span>{formatMoney(financials.expectedDrawerCash, shop.currency)}</span>
                  </div>
                  {activeShift.countedCash !== undefined && (
                    <>
                      <div className="flex justify-between">
                        <span>Counted Cash</span>
                        <span>{formatMoney(activeShift.countedCash, shop.currency)}</span>
                      </div>
                      <div className="flex justify-between font-extrabold border-t border-dotted border-slate-400 pt-1">
                        <span>Variance</span>
                        <span>{formatMoney(activeShift.variance || 0, shop.currency)}</span>
                      </div>
                    </>
                  )}
                </div>

                <div className="pt-2 border-t border-dashed border-slate-400 text-center text-[9px] font-bold uppercase text-slate-600">
                  Partner: {shop.billPartnerDomain || 'trivoxsolutions.online'}
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                playPosBeep('tap');
                window.print();
              }}
              className="h-11 w-full rounded-full btn-3d-dark text-xs font-bold shrink-0"
            >
              <Printer className="h-4 w-4" />
              <span>Print 80mm Z-Report</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
