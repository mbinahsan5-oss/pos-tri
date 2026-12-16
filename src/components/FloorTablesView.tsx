import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowRightLeft,
  CalendarClock,
  CheckCircle2,
  Clock,
  LayoutGrid,
  MapPin,
  Merge,
  Minus,
  Pencil,
  Plus,
  Printer,
  QrCode,
  Receipt,
  Sparkles,
  Trash2,
  UserCheck,
  Users,
  Utensils,
  X,
} from 'lucide-react';
import type {
  FloorTable,
  Order,
  PrinterSettings,
  ShopConfig,
  TableReservation,
  TableStatus,
} from '../types/pos';
import {
  computeItemLineTotals,
  computeItemUnitTotal,
  formatMoney,
  roundMoney,
} from '../core/posEngine';
import { playPosBeep } from '../services/soundService';
import { buildShopWebsiteUrl } from '../services/shopUrlService';
import {
  dispatchThermalPrintJob,
  resolveSafeThermalColumns,
} from '../services/printerService';
import { ReceiptQrSvg } from './MenuArtwork';
import { ShopWebsiteQrModal } from './ShopWebsiteQrModal';

interface FloorTablesViewProps {
  shop: ShopConfig;
  tables: FloorTable[];
  orders: Order[];
  printers?: PrinterSettings;
  canAddTable?: boolean;
  onOpenTableInPos: (tableId: string, activeOrderId?: string, prefillGuests?: number) => void;
  onTransferTable: (fromTableId: string, toTableId: string) => void;
  onMergeTables: (sourceTableId: string, targetTableId: string) => void;
  onMarkPreBill: (tableId: string) => void;
  onSetTableStatus?: (
    tableId: string,
    status: TableStatus,
    patch?: {
      currentGuests?: number;
      assignedWaiterName?: string;
      reservation?: TableReservation;
    }
  ) => void;
  onAddTable?: (payload: {
    name: string;
    zone: FloorTable['zone'];
    seats: number;
    shape?: FloorTable['shape'];
  }) => void;
  onUpdateTable?: (
    tableId: string,
    patch: {
      name: string;
      zone: FloorTable['zone'];
      seats: number;
      shape?: FloorTable['shape'];
    }
  ) => void;
  onDeleteTable?: (tableId: string) => void;
}

type StatusFilter = 'all' | TableStatus;
type ViewMode = 'map' | 'cards';

function resolveTableShape(table: FloorTable): 'round' | 'square' | 'booth' {
  if (table.shape) return table.shape;
  if (table.zone === 'VIP Lounge' || table.seats >= 6) return 'booth';
  if (table.seats <= 2) return 'round';
  return 'square';
}

function buildPreBillThermalText(
  shop: ShopConfig,
  table: FloorTable,
  order: Order,
  cols: number
): string {
  const safeCols = Math.max(28, cols);
  const sep = '-'.repeat(safeCols);
  const dbl = '='.repeat(safeCols);
  const center = (s: string) => {
    const clean = s.slice(0, safeCols);
    const left = Math.max(0, Math.floor((safeCols - clean.length) / 2));
    return ' '.repeat(left) + clean;
  };
  const row = (l: string, r: string) => {
    const maxL = Math.max(4, safeCols - r.length - 1);
    const left = l.slice(0, maxL);
    const gap = Math.max(1, safeCols - left.length - r.length);
    return left + ' '.repeat(gap) + r;
  };

  const lines: string[] = [
    center(shop.name.toUpperCase()),
    center(`${shop.branch} · ${shop.city}`),
    dbl,
    center('PROFORMA PRE-BILL (NOT PAID)'),
    sep,
    row(`INV: ${order.orderNumber}`, table.name),
    row(
      `Token #${String(order.tokenNumber).padStart(3, '0')}`,
      new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    ),
    sep,
  ];

  for (const item of order.items) {
    const lineTotals = computeItemLineTotals(item);
    const amt = roundMoney(lineTotals.netLine).toLocaleString('en-US');
    const qtyLabel = `${item.quantity}x ${item.name}`;
    lines.push(row(qtyLabel, amt));
    if (item.variantName || item.modifiers.length > 0) {
      const mods = [item.variantName, ...item.modifiers.map((m) => m.name)]
        .filter(Boolean)
        .join(', ');
      lines.push(`  + ${mods}`.slice(0, safeCols));
    }
  }

  lines.push(sep);
  lines.push(row('Subtotal', formatMoney(order.subtotal, shop.currency)));
  if (order.discountTotal > 0) {
    lines.push(row('Discount', `-${formatMoney(order.discountTotal, shop.currency)}`));
  }
  if ((order.serviceChargeAmount || 0) > 0) {
    lines.push(row('Service Charge', formatMoney(order.serviceChargeAmount || 0, shop.currency)));
  }
  lines.push(row(`Tax (${shop.taxRate}%)`, formatMoney(order.taxTotal, shop.currency)));
  lines.push(dbl);
  lines.push(row('TOTAL DUE', formatMoney(order.grandTotal, shop.currency)));
  lines.push(dbl);
  lines.push(center('Please settle bill at counter'));
  lines.push(center(shop.billPartnerDomain || 'trivoxsolutions.online'));
  return lines.join('\n');
}

function getStatusMeta(status: TableStatus): {
  label: string;
  dotClass: string;
  textClass: string;
  surfaceClass: string;
} {
  switch (status) {
    case 'occupied':
      return {
        label: 'Occupied',
        dotClass: 'bg-amber-500',
        textClass: 'text-amber-700 dark:text-amber-300',
        surfaceClass:
          'border-amber-300/90 dark:border-amber-700/80 bg-amber-50/75 dark:bg-amber-950/35',
      };
    case 'prebill':
      return {
        label: 'Pre-Bill',
        dotClass: 'bg-violet-500',
        textClass: 'text-violet-700 dark:text-violet-300',
        surfaceClass:
          'border-violet-300/90 dark:border-violet-700/80 bg-violet-50/75 dark:bg-violet-950/35',
      };
    case 'reserved':
      return {
        label: 'Reserved',
        dotClass: 'bg-blue-500',
        textClass: 'text-blue-700 dark:text-blue-300',
        surfaceClass:
          'border-blue-300/90 dark:border-blue-700/80 bg-blue-50/75 dark:bg-blue-950/35',
      };
    case 'cleaning':
      return {
        label: 'Cleaning',
        dotClass: 'bg-cyan-500',
        textClass: 'text-cyan-700 dark:text-cyan-300',
        surfaceClass:
          'border-cyan-300/90 dark:border-cyan-700/80 bg-cyan-50/75 dark:bg-cyan-950/35',
      };
    default:
      return {
        label: 'Available',
        dotClass: 'bg-emerald-500',
        textClass: 'text-emerald-700 dark:text-emerald-300',
        surfaceClass:
          'border-emerald-200/90 dark:border-emerald-800/60 bg-white/95 dark:bg-[#111827]/90',
      };
  }
}

