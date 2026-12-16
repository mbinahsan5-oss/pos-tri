import React, { useMemo, useState } from 'react';
import {
  ArrowDownLeft,
  ArrowUpRight,
  Banknote,
  Calculator,
  Coins,
  FileSpreadsheet,
  History,
  KeyRound,
  Plus,
  Printer,
  ReceiptText,
  TrendingDown,
  TrendingUp,
  X,
} from 'lucide-react';
import type {
  ExpenseCategory,
  ExpenseEntry,
  Order,
  PrinterSettings,
  ShiftClosingSummary,
  ShiftOpeningPayments,
  ShiftSession,
  ShopConfig,
} from '../types/pos';
import {
  computeShiftFinancials,
  formatMoney,
  formatShiftZReportText,
  getBusinessDateKey,
  getBusinessDayWindowLabel,
  roundMoney,
} from '../core/posEngine';
import { exportShiftZWorkbook } from '../services/excelExportService';
import { dispatchCashDrawerKick, dispatchThermalPrintJob } from '../services/printerService';
import { playPosBeep } from '../services/soundService';

interface ShiftExpensesViewProps {
  shop: ShopConfig;
  shifts: ShiftSession[];
  orders: Order[];
  expenses: ExpenseEntry[];
  printers?: PrinterSettings;
  onOpenShift: (
    openingFloat: number,
    openingPayments?: ShiftOpeningPayments,
    openingNote?: string,
    meta?: { shiftLabel?: string; registerName?: string }
  ) => void;
  onCloseShift: (
    shiftId: string,
    countedCash: number,
    expectedCash: number,
    summary?: { totalRevenue: number; closingSummary: ShiftClosingSummary; closingNote?: string }
  ) => void;
  onAddCashPayout: (shiftId: string, amount: number) => void;
  onAddCashMovement?: (
    shiftId: string,
    movement: { type: 'in' | 'out'; amount: number; reason: string }
  ) => void;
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

const SHIFT_PRESET_LABELS = ['Morning Shift', 'Evening Shift', 'Night Shift', 'Full Day'] as const;
const DENOMINATIONS = [5000, 1000, 500, 100, 50, 20, 10] as const;

export const ShiftExpensesView: React.FC<ShiftExpensesViewProps> = ({
  shop,
  shifts,
  orders,
  expenses,
  printers,
  onOpenShift,
  onCloseShift,
  onAddCashPayout,
  onAddCashMovement,
  onAddExpense,
}) => {
  const openShift = shifts.find((s) => s.status === 'open');
  const activeShift = openShift || shifts[0];
  const lastClosedShift = shifts.find((s) => s.status === 'closed');

  const [openingFloatInput, setOpeningFloatInput] = useState(() =>
    String(lastClosedShift?.countedCash ?? 15000)
  );
  const [openingBankInput, setOpeningBankInput] = useState('0');
  const [openingCardInput, setOpeningCardInput] = useState('0');
  const [openingOnlineInput, setOpeningOnlineInput] = useState('0');
  const [openingNoteInput, setOpeningNoteInput] = useState('');
  const [shiftLabelInput, setShiftLabelInput] = useState<string>('Full Day');
  const [registerNameInput, setRegisterNameInput] = useState<string>('Counter 1');
  const [showOpenDenom, setShowOpenDenom] = useState(false);
  const [openDenomCounts, setOpenDenomCounts] = useState<Record<number, number>>({});
  const [openCoinsInput, setOpenCoinsInput] = useState('0');

  const [countedCashInput, setCountedCashInput] = useState('');
  const [closingNoteInput, setClosingNoteInput] = useState('');
  const [showCloseDenom, setShowCloseDenom] = useState(false);
  const [closeDenomCounts, setCloseDenomCounts] = useState<Record<number, number>>({});
  const [closeCoinsInput, setCloseCoinsInput] = useState('0');
  const [autoPrintOnClose, setAutoPrintOnClose] = useState(true);

  const [movementType, setMovementType] = useState<'out' | 'in'>('out');
  const [movementAmountInput, setMovementAmountInput] = useState('');
  const [movementReasonInput, setMovementReasonInput] = useState('');

  const [expCategory, setExpCategory] = useState<ExpenseCategory>('Raw Materials');
  const [expDesc, setExpDesc] = useState('');
  const [expAmount, setExpAmount] = useState('');
  const [expFromDrawer, setExpFromDrawer] = useState(true);
  const [zReportShiftId, setZReportShiftId] = useState<string | null>(null);
  const [drawerMsg, setDrawerMsg] = useState('');
  const [zPrintStatus, setZPrintStatus] = useState('');

  const financials = useMemo(() => {
    if (!activeShift) return null;
    return computeShiftFinancials(activeShift, orders, expenses);
  }, [activeShift, orders, expenses]);

  const zReportTarget = useMemo(() => {
    if (!zReportShiftId) return null;
    const targetShift = shifts.find((s) => s.id === zReportShiftId) || activeShift;
    if (!targetShift) return null;
    return {
      shift: targetShift,
      financials: computeShiftFinancials(targetShift, orders, expenses),
    };
  }, [zReportShiftId, shifts, activeShift, orders, expenses]);

  const openDenomTotal = useMemo(() => {
    const notesSum = DENOMINATIONS.reduce(
      (sum, d) => sum + d * Math.max(0, Number(openDenomCounts[d]) || 0),
      0
    );
    return roundMoney(notesSum + Math.max(0, Number(openCoinsInput) || 0));
  }, [openDenomCounts, openCoinsInput]);

  const closeDenomTotal = useMemo(() => {
    const notesSum = DENOMINATIONS.reduce(
      (sum, d) => sum + d * Math.max(0, Number(closeDenomCounts[d]) || 0),
      0
    );
    return roundMoney(notesSum + Math.max(0, Number(closeCoinsInput) || 0));
  }, [closeDenomCounts, closeCoinsInput]);

  const openingTotalPreview = useMemo(
    () =>
      roundMoney(
        Math.max(0, Number(openingFloatInput) || 0) +
          Math.max(0, Number(openingBankInput) || 0) +
          Math.max(0, Number(openingCardInput) || 0) +
          Math.max(0, Number(openingOnlineInput) || 0)
      ),
    [openingFloatInput, openingBankInput, openingCardInput, openingOnlineInput]
  );

  const countedCashNum = Number(countedCashInput) || 0;
  const liveVariance =
    financials && countedCashInput !== ''
      ? roundMoney(countedCashNum - financials.expectedDrawerCash)
      : 0;

  return (
    <div className="flex-1 min-h-0 overflow-y-auto pos-scroll p-3 sm:p-5 space-y-4 sm:space-y-5">
      {/* Top KPI Row: Gross Sales - Expenses = Net Profit */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="glass-bubble-panel rounded-[22px] p-4">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500 dark:text-slate-400">
            <span>Gross Sales (Shift)</span>
            <TrendingUp className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
          </div>
          <div className="mt-2 font-mono text-2xl font-extrabold text-slate-900 dark:text-white tabular-nums">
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
          <div className="mt-2 font-mono text-2xl font-extrabold text-rose-700 dark:text-rose-400 tabular-nums">
            {formatMoney(financials?.totalExpenses || 0, shop.currency)}
          </div>
          <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Drawer cash: {formatMoney(financials?.drawerExpenses || 0, shop.currency)}
          </div>
        </div>

        <div className="glass-bubble-panel rounded-[22px] p-4">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500 dark:text-slate-400">
            <span>Net Profit (Sales - Expenses)</span>
            <Calculator className="h-4 w-4 text-blue-600 dark:text-blue-400" />
          </div>
          <div className="mt-2 font-mono text-2xl font-extrabold text-blue-700 dark:text-blue-400 tabular-nums">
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
          <div className="mt-2 font-mono text-2xl font-extrabold text-emerald-700 dark:text-emerald-400 tabular-nums">
            {formatMoney(financials?.expectedDrawerCash || 0, shop.currency)}
          </div>
          <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Float: {formatMoney(activeShift?.openingFloat || 0, shop.currency)}
            {(financials?.cashTopUps || 0) > 0 && ` · In +${formatMoney(financials?.cashTopUps || 0, shop.currency)}`}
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
                  ? `${activeShift.shiftLabel || 'Shift'} open since ${new Date(activeShift.openedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} · ${activeShift.openedByName}${activeShift.registerName ? ` · ${activeShift.registerName}` : ''}`
                  : 'Register Closed · Today Bill is 0 until a new shift opens'}{' '}
                · Business Day:{' '}
                <strong className="font-mono text-slate-700 dark:text-slate-200">
                  {activeShift?.businessDateKey || getBusinessDateKey(new Date(), shop)}
                </strong>{' '}
                ({getBusinessDayWindowLabel(shop)})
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
                    className="h-10 px-3.5 rounded-full btn-3d-amber text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0"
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
                  className="h-10 px-3.5 rounded-full btn-3d-emerald text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  <FileSpreadsheet className="h-3.5 w-3.5" />
                  <span>Excel (A4)</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    playPosBeep('tap');
                    setZReportShiftId(activeShift.id);
                  }}
                  className="h-10 px-3.5 rounded-full btn-3d-surface text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0"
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
            <div className="space-y-3.5 pt-1">
              {activeShift?.status === 'closed' && activeShift.closingSummary && (
                <div className="rounded-2xl border border-emerald-200 dark:border-emerald-800/80 bg-emerald-50/75 dark:bg-emerald-950/35 p-3.5 space-y-2 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-extrabold text-emerald-900 dark:text-emerald-200">
                      Last Closed Shift Revenue ({activeShift.shiftLabel || 'Shift'})
                    </span>
                    <span className="font-mono text-base font-black text-emerald-700 dark:text-emerald-300 tabular-nums">
                      {formatMoney(
                        activeShift.totalRevenueAtClose ?? activeShift.closingSummary.grossSales,
                        shop.currency
                      )}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px] text-slate-600 dark:text-slate-300 tabular-nums">
                    <div>
                      Orders: <strong>{activeShift.closingSummary.settledOrders}</strong>
                    </div>
                    <div>
                      Cash: <strong className="font-mono">{formatMoney(activeShift.closingSummary.cashSales, shop.currency)}</strong>
                    </div>
                    <div>
                      Digital/Bank:{' '}
                      <strong className="font-mono">
                        {formatMoney(
                          roundMoney(
                            activeShift.closingSummary.cardSales +
                              activeShift.closingSummary.bankSales +
                              activeShift.closingSummary.onlineSales
                          ),
                          shop.currency
                        )}
                      </strong>
                    </div>
                    <div>
                      Net Profit: <strong className="font-mono">{formatMoney(activeShift.closingSummary.netProfit, shop.currency)}</strong>
                    </div>
                  </div>
                </div>
              )}

              {/* Shift Label & Register Selector */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Shift Session Type
                  </label>
                  <div className="flex flex-wrap gap-1">
                    {SHIFT_PRESET_LABELS.map((lbl) => (
                      <button
                        key={lbl}
                        type="button"
                        onClick={() => {
                          playPosBeep('tap');
                          setShiftLabelInput(lbl);
                        }}
                        className={`h-8 px-2.5 rounded-lg text-[11px] font-bold whitespace-nowrap shrink-0 ${
                          shiftLabelInput === lbl ? 'btn-3d-primary' : 'btn-3d-surface'
                        }`}
                      >
                        {lbl.replace(' Shift', '')}
                      </button>
                    ))}
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Register / Counter Name
                  </label>
                  <input
                    type="text"
                    value={registerNameInput}
                    onChange={(e) => setRegisterNameInput(e.target.value)}
                    placeholder="e.g. Counter 1, Main Desk"
                    className="w-full h-9 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs font-semibold text-slate-900 dark:text-white"
                  />
                </div>
              </div>

              {/* Quick Cash Float Presets + Denomination Counter Toggle */}
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Quick Cash Float Presets
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      playPosBeep('tap');
                      setShowOpenDenom((v) => !v);
                    }}
                    className={`h-7 px-2.5 rounded-lg text-[11px] font-bold flex items-center gap-1 whitespace-nowrap shrink-0 ${
                      showOpenDenom ? 'btn-3d-amber' : 'btn-3d-surface'
                    }`}
                  >
                    <Coins className="h-3 w-3" />
                    <span>{showOpenDenom ? 'Hide Note Counter' : 'Count Cash Notes'}</span>
                  </button>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {[0, 5000, 10000, 15000, 20000].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => {
                        playPosBeep('tap');
                        setOpeningFloatInput(String(preset));
                      }}
                      className={`h-8 px-2.5 rounded-lg font-mono text-[11px] font-bold whitespace-nowrap shrink-0 ${
                        Number(openingFloatInput) === preset ? 'btn-3d-primary' : 'btn-3d-surface'
                      }`}
                    >
                      {preset === 0 ? '0 Float' : formatMoney(preset, shop.currency)}
                    </button>
                  ))}
                  {lastClosedShift?.countedCash !== undefined && (
                    <button
                      type="button"
                      onClick={() => {
                        playPosBeep('tap');
                        setOpeningFloatInput(String(lastClosedShift.countedCash));
                      }}
                      className="h-8 px-2.5 rounded-lg font-mono text-[11px] font-bold btn-3d-emerald whitespace-nowrap shrink-0"
                    >
                      Carry Prev ({formatMoney(lastClosedShift.countedCash, shop.currency)})
                    </button>
                  )}
                </div>
              </div>

              {showOpenDenom && (
                <div className="rounded-2xl border border-amber-200/80 dark:border-amber-800/70 bg-amber-50/60 dark:bg-amber-950/30 p-3 space-y-2.5">
                  <div className="flex items-center justify-between text-xs font-bold text-slate-800 dark:text-slate-100">
                    <span>Cash Drawer Denomination Counter</span>
                    <span className="font-mono text-amber-700 dark:text-amber-300 tabular-nums">
                      Total: {formatMoney(openDenomTotal, shop.currency)}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    {DENOMINATIONS.map((den) => (
                      <div key={den} className="flex items-center gap-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl px-2 py-1">
                        <span className="font-mono text-[11px] font-bold text-slate-600 dark:text-slate-300 w-10 shrink-0">
                          {den}x
                        </span>
                        <input
                          type="number"
                          min="0"
                          aria-label={`${den} notes count`}
                          value={openDenomCounts[den] ?? ''}
                          placeholder="0"
                          onChange={(e) =>
                            setOpenDenomCounts((prev) => ({
                              ...prev,
                              [den]: Math.max(0, Number(e.target.value) || 0),
                            }))
                          }
                          className="w-full bg-transparent font-mono text-xs font-bold text-right text-slate-900 dark:text-white focus:outline-none tabular-nums"
                        />
                      </div>
                    ))}
                    <div className="flex items-center gap-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl px-2 py-1">
                      <span className="text-[10px] font-bold text-slate-500 shrink-0">Coins</span>
                      <input
                        type="number"
                        min="0"
                        value={openCoinsInput}
                        onChange={(e) => setOpenCoinsInput(e.target.value)}
                        className="w-full bg-transparent font-mono text-xs font-bold text-right text-slate-900 dark:text-white focus:outline-none tabular-nums"
                      />
                    </div>
                  </div>
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setOpenDenomCounts({});
                        setOpenCoinsInput('0');
                      }}
                      className="h-8 px-3 rounded-lg btn-3d-surface text-[11px] font-bold"
                    >
                      Clear
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        playPosBeep('add');
                        setOpeningFloatInput(String(openDenomTotal));
                        setShowOpenDenom(false);
                      }}
                      className="h-8 px-3 rounded-lg btn-3d-primary text-[11px] font-bold"
                    >
                      Use as Opening Float
                    </button>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Opening Cash Float ({shop.currency}) *
                  </label>
                  <input
                    type="number"
                    min="0"
                    value={openingFloatInput}
                    onChange={(e) => setOpeningFloatInput(e.target.value)}
                    className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 font-mono text-sm font-bold text-slate-900 dark:text-white tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Opening Bank Balance
                  </label>
                  <input
                    type="number"
                    min="0"
                    value={openingBankInput}
                    onChange={(e) => setOpeningBankInput(e.target.value)}
                    className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 font-mono text-sm text-slate-900 dark:text-white tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Opening Card / POS Balance
                  </label>
                  <input
                    type="number"
                    min="0"
                    value={openingCardInput}
                    onChange={(e) => setOpeningCardInput(e.target.value)}
                    className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 font-mono text-sm text-slate-900 dark:text-white tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Opening Raast / Wallet Balance
                  </label>
                  <input
                    type="number"
                    min="0"
                    value={openingOnlineInput}
                    onChange={(e) => setOpeningOnlineInput(e.target.value)}
                    className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 font-mono text-sm text-slate-900 dark:text-white tabular-nums"
                  />
                </div>
              </div>

              <div className="flex flex-wrap gap-2 items-center">
                <input
                  type="text"
                  placeholder="Opening shift note (e.g. Morning float counted & verified)"
                  value={openingNoteInput}
                  onChange={(e) => setOpeningNoteInput(e.target.value)}
                  className="flex-1 min-w-[200px] h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs text-slate-900 dark:text-white"
                />
                <button
                  type="button"
                  onClick={() => {
                    playPosBeep('add');
                    const cash = Math.max(0, Number(openingFloatInput) || 0);
                    const bank = Math.max(0, Number(openingBankInput) || 0);
                    const card = Math.max(0, Number(openingCardInput) || 0);
                    const online = Math.max(0, Number(openingOnlineInput) || 0);
                    onOpenShift(
                      cash,
                      { cash, bank, card, online },
                      openingNoteInput.trim() || undefined,
                      {
                        shiftLabel: shiftLabelInput.trim() || 'Full Day',
                        registerName: registerNameInput.trim() || 'Counter 1',
                      }
                    );
                    setOpeningNoteInput('');
                  }}
                  className="h-11 px-5 rounded-full btn-3d-primary text-xs font-bold whitespace-nowrap shrink-0"
                >
                  Open Shift ({formatMoney(openingTotalPreview, shop.currency)})
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                  <div className="text-slate-500 dark:text-slate-400">Cash Sales</div>
                  <div className="font-mono font-bold text-slate-900 dark:text-white mt-0.5 tabular-nums">
                    {formatMoney(financials?.cashSales || 0, shop.currency)}
                  </div>
                </div>
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                  <div className="text-slate-500 dark:text-slate-400">Card Sales</div>
                  <div className="font-mono font-bold text-slate-900 dark:text-white mt-0.5 tabular-nums">
                    {formatMoney(financials?.cardSales || 0, shop.currency)}
                  </div>
                </div>
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                  <div className="text-slate-500 dark:text-slate-400">Bank Transfer</div>
                  <div className="font-mono font-bold text-slate-900 dark:text-white mt-0.5 tabular-nums">
                    {formatMoney(financials?.bankSales || 0, shop.currency)}
                  </div>
                </div>
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                  <div className="text-slate-500 dark:text-slate-400">Online / Raast</div>
                  <div className="font-mono font-bold text-slate-900 dark:text-white mt-0.5 tabular-nums">
                    {formatMoney(financials?.onlineSales || 0, shop.currency)}
                  </div>
                </div>
              </div>

              {/* Drawer Cash In (Top-Up) / Cash Out (Petty Payout) */}
              <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Drawer Cash In / Payout Movement
                  </span>
                  <div className="flex items-center gap-1 p-0.5 rounded-lg bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                    <button
                      type="button"
                      onClick={() => setMovementType('out')}
                      className={`h-7 px-2.5 rounded-md text-[11px] font-bold flex items-center gap-1 whitespace-nowrap shrink-0 ${
                        movementType === 'out'
                          ? 'bg-rose-600 text-white'
                          : 'text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      <ArrowUpRight className="h-3 w-3" />
                      <span>Cash Out</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setMovementType('in')}
                      className={`h-7 px-2.5 rounded-md text-[11px] font-bold flex items-center gap-1 whitespace-nowrap shrink-0 ${
                        movementType === 'in'
                          ? 'bg-emerald-600 text-white'
                          : 'text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      <ArrowDownLeft className="h-3 w-3" />
                      <span>Cash In</span>
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                  <input
                    type="text"
                    placeholder={movementType === 'in' ? 'Reason (e.g. Change top-up)' : 'Reason (e.g. Safe drop / petty cash)'}
                    value={movementReasonInput}
                    onChange={(e) => setMovementReasonInput(e.target.value)}
                    className="sm:col-span-5 h-10 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs text-slate-900 dark:text-white"
                  />
                  <input
                    type="number"
                    min="0"
                    placeholder="Amount"
                    value={movementAmountInput}
                    onChange={(e) => setMovementAmountInput(e.target.value)}
                    className="sm:col-span-4 h-10 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 font-mono text-sm font-bold text-slate-900 dark:text-white tabular-nums"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const amt = Number(movementAmountInput) || 0;
                      if (amt <= 0) return;
                      playPosBeep(movementType === 'in' ? 'add' : 'tap');
                      if (onAddCashMovement) {
                        onAddCashMovement(activeShift.id, {
                          type: movementType,
                          amount: amt,
                          reason:
                            movementReasonInput.trim() ||
                            (movementType === 'in' ? 'Drawer Cash Top-Up' : 'Drawer Cash Payout'),
                        });
                      } else if (movementType === 'out') {
                        onAddCashPayout(activeShift.id, amt);
                      }
                      setMovementAmountInput('');
                      setMovementReasonInput('');
                    }}
                    className="sm:col-span-3 h-10 px-3 rounded-full btn-3d-surface text-xs font-bold whitespace-nowrap shrink-0"
                  >
                    {movementType === 'in' ? '+ Cash In' : '- Payout'}
                  </button>
                </div>

                {(activeShift.cashMovements || []).length > 0 && (
                  <div className="max-h-28 overflow-y-auto pos-scroll divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200/70 dark:border-slate-800 rounded-xl px-3">
                    {(activeShift.cashMovements || []).map((mv) => (
                      <div key={mv.id} className="py-1.5 flex items-center justify-between text-[11px]">
                        <div className="min-w-0 truncate">
                          <span
                            className={`font-bold ${
                              mv.type === 'in'
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : 'text-rose-700 dark:text-rose-400'
                            }`}
                          >
                            {mv.type === 'in' ? 'IN' : 'OUT'}
                          </span>{' '}
                          · <span className="text-slate-700 dark:text-slate-200">{mv.reason}</span>{' '}
                          <span className="text-slate-400">
                            · {new Date(mv.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                          </span>
                        </div>
                        <span
                          className={`font-mono font-bold tabular-nums shrink-0 ${
                            mv.type === 'in'
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : 'text-rose-700 dark:text-rose-400'
                          }`}
                        >
                          {mv.type === 'in' ? '+' : '-'}
                          {formatMoney(mv.amount, shop.currency)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Close Shift Reconciliation + Live Total Revenue Preview */}
              <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-3">
                {financials && (
                  <div className="rounded-2xl border border-blue-200/80 dark:border-blue-800/70 bg-blue-50/75 dark:bg-blue-950/35 p-3 space-y-1.5 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-slate-700 dark:text-slate-200">
                        Total Revenue at Shift Close ({financials.settledOrderCount} settled)
                      </span>
                      <span className="font-mono text-base font-black text-blue-700 dark:text-blue-300 tabular-nums">
                        {formatMoney(financials.grossSales, shop.currency)}
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-slate-600 dark:text-slate-400">
                      <span>
                        Opening Paid In: <strong className="font-mono">{formatMoney(financials.openingPaymentsTotal, shop.currency)}</strong>
                      </span>
                      <span>
                        Payouts: <strong className="font-mono">{formatMoney(activeShift.cashPayouts, shop.currency)}</strong>
                      </span>
                      <span>
                        Delivery Fees: <strong className="font-mono">{formatMoney(financials.deliveryFees, shop.currency)}</strong>
                      </span>
                      <span>
                        Net Profit: <strong className="font-mono text-emerald-700 dark:text-emerald-400">{formatMoney(financials.netProfit, shop.currency)}</strong>
                      </span>
                    </div>
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label
                    htmlFor="counted-cash-input"
                    className="text-xs font-bold text-slate-800 dark:text-slate-200"
                  >
                    Close Shift · Actual Counted Drawer Cash ({shop.currency})
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      playPosBeep('tap');
                      setShowCloseDenom((v) => !v);
                    }}
                    className={`h-7 px-2.5 rounded-lg text-[11px] font-bold flex items-center gap-1 whitespace-nowrap shrink-0 ${
                      showCloseDenom ? 'btn-3d-amber' : 'btn-3d-surface'
                    }`}
                  >
                    <Coins className="h-3 w-3" />
                    <span>{showCloseDenom ? 'Hide Count' : 'Count Notes'}</span>
                  </button>
                </div>

                {showCloseDenom && (
                  <div className="rounded-2xl border border-amber-200/80 dark:border-amber-800/70 bg-amber-50/60 dark:bg-amber-950/30 p-3 space-y-2.5">
                    <div className="flex items-center justify-between text-xs font-bold text-slate-800 dark:text-slate-100">
                      <span>Closing Cash Note Counter</span>
                      <span className="font-mono text-amber-700 dark:text-amber-300 tabular-nums">
                        Counted: {formatMoney(closeDenomTotal, shop.currency)}
                      </span>
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                      {DENOMINATIONS.map((den) => (
                        <div key={den} className="flex items-center gap-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl px-2 py-1">
                          <span className="font-mono text-[11px] font-bold text-slate-600 dark:text-slate-300 w-10 shrink-0">
                            {den}x
                          </span>
                          <input
                            type="number"
                            min="0"
                            value={closeDenomCounts[den] ?? ''}
                            placeholder="0"
                            onChange={(e) =>
                              setCloseDenomCounts((prev) => ({
                                ...prev,
                                [den]: Math.max(0, Number(e.target.value) || 0),
                              }))
                            }
                            className="w-full bg-transparent font-mono text-xs font-bold text-right text-slate-900 dark:text-white focus:outline-none tabular-nums"
                          />
                        </div>
                      ))}
                      <div className="flex items-center gap-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl px-2 py-1">
                        <span className="text-[10px] font-bold text-slate-500 shrink-0">Coins</span>
                        <input
                          type="number"
                          min="0"
                          value={closeCoinsInput}
                          onChange={(e) => setCloseCoinsInput(e.target.value)}
                          className="w-full bg-transparent font-mono text-xs font-bold text-right text-slate-900 dark:text-white focus:outline-none tabular-nums"
                        />
                      </div>
                    </div>
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setCloseDenomCounts({});
                          setCloseCoinsInput('0');
                        }}
                        className="h-8 px-3 rounded-lg btn-3d-surface text-[11px] font-bold"
                      >
                        Clear
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          playPosBeep('add');
                          setCountedCashInput(String(closeDenomTotal));
                          setShowCloseDenom(false);
                        }}
                        className="h-8 px-3 rounded-lg btn-3d-primary text-[11px] font-bold"
                      >
                        Apply Counted Total
                      </button>
                    </div>
                  </div>
                )}

                <input
                  type="text"
                  placeholder="Closing handover note (optional, e.g. Safe deposit sealed)"
                  value={closingNoteInput}
                  onChange={(e) => setClosingNoteInput(e.target.value)}
                  className="w-full h-10 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs text-slate-900 dark:text-white"
                />

                <div className="flex flex-wrap gap-2 items-center">
                  <input
                    id="counted-cash-input"
                    type="number"
                    min="0"
                    placeholder="Enter physical cash counted"
                    value={countedCashInput}
                    onChange={(e) => setCountedCashInput(e.target.value)}
                    className="flex-1 min-w-[170px] h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 font-mono text-sm font-bold text-slate-900 dark:text-white tabular-nums"
                  />
                  {financials && (
                    <button
                      type="button"
                      onClick={() => {
                        playPosBeep('tap');
                        setCountedCashInput(String(financials.expectedDrawerCash));
                      }}
                      className="h-11 px-3 rounded-full btn-3d-surface text-[11px] font-bold whitespace-nowrap shrink-0"
                      title="Fill counted cash with exact expected drawer cash"
                    >
                      Exact ({formatMoney(financials.expectedDrawerCash, shop.currency)})
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={countedCashInput === ''}
                    onClick={() => {
                      if (financials) {
                        playPosBeep('settle');
                        const closeNote = closingNoteInput.trim() || undefined;
                        onCloseShift(activeShift.id, countedCashNum, financials.expectedDrawerCash, {
                          totalRevenue: financials.grossSales,
                          closingNote: closeNote,
                          closingSummary: {
                            grossSales: financials.grossSales,
                            cashSales: financials.cashSales,
                            cardSales: financials.cardSales,
                            bankSales: financials.bankSales,
                            onlineSales: financials.onlineSales,
                            deliveryFees: financials.deliveryFees,
                            taxCollected: financials.taxCollected,
                            totalExpenses: financials.totalExpenses,
                            netProfit: financials.netProfit,
                            settledOrders: financials.settledOrderCount,
                            voidedOrders: financials.voidedOrderCount,
                          },
                        });
                        if (autoPrintOnClose && printers) {
                          const cols = printers.customerPrinter.paperWidth === '58mm' ? 32 : 42;
                          const closedPreviewShift: ShiftSession = {
                            ...activeShift,
                            status: 'closed',
                            closedAt: new Date().toISOString(),
                            closingNote: closeNote,
                            countedCash: countedCashNum,
                            expectedCash: financials.expectedDrawerCash,
                            variance: roundMoney(countedCashNum - financials.expectedDrawerCash),
                            totalRevenueAtClose: financials.grossSales,
                          };
                          const zTxt = formatShiftZReportText(shop, closedPreviewShift, financials, cols);
                          void dispatchThermalPrintJob(printers.customerPrinter, 'shift_z_report', zTxt);
                        }
                        setCountedCashInput('');
                        setClosingNoteInput('');
                        setZReportShiftId(activeShift.id);
                      }
                    }}
                    className="h-11 px-5 rounded-full btn-3d-dark text-xs font-bold whitespace-nowrap shrink-0"
                  >
                    Close Shift (Reset POS Today Bill)
                  </button>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  {printers && (
                    <label className="flex items-center gap-2 text-slate-600 dark:text-slate-300 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={autoPrintOnClose}
                        onChange={(e) => setAutoPrintOnClose(e.target.checked)}
                        className="h-4 w-4 rounded accent-blue-600"
                      />
                      <span>Auto-print 80mm Z-Report on close</span>
                    </label>
                  )}
                  {countedCashInput !== '' && (
                    <div className="font-mono font-semibold tabular-nums">
                      Variance:{' '}
                      <span
                        className={
                          liveVariance < 0
                            ? 'text-rose-600 dark:text-rose-400'
                            : 'text-emerald-700 dark:text-emerald-400'
                        }
                      >
                        {liveVariance === 0
                          ? 'Matched (0)'
                          : `${liveVariance > 0 ? 'Excess +' : 'Short -'}${formatMoney(
                              Math.abs(liveVariance),
                              shop.currency
                            )}`}
                      </span>
                    </div>
                  )}
                </div>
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
              className="sm:col-span-3 h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 font-mono text-xs font-bold text-slate-900 dark:text-white tabular-nums"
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
              className="sm:col-span-4 h-11 rounded-full btn-3d-primary text-xs font-bold whitespace-nowrap shrink-0"
            >
              <Plus className="h-4 w-4" />
              <span>Log Expense</span>
            </button>
          </form>

          <div className="flex-1 max-h-72 overflow-y-auto pos-scroll divide-y divide-slate-100 dark:divide-slate-800 border-t border-slate-100 dark:border-slate-800">
            {expenses.length === 0 ? (
              <div className="py-8 text-center text-xs text-slate-400">
                No operational expenses recorded yet.
              </div>
            ) : (
              expenses.map((exp) => (
                <div key={exp.id} className="py-2.5 flex items-center justify-between text-xs gap-3">
                  <div className="min-w-0">
                    <div className="font-semibold text-slate-900 dark:text-white truncate">{exp.description}</div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                      {exp.category} · {exp.paidFromDrawer ? 'Cash Drawer' : 'Owner / Bank'} · {exp.recordedBy} ·{' '}
                      {new Date(exp.createdAt).toLocaleString([], {
                        month: 'short',
                        day: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </div>
                  </div>
                  <span className="font-mono font-bold text-rose-700 dark:text-rose-400 tabular-nums shrink-0">
                    -{formatMoney(exp.amount, shop.currency)}
                  </span>
                </div>
              ))
            )}
          </div>
        </section>
      </div>

      {/* Shift History & Day-End Revenue Archive */}
      <section className="glass-bubble-panel rounded-[24px] p-5 space-y-3">
        <div className="flex items-center justify-between gap-2 border-b border-slate-200/70 dark:border-slate-800 pb-3">
          <div className="flex items-center gap-2">
            <History className="h-4 w-4 text-blue-600 dark:text-blue-400" />
            <div>
              <h2 className="text-sm font-extrabold text-slate-900 dark:text-white">
                Shift History &amp; Day-End Revenue Ledger ({shifts.length})
              </h2>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Inspect past shifts, compare opening float vs total revenue, and reprint Z-Reports
              </p>
            </div>
          </div>
        </div>

        <div className="overflow-x-auto pos-scroll">
          <table className="w-full min-w-[680px] text-left border-collapse text-xs">
            <thead className="border-b border-slate-200 dark:border-slate-800 text-[11px] font-bold text-slate-500 dark:text-slate-400">
              <tr>
                <th className="py-2.5 px-3">Business Day &amp; Shift</th>
                <th className="py-2.5 px-3">Cashier</th>
                <th className="py-2.5 px-3 text-right">Opening Float</th>
                <th className="py-2.5 px-3 text-right">Total Revenue</th>
                <th className="py-2.5 px-3 text-right">Net Profit</th>
                <th className="py-2.5 px-3 text-right">Variance</th>
                <th className="py-2.5 px-3">Status</th>
                <th className="py-2.5 px-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
              {shifts.slice(0, 20).map((sh) => {
                const fin = computeShiftFinancials(sh, orders, expenses);
                const rev = sh.totalRevenueAtClose ?? fin.grossSales;
                const prof = sh.closingSummary?.netProfit ?? fin.netProfit;
                const varVal = sh.variance;
                return (
                  <tr key={sh.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-900/40">
                    <td className="py-2.5 px-3">
                      <div className="font-mono font-bold text-slate-900 dark:text-white">
                        {sh.businessDateKey || getBusinessDateKey(sh.openedAt, shop)}
                        {sh.shiftLabel ? ` · ${sh.shiftLabel}` : ''}
                      </div>
                      <div className="text-[10.5px] text-slate-500 dark:text-slate-400">
                        {new Date(sh.openedAt).toLocaleString([], {
                          month: 'short',
                          day: 'numeric',
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                        {sh.closedAt
                          ? ` -> ${new Date(sh.closedAt).toLocaleTimeString([], {
                              hour: '2-digit',
                              minute: '2-digit',
                            })}`
                          : ' -> Active'}
                        {sh.registerName ? ` · ${sh.registerName}` : ''}
                      </div>
                    </td>
                    <td className="py-2.5 px-3 text-slate-700 dark:text-slate-300">
                      {sh.openedByName}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                      {formatMoney(sh.openingFloat, shop.currency)}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono font-bold tabular-nums text-slate-900 dark:text-white">
                      {formatMoney(rev, shop.currency)}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-blue-700 dark:text-blue-400">
                      {formatMoney(prof, shop.currency)}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono font-bold tabular-nums">
                      {varVal === undefined ? (
                        <span className="text-slate-400">—</span>
                      ) : (
                        <span
                          className={
                            varVal < 0
                              ? 'text-rose-600 dark:text-rose-400'
                              : 'text-emerald-700 dark:text-emerald-400'
                          }
                        >
                          {varVal >= 0 ? '+' : ''}
                          {formatMoney(varVal, shop.currency)}
                        </span>
                      )}
                    </td>
                    <td className="py-2.5 px-3">
                      <span
                        className={`text-[11px] font-bold uppercase ${
                          sh.status === 'open'
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-slate-500 dark:text-slate-400'
                        }`}
                      >
                        {sh.status}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            playPosBeep('tap');
                            setZReportShiftId(sh.id);
                          }}
                          className="h-8 px-2.5 rounded-full btn-3d-surface text-[11px] font-bold whitespace-nowrap shrink-0"
                        >
                          Z-Report
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            playPosBeep('add');
                            exportShiftZWorkbook({
                              shop,
                              shift: sh,
                              financials: fin,
                              expenses,
                            });
                          }}
                          className="h-8 px-2.5 rounded-full btn-3d-emerald text-[11px] font-bold whitespace-nowrap shrink-0"
                        >
                          Excel
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* 80mm Shift Z-Report Modal */}
      {zReportTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-md flex items-center justify-center p-4">
          <div className="glass-bubble-panel rounded-[28px] w-full max-w-md max-h-[92vh] flex flex-col p-5 shadow-2xl space-y-4">
            <div className="flex items-center justify-between shrink-0">
              <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">80mm Shift Z-Report</h3>
              <button
                type="button"
                onClick={() => setZReportShiftId(null)}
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
                    SHIFT Z-REPORT · {zReportTarget.shift.shiftLabel || shop.shop_id}
                  </div>
                </div>

                <div className="py-1.5 border-b border-dashed border-slate-400 text-[10px] space-y-0.5">
                  <div className="flex justify-between">
                    <span className="text-slate-600">Business Day:</span>
                    <span className="font-bold">
                      {zReportTarget.shift.businessDateKey ||
                        getBusinessDateKey(new Date(zReportTarget.shift.openedAt), shop)}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-600">Hours:</span>
                    <span className="font-semibold">{getBusinessDayWindowLabel(shop)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-600">Cashier:</span>
                    <span className="font-bold">{zReportTarget.shift.openedByName}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-600">Status:</span>
                    <span className="font-extrabold uppercase">{zReportTarget.shift.status}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-600">Printed:</span>
                    <span>
                      {new Date().toLocaleString([], {
                        month: 'short',
                        day: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </span>
                  </div>
                </div>

                <div className="space-y-1">
                  <div className="flex justify-between">
                    <span>Settled Orders</span>
                    <span className="font-bold">{zReportTarget.financials.settledOrderCount}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Gross Sales</span>
                    <span className="font-bold">
                      {formatMoney(zReportTarget.financials.grossSales, shop.currency)}
                    </span>
                  </div>
                  <div className="flex justify-between text-slate-700">
                    <span>Cash Sales</span>
                    <span>{formatMoney(zReportTarget.financials.cashSales, shop.currency)}</span>
                  </div>
                  <div className="flex justify-between text-slate-700">
                    <span>Card / POS Sales</span>
                    <span>{formatMoney(zReportTarget.financials.cardSales, shop.currency)}</span>
                  </div>
                  <div className="flex justify-between text-slate-700">
                    <span>Bank Transfer</span>
                    <span>{formatMoney(zReportTarget.financials.bankSales, shop.currency)}</span>
                  </div>
                  <div className="flex justify-between text-slate-700">
                    <span>Online / Raast</span>
                    <span>{formatMoney(zReportTarget.financials.onlineSales, shop.currency)}</span>
                  </div>
                  <div className="flex justify-between text-slate-700">
                    <span>Expenses</span>
                    <span>-{formatMoney(zReportTarget.financials.totalExpenses, shop.currency)}</span>
                  </div>
                  <div className="my-1.5 py-1.5 border-y-2 border-slate-950 flex justify-between font-black text-[12px]">
                    <span>NET PROFIT</span>
                    <span>{formatMoney(zReportTarget.financials.netProfit, shop.currency)}</span>
                  </div>
                </div>

                <div className="pt-1 space-y-1">
                  <div className="flex justify-between">
                    <span>Opening Float</span>
                    <span>{formatMoney(zReportTarget.shift.openingFloat, shop.currency)}</span>
                  </div>
                  {(zReportTarget.financials.cashTopUps || 0) > 0 && (
                    <div className="flex justify-between">
                      <span>Cash Top-Ups (In)</span>
                      <span>+{formatMoney(zReportTarget.financials.cashTopUps, shop.currency)}</span>
                    </div>
                  )}
                  <div className="flex justify-between font-extrabold">
                    <span>Expected Drawer</span>
                    <span>{formatMoney(zReportTarget.financials.expectedDrawerCash, shop.currency)}</span>
                  </div>
                  {zReportTarget.shift.countedCash !== undefined && (
                    <>
                      <div className="flex justify-between">
                        <span>Counted Cash</span>
                        <span>{formatMoney(zReportTarget.shift.countedCash, shop.currency)}</span>
                      </div>
                      <div className="flex justify-between font-extrabold border-t border-dotted border-slate-400 pt-1">
                        <span>Variance</span>
                        <span>{formatMoney(zReportTarget.shift.variance || 0, shop.currency)}</span>
                      </div>
                    </>
                  )}
                </div>

                <div className="pt-2 border-t border-dashed border-slate-400 text-center text-[9px] font-bold uppercase text-slate-600">
                  Partner: {shop.billPartnerDomain || 'trivoxsolutions.online'}
                </div>
              </div>
            </div>
            {zPrintStatus && (
              <div className="rounded-xl border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/60 px-3 py-2 text-[11px] font-semibold text-blue-800 dark:text-blue-200">
                {zPrintStatus}
              </div>
            )}
            <div className="flex flex-wrap gap-2 shrink-0">
              {printers && (
                <button
                  type="button"
                  onClick={() => {
                    playPosBeep('tap');
                    const cols = printers.customerPrinter.paperWidth === '58mm' ? 32 : 42;
                    const text = formatShiftZReportText(
                      shop,
                      zReportTarget.shift,
                      zReportTarget.financials,
                      cols
                    );
                    void dispatchThermalPrintJob(
                      printers.customerPrinter,
                      'shift_z_report',
                      text
                    ).then((res) => {
                      if (!res.ok) playPosBeep('error');
                      else playPosBeep('settle');
                      setZPrintStatus(res.message);
                      setTimeout(() => setZPrintStatus(''), 4500);
                    });
                  }}
                  className="flex-1 h-11 rounded-full btn-3d-primary text-xs font-bold flex items-center justify-center gap-1.5"
                >
                  <Printer className="h-4 w-4" />
                  <span>Print Thermal ({printers.customerPrinter.paperWidth})</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  playPosBeep('tap');
                  window.print();
                }}
                className="h-11 px-4 rounded-full btn-3d-dark text-xs font-bold flex items-center justify-center gap-1.5"
              >
                <Printer className="h-4 w-4" />
                <span>System Print</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
