import React, { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  ChefHat,
  Clock,
  Flame,
  Printer,
  RotateCcw,
  UtensilsCrossed,
} from 'lucide-react';
import type { KdsStatus, KdsTicket, KotStation } from '../types/pos';
import { getKdsAutoServeCountdown, getKdsUrgencyLevel } from '../core/posEngine';
import { playPosBeep } from '../services/soundService';

interface KdsBoardViewProps {
  tickets: KdsTicket[];
  autoServeMinutes?: number;
  onAdvanceTicket: (ticketId: string, nextStatus: KdsStatus) => void;
  onToggleItemChecked: (ticketId: string, lineId: string) => void;
  onRecallTicket?: (ticketId: string) => void;
  onPrintTicket?: (ticket: KdsTicket) => Promise<{ ok: boolean; message: string }>;
}

export const KdsBoardView: React.FC<KdsBoardViewProps> = ({
  tickets,
  autoServeMinutes = 40,
  onAdvanceTicket,
  onToggleItemChecked,
  onRecallTicket,
  onPrintTicket,
}) => {
  const [nowMs, setNowMs] = useState(Date.now());
  const [stationFilter, setStationFilter] = useState<'all' | KotStation>('all');
  const [statusView, setStatusView] = useState<'active' | 'served'>('active');
  const [kdsToast, setKdsToast] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 10000);
    return () => clearInterval(id);
  }, []);

  const filteredTickets = tickets.filter((t) => {
    if (stationFilter !== 'all' && t.station !== stationFilter) return false;
    if (statusView === 'active') return t.status !== 'served';
    return t.status === 'served';
  });

  // All-Day Prep Summary aggregates pending un-served line items across active tickets
  const allDayPrepItems = useMemo(() => {
    const counts = new Map<string, number>();
    for (const ticket of tickets) {
      if (ticket.status === 'served') continue;
      if (stationFilter !== 'all' && ticket.station !== stationFilter) continue;
      for (const item of ticket.items) {
        if (item.kdsChecked) continue;
        const label = item.variantName ? `${item.name} (${item.variantName})` : item.name;
        counts.set(label, (counts.get(label) || 0) + item.quantity);
      }
    }
    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8);
  }, [tickets, stationFilter]);

  const latestServedTicket = useMemo(
    () => tickets.find((t) => t.status === 'served'),
    [tickets]
  );

  return (
    <div className="flex-1 min-h-0 flex flex-col p-3 sm:p-5 gap-3 sm:gap-4 overflow-hidden">
      {/* KDS Top Toolbar */}
      <div className="glass-bubble-panel rounded-[22px] p-3.5 sm:p-4 flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div>
          <h1 className="text-lg font-extrabold text-slate-900 dark:text-white flex items-center gap-2">
            <ChefHat className="h-5 w-5 text-blue-600 dark:text-blue-400" />
            Kitchen Display System (KDS)
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            0–5m Emerald · 5–12m Amber · 12m+ Urgent Rose ·{' '}
            {autoServeMinutes > 0 ? `Auto-serve: ${autoServeMinutes}m` : 'Manual serve'} · Tap items to strike off
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 max-w-full">
          <div className="flex items-center gap-1 p-1 bubble-dock rounded-full max-w-full overflow-x-auto no-scrollbar">
            {(
              [
                { id: 'all', label: 'All Stations' },
                { id: 'hot_kitchen', label: 'Hot Kitchen' },
                { id: 'bar_cafe', label: 'Bar / Café' },
                { id: 'dessert', label: 'Dessert' },
              ] as const
            ).map((st) => (
              <button
                key={st.id}
                type="button"
                onClick={() => {
                  playPosBeep('tap');
                  setStationFilter(st.id);
                }}
                className={`h-9 px-3.5 rounded-full text-xs font-bold transition-colors whitespace-nowrap shrink-0 ${
                  stationFilter === st.id
                    ? 'btn-3d-surface'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {st.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1 p-1 bubble-dock rounded-full max-w-full overflow-x-auto no-scrollbar">
            <button
              type="button"
              onClick={() => {
                playPosBeep('tap');
                setStatusView('active');
              }}
              className={`h-9 px-3.5 rounded-full text-xs font-bold whitespace-nowrap shrink-0 ${
                statusView === 'active'
                  ? 'btn-3d-primary'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              Active Queue ({tickets.filter((t) => t.status !== 'served').length})
            </button>
            <button
              type="button"
              onClick={() => {
                playPosBeep('tap');
                setStatusView('served');
              }}
              className={`h-9 px-3.5 rounded-full text-xs font-bold whitespace-nowrap shrink-0 ${
                statusView === 'served'
                  ? 'btn-3d-dark'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              Served ({tickets.filter((t) => t.status === 'served').length})
            </button>
          </div>

          {latestServedTicket && onRecallTicket && (
            <button
              type="button"
              onClick={() => {
                playPosBeep('tap');
                onRecallTicket(latestServedTicket.id);
                setStatusView('active');
              }}
              className="h-10 px-4 rounded-full btn-3d-surface text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0"
              title={`Recall #${String(latestServedTicket.tokenNumber).padStart(3, '0')}`}
            >
              <RotateCcw className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />
              <span>Recall #{String(latestServedTicket.tokenNumber).padStart(3, '0')}</span>
            </button>
          )}
        </div>
      </div>

      {/* All-Day Prep Count Summary Strip */}
      {statusView === 'active' && allDayPrepItems.length > 0 && (
        <div className="glass-bubble-panel rounded-[20px] px-4 py-2.5 flex items-center gap-2 overflow-x-auto no-scrollbar shrink-0">
          <span className="text-[11px] font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-400 whitespace-nowrap shrink-0 mr-1">
            All-Day Prep:
          </span>
          {allDayPrepItems.map(([label, qty]) => (
            <div
              key={label}
              className="px-3 py-1 rounded-full bg-white/80 dark:bg-slate-800/80 border border-slate-200/80 dark:border-slate-700 text-xs font-semibold text-slate-800 dark:text-slate-200 whitespace-nowrap shrink-0 flex items-center gap-1.5"
            >
              <span className="font-mono font-extrabold text-blue-600 dark:text-blue-400">
                {qty}x
              </span>
              <span>{label}</span>
            </div>
          ))}
        </div>
      )}

      {kdsToast && (
        <div
          className={`rounded-2xl px-4 py-2 text-xs font-semibold border shrink-0 ${
            kdsToast.ok
              ? 'bg-emerald-50/90 dark:bg-emerald-950/60 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300'
              : 'bg-rose-50/90 dark:bg-rose-950/60 border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-300'
          }`}
        >
          {kdsToast.text}
        </div>
      )}

      {/* Live KDS Ticket Grid */}
      <div className="flex-1 min-h-0 overflow-y-auto pos-scroll">
        {filteredTickets.length === 0 ? (
          <div className="h-64 glass-bubble-panel rounded-[24px] flex flex-col items-center justify-center text-slate-500 dark:text-slate-400 text-sm">
            <UtensilsCrossed className="h-8 w-8 text-slate-300 dark:text-slate-600 mb-2" />
            <p>No {statusView} kitchen tickets in this station view.</p>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3 sm:gap-4 pb-4">
            {filteredTickets.map((ticket) => {
              const urgency = getKdsUrgencyLevel(ticket.createdAt, nowMs);
              const autoCountdown =
                ticket.status !== 'served' && autoServeMinutes > 0
                  ? getKdsAutoServeCountdown(ticket.createdAt, autoServeMinutes, nowMs)
                  : null;
              const urgencyBadge =
                urgency.level === 'rose'
                  ? 'bg-rose-600 text-white ring-2 ring-rose-300 dark:ring-rose-500/40'
                  : urgency.level === 'amber'
                  ? 'bg-amber-500 text-white'
                  : 'bg-emerald-600 text-white';

              const cardBorder =
                ticket.status === 'ready'
                  ? 'border-emerald-400 dark:border-emerald-600'
                  : urgency.level === 'rose'
                  ? 'border-rose-400 dark:border-rose-600'
                  : 'border-slate-200 dark:border-slate-800';

              return (
                <div
                  key={ticket.id}
                  className={`glass-bubble-panel rounded-[24px] border ${cardBorder} flex flex-col justify-between overflow-hidden`}
                >
                  <div>
                    {/* Ticket Header */}
                    <div className="px-4 py-3 bg-slate-900 dark:bg-[#090E1A] text-white flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-mono text-sm font-bold truncate">
                          #{String(ticket.tokenNumber).padStart(3, '0')} ·{' '}
                          {ticket.tableName || ticket.orderType.replace('_', ' ').toUpperCase()}
                        </div>
                        <div className="text-[11px] text-slate-300 truncate">
                          {ticket.orderNumber} · {ticket.station.replace('_', ' ')} ·{' '}
                          {ticket.waiterName}
                        </div>
                      </div>
                      <div className="flex flex-col items-end gap-1 shrink-0">
                        <span
                          className={`px-2 py-1 rounded-md font-mono text-[11px] font-bold flex items-center gap-1 whitespace-nowrap ${urgencyBadge}`}
                        >
                          <Clock className="h-3 w-3 shrink-0" />
                          {urgency.label}
                        </span>
                        {autoCountdown && (
                          <span className="font-mono text-[10px] text-slate-300 tabular-nums whitespace-nowrap">
                            Auto in {autoCountdown.remainingMinutes}m
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Ticket Line Items (Tap to strike off) */}
                    <div className="p-3 space-y-2">
                      {ticket.items.map((item) => (
                        <button
                          key={item.lineId}
                          type="button"
                          onClick={() => {
                            playPosBeep('tap');
                            onToggleItemChecked(ticket.id, item.lineId);
                          }}
                          className={`w-full min-h-11 p-2.5 rounded-lg border text-left transition-colors ${
                            item.kdsChecked
                              ? 'border-emerald-200 dark:border-emerald-800 bg-emerald-50/60 dark:bg-emerald-950/30 line-through text-slate-400 dark:text-slate-500'
                              : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/70 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-900 dark:text-slate-100'
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <span className="text-sm font-bold">
                              <span className="font-mono mr-1.5">{item.quantity}x</span>
                              {item.name}
                            </span>
                            {item.variantName && (
                              <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                                {item.variantName}
                              </span>
                            )}
                          </div>
                          {item.modifiers.length > 0 && (
                            <div className="mt-1 text-xs font-semibold text-rose-600 dark:text-rose-400">
                              + {item.modifiers.map((m) => m.name).join(', ')}
                            </div>
                          )}
                          {item.kitchenNote && (
                            <div className="mt-0.5 text-xs font-semibold text-amber-700 dark:text-amber-400">
                              Note: {item.kitchenNote}
                            </div>
                          )}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Workflow Advance Buttons (iPhone 3D Bubbles) */}
                  <div className="p-3 border-t border-slate-200/70 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 flex items-center gap-2">
                    {onPrintTicket && (
                      <button
                        type="button"
                        aria-label={`Print KOT #${String(ticket.tokenNumber).padStart(3, '0')}`}
                        title="Print this KOT directly to Kitchen Printer"
                        onClick={async () => {
                          playPosBeep('tap');
                          const res = await onPrintTicket(ticket);
                          if (!res.ok) playPosBeep('error');
                          setKdsToast({
                            ok: res.ok,
                            text: res.ok
                              ? `Printed KOT #${String(ticket.tokenNumber).padStart(3, '0')}: ${res.message}`
                              : `KOT print failed: ${res.message}`,
                          });
                          setTimeout(() => setKdsToast(null), 3200);
                        }}
                        className="h-11 w-11 rounded-full btn-3d-surface flex items-center justify-center shrink-0"
                      >
                        <Printer className="h-4 w-4 text-slate-700 dark:text-slate-200" />
                      </button>
                    )}
                    {ticket.status === 'queued' && (
                      <button
                        type="button"
                        onClick={() => {
                          playPosBeep('kot');
                          onAdvanceTicket(ticket.id, 'cooking');
                        }}
                        className="h-11 flex-1 rounded-full btn-3d-amber text-xs font-extrabold flex items-center justify-center gap-1.5"
                      >
                        <Flame className="h-4 w-4" />
                        Start Cooking
                      </button>
                    )}
                    {ticket.status === 'cooking' && (
                      <button
                        type="button"
                        onClick={() => {
                          playPosBeep('add');
                          onAdvanceTicket(ticket.id, 'ready');
                        }}
                        className="h-11 flex-1 rounded-full btn-3d-emerald text-xs font-extrabold flex items-center justify-center gap-1.5"
                      >
                        <CheckCircle2 className="h-4 w-4" />
                        Mark Ready
                      </button>
                    )}
                    {ticket.status === 'ready' && (
                      <button
                        type="button"
                        onClick={() => {
                          playPosBeep('settle');
                          onAdvanceTicket(ticket.id, 'served');
                        }}
                        className="h-11 flex-1 rounded-full btn-3d-primary text-xs font-extrabold flex items-center justify-center gap-1.5"
                      >
                        <UtensilsCrossed className="h-4 w-4" />
                        Mark Served
                      </button>
                    )}
                    {ticket.status === 'served' && (
                      <div className="flex-1 flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                          {ticket.autoServed
                            ? `Auto-Served (${autoServeMinutes}m)`
                            : 'Completed & Served'}
                        </span>
                        {onRecallTicket && (
                          <button
                            type="button"
                            onClick={() => {
                              playPosBeep('tap');
                              onRecallTicket(ticket.id);
                            }}
                            className="h-9 px-3.5 rounded-full btn-3d-surface text-xs font-bold flex items-center gap-1"
                          >
                            <RotateCcw className="h-3 w-3" />
                            Recall
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