export const FloorTablesView: React.FC<FloorTablesViewProps> = ({
  shop,
  tables,
  orders,
  printers,
  canAddTable = true,
  onOpenTableInPos,
  onTransferTable,
  onMergeTables,
  onMarkPreBill,
  onSetTableStatus,
  onAddTable,
  onUpdateTable,
  onDeleteTable,
}) => {
  const [nowMs, setNowMs] = useState(Date.now());
  const [viewMode, setViewMode] = useState<ViewMode>('map');
  const [zoneFilter, setZoneFilter] = useState<string>('All');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [selectedTableId, setSelectedTableId] = useState<string | null>(tables[0]?.id ?? null);

  const [transferSourceId, setTransferSourceId] = useState<string | null>(null);
  const [transferTargetId, setTransferTargetId] = useState<string>('');
  const [mergeSourceId, setMergeSourceId] = useState<string | null>(null);
  const [mergeTargetId, setMergeTargetId] = useState<string>('');
  const [proformaTable, setProformaTable] = useState<{ table: FloorTable; order: Order } | null>(
    null
  );
  const [printingPreBill, setPrintingPreBill] = useState(false);
  const [preBillPrintMsg, setPreBillPrintMsg] = useState('');
  const [qrModalTableName, setQrModalTableName] = useState<string | null>(null);

  // Add / Edit Table modals
  const [showAddModal, setShowAddModal] = useState(false);
  const [newTableName, setNewTableName] = useState('');
  const [newTableZone, setNewTableZone] = useState<FloorTable['zone']>('Main Hall');
  const [newTableSeats, setNewTableSeats] = useState(4);
  const [newTableShape, setNewTableShape] = useState<NonNullable<FloorTable['shape']>>('square');

  const [editingTable, setEditingTable] = useState<FloorTable | null>(null);
  const [editTableName, setEditTableName] = useState('');
  const [editTableZone, setEditTableZone] = useState<FloorTable['zone']>('Main Hall');
  const [editTableSeats, setEditTableSeats] = useState(4);
  const [editTableShape, setEditTableShape] = useState<NonNullable<FloorTable['shape']>>('square');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Reservation modal
  const [reservingTable, setReservingTable] = useState<FloorTable | null>(null);
  const [resGuestName, setResGuestName] = useState('');
  const [resPhone, setResPhone] = useState('');
  const [resPartySize, setResPartySize] = useState(4);
  const [resTimeLabel, setResTimeLabel] = useState('7:30 PM');
  const [resNotes, setResNotes] = useState('');

  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 15000);
    return () => clearInterval(id);
  }, []);

  const orderById = useMemo(() => new Map(orders.map((o) => [o.id, o])), [orders]);

  const zones = useMemo(
    () => ['All', ...Array.from(new Set(tables.map((t) => t.zone)))],
    [tables]
  );

  const visibleTables = useMemo(
    () =>
      tables.filter((t) => {
        if (zoneFilter !== 'All' && t.zone !== zoneFilter) return false;
        if (statusFilter !== 'all' && t.status !== statusFilter) return false;
        return true;
      }),
    [tables, zoneFilter, statusFilter]
  );

  const groupedZones = useMemo(() => {
    const groups = new Map<FloorTable['zone'], FloorTable[]>();
    for (const t of visibleTables) {
      const list = groups.get(t.zone) || [];
      list.push(t);
      groups.set(t.zone, list);
    }
    return Array.from(groups.entries());
  }, [visibleTables]);

  const selectedTable = useMemo(
    () => tables.find((t) => t.id === selectedTableId) || null,
    [tables, selectedTableId]
  );
  const selectedOrder = selectedTable?.activeOrderId
    ? orderById.get(selectedTable.activeOrderId)
    : undefined;

  const getElapsedLabel = (sinceIso?: string) => {
    if (!sinceIso) return '0m';
    const mins = Math.max(0, Math.floor((nowMs - new Date(sinceIso).getTime()) / 60000));
    if (mins >= 60) {
      return `${Math.floor(mins / 60)}h ${mins % 60}m`;
    }
    return `${mins}m`;
  };

  const metrics = useMemo(() => {
    const available = tables.filter((t) => t.status === 'available').length;
    const occupied = tables.filter((t) => t.status === 'occupied').length;
    const prebill = tables.filter((t) => t.status === 'prebill').length;
    const reserved = tables.filter((t) => t.status === 'reserved').length;
    const cleaning = tables.filter((t) => t.status === 'cleaning').length;
    const totalSeats = tables.reduce((s, t) => s + t.seats, 0);
    const activeTables = tables.filter(
      (t) => t.status === 'occupied' || t.status === 'prebill'
    );
    const seatedGuests = activeTables.reduce((s, t) => {
      const ord = t.activeOrderId ? orderById.get(t.activeOrderId) : undefined;
      return s + (t.currentGuests ?? ord?.guestCount ?? Math.min(2, t.seats));
    }, 0);
    const openRevenue = activeTables.reduce((s, t) => {
      const ord = t.activeOrderId ? orderById.get(t.activeOrderId) : undefined;
      return s + (ord?.grandTotal || 0);
    }, 0);
    const occupancyPct =
      tables.length > 0 ? Math.round((activeTables.length / tables.length) * 100) : 0;

    return {
      available,
      occupied,
      prebill,
      reserved,
      cleaning,
      totalSeats,
      seatedGuests,
      openRevenue,
      occupancyPct,
      activeCount: activeTables.length,
    };
  }, [tables, orderById]);

  const handleOpenEditModal = (table: FloorTable) => {
    playPosBeep('tap');
    setEditingTable(table);
    setEditTableName(table.name);
    setEditTableZone(table.zone);
    setEditTableSeats(table.seats);
    setEditTableShape(resolveTableShape(table));
    setConfirmDeleteId(null);
  };

  const handleOpenReserveModal = (table: FloorTable) => {
    playPosBeep('tap');
    setReservingTable(table);
    setResGuestName(table.reservation?.guestName || '');
    setResPhone(table.reservation?.phone || '');
    setResPartySize(table.reservation?.partySize || table.seats);
    setResTimeLabel(table.reservation?.timeLabel || '7:30 PM');
    setResNotes(table.reservation?.notes || '');
  };

  const handlePrintThermalPreBill = async () => {
    if (!proformaTable) return;
    setPreBillPrintMsg('');
    if (!printers?.customerPrinter) {
      window.print();
      return;
    }
    setPrintingPreBill(true);
    try {
      const cols = resolveSafeThermalColumns(
        printers.customerPrinter.paperWidth,
        printers.customerPrinter.escposColumns,
        printers.customerPrinter.useFontB
      );
      const text = buildPreBillThermalText(
        shop,
        proformaTable.table,
        proformaTable.order,
        cols
      );
      const res = await dispatchThermalPrintJob(
        printers.customerPrinter,
        'customer_receipt',
        text
      );
      if (res.ok) {
        playPosBeep('settle');
        setPreBillPrintMsg(`Pre-Bill printed to ${res.modeUsed}`);
      } else {
        playPosBeep('error');
        setPreBillPrintMsg(res.message);
      }
    } catch (err) {
      playPosBeep('error');
      setPreBillPrintMsg(
        err instanceof Error ? err.message : 'Unable to print thermal Pre-Bill.'
      );
    } finally {
      setPrintingPreBill(false);
    }
  };

  const renderChairsAndSurface = (table: FloorTable, isSelected: boolean) => {
    const activeOrder = table.activeOrderId ? orderById.get(table.activeOrderId) : undefined;
    const shape = resolveTableShape(table);
    const meta = getStatusMeta(table.status);
    const pax =
      table.currentGuests ?? activeOrder?.guestCount ?? table.reservation?.partySize ?? undefined;

    const topCount = shape === 'round' ? 1 : Math.ceil(table.seats / 2);
    const bottomCount = shape === 'round' ? 1 : Math.floor(table.seats / 2);
    const showSideChairs = shape === 'round' && table.seats >= 4;

    const chairDot = (occupiedStyle: boolean) =>
      `h-2.5 w-6 rounded-full border transition-colors ${
        occupiedStyle
          ? 'bg-slate-400/75 dark:bg-slate-500/80 border-slate-500/60 dark:border-slate-400/50'
          : 'bg-slate-200/90 dark:bg-slate-700/80 border-slate-300 dark:border-slate-600'
      }`;

    return (
      <div
        role="button"
        tabIndex={0}
        onClick={() => {
          playPosBeep('tap');
          setSelectedTableId(table.id);
        }}
        onDoubleClick={() => {
          playPosBeep('tap');
          onOpenTableInPos(table.id, activeOrder?.id, pax);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            setSelectedTableId(table.id);
          }
        }}
        aria-pressed={isSelected}
        className={`group flex flex-col items-center cursor-pointer select-none focus:outline-none ${
          shape === 'booth' ? 'sm:col-span-2 lg:col-span-1' : ''
        }`}
      >
        {/* Top Chairs */}
        <div className="flex items-center justify-center gap-2 mb-1.5 h-3">
          {Array.from({ length: Math.min(4, topCount) }).map((_, i) => (
            <span key={`tc-${i}`} className={chairDot(Boolean(activeOrder))} />
          ))}
        </div>

        {/* Middle Row: Optional Left Chair + Tabletop + Optional Right Chair */}
        <div className="w-full flex items-center justify-center gap-1.5">
          {showSideChairs && (
            <span className="h-6 w-2.5 rounded-full bg-slate-200/90 dark:bg-slate-700/80 border border-slate-300 dark:border-slate-600 shrink-0" />
          )}

          {/* Tabletop */}
          <div
            className={`w-full min-h-[126px] border-2 px-3.5 py-3 flex flex-col justify-between transition-all ${
              shape === 'round'
                ? 'max-w-[196px] rounded-[42px]'
                : shape === 'booth'
                ? 'rounded-[24px]'
                : 'rounded-[22px]'
            } ${meta.surfaceClass} ${
              isSelected
                ? 'ring-2 ring-blue-500 ring-offset-2 ring-offset-slate-50 dark:ring-offset-slate-950 shadow-lg'
                : 'shadow-sm hover:shadow-md'
            }`}
          >
            {/* Top row: Name + Status dot */}
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="text-sm font-extrabold text-slate-900 dark:text-white truncate">
                  {table.name}
                </div>
                <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400 tabular-nums">
                  {pax ? `${pax}/${table.seats} guests` : `${table.seats} seats`}
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0 pt-0.5">
                <span className={`h-2 w-2 rounded-full ${meta.dotClass}`} />
                <span className={`text-[10.5px] font-extrabold uppercase tracking-wide ${meta.textClass}`}>
                  {meta.label}
                </span>
              </div>
            </div>

            {/* Center/Bottom Status Content */}
            {activeOrder ? (
              <div className="pt-2 border-t border-slate-300/50 dark:border-slate-700/60 space-y-0.5">
                <div className="flex items-center justify-between text-xs tabular-nums">
                  <span className="font-mono font-semibold text-slate-600 dark:text-slate-300">
                    {activeOrder.orderNumber}
                  </span>
                  <span className="font-mono font-extrabold text-slate-900 dark:text-white">
                    {formatMoney(activeOrder.grandTotal, shop.currency)}
                  </span>
                </div>
                <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                  <span>{activeOrder.items.length} items</span>
                  <span className="font-mono font-semibold inline-flex items-center gap-1">
                    <Clock className="h-3 w-3" />
                    {getElapsedLabel(table.occupiedSince || activeOrder.createdAt)}
                  </span>
                </div>
              </div>
            ) : table.status === 'reserved' && table.reservation ? (
              <div className="pt-2 border-t border-blue-200/70 dark:border-blue-800/60 space-y-0.5">
                <div className="text-xs font-bold text-slate-900 dark:text-white truncate">
                  {table.reservation.guestName}
                </div>
                <div className="text-[11px] font-mono text-blue-700 dark:text-blue-300 tabular-nums">
                  {table.reservation.timeLabel} · {table.reservation.partySize} pax
                </div>
              </div>
            ) : table.status === 'cleaning' ? (
              <div className="pt-2 border-t border-cyan-200/70 dark:border-cyan-800/60 text-[11px] font-semibold text-cyan-800 dark:text-cyan-300">
                Table being cleared &amp; sanitized
              </div>
            ) : (
              <div className="pt-2 border-t border-slate-200/60 dark:border-slate-800 text-[11px] text-slate-400 dark:text-slate-500 flex items-center justify-between">
                <span>Tap to manage</span>
                <span className="font-medium text-emerald-600 dark:text-emerald-400 opacity-0 group-hover:opacity-100 transition-opacity">
                  Double-tap POS
                </span>
              </div>
            )}
          </div>

          {showSideChairs && (
            <span className="h-6 w-2.5 rounded-full bg-slate-200/90 dark:bg-slate-700/80 border border-slate-300 dark:border-slate-600 shrink-0" />
          )}
        </div>

        {/* Bottom Chairs */}
        <div className="flex items-center justify-center gap-2 mt-1.5 h-3">
          {Array.from({ length: Math.min(4, Math.max(1, bottomCount)) }).map((_, i) => (
            <span key={`bc-${i}`} className={chairDot(Boolean(activeOrder))} />
          ))}
        </div>
      </div>
    );
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col p-3 sm:p-5 gap-3 sm:gap-4 overflow-hidden">
      {/* Unified Header & Live Occupancy Bar */}
      <div className="glass-bubble-panel rounded-[22px] p-4 space-y-3 shrink-0">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-lg font-extrabold text-slate-900 dark:text-white tracking-tight">
              Dine-In Floor &amp; Tables
            </h1>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600 dark:text-slate-400 mt-0.5 tabular-nums">
              <span className="font-bold text-slate-900 dark:text-white">
                {metrics.activeCount}/{tables.length} Active ({metrics.occupancyPct}%)
              </span>
              <span aria-hidden="true">·</span>
              <span>
                {metrics.seatedGuests}/{metrics.totalSeats} Seated Guests
              </span>
              <span aria-hidden="true">·</span>
              <span className="font-mono font-bold text-blue-600 dark:text-blue-400">
                Open Bills: {formatMoney(metrics.openRevenue, shop.currency)}
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Map / Cards Toggle */}
            <div className="flex items-center gap-1 p-1 bubble-dock rounded-full">
              <button
                type="button"
                onClick={() => {
                  playPosBeep('tap');
                  setViewMode('map');
                }}
                className={`h-8 px-3 rounded-full text-xs font-bold flex items-center gap-1.5 ${
                  viewMode === 'map'
                    ? 'btn-3d-primary'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                <MapPin className="h-3.5 w-3.5" />
                <span>Floor Map</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  playPosBeep('tap');
                  setViewMode('cards');
                }}
                className={`h-8 px-3 rounded-full text-xs font-bold flex items-center gap-1.5 ${
                  viewMode === 'cards'
                    ? 'btn-3d-primary'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                <LayoutGrid className="h-3.5 w-3.5" />
                <span>Grid Cards</span>
              </button>
            </div>

            <button
              type="button"
              onClick={() => {
                playPosBeep('tap');
                setQrModalTableName(selectedTable?.name || tables[0]?.name || '');
              }}
              className="h-9 px-3.5 rounded-full btn-3d-surface text-xs font-bold flex items-center gap-1.5 whitespace-nowrap"
              title="Generate & print table QR codes that open your shop website"
            >
              <QrCode className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
              <span>Table QRs</span>
            </button>

            {canAddTable && onAddTable && (
              <button
                type="button"
                onClick={() => {
                  playPosBeep('tap');
                  setNewTableName(`Table ${tables.length + 1}`);
                  setNewTableSeats(4);
                  setNewTableShape('square');
                  setShowAddModal(true);
                }}
                className="h-9 px-4 rounded-full btn-3d-primary text-xs font-bold flex items-center gap-1.5 whitespace-nowrap"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Add Table</span>
              </button>
            )}
          </div>
        </div>

        {/* Zone & Status Filter Row */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 pt-2.5 border-t border-slate-200/70 dark:border-slate-800">
          <div className="flex items-center gap-1 p-1 bubble-dock rounded-full overflow-x-auto no-scrollbar max-w-full">
            {zones.map((z) => (
              <button
                key={z}
                type="button"
                onClick={() => {
                  playPosBeep('tap');
                  setZoneFilter(z);
                }}
                className={`h-8 px-3 rounded-full text-xs font-bold whitespace-nowrap ${
                  zoneFilter === z
                    ? 'btn-3d-surface'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {z}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            {(
              [
                { id: 'all', label: `All (${tables.length})`, dot: 'bg-slate-400' },
                { id: 'available', label: `Available (${metrics.available})`, dot: 'bg-emerald-500' },
                { id: 'occupied', label: `Occupied (${metrics.occupied})`, dot: 'bg-amber-500' },
                { id: 'prebill', label: `Pre-Bill (${metrics.prebill})`, dot: 'bg-violet-500' },
                { id: 'reserved', label: `Reserved (${metrics.reserved})`, dot: 'bg-blue-500' },
                { id: 'cleaning', label: `Cleaning (${metrics.cleaning})`, dot: 'bg-cyan-500' },
              ] as const
            ).map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => {
                  playPosBeep('tap');
                  setStatusFilter(f.id);
                }}
                className={`h-8 px-3 rounded-full text-[11.5px] font-bold flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                  statusFilter === f.id
                    ? 'btn-3d-dark'
                    : 'btn-3d-surface text-slate-600 dark:text-slate-300'
                }`}
              >
                <span className={`h-2 w-2 rounded-full ${f.dot}`} />
                <span>{f.label}</span>
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Main Floor Workspace */}
      <div className="flex-1 min-h-0 overflow-y-auto pos-scroll space-y-5 pr-0.5">
        {visibleTables.length === 0 ? (
          <div className="glass-bubble-panel rounded-[24px] p-10 text-center space-y-2">
            <div className="text-sm font-extrabold text-slate-900 dark:text-white">
              No tables match your current zone or status filter
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Switch back to All Zones &amp; All Statuses to view your floor plan.
            </p>
            <button
              type="button"
              onClick={() => {
                setZoneFilter('All');
                setStatusFilter('all');
              }}
              className="mt-2 h-9 px-4 rounded-full btn-3d-primary text-xs font-bold"
            >
              Reset Floor Filters
            </button>
          </div>
        ) : viewMode === 'map' ? (
          groupedZones.map(([zoneName, zoneTables]) => {
            const openInZone = zoneTables.filter(
              (t) => t.status === 'occupied' || t.status === 'prebill'
            ).length;
            return (
              <section
                key={zoneName}
                className="glass-bubble-panel rounded-[24px] p-5 space-y-4"
              >
                <div className="flex items-center justify-between border-b border-slate-200/70 dark:border-slate-800 pb-2.5">
                  <div className="flex items-center gap-2">
                    <MapPin className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                    <h2 className="text-sm font-extrabold text-slate-900 dark:text-white">
                      {zoneName}
                    </h2>
                  </div>
                  <span className="text-xs font-mono font-semibold text-slate-500 dark:text-slate-400 tabular-nums">
                    {zoneTables.length} tables · {openInZone} active
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-5 pt-1">
                  {zoneTables.map((table) => (
                    <React.Fragment key={table.id}>
                      {renderChairsAndSurface(table, selectedTable?.id === table.id)}
                    </React.Fragment>
                  ))}
                </div>
              </section>
            );
          })
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4 pb-2">
            {visibleTables.map((table) => {
              const activeOrder = table.activeOrderId
                ? orderById.get(table.activeOrderId)
                : undefined;
              const meta = getStatusMeta(table.status);
              const pax =
                table.currentGuests ??
                activeOrder?.guestCount ??
                table.reservation?.partySize ??
                table.seats;

              return (
                <div
                  key={table.id}
                  onClick={() => setSelectedTableId(table.id)}
                  className={`glass-bubble-panel rounded-[24px] border p-4 flex flex-col justify-between transition-all ${
                    meta.surfaceClass
                  } ${selectedTable?.id === table.id ? 'ring-2 ring-blue-500' : ''}`}
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <h2 className="text-base font-extrabold text-slate-900 dark:text-white truncate">
                          {table.name}
                        </h2>
                        <p className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1.5 mt-0.5 tabular-nums">
                          <span>{table.zone}</span>
                          <span aria-hidden="true">·</span>
                          <span className="inline-flex items-center gap-1 font-mono font-semibold">
                            <Users className="h-3 w-3" />
                            {activeOrder || table.status === 'reserved'
                              ? `${pax}/${table.seats}`
                              : table.seats}
                          </span>
                        </p>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {canAddTable && (onUpdateTable || onDeleteTable) && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleOpenEditModal(table);
                            }}
                            title={`Edit or remove ${table.name}`}
                            aria-label={`Edit table ${table.name}`}
                            className="h-8 w-8 rounded-full btn-3d-surface flex items-center justify-center shrink-0"
                          >
                            <Pencil className="h-3.5 w-3.5 text-slate-600 dark:text-slate-300" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            playPosBeep('tap');
                            setQrModalTableName(table.name);
                          }}
                          title={`Open QR code for ${table.name}`}
                          aria-label={`Table QR code for ${table.name}`}
                          className="h-8 w-8 rounded-full btn-3d-surface flex items-center justify-center shrink-0"
                        >
                          <QrCode className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                        </button>
                      </div>
                    </div>

                    <div className="mt-2.5 flex items-center gap-1.5">
                      <span className={`h-2 w-2 rounded-full ${meta.dotClass}`} />
                      <span className={`text-[11px] font-extrabold uppercase tracking-wide ${meta.textClass}`}>
                        {meta.label}
                      </span>
                    </div>

                    {activeOrder ? (
                      <div className="mt-3 pt-3 border-t border-slate-200/70 dark:border-slate-800 space-y-1.5 tabular-nums">
                        <div className="flex items-center justify-between text-xs">
                          <span className="text-slate-600 dark:text-slate-400 flex items-center gap-1">
                            <Clock className="h-3.5 w-3.5" />
                            Elapsed
                          </span>
                          <span className="font-mono font-bold text-slate-900 dark:text-white">
                            {getElapsedLabel(table.occupiedSince || activeOrder.createdAt)}
                          </span>
                        </div>
                        <div className="flex items-center justify-between text-xs">
                          <span className="text-slate-600 dark:text-slate-400">
                            Order {activeOrder.orderNumber}
                          </span>
                          <span className="font-mono font-extrabold text-blue-600 dark:text-blue-400 text-sm">
                            {formatMoney(activeOrder.grandTotal, shop.currency)}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                          {activeOrder.items.length} item(s) ·{' '}
                          {table.assignedWaiterName || activeOrder.createdByName}
                        </div>
                      </div>
                    ) : table.status === 'reserved' && table.reservation ? (
                      <div className="mt-3 pt-3 border-t border-blue-200/70 dark:border-blue-800/60 space-y-1 text-xs">
                        <div className="font-bold text-slate-900 dark:text-white">
                          {table.reservation.guestName} ({table.reservation.partySize} pax)
                        </div>
                        <div className="font-mono text-[11px] text-blue-700 dark:text-blue-300">
                          {table.reservation.timeLabel}
                          {table.reservation.phone ? ` · ${table.reservation.phone}` : ''}
                        </div>
                        {table.reservation.notes && (
                          <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                            {table.reservation.notes}
                          </div>
                        )}
                      </div>
                    ) : table.status === 'cleaning' ? (
                      <div className="mt-3 pt-3 border-t border-cyan-200/70 dark:border-cyan-800/60 text-xs text-cyan-800 dark:text-cyan-300">
                        Bussing / Sanitizing table
                      </div>
                    ) : (
                      <div className="mt-3 pt-3 border-t border-slate-100 dark:border-slate-800 text-xs text-slate-400 dark:text-slate-500">
                        Ready for seating
                      </div>
                    )}
                  </div>

                  <div className="mt-4 pt-3 border-t border-slate-200/70 dark:border-slate-800 space-y-2">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        playPosBeep('tap');
                        onOpenTableInPos(table.id, activeOrder?.id, pax);
                      }}
                      className={`h-10 w-full rounded-full text-xs font-extrabold flex items-center justify-center gap-1.5 ${
                        activeOrder ? 'btn-3d-primary' : 'btn-3d-dark'
                      }`}
                    >
                      <Utensils className="h-3.5 w-3.5" />
                      <span>
                        {activeOrder
                          ? 'Open / Settle Order'
                          : table.status === 'reserved'
                          ? 'Seat & Start Order'
                          : 'Start Table Order'}
                      </span>
                    </button>

                    {activeOrder ? (
                      <div className="grid grid-cols-3 gap-1.5">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            playPosBeep('tap');
                            setTransferSourceId(table.id);
                            const firstAvail = tables.find((t) => t.status === 'available');
                            setTransferTargetId(firstAvail?.id || '');
                          }}
                          className="h-9 rounded-full btn-3d-surface text-[11px] font-bold flex items-center justify-center gap-1"
                        >
                          <ArrowRightLeft className="h-3 w-3" />
                          Transfer
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            playPosBeep('tap');
                            setMergeSourceId(table.id);
                            const otherOccupied = tables.find(
                              (t) => t.id !== table.id && t.activeOrderId
                            );
                            setMergeTargetId(otherOccupied?.id || '');
                          }}
                          className="h-9 rounded-full btn-3d-surface text-[11px] font-bold flex items-center justify-center gap-1"
                        >
                          <Merge className="h-3 w-3" />
                          Merge
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            playPosBeep('tap');
                            onMarkPreBill(table.id);
                            setPreBillPrintMsg('');
                            setProformaTable({ table, order: activeOrder });
                          }}
                          className="h-9 rounded-full btn-3d-amber text-[11px] font-bold flex items-center justify-center gap-1"
                        >
                          <Receipt className="h-3 w-3" />
                          Pre-Bill
                        </button>
                      </div>
                    ) : (
                      onSetTableStatus && (
                        <div className="grid grid-cols-2 gap-1.5">
                          {table.status === 'cleaning' ? (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                playPosBeep('add');
                                onSetTableStatus(table.id, 'available');
                              }}
                              className="col-span-2 h-9 rounded-full btn-3d-emerald text-[11px] font-bold flex items-center justify-center gap-1.5"
                            >
                              <CheckCircle2 className="h-3.5 w-3.5" />
                              <span>Mark Table Ready</span>
                            </button>
                          ) : table.status === 'reserved' ? (
                            <>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  playPosBeep('tap');
                                  handleOpenReserveModal(table);
                                }}
                                className="h-9 rounded-full btn-3d-surface text-[11px] font-bold flex items-center justify-center gap-1"
                              >
                                <CalendarClock className="h-3 w-3" />
                                Edit Res.
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  playPosBeep('tap');
                                  onSetTableStatus(table.id, 'available', {
                                    reservation: undefined,
                                  });
                                }}
                                className="h-9 rounded-full btn-3d-surface text-[11px] font-bold text-rose-600 dark:text-rose-400"
                              >
                                Release
                              </button>
                            </>
                          ) : (
                            <>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleOpenReserveModal(table);
                                }}
                                className="h-9 rounded-full btn-3d-surface text-[11px] font-bold flex items-center justify-center gap-1"
                              >
                                <CalendarClock className="h-3 w-3 text-blue-600 dark:text-blue-400" />
                                Reserve
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  playPosBeep('tap');
                                  onSetTableStatus(table.id, 'cleaning');
                                }}
                                className="h-9 rounded-full btn-3d-surface text-[11px] font-bold flex items-center justify-center gap-1"
                              >
                                <Sparkles className="h-3 w-3 text-cyan-600 dark:text-cyan-400" />
                                Cleaning
                              </button>
                            </>
                          )}
                        </div>
                      )
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Selected Table Quick Command Dock (shown in Floor Map view for instant 1-tap actions) */}
      {viewMode === 'map' && selectedTable && (
        <div className="glass-bubble-panel rounded-[22px] p-3 sm:px-4 flex flex-wrap items-center justify-between gap-2.5 sm:gap-3 shrink-0">
          <div className="flex flex-wrap items-center gap-3 min-w-0">
            <div className="flex items-center gap-2">
              <span
                className={`h-2.5 w-2.5 rounded-full ${getStatusMeta(selectedTable.status).dotClass}`}
              />
              <span className="text-sm font-extrabold text-slate-900 dark:text-white">
                {selectedTable.name}
              </span>
              <span className="text-xs text-slate-500 dark:text-slate-400">
                {selectedTable.zone} · {selectedTable.seats} seats
              </span>
            </div>

            {selectedOrder && (
              <span className="font-mono text-xs font-extrabold text-blue-600 dark:text-blue-400 tabular-nums">
                {selectedOrder.orderNumber} · {formatMoney(selectedOrder.grandTotal, shop.currency)}
              </span>
            )}

            {selectedTable.status === 'reserved' && selectedTable.reservation && (
              <span className="text-xs font-semibold text-blue-700 dark:text-blue-300">
                Reserved for {selectedTable.reservation.guestName} ({selectedTable.reservation.timeLabel})
              </span>
            )}

            {onSetTableStatus && selectedOrder && (
              <div className="flex items-center gap-1 bubble-dock rounded-full px-2 py-1 text-xs">
                <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 px-1">
                  Guests
                </span>
                <button
                  type="button"
                  aria-label="Decrease guests"
                  onClick={() => {
                    const cur =
                      selectedTable.currentGuests ??
                      selectedOrder.guestCount ??
                      2;
                    onSetTableStatus(selectedTable.id, selectedTable.status, {
                      currentGuests: Math.max(1, cur - 1),
                    });
                  }}
                  className="h-6 w-6 rounded-full btn-3d-surface flex items-center justify-center"
                >
                  <Minus className="h-3 w-3" />
                </button>
                <span className="font-mono font-bold px-1.5 tabular-nums">
                  {selectedTable.currentGuests ?? selectedOrder.guestCount ?? 2}
                </span>
                <button
                  type="button"
                  aria-label="Increase guests"
                  onClick={() => {
                    const cur =
                      selectedTable.currentGuests ??
                      selectedOrder.guestCount ??
                      2;
                    onSetTableStatus(selectedTable.id, selectedTable.status, {
                      currentGuests: Math.min(30, cur + 1),
                    });
                  }}
                  className="h-6 w-6 rounded-full btn-3d-surface flex items-center justify-center"
                >
                  <Plus className="h-3 w-3" />
                </button>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                playPosBeep('tap');
                const pax =
                  selectedTable.currentGuests ??
                  selectedOrder?.guestCount ??
                  selectedTable.reservation?.partySize;
                onOpenTableInPos(selectedTable.id, selectedOrder?.id, pax);
              }}
              className={`h-9 px-4 rounded-full text-xs font-extrabold flex items-center gap-1.5 ${
                selectedOrder ? 'btn-3d-primary' : 'btn-3d-dark'
              }`}
            >
              <Utensils className="h-3.5 w-3.5" />
              <span>
                {selectedOrder
                  ? 'Open / Settle Order'
                  : selectedTable.status === 'reserved'
                  ? 'Seat & Start Order'
                  : 'Start Table Order'}
              </span>
            </button>

            {selectedOrder ? (
              <>
                <button
                  type="button"
                  onClick={() => {
                    playPosBeep('tap');
                    setTransferSourceId(selectedTable.id);
                    const firstAvail = tables.find((t) => t.status === 'available');
                    setTransferTargetId(firstAvail?.id || '');
                  }}
                  className="h-9 px-3.5 rounded-full btn-3d-surface text-xs font-bold flex items-center gap-1.5"
                >
                  <ArrowRightLeft className="h-3.5 w-3.5" />
                  <span>Transfer</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    playPosBeep('tap');
                    setMergeSourceId(selectedTable.id);
                    const otherOccupied = tables.find(
                      (t) => t.id !== selectedTable.id && t.activeOrderId
                    );
                    setMergeTargetId(otherOccupied?.id || '');
                  }}
                  className="h-9 px-3.5 rounded-full btn-3d-surface text-xs font-bold flex items-center gap-1.5"
                >
                  <Merge className="h-3.5 w-3.5" />
                  <span>Merge</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    playPosBeep('tap');
                    onMarkPreBill(selectedTable.id);
                    setPreBillPrintMsg('');
                    setProformaTable({ table: selectedTable, order: selectedOrder });
                  }}
                  className="h-9 px-3.5 rounded-full btn-3d-amber text-xs font-bold flex items-center gap-1.5"
                >
                  <Receipt className="h-3.5 w-3.5" />
                  <span>Pre-Bill</span>
                </button>
              </>
            ) : (
              onSetTableStatus && (
                <>
                  {selectedTable.status === 'cleaning' ? (
                    <button
                      type="button"
                      onClick={() => {
                        playPosBeep('add');
                        onSetTableStatus(selectedTable.id, 'available');
                      }}
                      className="h-9 px-3.5 rounded-full btn-3d-emerald text-xs font-bold flex items-center gap-1.5"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      <span>Mark Ready</span>
                    </button>
                  ) : selectedTable.status === 'reserved' ? (
                    <>
                      <button
                        type="button"
                        onClick={() => handleOpenReserveModal(selectedTable)}
                        className="h-9 px-3.5 rounded-full btn-3d-surface text-xs font-bold flex items-center gap-1.5"
                      >
                        <CalendarClock className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                        <span>Edit Reservation</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          playPosBeep('tap');
                          onSetTableStatus(selectedTable.id, 'available', {
                            reservation: undefined,
                          });
                        }}
                        className="h-9 px-3.5 rounded-full btn-3d-surface text-xs font-bold text-rose-600 dark:text-rose-400"
                      >
                        Cancel Reservation
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => handleOpenReserveModal(selectedTable)}
                        className="h-9 px-3.5 rounded-full btn-3d-surface text-xs font-bold flex items-center gap-1.5"
                      >
                        <CalendarClock className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                        <span>Reserve Table</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          playPosBeep('tap');
                          onSetTableStatus(selectedTable.id, 'cleaning');
                        }}
                        className="h-9 px-3.5 rounded-full btn-3d-surface text-xs font-bold flex items-center gap-1.5"
                      >
                        <Sparkles className="h-3.5 w-3.5 text-cyan-600 dark:text-cyan-400" />
                        <span>Mark Cleaning</span>
                      </button>
                    </>
                  )}
                </>
              )
            )}

            <button
              type="button"
              onClick={() => {
                playPosBeep('tap');
                setQrModalTableName(selectedTable.name);
              }}
              className="h-9 w-9 rounded-full btn-3d-surface flex items-center justify-center"
              title={`QR Code for ${selectedTable.name}`}
              aria-label={`QR Code for ${selectedTable.name}`}
            >
              <QrCode className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
            </button>

            {canAddTable && (onUpdateTable || onDeleteTable) && (
              <button
                type="button"
                onClick={() => handleOpenEditModal(selectedTable)}
                className="h-9 w-9 rounded-full btn-3d-surface flex items-center justify-center"
                title={`Edit ${selectedTable.name}`}
                aria-label={`Edit ${selectedTable.name}`}
              >
                <Pencil className="h-3.5 w-3.5 text-slate-600 dark:text-slate-300" />
              </button>
            )}
          </div>
        </div>
      )}

      {/* Reserve Table Modal */}
      {reservingTable && onSetTableStatus && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-[2px] flex items-center justify-center p-4">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!resGuestName.trim()) return;
              playPosBeep('add');
              onSetTableStatus(reservingTable.id, 'reserved', {
                reservation: {
                  guestName: resGuestName.trim(),
                  phone: resPhone.trim() || undefined,
                  partySize: Math.max(1, resPartySize),
                  timeLabel: resTimeLabel.trim() || '7:30 PM',
                  notes: resNotes.trim() || undefined,
                },
              });
              setReservingTable(null);
            }}
            className="glass-bubble-panel rounded-[28px] w-full max-w-sm p-5 shadow-2xl space-y-3.5"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <CalendarClock className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">
                  Reserve {reservingTable.name}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setReservingTable(null)}
                className="h-8 w-8 rounded-full btn-3d-surface flex items-center justify-center"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Guest Name *
              </label>
              <input
                type="text"
                required
                value={resGuestName}
                onChange={(e) => setResGuestName(e.target.value)}
                placeholder="e.g. Hamza Tariq"
                className="w-full h-10 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-sm text-slate-900 dark:text-white"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Time *
                </label>
                <input
                  type="text"
                  required
                  value={resTimeLabel}
                  onChange={(e) => setResTimeLabel(e.target.value)}
                  placeholder="7:30 PM"
                  className="w-full h-10 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-sm text-slate-900 dark:text-white"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Party Size
                </label>
                <input
                  type="number"
                  min="1"
                  max="30"
                  value={resPartySize}
                  onChange={(e) => setResPartySize(Math.max(1, Number(e.target.value) || 2))}
                  className="w-full h-10 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 font-mono text-sm text-slate-900 dark:text-white"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Phone (Optional)
              </label>
              <input
                type="tel"
                value={resPhone}
                onChange={(e) => setResPhone(e.target.value)}
                placeholder="03xx-xxxxxxx"
                className="w-full h-10 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 font-mono text-sm text-slate-900 dark:text-white"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Notes (Optional)
              </label>
              <input
                type="text"
                value={resNotes}
                onChange={(e) => setResNotes(e.target.value)}
                placeholder="Birthday / High chair / Window seat"
                className="w-full h-10 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-sm text-slate-900 dark:text-white"
              />
            </div>
            <button type="submit" className="h-11 w-full rounded-full btn-3d-primary text-xs font-bold flex items-center justify-center gap-1.5">
              <UserCheck className="h-4 w-4" />
              <span>Save Table Reservation</span>
            </button>
          </form>
        </div>
      )}

      {/* Add Table Modal */}
      {showAddModal && onAddTable && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-[2px] flex items-center justify-center p-4">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!newTableName.trim()) return;
              playPosBeep('add');
              onAddTable({
                name: newTableName.trim(),
                zone: newTableZone,
                seats: Math.max(1, newTableSeats),
                shape: newTableShape,
              });
              setShowAddModal(false);
            }}
            className="glass-bubble-panel rounded-[28px] w-full max-w-sm p-5 shadow-2xl space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">Add Dining Table</h3>
              <button
                type="button"
                onClick={() => setShowAddModal(false)}
                className="h-8 w-8 rounded-full btn-3d-surface flex items-center justify-center"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Table Name *
              </label>
              <input
                type="text"
                required
                value={newTableName}
                onChange={(e) => setNewTableName(e.target.value)}
                className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-sm text-slate-900 dark:text-white"
              />
            </div>
            <div className="grid grid-cols-3 gap-2.5">
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Zone
                </label>
                <select
                  value={newTableZone}
                  onChange={(e) => setNewTableZone(e.target.value as FloorTable['zone'])}
                  className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 text-xs text-slate-900 dark:text-white"
                >
                  <option value="Main Hall">Main Hall</option>
                  <option value="Patio">Patio</option>
                  <option value="VIP Lounge">VIP Lounge</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Shape
                </label>
                <select
                  value={newTableShape}
                  onChange={(e) =>
                    setNewTableShape(e.target.value as NonNullable<FloorTable['shape']>)
                  }
                  className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 text-xs text-slate-900 dark:text-white"
                >
                  <option value="square">Square</option>
                  <option value="round">Round</option>
                  <option value="booth">Booth</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Seats
                </label>
                <input
                  type="number"
                  min="1"
                  max="24"
                  value={newTableSeats}
                  onChange={(e) => setNewTableSeats(Math.max(1, Number(e.target.value) || 2))}
                  className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 font-mono text-sm text-slate-900 dark:text-white"
                />
              </div>
            </div>
            <button type="submit" className="h-11 w-full rounded-full btn-3d-primary text-xs font-bold">
              Create Floor Table
            </button>
          </form>
        </div>
      )}

      {/* Edit / Remove Table Modal */}
      {editingTable && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-[2px] flex items-center justify-center p-4">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!editTableName.trim() || !onUpdateTable) return;
              playPosBeep('add');
              onUpdateTable(editingTable.id, {
                name: editTableName.trim(),
                zone: editTableZone,
                seats: Math.max(1, editTableSeats),
                shape: editTableShape,
              });
              setEditingTable(null);
            }}
            className="glass-bubble-panel rounded-[28px] w-full max-w-sm p-5 shadow-2xl space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                Customize {editingTable.name}
              </h3>
              <button
                type="button"
                onClick={() => setEditingTable(null)}
                className="h-8 w-8 rounded-full btn-3d-surface flex items-center justify-center"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Table Name *
              </label>
              <input
                type="text"
                required
                value={editTableName}
                onChange={(e) => setEditTableName(e.target.value)}
                className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-sm text-slate-900 dark:text-white"
              />
            </div>
            <div className="grid grid-cols-3 gap-2.5">
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Zone
                </label>
                <select
                  value={editTableZone}
                  onChange={(e) => setEditTableZone(e.target.value as FloorTable['zone'])}
                  className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 text-xs text-slate-900 dark:text-white"
                >
                  <option value="Main Hall">Main Hall</option>
                  <option value="Patio">Patio</option>
                  <option value="VIP Lounge">VIP Lounge</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Shape
                </label>
                <select
                  value={editTableShape}
                  onChange={(e) =>
                    setEditTableShape(e.target.value as NonNullable<FloorTable['shape']>)
                  }
                  className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 text-xs text-slate-900 dark:text-white"
                >
                  <option value="square">Square</option>
                  <option value="round">Round</option>
                  <option value="booth">Booth</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Seats
                </label>
                <input
                  type="number"
                  min="1"
                  max="24"
                  value={editTableSeats}
                  onChange={(e) => setEditTableSeats(Math.max(1, Number(e.target.value) || 2))}
                  className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 font-mono text-sm text-slate-900 dark:text-white"
                />
              </div>
            </div>

            {onUpdateTable && (
              <button type="submit" className="h-11 w-full rounded-full btn-3d-primary text-xs font-bold">
                Save Table Changes
              </button>
            )}

            {onDeleteTable && (
              <div className="pt-3 border-t border-slate-200/80 dark:border-slate-800 space-y-2">
                {editingTable.activeOrderId ||
                editingTable.status === 'occupied' ||
                editingTable.status === 'prebill' ? (
                  <p className="text-[11px] font-medium text-amber-700 dark:text-amber-300 text-center">
                    Settle or transfer the active order before removing this table.
                  </p>
                ) : confirmDeleteId === editingTable.id ? (
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(null)}
                      className="h-10 rounded-full btn-3d-surface text-xs font-bold"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        playPosBeep('error');
                        onDeleteTable(editingTable.id);
                        setEditingTable(null);
                      }}
                      className="h-10 rounded-full btn-3d-rose text-xs font-bold flex items-center justify-center gap-1.5"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      <span>Confirm Remove</span>
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      playPosBeep('tap');
                      setConfirmDeleteId(editingTable.id);
                    }}
                    className="h-10 w-full rounded-full btn-3d-surface text-xs font-bold text-rose-600 dark:text-rose-400 flex items-center justify-center gap-1.5"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>Remove Table</span>
                  </button>
                )}
              </div>
            )}
          </form>
        </div>
      )}

      {/* Transfer Table Modal */}
      {transferSourceId && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-[2px] flex items-center justify-center p-4">
          <div className="glass-bubble-panel rounded-[28px] w-full max-w-sm p-5 shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                Transfer {tables.find((t) => t.id === transferSourceId)?.name}
              </h3>
              <button
                type="button"
                onClick={() => setTransferSourceId(null)}
                className="h-8 w-8 rounded-full btn-3d-surface flex items-center justify-center"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div>
              <label
                htmlFor="transfer-target"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
              >
                Destination Available Table
              </label>
              <select
                id="transfer-target"
                value={transferTargetId}
                onChange={(e) => setTransferTargetId(e.target.value)}
                className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-sm text-slate-900 dark:text-white"
              >
                {tables
                  .filter((t) => t.status === 'available' || t.status === 'reserved')
                  .map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name} ({t.zone})
                    </option>
                  ))}
              </select>
            </div>
            <button
              type="button"
              disabled={!transferTargetId}
              onClick={() => {
                if (transferTargetId) {
                  playPosBeep('add');
                  onTransferTable(transferSourceId, transferTargetId);
                  setTransferSourceId(null);
                }
              }}
              className="h-11 w-full rounded-full btn-3d-primary text-sm font-bold"
            >
              Confirm Table Transfer
            </button>
          </div>
        </div>
      )}

      {/* Merge Tables Modal */}
      {mergeSourceId && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-[2px] flex items-center justify-center p-4">
          <div className="glass-bubble-panel rounded-[28px] w-full max-w-sm p-5 shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                Merge {tables.find((t) => t.id === mergeSourceId)?.name} Into
              </h3>
              <button
                type="button"
                onClick={() => setMergeSourceId(null)}
                className="h-8 w-8 rounded-full btn-3d-surface flex items-center justify-center"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div>
              <label
                htmlFor="merge-target"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
              >
                Target Occupied Table
              </label>
              <select
                id="merge-target"
                value={mergeTargetId}
                onChange={(e) => setMergeTargetId(e.target.value)}
                className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-sm text-slate-900 dark:text-white"
              >
                {tables
                  .filter((t) => t.id !== mergeSourceId && t.activeOrderId)
                  .map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
              </select>
            </div>
            <button
              type="button"
              disabled={!mergeTargetId}
              onClick={() => {
                if (mergeTargetId) {
                  playPosBeep('add');
                  onMergeTables(mergeSourceId, mergeTargetId);
                  setMergeSourceId(null);
                }
              }}
              className="h-11 w-full rounded-full btn-3d-primary text-sm font-bold"
            >
              Merge Active Orders
            </button>
          </div>
        </div>
      )}

      {/* Pre-Bill Proforma Slip Modal */}
      {proformaTable && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-[2px] flex items-center justify-center p-3 sm:p-4">
          <div className="glass-bubble-panel rounded-[28px] w-full max-w-md max-h-[92dvh] flex flex-col p-4 sm:p-5 shadow-2xl space-y-4">
            <div className="flex items-center justify-between shrink-0">
              <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">
                Proforma Pre-Bill Slip
              </h3>
              <button
                type="button"
                onClick={() => setProformaTable(null)}
                className="h-8 w-8 rounded-full btn-3d-surface flex items-center justify-center"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto pos-scroll flex justify-center bg-slate-100/80 dark:bg-slate-950/40 p-3 rounded-2xl">
              <div
                id="thermal-print-area"
                data-paper-width="80mm"
                className="w-[340px] bg-white text-slate-950 border border-slate-300 shadow-md p-5 font-mono text-[10.5px] leading-[1.4] tabular-nums"
              >
                <div className="border-t-2 border-b-[1.5px] border-slate-950 py-2.5 text-center space-y-0.5">
                  <div className="font-black text-[14px] tracking-wide">
                    {shop.name.toUpperCase()}
                  </div>
                  <div className="text-[9.5px] text-slate-700">
                    {shop.branch} · {shop.city}
                  </div>
                  <div className="mt-1 inline-block px-2 py-0.5 bg-slate-950 text-white text-[9.5px] font-extrabold uppercase tracking-wider rounded">
                    PROFORMA PRE-BILL · NOT PAID
                  </div>
                </div>

                <div className="py-2 border-b border-dashed border-slate-400 space-y-0.5 text-[10px]">
                  <div className="flex justify-between font-extrabold">
                    <span>INV: {proformaTable.order.orderNumber}</span>
                    <span>{proformaTable.table.name}</span>
                  </div>
                  <div className="flex justify-between text-slate-700">
                    <span>
                      Token #{String(proformaTable.order.tokenNumber).padStart(3, '0')}
                    </span>
                    <span>
                      {new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                    </span>
                  </div>
                </div>

                <table className="w-full table-fixed border-collapse mt-2 tabular-nums">
                  <thead>
                    <tr className="border-b border-slate-950 text-[9px] font-extrabold uppercase text-slate-700">
                      <th className="text-left py-1 pr-1 w-[48%]">Item</th>
                      <th className="text-right py-1 px-1 w-[12%]">Qty</th>
                      <th className="text-right py-1 px-1 w-[18%]">Rate</th>
                      <th className="text-right py-1 pl-1 w-[22%]">Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-dotted divide-slate-300">
                    {proformaTable.order.items.map((item) => {
                      const unitRate = roundMoney(computeItemUnitTotal(item));
                      const line = computeItemLineTotals(item);
                      return (
                        <tr key={item.lineId}>
                          <td className="py-1.5 pr-1 align-top font-bold break-words">
                            <div>{item.name}</div>
                            {(item.variantName || item.modifiers.length > 0) && (
                              <div className="text-[9px] font-normal text-slate-600">
                                + {[item.variantName, ...item.modifiers.map((m) => m.name)]
                                  .filter(Boolean)
                                  .join(', ')}
                              </div>
                            )}
                          </td>
                          <td className="py-1.5 px-1 align-top text-right whitespace-nowrap">
                            {item.quantity}
                          </td>
                          <td className="py-1.5 px-1 align-top text-right whitespace-nowrap text-slate-700">
                            {unitRate.toLocaleString('en-US')}
                          </td>
                          <td className="py-1.5 pl-1 align-top text-right font-extrabold whitespace-nowrap">
                            {roundMoney(line.netLine).toLocaleString('en-US')}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>

                <div className="mt-2 pt-2 border-t-[1.5px] border-slate-950 space-y-1">
                  <div className="flex justify-between">
                    <span className="text-slate-700">Subtotal</span>
                    <span className="font-semibold">
                      {formatMoney(proformaTable.order.subtotal, shop.currency)}
                    </span>
                  </div>
                  {proformaTable.order.discountTotal > 0 && (
                    <div className="flex justify-between text-slate-700">
                      <span>Discount</span>
                      <span>
                        -{formatMoney(proformaTable.order.discountTotal, shop.currency)}
                      </span>
                    </div>
                  )}
                  <div className="flex justify-between">
                    <span className="text-slate-700">Tax ({shop.taxRate}%)</span>
                    <span>{formatMoney(proformaTable.order.taxTotal, shop.currency)}</span>
                  </div>
                  <div className="mt-1 py-1.5 border-y-2 border-slate-950 flex justify-between font-black text-[12.5px]">
                    <span>TOTAL DUE</span>
                    <span>{formatMoney(proformaTable.order.grandTotal, shop.currency)}</span>
                  </div>
                </div>

                <div className="mt-3 pt-2.5 border-t border-dashed border-slate-400 text-center space-y-1">
                  <div className="inline-block p-1 border border-slate-300 bg-white">
                    <ReceiptQrSvg
                      value={buildShopWebsiteUrl(shop, {
                        tableName: proformaTable.table.name,
                        orderNumber: proformaTable.order.orderNumber,
                      })}
                      size={84}
                      className="border-0"
                    />
                  </div>
                  <div className="text-[9px] font-extrabold text-slate-800 uppercase tracking-wide">
                    Scan QR to View Menu &amp; Order Online
                  </div>
                </div>
              </div>
            </div>

            {preBillPrintMsg && (
              <div className="rounded-xl bg-slate-100 dark:bg-slate-800/80 px-3 py-2 text-xs font-semibold text-slate-800 dark:text-slate-200 text-center">
                {preBillPrintMsg}
              </div>
            )}

            <div className="grid grid-cols-2 gap-2 shrink-0">
              <button
                type="button"
                disabled={printingPreBill}
                onClick={() => void handlePrintThermalPreBill()}
                className="h-11 rounded-full btn-3d-primary text-xs font-bold flex items-center justify-center gap-1.5"
              >
                <Printer className="h-4 w-4" />
                <span>{printingPreBill ? 'Printing...' : 'Direct Thermal Print'}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  playPosBeep('tap');
                  window.print();
                }}
                className="h-11 rounded-full btn-3d-surface text-xs font-bold flex items-center justify-center gap-1.5"
              >
                <Printer className="h-4 w-4" />
                <span>System / PDF</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {qrModalTableName !== null && (
        <ShopWebsiteQrModal
          shop={shop}
          tables={tables}
          initialTableName={qrModalTableName}
          onClose={() => setQrModalTableName(null)}
        />
      )}
    </div>
  );
};
