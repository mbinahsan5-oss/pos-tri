import React, { useEffect, useState } from 'react';
import {
  ArrowRightLeft,
  Clock,
  Merge,
  Pencil,
  Plus,
  Printer,
  QrCode,
  Receipt,
  Trash2,
  Users,
  Utensils,
  X,
} from 'lucide-react';
import type { FloorTable, Order, ShopConfig } from '../types/pos';
import { computeItemLineTotals, computeItemUnitTotal, formatMoney, roundMoney } from '../core/posEngine';
import { playPosBeep } from '../services/soundService';
import { buildShopWebsiteUrl } from '../services/shopUrlService';
import { ReceiptQrSvg } from './MenuArtwork';
import { ShopWebsiteQrModal } from './ShopWebsiteQrModal';

interface FloorTablesViewProps {
  shop: ShopConfig;
  tables: FloorTable[];
  orders: Order[];
  canAddTable?: boolean;
  onOpenTableInPos: (tableId: string, activeOrderId?: string) => void;
  onTransferTable: (fromTableId: string, toTableId: string) => void;
  onMergeTables: (sourceTableId: string, targetTableId: string) => void;
  onMarkPreBill: (tableId: string) => void;
  onAddTable?: (payload: { name: string; zone: FloorTable['zone']; seats: number }) => void;
  onUpdateTable?: (tableId: string, patch: { name: string; zone: FloorTable['zone']; seats: number }) => void;
  onDeleteTable?: (tableId: string) => void;
}

