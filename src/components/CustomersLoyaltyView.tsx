import React, { useState } from 'react';
import { Award, FileSpreadsheet, Plus, Search, Users } from 'lucide-react';
import type { CustomerProfile, Order, ShopConfig } from '../types/pos';
import { formatMoney } from '../core/posEngine';
import { exportCustomersWorkbook } from '../services/excelExportService';
import { playPosBeep } from '../services/soundService';

interface CustomersLoyaltyViewProps {
  shop: ShopConfig;
  customers: CustomerProfile[];
  orders: Order[];
  onAddCustomer: (payload: { name: string; phone: string }) => void;
}

export const CustomersLoyaltyView: React.FC<CustomersLoyaltyViewProps> = ({
  shop,
  customers,
  orders,
  onAddCustomer,
}) => {
  const [search, setSearch] = useState('');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [selectedCustId, setSelectedCustId] = useState<string | null>(customers[0]?.id || null);

  const filtered = customers.filter((c) => {
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return c.name.toLowerCase().includes(q) || c.phone.toLowerCase().includes(q);
  });

  const selectedCustomer = customers.find((c) => c.id === selectedCustId);
  const customerOrders = selectedCustomer
    ? orders.filter(
        (o) =>
          o.customerId === selectedCustomer.id ||
          (o.customerPhone && o.customerPhone === selectedCustomer.phone)
      )
    : [];

  return (
    <div className="flex-1 min-h-0 flex flex-col p-3 sm:p-5 gap-3 sm:gap-4 overflow-y-auto lg:overflow-hidden pos-scroll">
      <div className="glass-bubble-panel rounded-[22px] p-4 flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div>
          <h1 className="text-lg font-extrabold text-slate-900 dark:text-white flex items-center gap-2">
            <Award className="h-5 w-5 text-violet-600 dark:text-violet-400" />
            VIP Customer Loyalty Directory
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Profiles auto-save at checkout · Earn {shop.loyaltyEarnRate} pts per 100 {shop.currency} spent (No credit/Udhaar tabs)
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="h-4 w-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              placeholder="Search phone or name..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="h-10 pl-10 pr-4 rounded-full border border-slate-300/80 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs w-full sm:w-56 text-slate-900 dark:text-white"
            />
          </div>

          <button
            type="button"
            onClick={() => {
              playPosBeep('add');
              exportCustomersWorkbook({ shop, customers: filtered });
            }}
            className="h-10 px-4 rounded-full btn-3d-emerald text-xs font-bold flex items-center gap-1.5 whitespace-nowrap"
          >
            <FileSpreadsheet className="h-3.5 w-3.5" />
            <span>Excel (A4)</span>
          </button>
        </div>
      </div>

      <div className="lg:flex-1 lg:min-h-0 grid grid-cols-1 lg:grid-cols-12 gap-4 lg:overflow-hidden">
        {/* Left Directory */}
        <div className="lg:col-span-7 glass-bubble-panel rounded-[24px] flex flex-col min-h-[340px] lg:min-h-0 overflow-hidden">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!name.trim() || !phone.trim()) return;
              playPosBeep('add');
              onAddCustomer({ name: name.trim(), phone: phone.trim() });
              setName('');
              setPhone('');
            }}
            className="p-3 border-b border-slate-200/70 dark:border-slate-800 grid grid-cols-1 sm:grid-cols-12 gap-2 shrink-0 bg-slate-50/75 dark:bg-slate-900/70"
          >
            <input
              type="text"
              required
              placeholder="VIP Name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="sm:col-span-5 h-10 rounded-full border border-slate-300/80 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 text-xs text-slate-900 dark:text-white"
            />
            <input
              type="tel"
              required
              placeholder="Phone (e.g. 0300-1234567)"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              className="sm:col-span-4 h-10 rounded-full border border-slate-300/80 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 font-mono text-xs text-slate-900 dark:text-white"
            />
            <button
              type="submit"
              className="sm:col-span-3 h-10 rounded-full btn-3d-primary text-xs font-bold flex items-center justify-center gap-1"
            >
              <Plus className="h-3.5 w-3.5" />
              Add VIP
            </button>
          </form>

          <div className="flex-1 overflow-y-auto pos-scroll divide-y divide-slate-100 dark:divide-slate-800">
            {filtered.map((cust) => {
              const active = cust.id === selectedCustId;
              return (
                <button
                  key={cust.id}
                  type="button"
                  onClick={() => {
                    playPosBeep('tap');
                    setSelectedCustId(cust.id);
                  }}
                  className={`w-full p-4 flex items-center justify-between text-left transition-colors ${
                    active
                      ? 'bg-blue-50/70 dark:bg-blue-950/30'
                      : 'hover:bg-slate-50 dark:hover:bg-slate-900/50'
                  }`}
                >
                  <div>
                    <div className="text-sm font-bold text-slate-900 dark:text-white">{cust.name}</div>
                    <div className="font-mono text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      {cust.phone} · {cust.orderCount} orders
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="font-mono text-sm font-bold text-slate-900 dark:text-white">
                      {formatMoney(cust.totalSpend, shop.currency)}
                    </div>
                    <div className="font-mono text-xs font-semibold text-violet-700 dark:text-violet-400">
                      {cust.loyaltyPoints} pts
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Right VIP Detail & Order History */}
        <div className="lg:col-span-5 glass-bubble-panel rounded-[24px] p-4 sm:p-5 flex flex-col min-h-[320px] lg:min-h-0 overflow-hidden">
          {selectedCustomer ? (
            <>
              <div className="border-b border-slate-200 dark:border-slate-800 pb-3 shrink-0">
                <h2 className="text-base font-bold text-slate-900 dark:text-white">
                  {selectedCustomer.name}
                </h2>
                <p className="font-mono text-xs text-slate-500 dark:text-slate-400">
                  {selectedCustomer.phone}
                </p>
                <div className="mt-3 grid grid-cols-3 gap-2 text-center">
                  <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">Orders</div>
                    <div className="font-mono text-sm font-bold text-slate-900 dark:text-white">
                      {selectedCustomer.orderCount}
                    </div>
                  </div>
                  <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">Lifetime</div>
                    <div className="font-mono text-sm font-bold text-slate-900 dark:text-white">
                      {formatMoney(selectedCustomer.totalSpend, shop.currency)}
                    </div>
                  </div>
                  <div className="p-2.5 rounded-xl bg-violet-50 dark:bg-violet-950/40 border border-violet-200 dark:border-violet-800">
                    <div className="text-[11px] text-violet-700 dark:text-violet-300">Points</div>
                    <div className="font-mono text-sm font-bold text-violet-800 dark:text-violet-200">
                      {selectedCustomer.loyaltyPoints}
                    </div>
                  </div>
                </div>
              </div>

              <div className="mt-3 text-xs font-bold text-slate-700 dark:text-slate-300 shrink-0">
                Recent Paid Orders
              </div>
              <div className="mt-2 flex-1 overflow-y-auto pos-scroll space-y-2">
                {customerOrders.length === 0 ? (
                  <p className="text-xs text-slate-400">No recent orders recorded in current session.</p>
                ) : (
                  customerOrders.map((ord) => (
                    <div
                      key={ord.id}
                      className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 text-xs"
                    >
                      <div className="flex justify-between font-bold text-slate-900 dark:text-white">
                        <span>{ord.orderNumber}</span>
                        <span className="font-mono text-blue-600 dark:text-blue-400">
                          {formatMoney(ord.grandTotal, shop.currency)}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                        {new Date(ord.settledAt || ord.createdAt).toLocaleString()} · +
                        {ord.loyaltyPointsEarned} pts
                      </div>
                    </div>
                  ))
                )}
              </div>
            </>
          ) : (
            <div className="h-full flex flex-col items-center justify-center text-slate-400 text-xs">
              <Users className="h-8 w-8 mb-2" />
              Select a VIP customer to inspect points &amp; order history.
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
