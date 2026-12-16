import React, { useMemo, useState } from 'react';
import {
  Award,
  Banknote,
  CheckCircle2,
  Coins,
  CreditCard,
  Delete,
  HeartHandshake,
  Landmark,
  Plus,
  Smartphone,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import type { CustomerProfile, PaymentMethod, PaymentSplit, ShopConfig } from '../types/pos';
import {
  computeSplitByGuests,
  formatMoney,
  roundMoney,
  validatePaymentSettlement,
} from '../core/posEngine';
import { playPosBeep } from '../services/soundService';

interface SettleBillModalProps {
  shop: ShopConfig;
  subtotal: number;
  discountTotal: number;
  serviceChargeAmount?: number;
  deliveryFeeAmount?: number;
  taxTotal: number;
  grandTotalBeforeLoyalty: number;
  customers: CustomerProfile[];
  initialPhone?: string;
  initialCustomerName?: string;
  onClose: () => void;
  onConfirmSettle: (payload: {
    payments: PaymentSplit[];
    changeDue: number;
    customerName: string;
    customerPhone: string;
    redeemPoints: number;
    loyaltyDiscountAmount: number;
    tipAmount: number;
    finalGrandTotal: number;
    roundOffAmount?: number;
  }) => void;
}

const PAYMENT_OPTIONS: Array<{ id: PaymentMethod; label: string }> = [
  { id: 'cash', label: 'Cash' },
  { id: 'card', label: 'Card / POS' },
  { id: 'raast', label: 'Raast QR' },
  { id: 'jazzcash', label: 'JazzCash' },
  { id: 'easypaisa', label: 'EasyPaisa' },
  { id: 'bank', label: 'Bank Transfer' },
];

export const SettleBillModal: React.FC<SettleBillModalProps> = ({
  shop,
  subtotal,
  discountTotal,
  serviceChargeAmount = 0,
  deliveryFeeAmount = 0,
  taxTotal,
  grandTotalBeforeLoyalty,
  customers,
  initialPhone = '',
  initialCustomerName = '',
  onClose,
  onConfirmSettle,
}) => {
  const [customerPhone, setCustomerPhone] = useState(initialPhone);
  const [customerName, setCustomerName] = useState(initialCustomerName);
  const [redeemPoints, setRedeemPoints] = useState(0);
  const [tipPercent, setTipPercent] = useState<number>(0);
  const [customTipAmount, setCustomTipAmount] = useState<string>('');
  const [guestSplitCount, setGuestSplitCount] = useState(1);
  const [customSplitGuests, setCustomSplitGuests] = useState('5');
  const [roundOffEnabled, setRoundOffEnabled] = useState(false);
  const [roundOffStep, setRoundOffStep] = useState<1 | 5 | 10>(5);

  const matchedCustomer = useMemo(() => {
    const cleaned = customerPhone.replace(/\s+/g, '');
    if (cleaned.length < 4) return undefined;
    return customers.find((c) => c.phone.replace(/\s+/g, '') === cleaned);
  }, [customerPhone, customers]);

  const loyaltyDiscountAmount = useMemo(() => {
    if (!matchedCustomer || redeemPoints <= 0) return 0;
    const usablePoints = Math.min(matchedCustomer.loyaltyPoints, redeemPoints);
    return roundMoney(Math.min(grandTotalBeforeLoyalty, usablePoints * shop.loyaltyPointValue));
  }, [matchedCustomer, redeemPoints, grandTotalBeforeLoyalty, shop.loyaltyPointValue]);

  const baseAfterLoyalty = roundMoney(Math.max(0, grandTotalBeforeLoyalty - loyaltyDiscountAmount));
  const tipAmount = useMemo(() => {
    if (customTipAmount !== '') {
      return roundMoney(Math.max(0, Number(customTipAmount) || 0));
    }
    if (tipPercent > 0) {
      return roundMoney((subtotal * tipPercent) / 100);
    }
    return 0;
  }, [customTipAmount, tipPercent, subtotal]);

  const finalGrandTotal = roundMoney(baseAfterLoyalty + tipAmount);
  const payableTotal = useMemo(() => {
    if (!roundOffEnabled) return finalGrandTotal;
    return roundMoney(Math.round(finalGrandTotal / roundOffStep) * roundOffStep);
  }, [roundOffEnabled, roundOffStep, finalGrandTotal]);
  const roundOffDelta = roundMoney(payableTotal - finalGrandTotal);

  const [payments, setPayments] = useState<PaymentSplit[]>([
    { id: 'pay-row-1', method: 'cash', amount: Math.ceil(finalGrandTotal) },
  ]);
  const [activeRowId, setActiveRowId] = useState<string>('pay-row-1');
  const [numpadBuffer, setNumpadBuffer] = useState<string>('');

  const validation = useMemo(
    () => validatePaymentSettlement(payableTotal, payments),
    [payableTotal, payments]
  );

  const guestShares = useMemo(
    () => computeSplitByGuests(payableTotal, guestSplitCount),
    [payableTotal, guestSplitCount]
  );

  const quickDenominations = useMemo(() => {
    const exact = roundMoney(payableTotal);
    const bills = [500, 1000, 2000, 5000, 10000].filter((b) => b >= exact);
    const nextThousand = Math.ceil(exact / 500) * 500;
    const merged = Array.from(new Set([exact, nextThousand, ...bills])).slice(0, 5);
    return merged;
  }, [payableTotal]);

  const syncSingleAutoTender = (nextPayable: number) => {
    if (payments.length === 1 && numpadBuffer === '') {
      setPayments([{ ...payments[0], amount: nextPayable }]);
    }
  };

  const handleSetSinglePayment = (method: PaymentMethod, amount: number) => {
    playPosBeep('tap');
    const rowId = 'pay-row-1';
    setPayments([{ id: rowId, method, amount }]);
    setActiveRowId(rowId);
    setNumpadBuffer('');
  };

  const handleAddSplitRow = () => {
    playPosBeep('tap');
    const remaining = Math.max(0, roundMoney(payableTotal - validation.paidTotal));
    const newId = `pay-row-${Date.now()}`;
    setPayments((prev) => [...prev, { id: newId, method: 'card', amount: remaining }]);
    setActiveRowId(newId);
    setNumpadBuffer('');
  };

  const handleUpdateRow = (id: string, patch: Partial<PaymentSplit>) => {
    setPayments((prev) => prev.map((p) => (p.id === id ? { ...p, ...patch } : p)));
  };

  const handleRemoveRow = (id: string) => {
    playPosBeep('tap');
    setPayments((prev) => {
      if (prev.length <= 1) return prev;
      const next = prev.filter((p) => p.id !== id);
      if (activeRowId === id && next[0]) {
        setActiveRowId(next[0].id);
      }
      return next;
    });
  };

  const handleNumpadPress = (key: string) => {
    playPosBeep('tap');
    const targetId = payments.some((p) => p.id === activeRowId) ? activeRowId : payments[0]?.id;
    if (!targetId) return;

    if (key === 'C') {
      setNumpadBuffer('');
      handleUpdateRow(targetId, { amount: 0 });
      return;
    }
    if (key === 'EXACT') {
      const otherPaid = payments
        .filter((p) => p.id !== targetId)
        .reduce((s, p) => s + p.amount, 0);
      const exactRemain = roundMoney(Math.max(0, payableTotal - otherPaid));
      setNumpadBuffer(String(exactRemain));
      handleUpdateRow(targetId, { amount: exactRemain });
      return;
    }
    if (key === 'BKSP') {
      const nextBuf = numpadBuffer.slice(0, -1);
      setNumpadBuffer(nextBuf);
      handleUpdateRow(targetId, { amount: Number(nextBuf) || 0 });
      return;
    }
    const nextBuf = numpadBuffer === '0' ? key : `${numpadBuffer}${key}`.slice(0, 8);
    setNumpadBuffer(nextBuf);
    handleUpdateRow(targetId, { amount: Number(nextBuf) || 0 });
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-md flex items-center justify-center p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Settle Bill"
        className="glass-bubble-panel rounded-[28px] w-full max-w-5xl max-h-[94vh] flex flex-col shadow-2xl overflow-hidden"
      >
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-200/70 dark:border-slate-800 flex items-center justify-between shrink-0">
          <div>
            <h2 className="text-lg font-extrabold text-slate-900 dark:text-white">
              Settle Bill &amp; Checkout
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Full upfront settlement · iPhone 3D tender keypad, split payments, tips &amp; guest divider
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close settle modal"
            className="h-10 w-10 rounded-full btn-3d-surface flex items-center justify-center"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body Split */}
        <div className="flex-1 overflow-y-auto pos-scroll p-6 grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Left: Summary, Tip, VIP Loyalty & Guest Split Helper */}
          <div className="lg:col-span-5 space-y-4">
            <div className="rounded-[22px] border border-slate-200/80 dark:border-slate-800 bg-white/80 dark:bg-slate-900/70 p-4 space-y-2 shadow-xs">
              <div className="flex justify-between text-xs text-slate-600 dark:text-slate-400">
                <span>Subtotal</span>
                <span className="font-mono font-semibold">{formatMoney(subtotal, shop.currency)}</span>
              </div>
              {discountTotal > 0 && (
                <div className="flex justify-between text-xs text-emerald-700 dark:text-emerald-400">
                  <span>Order Discount</span>
                  <span className="font-mono font-semibold">-{formatMoney(discountTotal, shop.currency)}</span>
                </div>
              )}
              {loyaltyDiscountAmount > 0 && (
                <div className="flex justify-between text-xs text-violet-700 dark:text-violet-400">
                  <span>Loyalty Points Redeemed</span>
                  <span className="font-mono font-semibold">
                    -{formatMoney(loyaltyDiscountAmount, shop.currency)}
                  </span>
                </div>
              )}
              {serviceChargeAmount > 0 && (
                <div className="flex justify-between text-xs text-slate-600 dark:text-slate-400">
                  <span>Service Charge</span>
                  <span className="font-mono font-semibold">
                    {formatMoney(serviceChargeAmount, shop.currency)}
                  </span>
                </div>
              )}
              {deliveryFeeAmount > 0 && (
                <div className="flex justify-between text-xs text-slate-600 dark:text-slate-400">
                  <span>Delivery Fee</span>
                  <span className="font-mono font-semibold">
                    {formatMoney(deliveryFeeAmount, shop.currency)}
                  </span>
                </div>
              )}
              {tipAmount > 0 && (
                <div className="flex justify-between text-xs text-blue-700 dark:text-blue-400">
                  <span>Staff Gratuity / Tip</span>
                  <span className="font-mono font-semibold">{formatMoney(tipAmount, shop.currency)}</span>
                </div>
              )}
              <div className="flex justify-between text-xs text-slate-600 dark:text-slate-400">
                <span>
                  Tax ({shop.taxRate}% {shop.taxMode})
                </span>
                <span className="font-mono font-semibold tabular-nums">{formatMoney(taxTotal, shop.currency)}</span>
              </div>
              {roundOffEnabled && Math.abs(roundOffDelta) > 0.0001 && (
                <div className="flex justify-between text-xs text-amber-700 dark:text-amber-400">
                  <span>Round Off (nearest {roundOffStep})</span>
                  <span className="font-mono font-semibold tabular-nums">
                    {roundOffDelta > 0 ? '+' : '-'}
                    {formatMoney(Math.abs(roundOffDelta), shop.currency)}
                  </span>
                </div>
              )}
              <div className="pt-2 border-t border-slate-200/80 dark:border-slate-700 flex justify-between items-baseline">
                <span className="text-sm font-extrabold text-slate-900 dark:text-white">Net Payable</span>
                <span className="font-mono text-2xl font-extrabold text-blue-600 dark:text-blue-400 tabular-nums">
                  {formatMoney(payableTotal, shop.currency)}
                </span>
              </div>
            </div>

            {/* Cash Round Off */}
            <div className="rounded-[22px] border border-slate-200/80 dark:border-slate-800 bg-white/70 dark:bg-slate-900/50 p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                  <Coins className="h-4 w-4 text-amber-600 dark:text-amber-400" />
                  Cash Round Off
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={roundOffEnabled}
                  aria-label="Toggle cash round off"
                  onClick={() => {
                    playPosBeep('tap');
                    const nextEnabled = !roundOffEnabled;
                    setRoundOffEnabled(nextEnabled);
                    const nextPayable = nextEnabled
                      ? roundMoney(Math.round(finalGrandTotal / roundOffStep) * roundOffStep)
                      : finalGrandTotal;
                    syncSingleAutoTender(nextPayable);
                  }}
                  className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${
                    roundOffEnabled ? 'bg-blue-600' : 'bg-slate-300 dark:bg-slate-700'
                  }`}
                >
                  <span
                    className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                      roundOffEnabled ? 'translate-x-6' : 'translate-x-1'
                    }`}
                  />
                </button>
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                {([1, 5, 10] as const).map((step) => {
                  const active = roundOffEnabled && roundOffStep === step;
                  return (
                    <button
                      key={step}
                      type="button"
                      onClick={() => {
                        playPosBeep('tap');
                        setRoundOffEnabled(true);
                        setRoundOffStep(step);
                        const nextPayable = roundMoney(Math.round(finalGrandTotal / step) * step);
                        syncSingleAutoTender(nextPayable);
                      }}
                      className={`h-8 rounded-full font-mono text-xs font-bold ${
                        active ? 'btn-3d-primary' : 'btn-3d-surface'
                      }`}
                    >
                      Nearest {step}
                    </button>
                  );
                })}
              </div>
              {roundOffEnabled && (
                <div className="text-[11px] font-mono text-slate-600 dark:text-slate-300 tabular-nums">
                  Payable {formatMoney(payableTotal, shop.currency)} ({roundOffDelta >= 0 ? '+' : '-'}
                  {formatMoney(Math.abs(roundOffDelta), shop.currency)} rounding)
                </div>
              )}
            </div>

            {/* Staff Tip / Gratuity */}
            <div className="rounded-[22px] border border-slate-200/80 dark:border-slate-800 bg-white/70 dark:bg-slate-900/50 p-3.5 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                  <HeartHandshake className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                  Gratuity / Tip
                </span>
                {tipAmount > 0 && (
                  <span className="font-mono text-xs font-bold text-blue-600 dark:text-blue-400">
                    +{formatMoney(tipAmount, shop.currency)}
                  </span>
                )}
              </div>
              <div className="grid grid-cols-5 gap-1.5">
                {[0, 5, 10, 15].map((pct) => {
                  const active = customTipAmount === '' && tipPercent === pct;
                  return (
                    <button
                      key={pct}
                      type="button"
                      onClick={() => {
                        playPosBeep('tap');
                        setCustomTipAmount('');
                        setTipPercent(pct);
                      }}
                      className={`h-9 rounded-full text-xs font-mono font-bold ${
                        active ? 'btn-3d-primary' : 'btn-3d-surface'
                      }`}
                    >
                      {pct === 0 ? 'None' : `${pct}%`}
                    </button>
                  );
                })}
                <input
                  type="number"
                  min="0"
                  aria-label="Custom tip amount"
                  placeholder={shop.currency}
                  value={customTipAmount}
                  onChange={(e) => {
                    setCustomTipAmount(e.target.value);
                    setTipPercent(0);
                  }}
                  className="h-9 rounded-full border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 font-mono text-xs text-center"
                />
              </div>
            </div>

            {/* VIP Customer Loyalty Lookup */}
            <div className="rounded-[22px] border border-slate-200/80 dark:border-slate-800 bg-white/70 dark:bg-slate-900/50 p-3.5 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                  <Award className="h-4 w-4 text-violet-600 dark:text-violet-400" />
                  VIP Customer Loyalty
                </span>
                {matchedCustomer && (
                  <span className="font-mono text-xs font-bold text-violet-700 dark:text-violet-300">
                    {matchedCustomer.loyaltyPoints} pts available
                  </span>
                )}
              </div>
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="tel"
                  aria-label="Customer Phone"
                  placeholder="Phone (e.g. 0300...)"
                  value={customerPhone}
                  onChange={(e) => {
                    const val = e.target.value;
                    setCustomerPhone(val);
                    const found = customers.find(
                      (c) => c.phone.replace(/\s+/g, '') === val.replace(/\s+/g, '')
                    );
                    if (found) setCustomerName(found.name);
                  }}
                  className="h-10 rounded-2xl border border-slate-300/80 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs"
                />
                <input
                  type="text"
                  aria-label="Customer Name"
                  placeholder="Customer Name"
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                  className="h-10 rounded-2xl border border-slate-300/80 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs"
                />
              </div>
              {matchedCustomer && matchedCustomer.loyaltyPoints > 0 && (
                <div className="flex items-center justify-between gap-2 pt-1">
                  <label htmlFor="redeem-pts-input" className="text-xs text-slate-600 dark:text-slate-400">
                    Redeem Points (1 pt = {formatMoney(shop.loyaltyPointValue, shop.currency)})
                  </label>
                  <input
                    id="redeem-pts-input"
                    type="number"
                    min="0"
                    max={matchedCustomer.loyaltyPoints}
                    value={redeemPoints}
                    onChange={(e) =>
                      setRedeemPoints(
                        Math.min(matchedCustomer.loyaltyPoints, Math.max(0, Number(e.target.value) || 0))
                      )
                    }
                    className="w-24 h-9 rounded-full border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 font-mono text-xs text-right"
                  />
                </div>
              )}
            </div>

            {/* Split Bill by Guests Helper */}
            <div className="rounded-[22px] border border-slate-200/80 dark:border-slate-800 bg-white/70 dark:bg-slate-900/50 p-3.5 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                  <Users className="h-4 w-4 text-slate-600 dark:text-slate-400" />
                  Split Bill by Guests
                </span>
                <span className="font-mono text-xs text-slate-500 dark:text-slate-400">
                  {guestSplitCount > 1 ? `${guestSplitCount} ways` : 'Single bill'}
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                {[1, 2, 3, 4].map((cnt) => (
                  <button
                    key={cnt}
                    type="button"
                    onClick={() => {
                      playPosBeep('tap');
                      setGuestSplitCount(cnt);
                    }}
                    className={`h-10 flex-1 rounded-full font-mono text-xs font-bold ${
                      guestSplitCount === cnt ? 'btn-3d-primary' : 'btn-3d-surface'
                    }`}
                  >
                    {cnt === 1 ? 'Full' : `÷${cnt}`}
                  </button>
                ))}
                <input
                  type="number"
                  min="2"
                  max="20"
                  aria-label="Custom guest split count"
                  value={customSplitGuests}
                  onChange={(e) => {
                    setCustomSplitGuests(e.target.value);
                    const n = Number(e.target.value);
                    if (n >= 2) setGuestSplitCount(n);
                  }}
                  className="w-14 h-10 rounded-full border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 font-mono text-xs text-center"
                />
              </div>
              {guestSplitCount > 1 && (
                <div className="text-xs text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-slate-900 rounded-2xl p-2.5 flex flex-wrap gap-2">
                  {guestShares.map((share, idx) => (
                    <span key={idx} className="font-mono font-semibold text-slate-800 dark:text-slate-200">
                      G{idx + 1}: {formatMoney(share, shop.currency)}
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Right: 3D Quick Tender Modes, Denominations, Split Lines & iPhone Bubble Keypad */}
          <div className="lg:col-span-7 flex flex-col justify-between space-y-4">
            <div className="space-y-4">
              {/* Quick Tender Presets */}
              <div>
                <h3 className="text-xs font-bold text-slate-700 dark:text-slate-300 mb-2">
                  Quick 1-Tap Full Payment
                </h3>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  <button
                    type="button"
                    onClick={() => handleSetSinglePayment('cash', payableTotal)}
                    className="h-12 rounded-full btn-3d-surface px-3 flex items-center justify-center gap-2 text-xs font-bold"
                  >
                    <Banknote className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                    <span>Exact Cash</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSetSinglePayment('card', payableTotal)}
                    className="h-12 rounded-full btn-3d-surface px-3 flex items-center justify-center gap-2 text-xs font-bold"
                  >
                    <CreditCard className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                    <span>Card / POS</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSetSinglePayment('bank', payableTotal)}
                    className="h-12 rounded-full btn-3d-surface px-3 flex items-center justify-center gap-2 text-xs font-bold"
                  >
                    <Landmark className="h-4 w-4 text-sky-600 dark:text-sky-400" />
                    <span>Bank Transfer</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSetSinglePayment('raast', payableTotal)}
                    className="h-12 rounded-full btn-3d-surface px-3 flex items-center justify-center gap-2 text-xs font-bold"
                  >
                    <Smartphone className="h-4 w-4 text-violet-600 dark:text-violet-400" />
                    <span>Raast / Mobile</span>
                  </button>
                </div>
              </div>

              {/* Quick Cash Denomination Bills */}
              <div>
                <h3 className="text-xs font-bold text-slate-700 dark:text-slate-300 mb-2">
                  Quick Cash Bills
                </h3>
                <div className="flex flex-wrap gap-2">
                  {quickDenominations.map((bill) => (
                    <button
                      key={bill}
                      type="button"
                      onClick={() => handleSetSinglePayment('cash', bill)}
                      className="h-10 px-4 rounded-full btn-3d-surface font-mono text-xs font-bold"
                    >
                      {formatMoney(bill, shop.currency)}
                    </button>
                  ))}
                </div>
              </div>

              {/* Split Payment Lines + Built-in iPhone 3D Bubble Numpad */}
              <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-start">
                <div className="md:col-span-7 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-bold text-slate-700 dark:text-slate-300">
                      Payment Lines (Split Tender)
                    </h3>
                    <button
                      type="button"
                      onClick={handleAddSplitRow}
                      className="h-9 px-3.5 rounded-full btn-3d-surface text-blue-600 dark:text-blue-400 text-xs font-bold flex items-center gap-1"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>Add Split</span>
                    </button>
                  </div>

                  {payments.map((row) => {
                    const isFocused = row.id === activeRowId;
                    return (
                      <div
                        key={row.id}
                        onClick={() => {
                          setActiveRowId(row.id);
                          setNumpadBuffer('');
                        }}
                        className={`grid grid-cols-12 gap-2 items-center p-2.5 rounded-2xl border transition-colors ${
                          isFocused
                            ? 'border-blue-500 bg-blue-50/50 dark:bg-blue-950/35 shadow-xs'
                            : 'border-slate-200/80 dark:border-slate-800 bg-white/75 dark:bg-slate-900'
                        }`}
                      >
                        <select
                          aria-label="Payment Method"
                          value={row.method}
                          onChange={(e) =>
                            handleUpdateRow(row.id, { method: e.target.value as PaymentMethod })
                          }
                          className="col-span-4 h-10 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 text-xs font-semibold"
                        >
                          {PAYMENT_OPTIONS.map((opt) => (
                            <option key={opt.id} value={opt.id}>
                              {opt.label}
                            </option>
                          ))}
                        </select>

                        <input
                          type="number"
                          min="0"
                          step="1"
                          aria-label="Tender Amount"
                          value={row.amount}
                          onFocus={() => {
                            setActiveRowId(row.id);
                            setNumpadBuffer(String(row.amount || ''));
                          }}
                          onChange={(e) =>
                            handleUpdateRow(row.id, { amount: Math.max(0, Number(e.target.value) || 0) })
                          }
                          className="col-span-4 h-10 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 font-mono text-sm font-bold text-right"
                        />

                        <input
                          type="text"
                          aria-label="Transaction Reference"
                          placeholder={row.method === 'cash' ? 'Till' : 'Ref #'}
                          value={row.reference || ''}
                          onChange={(e) => handleUpdateRow(row.id, { reference: e.target.value })}
                          className="col-span-3 h-10 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 text-xs"
                        />

                        <button
                          type="button"
                          aria-label="Remove payment line"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleRemoveRow(row.id);
                          }}
                          disabled={payments.length === 1}
                          className="col-span-1 h-10 rounded-full border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 hover:bg-rose-50 text-slate-500 hover:text-rose-600 disabled:opacity-40 flex items-center justify-center"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    );
                  })}
                </div>

                {/* Built-in iPhone 3D Bubble Tender Keypad */}
                <div className="md:col-span-5 rounded-[22px] border border-slate-200/80 dark:border-slate-800 bg-white/75 dark:bg-slate-900/70 p-3.5">
                  <div className="flex items-center justify-between mb-2.5">
                    <span className="text-[11px] font-bold text-slate-600 dark:text-slate-400">
                      Touch Tender Keypad
                    </span>
                    <button
                      type="button"
                      onClick={() => handleNumpadPress('EXACT')}
                      className="text-[11px] font-bold text-blue-600 dark:text-blue-400 hover:underline"
                    >
                      Fill Exact
                    </button>
                  </div>
                  <div className="grid grid-cols-3 gap-2.5">
                    {['1', '2', '3', '4', '5', '6', '7', '8', '9', 'C', '0', '00'].map((k) => (
                      <button
                        key={k}
                        type="button"
                        onClick={() => handleNumpadPress(k)}
                        className="h-11 rounded-full pin-bubble font-mono text-sm font-extrabold"
                      >
                        {k}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    onClick={() => handleNumpadPress('BKSP')}
                    className="mt-2.5 h-10 w-full rounded-full btn-3d-surface text-xs font-bold flex items-center justify-center gap-1.5"
                  >
                    <Delete className="h-3.5 w-3.5" />
                    <span>Backspace</span>
                  </button>
                </div>
              </div>
            </div>

            {/* Live Tender Balance & Change Due */}
            <div className="space-y-3 pt-3 border-t border-slate-200/80 dark:border-slate-800">
              <div className="grid grid-cols-3 gap-3">
                <div className="rounded-[18px] border border-slate-200/80 dark:border-slate-800 bg-white/80 dark:bg-slate-900 p-3">
                  <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Paid Total</div>
                  <div className="font-mono text-base font-extrabold text-slate-900 dark:text-white">
                    {formatMoney(validation.paidTotal, shop.currency)}
                  </div>
                </div>
                <div
                  className={`rounded-[18px] border p-3 ${
                    validation.shortfall > 0
                      ? 'border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/50'
                      : 'border-slate-200/80 dark:border-slate-800 bg-white/80 dark:bg-slate-900'
                  }`}
                >
                  <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                    Balance Due
                  </div>
                  <div
                    className={`font-mono text-base font-extrabold ${
                      validation.shortfall > 0 ? 'text-rose-700 dark:text-rose-300' : 'text-slate-400'
                    }`}
                  >
                    {formatMoney(validation.shortfall, shop.currency)}
                  </div>
                </div>
                <div className="rounded-[18px] border border-emerald-200 dark:border-emerald-800 bg-emerald-50/90 dark:bg-emerald-950/50 p-3">
                  <div className="text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                    Change Return
                  </div>
                  <div className="font-mono text-base font-extrabold text-emerald-800 dark:text-emerald-200">
                    {formatMoney(validation.changeDue, shop.currency)}
                  </div>
                </div>
              </div>

              {!validation.valid && validation.error && (
                <div className="rounded-2xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/50 px-3.5 py-2 text-xs font-medium text-rose-700 dark:text-rose-300">
                  {validation.error}
                </div>
              )}

              <button
                type="button"
                disabled={!validation.valid}
                onClick={() => {
                  playPosBeep('settle');
                  onConfirmSettle({
                    payments: payments.filter((p) => p.amount > 0),
                    changeDue: validation.changeDue,
                    customerName: customerName.trim(),
                    customerPhone: customerPhone.trim(),
                    redeemPoints,
                    loyaltyDiscountAmount,
                    tipAmount,
                    finalGrandTotal: payableTotal,
                    roundOffAmount: roundOffEnabled && Math.abs(roundOffDelta) > 0.0001 ? roundOffDelta : undefined,
                  });
                }}
                className="h-13 w-full rounded-full btn-3d-emerald text-sm font-extrabold flex items-center justify-center gap-2"
              >
                <CheckCircle2 className="h-5 w-5" />
                <span>Complete Paid Settlement &amp; Print Receipt</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