export const FloorTablesView: React.FC<FloorTablesViewProps> = ({
  shop,
  tables,
  orders,
  canAddTable = true,
  onOpenTableInPos,
  onTransferTable,
  onMergeTables,
  onMarkPreBill,
  onAddTable,
  onUpdateTable,
  onDeleteTable,
}) => {
  const [nowMs, setNowMs] = useState(Date.now());
  const [zoneFilter, setZoneFilter] = useState<string>('All');
  const [transferSourceId, setTransferSourceId] = useState<string | null>(null);
  const [transferTargetId, setTransferTargetId] = useState<string>('');
  const [mergeSourceId, setMergeSourceId] = useState<string | null>(null);
  const [mergeTargetId, setMergeTargetId] = useState<string>('');
  const [proformaTable, setProformaTable] = useState<{ table: FloorTable; order: Order } | null>(null);
  const [qrModalTableName, setQrModalTableName] = useState<string | null>(null);

  const [showAddModal, setShowAddModal] = useState(false);
  const [newTableName, setNewTableName] = useState('');
  const [newTableZone, setNewTableZone] = useState<FloorTable['zone']>('Main Hall');
  const [newTableSeats, setNewTableSeats] = useState(4);

  const [editingTable, setEditingTable] = useState<FloorTable | null>(null);
  const [editTableName, setEditTableName] = useState('');
  const [editTableZone, setEditTableZone] = useState<FloorTable['zone']>('Main Hall');
  const [editTableSeats, setEditTableSeats] = useState(4);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 15000);
    return () => clearInterval(id);
  }, []);

  const zones = ['All', ...Array.from(new Set(tables.map((t) => t.zone)))];
  const visibleTables = tables.filter((t) => zoneFilter === 'All' || t.zone === zoneFilter);

  const getElapsedLabel = (sinceIso?: string) => {
    if (!sinceIso) return '0m';
    const mins = Math.max(0, Math.floor((nowMs - new Date(sinceIso).getTime()) / 60000));
    if (mins >= 60) {
      return `${Math.floor(mins / 60)}h ${mins % 60}m`;
    }
    return `${mins}m`;
  };

  const occupiedCount = tables.filter((t) => t.status === 'occupied').length;
  const prebillCount = tables.filter((t) => t.status === 'prebill').length;
  const availableCount = tables.filter((t) => t.status === 'available').length;

  return (
    <div className="flex-1 min-h-0 flex flex-col p-5 gap-4 overflow-hidden">
      {/* Header Toolbar */}
      <div className="glass-bubble-panel rounded-[22px] p-4 flex flex-wrap items-center justify-between gap-4 shrink-0">
        <div>
          <h1 className="text-lg font-extrabold text-slate-900 dark:text-white">
            Floor &amp; Table Management
          </h1>
          <div className="flex items-center gap-3 text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            <span className="text-emerald-700 dark:text-emerald-400 font-semibold">
              {availableCount} Available
            </span>
            <span aria-hidden="true">·</span>
            <span className="text-amber-700 dark:text-amber-400 font-semibold">
              {occupiedCount} Occupied
            </span>
            <span aria-hidden="true">·</span>
            <span className="text-violet-700 dark:text-violet-400 font-semibold">
              {prebillCount} Pre-Bill Printed
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-1 p-1 bubble-dock rounded-full">
            {zones.map((z) => (
              <button
                key={z}
                type="button"
                onClick={() => {
                  playPosBeep('tap');
                  setZoneFilter(z);
                }}
                className={`h-9 px-3.5 rounded-full text-xs font-bold transition-colors whitespace-nowrap shrink-0 ${
                  zoneFilter === z
                    ? 'btn-3d-surface'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {z}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => {
              playPosBeep('tap');
              setQrModalTableName(tables[0]?.name || '');
            }}
            className="h-10 px-4 rounded-full btn-3d-surface text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0"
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
                setShowAddModal(true);
              }}
              className="h-10 px-4 rounded-full btn-3d-primary text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Add Table</span>
            </button>
          )}
        </div>
      </div>

      {/* Table Grid */}
      <div className="flex-1 min-h-0 overflow-y-auto pos-scroll">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4 pb-4">
          {visibleTables.map((table) => {
            const activeOrder = table.activeOrderId
              ? orders.find((o) => o.id === table.activeOrderId)
              : undefined;

            const statusStyles =
              table.status === 'available'
                ? 'border-emerald-200/90 dark:border-emerald-800/60 bg-white/90 dark:bg-[#111827]/90'
                : table.status === 'prebill'
                ? 'border-violet-300 dark:border-violet-700 bg-violet-50/70 dark:bg-violet-950/30'
                : 'border-amber-300 dark:border-amber-700 bg-amber-50/70 dark:bg-amber-950/30';

            const statusLabelClass =
              table.status === 'available'
                ? 'text-emerald-700 dark:text-emerald-400'
                : table.status === 'prebill'
                ? 'text-violet-700 dark:text-violet-400'
                : 'text-amber-700 dark:text-amber-400';

            return (
              <div
                key={table.id}
                className={`glass-bubble-panel rounded-[24px] border p-4 flex flex-col justify-between ${statusStyles}`}
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h2 className="text-base font-bold text-slate-900 dark:text-white">
                        {table.name}
                      </h2>
                      <p className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1.5 mt-0.5">
                        <span>{table.zone}</span>
                        <span>·</span>
                        <span className="inline-flex items-center gap-1 font-mono font-semibold">
                          <Users className="h-3 w-3" />
                          {table.seats}
                        </span>
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {canAddTable && (onUpdateTable || onDeleteTable) && (
                        <button
                          type="button"
                          onClick={() => {
                            playPosBeep('tap');
                            setEditingTable(table);
                            setEditTableName(table.name);
                            setEditTableZone(table.zone);
                            setEditTableSeats(table.seats);
                            setConfirmDeleteId(null);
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
                        onClick={() => {
                          playPosBeep('tap');
                          setQrModalTableName(table.name);
                        }}
                        title={`Open scannable website QR code for ${table.name}`}
                        aria-label={`Table QR code for ${table.name}`}
                        className="h-8 w-8 rounded-full btn-3d-surface flex items-center justify-center shrink-0"
                      >
                        <QrCode className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                      </button>
                      <span className={`text-xs font-extrabold uppercase ${statusLabelClass}`}>
                        {table.status === 'prebill' ? 'Pre-Bill' : table.status}
                      </span>
                    </div>
                  </div>

                  {activeOrder ? (
                    <div className="mt-4 pt-3 border-t border-slate-200/70 dark:border-slate-800 space-y-1.5">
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
                        <span className="font-mono font-bold text-blue-600 dark:text-blue-400 text-sm">
                          {formatMoney(activeOrder.grandTotal, shop.currency)}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        {activeOrder.items.length} item(s) · Server: {activeOrder.createdByName}
                      </div>
                    </div>
                  ) : (
                    <div className="mt-4 pt-3 border-t border-slate-100 dark:border-slate-800 text-xs text-slate-400 dark:text-slate-500">
                      Ready for seating
                    </div>
                  )}
                </div>

                <div className="mt-4 pt-3 border-t border-slate-200/70 dark:border-slate-800 space-y-2">
                  <button
                    type="button"
                    onClick={() => {
                      playPosBeep('tap');
                      onOpenTableInPos(table.id, activeOrder?.id);
                    }}
                    className={`h-11 w-full rounded-full text-xs font-extrabold flex items-center justify-center gap-1.5 ${
                      activeOrder ? 'btn-3d-primary' : 'btn-3d-dark'
                    }`}
                  >
                    <Utensils className="h-3.5 w-3.5" />
                    <span>{activeOrder ? 'Open / Settle Order' : 'Start Table Order'}</span>
                  </button>

                  {activeOrder && (
                    <div className="grid grid-cols-3 gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          playPosBeep('tap');
                          setTransferSourceId(table.id);
                          const firstAvail = tables.find((t) => t.status === 'available');
                          setTransferTargetId(firstAvail?.id || '');
                        }}
                        className="h-10 rounded-full btn-3d-surface text-[11px] font-bold flex items-center justify-center gap-1"
                      >
                        <ArrowRightLeft className="h-3 w-3" />
                        Transfer
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          playPosBeep('tap');
                          setMergeSourceId(table.id);
                          const otherOccupied = tables.find(
                            (t) => t.id !== table.id && t.activeOrderId
                          );
                          setMergeTargetId(otherOccupied?.id || '');
                        }}
                        className="h-10 rounded-full btn-3d-surface text-[11px] font-bold flex items-center justify-center gap-1"
                      >
                        <Merge className="h-3 w-3" />
                        Merge
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          playPosBeep('tap');
                          onMarkPreBill(table.id);
                          setProformaTable({ table, order: activeOrder });
                        }}
                        className="h-10 rounded-full btn-3d-amber text-[11px] font-bold flex items-center justify-center gap-1"
                      >
                        <Receipt className="h-3 w-3" />
                        Pre-Bill
                      </button>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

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
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Zone
                </label>
                <select
                  value={newTableZone}
                  onChange={(e) => setNewTableZone(e.target.value as FloorTable['zone'])}
                  className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-sm text-slate-900 dark:text-white"
                >
                  <option value="Main Hall">Main Hall</option>
                  <option value="Patio">Patio</option>
                  <option value="VIP Lounge">VIP Lounge</option>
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
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Zone
                </label>
                <select
                  value={editTableZone}
                  onChange={(e) => setEditTableZone(e.target.value as FloorTable['zone'])}
                  className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-sm text-slate-900 dark:text-white"
                >
                  <option value="Main Hall">Main Hall</option>
                  <option value="Patio">Patio</option>
                  <option value="VIP Lounge">VIP Lounge</option>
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
                {editingTable.activeOrderId || editingTable.status !== 'available' ? (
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
                  .filter((t) => t.status === 'available')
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
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-[2px] flex items-center justify-center p-4">
          <div className="glass-bubble-panel rounded-[28px] w-full max-w-md max-h-[92vh] flex flex-col p-5 shadow-2xl space-y-4">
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
                  <div className="font-black text-[14px] tracking-wide">{shop.name.toUpperCase()}</div>
                  <div className="text-[9.5px] text-slate-700">{shop.branch} · {shop.city}</div>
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
                    <span>Token #{String(proformaTable.order.tokenNumber).padStart(3, '0')}</span>
                    <span>{new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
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
                    <span className="font-semibold">{formatMoney(proformaTable.order.subtotal, shop.currency)}</span>
                  </div>
                  {proformaTable.order.discountTotal > 0 && (
                    <div className="flex justify-between text-slate-700">
                      <span>Discount</span>
                      <span>-{formatMoney(proformaTable.order.discountTotal, shop.currency)}</span>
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
            <button
              type="button"
              onClick={() => {
                playPosBeep('tap');
                window.print();
              }}
              className="h-11 w-full rounded-full btn-3d-dark text-xs font-bold shrink-0"
            >
              <Printer className="h-4 w-4" />
              <span>Print Pre-Bill Slip</span>
            </button>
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
