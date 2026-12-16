import React, { useEffect, useState } from 'react';
import {
  Bluetooth,
  CheckCircle2,
  ChefHat,
  KeyRound,
  Monitor,
  Plus,
  Printer,
  Radar,
  Receipt,
  Smartphone,
  Trash2,
  Usb,
  Wifi,
} from 'lucide-react';
import type {
  Category,
  EscPosCompatMode,
  KotStation,
  PrinterSettings,
  PrintStationConfig,
  ReceiptTextSize,
  RemotePrintJob,
  SavedPrinterProfile,
  ShopConfig,
} from '../types/pos';
import {
  applySavedPrinterToSettings,
  dispatchCashDrawerKick,
  dispatchThermalPrintJob,
  getSavedPrintersList,
  resolveEffectiveKotPrinter,
  scanAllAvailablePrinters,
} from '../services/printerService';
import { playPosBeep } from '../services/soundService';
import { QuickAddPrinterModal } from './QuickAddPrinterModal';

interface PrintersRoutingViewProps {
  shop: ShopConfig;
  printers: PrinterSettings;
  categories: Category[];
  printStation?: PrintStationConfig;
  onSavePrintStation?: (next: PrintStationConfig) => void;
  remotePrintJobs?: RemotePrintJob[];
  /** True when this device is signed into a verified Google account (cloud relay available). */
  relayCloudReady?: boolean;
  relayCloudEmail?: string;
  onSavePrinters: (next: PrinterSettings) => void;
  onUpdateCategoryStation: (categoryId: string, station: KotStation) => void;
}

const CONNECTION_ICONS: Record<string, React.ComponentType<{ className?: string }>> = {
  system: Printer,
  usb: Usb,
  bluetooth: Bluetooth,
  network: Wifi,
};

export const PrintersRoutingView: React.FC<PrintersRoutingViewProps> = ({
  shop,
  printers,
  categories,
  printStation,
  onSavePrintStation,
  remotePrintJobs = [],
  relayCloudReady = false,
  relayCloudEmail,
  onSavePrinters,
  onUpdateCategoryStation,
}) => {
  const [draft, setDraft] = useState<PrinterSettings>(printers);
  const [statusMessage, setStatusMessage] = useState('');
  const [statusIsError, setStatusIsError] = useState(false);
  const [showAddModal, setShowAddModal] = useState(false);

  useEffect(() => {
    setDraft(printers);
  }, [printers]);

  const savedPrinters = getSavedPrintersList(draft);

  const handleSave = () => {
    playPosBeep('add');
    onSavePrinters(draft);
    setStatusIsError(false);
    setStatusMessage('Dual-printer configuration saved and active in POS.');
  };

  const handleActivateSaved = (profile: SavedPrinterProfile) => {
    const next = applySavedPrinterToSettings(draft, profile);
    setDraft(next);
    onSavePrinters(next);
    playPosBeep('add');
    setStatusIsError(false);
    setStatusMessage(
      `${profile.label} is now active as ${
        profile.role === 'customer' ? 'POS Bill Printer' : 'Kitchen KOT Printer'
      }.`
    );
  };

  const handleDeleteSaved = (id: string) => {
    playPosBeep('remove');
    const nextSaved = savedPrinters.filter((p) => p.id !== id);
    const next = { ...draft, savedPrinters: nextSaved };
    setDraft(next);
    onSavePrinters(next);
    setStatusIsError(false);
    setStatusMessage('Printer removed from saved list.');
  };

  const handleTestCustomer = async () => {
    playPosBeep('tap');
    const sample = `${shop.name}\nTEST PRINT — PRINTER 1 (CUSTOMER)\nPaper: ${draft.customerPrinter.paperWidth}\nMode: ${draft.customerPrinter.mode}\nOK`;
    const res = await dispatchThermalPrintJob(draft.customerPrinter, 'test_print', sample);
    setStatusIsError(!res.ok);
    setStatusMessage(res.message);
    if (!res.ok) playPosBeep('error');
  };

  const handleTestKot = async () => {
    playPosBeep('tap');
    const effectiveKot = resolveEffectiveKotPrinter(draft);
    const sample = `*** TEST PRINT — PRINTER 2 (KITCHEN KOT) ***\nTOKEN #000 | ZERO PRICES\n1x TEST BURGER [NO ONION]\nOK`;
    const res = await dispatchThermalPrintJob(effectiveKot, 'test_print', sample);
    setStatusIsError(!res.ok);
    setStatusMessage(res.message);
    if (!res.ok) playPosBeep('error');
  };

  const handleMirrorCounterToKot = () => {
    playPosBeep('add');
    const next: PrinterSettings = {
      ...draft,
      kotPrinter: {
        ...draft.customerPrinter,
        id: 'kot',
        label: `${draft.customerPrinter.label} (KOT)`,
        autoPrintOnAction: draft.kotPrinter.autoPrintOnAction,
      },
    };
    setDraft(next);
    onSavePrinters(next);
    setStatusIsError(false);
    setStatusMessage(`Kitchen KOT now prints directly to "${draft.customerPrinter.label}".`);
  };

  return (
    <div className="flex-1 min-h-0 overflow-y-auto pos-scroll p-3 sm:p-5 space-y-4 sm:space-y-5">
      <div className="glass-bubble-panel rounded-[22px] p-4 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-lg font-extrabold text-slate-900 dark:text-white">
            Printers &amp; Dual-Station Routing
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Add USB, Bluetooth, LAN IP, or System thermal printers — your active printer appears directly in the POS counter
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={async () => {
              playPosBeep('tap');
              const res = await scanAllAvailablePrinters();
              if (res.candidates.length > 0) {
                playPosBeep('scan');
                setStatusIsError(false);
                setStatusMessage(
                  `Found ${res.candidates.length} printer(s): ${res.candidates
                    .map((c) => c.label)
                    .join(', ')}. Click Add Printer to assign or customize.`
                );
              } else {
                setShowAddModal(true);
              }
            }}
            className="h-11 px-4 rounded-full btn-3d-surface text-xs font-bold flex items-center gap-1.5"
          >
            <Radar className="h-4 w-4 text-blue-600 dark:text-blue-400" />
            <span>Auto-Find Printers</span>
          </button>
          <button
            type="button"
            onClick={() => {
              playPosBeep('tap');
              setShowAddModal(true);
            }}
            className="h-11 px-5 rounded-full btn-3d-emerald text-xs font-extrabold flex items-center gap-1.5"
          >
            <Plus className="h-4 w-4" />
            <span>Add Printer</span>
          </button>
          <button
            type="button"
            onClick={handleSave}
            className="h-11 px-5 rounded-full btn-3d-primary text-xs font-bold flex items-center gap-2"
          >
            <CheckCircle2 className="h-4 w-4" />
            Save Settings
          </button>
        </div>
      </div>

      {statusMessage && (
        <div
          className={`rounded-2xl border px-4 py-3 text-xs font-semibold ${
            statusIsError
              ? 'border-rose-300 dark:border-rose-800 bg-rose-50/90 dark:bg-rose-950/50 text-rose-800 dark:text-rose-300'
              : 'border-emerald-200 dark:border-emerald-800 bg-emerald-50/90 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-300'
          }`}
        >
          {statusMessage}
        </div>
      )}

      {/* Saved Printers Quick-Switch Directory */}
      <section className="glass-bubble-panel rounded-[24px] p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-extrabold text-slate-900 dark:text-white">
              My Printers ({savedPrinters.length}) · Shown in POS Terminal
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Tap Activate on any printer to make it the active POS counter or kitchen printer immediately
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              playPosBeep('tap');
              setShowAddModal(true);
            }}
            className="h-9 px-3.5 rounded-full btn-3d-surface text-xs font-bold flex items-center gap-1.5"
          >
            <Plus className="h-3.5 w-3.5 text-blue-600" />
            <span>Quick Pair Printer</span>
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
          {savedPrinters.map((prt) => {
            const Icon = CONNECTION_ICONS[prt.connectionType] || Printer;
            const isActiveCustomer =
              prt.role === 'customer' && draft.customerPrinter.label === prt.label;
            const isActiveKot = prt.role === 'kot' && draft.kotPrinter.label === prt.label;
            const isActive = isActiveCustomer || isActiveKot;

            return (
              <div
                key={prt.id}
                className={`rounded-2xl border p-3.5 flex flex-col justify-between gap-3 transition-all ${
                  isActive
                    ? 'border-blue-500 bg-blue-50/60 dark:bg-blue-950/35'
                    : 'border-slate-200 dark:border-slate-800 bg-white/75 dark:bg-slate-900/70'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-start gap-2.5 min-w-0">
                    <div
                      className={`h-9 w-9 rounded-xl flex items-center justify-center shrink-0 ${
                        isActive ? 'btn-3d-primary' : 'btn-3d-surface'
                      }`}
                    >
                      <Icon className="h-4 w-4" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-xs font-extrabold text-slate-900 dark:text-white truncate">
                        {prt.label}
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        {prt.role === 'customer' ? 'POS Bill' : 'Kitchen KOT'} ·{' '}
                        {prt.connectionType.toUpperCase()} · {prt.paperWidth}
                      </div>
                      <div className="font-mono text-[10px] text-slate-400 truncate mt-0.5">
                        {prt.ipAddress ? `${prt.ipAddress}:${prt.port || 9100}` : prt.printerName}
                      </div>
                    </div>
                  </div>
                  {savedPrinters.length > 1 && (
                    <button
                      type="button"
                      onClick={() => handleDeleteSaved(prt.id)}
                      aria-label={`Remove ${prt.label}`}
                      className="h-7 w-7 rounded-full text-slate-400 hover:text-rose-600 flex items-center justify-center"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>

                <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-200/70 dark:border-slate-800">
                  <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                    {isActive ? 'Active in POS' : prt.autoPrintOnAction ? 'Auto-Print On' : 'Manual Print'}
                  </span>
                  <button
                    type="button"
                    onClick={() => handleActivateSaved(prt)}
                    className={`h-8 px-3.5 rounded-full text-[11px] font-bold ${
                      isActive ? 'btn-3d-emerald' : 'btn-3d-surface'
                    }`}
                  >
                    {isActive ? 'Active' : 'Use Printer'}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* Printer 1: Customer Billing */}
        <section className="glass-bubble-panel rounded-[24px] p-5 space-y-4">
          <div className="flex items-center justify-between border-b border-slate-200/70 dark:border-slate-800 pb-3">
            <div className="flex items-center gap-2">
              <Receipt className="h-5 w-5 text-blue-600 dark:text-blue-400" />
              <h2 className="text-base font-extrabold text-slate-900 dark:text-white">
                Printer 1 · Customer Billing
              </h2>
            </div>
            <button
              type="button"
              onClick={handleTestCustomer}
              className="h-10 px-4 rounded-full btn-3d-surface text-xs font-bold flex items-center gap-1.5"
            >
              <Printer className="h-3.5 w-3.5" />
              Test Print 1
            </button>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Printer Label
              </label>
              <input
                type="text"
                value={draft.customerPrinter.label}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    customerPrinter: { ...draft.customerPrinter, label: e.target.value },
                  })
                }
                className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-sm text-slate-900 dark:text-white"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Paper Width
              </label>
              <select
                value={draft.customerPrinter.paperWidth}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    customerPrinter: {
                      ...draft.customerPrinter,
                      paperWidth: e.target.value as '80mm' | '58mm',
                    },
                  })
                }
                className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-sm text-slate-900 dark:text-white"
              >
                <option value="80mm">80mm Thermal</option>
                <option value="58mm">58mm Compact</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Print Mode
              </label>
              <select
                value={draft.customerPrinter.mode}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    customerPrinter: {
                      ...draft.customerPrinter,
                      mode: e.target.value as 'browser' | 'bridge',
                    },
                  })
                }
                className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-sm text-slate-900 dark:text-white"
              >
                <option value="browser">Browser / System Print Dialog</option>
                <option value="bridge">Silent ESC/POS / Ethernet (:9100)</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Receipt Column Alignment
              </label>
              <select
                value={draft.customerPrinter.escposColumns || (draft.customerPrinter.paperWidth === '58mm' ? 32 : 42)}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    customerPrinter: {
                      ...draft.customerPrinter,
                      escposColumns: Number(e.target.value) as 32 | 42 | 48,
                    },
                  })
                }
                className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs font-semibold text-slate-900 dark:text-white"
              >
                <option value={42}>42 Cols · BIXOLON / 80mm Standard</option>
                <option value={32}>32 Cols · 58mm Compact</option>
                <option value={48}>48 Cols · 80mm Extra-Wide</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Bill Text Size &amp; Font
              </label>
              <select
                value={draft.receiptTextSize || draft.customerPrinter.receiptTextSize || 'standard'}
                onChange={(e) => {
                  const nextSize = e.target.value as ReceiptTextSize;
                  setDraft({
                    ...draft,
                    receiptTextSize: nextSize,
                    customerPrinter: {
                      ...draft.customerPrinter,
                      receiptTextSize: nextSize,
                      useFontB: nextSize === 'compact',
                    },
                  });
                }}
                className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs font-semibold text-slate-900 dark:text-white"
              >
                <option value="standard">Medium · Balanced Font A (Best)</option>
                <option value="compact">Small · Crisp Fit (Font B / Narrow)</option>
                <option value="large">Large · Bold Readable</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Ethernet IP (:9100) / Bridge
              </label>
              <input
                type="text"
                placeholder="192.168.1.100 or http://localhost:9100/print"
                value={draft.customerPrinter.ipAddress || draft.customerPrinter.bridgeUrl}
                onChange={(e) => {
                  const val = e.target.value;
                  const looksLikeIp = /^\d{1,3}(\.\d{1,3}){0,3}$/.test(val.trim());
                  setDraft({
                    ...draft,
                    customerPrinter: {
                      ...draft.customerPrinter,
                      connectionType: looksLikeIp ? 'network' : draft.customerPrinter.connectionType,
                      ipAddress: looksLikeIp ? val.trim() : undefined,
                      port: looksLikeIp ? draft.customerPrinter.port || 9100 : draft.customerPrinter.port,
                      bridgeUrl: looksLikeIp ? `http://${val.trim()}:9100` : val,
                    },
                  });
                }}
                className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 font-mono text-xs text-slate-900 dark:text-white"
              />
            </div>
            <div className="col-span-2">
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                ESC/POS Protocol Compatibility
              </label>
              <select
                value={draft.customerPrinter.escposCompat || ''}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    customerPrinter: {
                      ...draft.customerPrinter,
                      escposCompat: (e.target.value || undefined) as EscPosCompatMode | undefined,
                    },
                  })
                }
                className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs font-semibold text-slate-900 dark:text-white"
              >
                <option value="">Auto-Detect (Recommended · Safe for DTP-220)</option>
                <option value="standard">Standard ESC/POS (BIXOLON, Epson, Xprinter)</option>
                <option value="legacy_safe">Legacy Safe Mode (Fujitsu DTP-220 · Raster QR &amp; Partial Cut)</option>
              </select>
            </div>
          </div>

          <div className="space-y-2">
            <label className="flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300">
              <input
                type="checkbox"
                checked={Boolean(draft.customerPrinter.autoPrintOnAction)}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    customerPrinter: {
                      ...draft.customerPrinter,
                      autoPrintOnAction: e.target.checked,
                    },
                  })
                }
                className="h-4 w-4 rounded"
              />
              <span>Auto-print Customer Bill immediately on Fast Cash / Settlement</span>
            </label>
            <label className="flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300">
              <input
                type="checkbox"
                checked={draft.showBarcodeOnReceipt !== false}
                onChange={(e) => setDraft({ ...draft, showBarcodeOnReceipt: e.target.checked })}
                className="h-4 w-4 rounded"
              />
              <span>Print Scannable Order Barcode on Customer Bill</span>
            </label>
            <label className="flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300">
              <input
                type="checkbox"
                checked={draft.showQrOnReceipt}
                onChange={(e) => setDraft({ ...draft, showQrOnReceipt: e.target.checked })}
                className="h-4 w-4 rounded"
              />
              <span>Include Website Redirect QR Code &amp; Tax Breakdown on Customer Receipt</span>
            </label>
          </div>
        </section>

        {/* Printer 2: Kitchen KOT */}
        <section className="glass-bubble-panel rounded-[24px] p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/70 dark:border-slate-800 pb-3">
            <div className="flex items-center gap-2">
              <ChefHat className="h-5 w-5 text-amber-600 dark:text-amber-400" />
              <h2 className="text-base font-extrabold text-slate-900 dark:text-white">
                Printer 2 · Kitchen KOT (Zero Prices)
              </h2>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={handleMirrorCounterToKot}
                className="h-9 px-3 rounded-full btn-3d-amber text-[11px] font-bold"
              >
                Use Counter Printer
              </button>
              <button
                type="button"
                onClick={handleTestKot}
                className="h-10 px-4 rounded-full btn-3d-surface text-xs font-bold flex items-center gap-1.5"
              >
                <Printer className="h-3.5 w-3.5" />
                Test Print 2
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Printer Label
              </label>
              <input
                type="text"
                value={draft.kotPrinter.label}
                onChange={(e) =>
                  setDraft({ ...draft, kotPrinter: { ...draft.kotPrinter, label: e.target.value } })
                }
                className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-sm text-slate-900 dark:text-white"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Paper Width
              </label>
              <select
                value={draft.kotPrinter.paperWidth}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    kotPrinter: {
                      ...draft.kotPrinter,
                      paperWidth: e.target.value as '80mm' | '58mm',
                    },
                  })
                }
                className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-sm text-slate-900 dark:text-white"
              >
                <option value="80mm">80mm Thermal</option>
                <option value="58mm">58mm Compact</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Print Mode
              </label>
              <select
                value={draft.kotPrinter.mode}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    kotPrinter: {
                      ...draft.kotPrinter,
                      mode: e.target.value as 'browser' | 'bridge',
                    },
                  })
                }
                className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-sm text-slate-900 dark:text-white"
              >
                <option value="bridge">Silent ESC/POS / LAN IP</option>
                <option value="browser">Browser / System Print Dialog</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Bridge / IP Endpoint
              </label>
              <input
                type="text"
                value={draft.kotPrinter.bridgeUrl}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    kotPrinter: { ...draft.kotPrinter, bridgeUrl: e.target.value },
                  })
                }
                className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 font-mono text-xs text-slate-900 dark:text-white"
              />
            </div>
            <div className="col-span-2">
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                ESC/POS Protocol Compatibility
              </label>
              <select
                value={draft.kotPrinter.escposCompat || ''}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    kotPrinter: {
                      ...draft.kotPrinter,
                      escposCompat: (e.target.value || undefined) as EscPosCompatMode | undefined,
                    },
                  })
                }
                className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs font-semibold text-slate-900 dark:text-white"
              >
                <option value="">Auto-Detect (Recommended · Safe for DTP-220)</option>
                <option value="standard">Standard ESC/POS</option>
                <option value="legacy_safe">Legacy Safe Mode (Fujitsu DTP-220)</option>
              </select>
            </div>
          </div>

          <label className="flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300">
            <input
              type="checkbox"
              checked={draft.splitKotByCategory}
              onChange={(e) => setDraft({ ...draft, splitKotByCategory: e.target.checked })}
              className="h-4 w-4 rounded"
            />
            <span>Split KOT slips automatically by Category Station (Hot Kitchen vs Bar/Café)</span>
          </label>
        </section>
      </div>

      {/* POS Cash Drawer (RJ11 Printer Kick) Integration */}
      <section className="glass-bubble-panel rounded-[24px] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200/70 dark:border-slate-800 pb-3">
          <div className="flex items-center gap-2.5">
            <KeyRound className="h-5 w-5 text-amber-600 dark:text-amber-400" />
            <div>
              <h2 className="text-base font-extrabold text-slate-900 dark:text-white">
                Cash Drawer Integration (RJ11 Printer Kick)
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Plug the cash drawer RJ11 cable into the DK port on your thermal printer (USB or Ethernet :9100)
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={async () => {
              playPosBeep('tap');
              const res = await dispatchCashDrawerKick(
                draft.customerPrinter,
                draft.cashDrawer?.pin ?? 2
              );
              setStatusIsError(!res.ok);
              setStatusMessage(res.message);
              if (!res.ok) playPosBeep('error');
            }}
            className="h-10 px-4 rounded-full btn-3d-amber text-xs font-bold flex items-center gap-1.5"
          >
            <KeyRound className="h-3.5 w-3.5" />
            <span>Test Open Cash Drawer</span>
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-center">
          <label className="flex items-center gap-2.5 text-xs font-semibold text-slate-800 dark:text-slate-200">
            <input
              type="checkbox"
              checked={Boolean(draft.cashDrawer?.enabled)}
              onChange={(e) => {
                const next = {
                  ...draft,
                  cashDrawer: {
                    enabled: e.target.checked,
                    pin: draft.cashDrawer?.pin ?? 2,
                    openOnCashSettlement: draft.cashDrawer?.openOnCashSettlement ?? true,
                    openOnAllSettlements: draft.cashDrawer?.openOnAllSettlements ?? false,
                  },
                };
                setDraft(next);
                onSavePrinters(next);
              }}
              className="h-4 w-4 rounded"
            />
            <span>Enable Connected Cash Drawer</span>
          </label>

          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
              Drawer Kick Pin (Standard = Pin 2)
            </label>
            <select
              value={draft.cashDrawer?.pin ?? 2}
              onChange={(e) => {
                const next = {
                  ...draft,
                  cashDrawer: {
                    enabled: draft.cashDrawer?.enabled ?? true,
                    pin: (Number(e.target.value) === 5 ? 5 : 2) as 2 | 5,
                    openOnCashSettlement: draft.cashDrawer?.openOnCashSettlement ?? true,
                    openOnAllSettlements: draft.cashDrawer?.openOnAllSettlements ?? false,
                  },
                };
                setDraft(next);
                onSavePrinters(next);
              }}
              className="w-full h-10 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs font-semibold"
            >
              <option value={2}>Pin 2 (BIXOLON / Epson / Xprinter Default)</option>
              <option value={5}>Pin 5 (Secondary Solenoid)</option>
            </select>
          </div>

          <div className="space-y-2">
            <label className="flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300">
              <input
                type="checkbox"
                checked={draft.cashDrawer?.openOnCashSettlement !== false}
                onChange={(e) => {
                  const next = {
                    ...draft,
                    cashDrawer: {
                      enabled: draft.cashDrawer?.enabled ?? true,
                      pin: draft.cashDrawer?.pin ?? 2,
                      openOnCashSettlement: e.target.checked,
                      openOnAllSettlements: draft.cashDrawer?.openOnAllSettlements ?? false,
                    },
                  };
                  setDraft(next);
                  onSavePrinters(next);
                }}
                className="h-4 w-4 rounded"
              />
              <span>Auto-open drawer on Cash settlement</span>
            </label>
            <label className="flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300">
              <input
                type="checkbox"
                checked={Boolean(draft.cashDrawer?.openOnAllSettlements)}
                onChange={(e) => {
                  const next = {
                    ...draft,
                    cashDrawer: {
                      enabled: draft.cashDrawer?.enabled ?? true,
                      pin: draft.cashDrawer?.pin ?? 2,
                      openOnCashSettlement: draft.cashDrawer?.openOnCashSettlement ?? true,
                      openOnAllSettlements: e.target.checked,
                    },
                  };
                  setDraft(next);
                  onSavePrinters(next);
                }}
                className="h-4 w-4 rounded"
              />
              <span>Auto-open on ALL settlements (Card / Bank / Raast too)</span>
            </label>
          </div>
        </div>
      </section>

      {/* Category-Based KOT Routing Matrix */}
      <section className="glass-bubble-panel rounded-[24px] p-5 space-y-3">
        <h2 className="text-sm font-bold text-slate-900 dark:text-white">
          Category-Based KOT Station Routing
        </h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {categories.map((cat) => (
            <div
              key={cat.id}
              className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3"
            >
              <span className="text-xs font-semibold text-slate-900 dark:text-white">
                {cat.name}
              </span>
              <select
                aria-label={`KOT Station for ${cat.name}`}
                value={cat.kotStation}
                onChange={(e) => onUpdateCategoryStation(cat.id, e.target.value as KotStation)}
                className="h-9 rounded-full border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs font-semibold text-slate-900 dark:text-white"
              >
                <option value="hot_kitchen">Hot Kitchen</option>
                <option value="bar_cafe">Bar / Café</option>
                <option value="dessert">Dessert</option>
              </select>
            </div>
          ))}
        </div>
      </section>

      {/* Multi-Device Auto-Print Relay (Mobile -> Counter Tablet) */}
      {printStation && onSavePrintStation && (
        <section className="glass-bubble-panel rounded-[24px] p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200/70 dark:border-slate-800 pb-3">
            <div className="flex items-center gap-2.5">
              {printStation.role === 'counter_host' ? (
                <Monitor className="h-5 w-5 text-blue-600 dark:text-blue-400" />
              ) : (
                <Smartphone className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />
              )}
              <div>
                <h2 className="text-base font-extrabold text-slate-900 dark:text-white">
                  Multi-Device Auto-Print Relay (Mobile &rarr; Counter Tablet)
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Bills and KOTs created on phones auto-print on the Counter Tablet&apos;s connected thermal &amp; KOT printers
                </p>
              </div>
            </div>
            <span className="font-mono text-[11px] font-bold text-slate-500 dark:text-slate-400">
              Device ID: {printStation.deviceId}
            </span>
          </div>

          {/* Relay availability — makes it obvious that local printing never depends on Google */}
          <div
            className={`rounded-xl px-3.5 py-2.5 text-[11px] font-semibold leading-relaxed ${
              relayCloudReady
                ? 'border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200'
                : 'border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-200'
            }`}
          >
            {relayCloudReady ? (
              <>
                ✅ Cloud relay active — signed in as{' '}
                <strong>{relayCloudEmail || 'Google account'}</strong>. Bills &amp; KOTs from your
                mobile devices auto-print on this station&apos;s printers.
              </>
            ) : (
              <>
                ☁️ Google cloud relay is off (this device is not signed in) — and nothing is
                blocked: every bill, KOT &amp; report still prints locally from this device&apos;s
                own printer. Sign in with Google on both devices to relay prints automatically.
              </>
            )}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                This Device Name
              </label>
              <input
                type="text"
                value={printStation.deviceName}
                onChange={(e) =>
                  onSavePrintStation({
                    ...printStation,
                    deviceName: e.target.value,
                  })
                }
                placeholder="e.g. Counter Tablet or Manager Phone"
                className="w-full h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-sm font-semibold text-slate-900 dark:text-white"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Station Role
              </label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    playPosBeep('add');
                    onSavePrintStation({
                      ...printStation,
                      role: 'counter_host',
                    });
                    setStatusIsError(false);
                    setStatusMessage('This device is now Counter Tablet Print Host (receives & prints Mobile bills/KOTs automatically).');
                  }}
                  className={`h-11 px-3 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 ${
                    printStation.role === 'counter_host' ? 'btn-3d-primary' : 'btn-3d-surface'
                  }`}
                >
                  <Monitor className="h-4 w-4 shrink-0" />
                  <span>Counter Tablet</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    playPosBeep('add');
                    onSavePrintStation({
                      ...printStation,
                      role: 'mobile_client',
                    });
                    setStatusIsError(false);
                    setStatusMessage('This device is now Mobile Terminal (bills & KOTs send automatically to Counter Tablet printer).');
                  }}
                  className={`h-11 px-3 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 ${
                    printStation.role === 'mobile_client' ? 'btn-3d-emerald' : 'btn-3d-surface'
                  }`}
                >
                  <Smartphone className="h-4 w-4 shrink-0" />
                  <span>Mobile Terminal</span>
                </button>
              </div>
            </div>
          </div>

          {printStation.role === 'counter_host' ? (
            <div className="flex flex-wrap gap-5 pt-1">
              <label className="flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={printStation.autoPrintRemoteBills !== false}
                  onChange={(e) =>
                    onSavePrintStation({
                      ...printStation,
                      autoPrintRemoteBills: e.target.checked,
                    })
                  }
                  className="h-4 w-4 rounded"
                />
                <span>Auto-print Customer Bills &amp; Delivery Slips from Mobile devices</span>
              </label>
              <label className="flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={printStation.autoPrintRemoteKots !== false}
                  onChange={(e) =>
                    onSavePrintStation({
                      ...printStation,
                      autoPrintRemoteKots: e.target.checked,
                    })
                  }
                  className="h-4 w-4 rounded"
                />
                <span>Auto-print Kitchen KOTs from Mobile devices</span>
              </label>
            </div>
          ) : (
            <label className="flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300 pt-1">
              <input
                type="checkbox"
                checked={printStation.autoRoutePrintsToCounter !== false}
                onChange={(e) =>
                  onSavePrintStation({
                    ...printStation,
                    autoRoutePrintsToCounter: e.target.checked,
                  })
                }
                className="h-4 w-4 rounded"
              />
              <span>Automatically send Mobile order bills &amp; KOTs to Counter Tablet&apos;s connected thermal printer</span>
            </label>
          )}

          {remotePrintJobs.length > 0 && (
            <div className="pt-2 border-t border-slate-200/70 dark:border-slate-800 space-y-2">
              <div className="text-xs font-bold text-slate-700 dark:text-slate-300">
                Recent Relayed Print Jobs ({remotePrintJobs.length})
              </div>
              <div className="max-h-44 overflow-y-auto pos-scroll divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-xl bg-white/75 dark:bg-slate-900/60">
                {remotePrintJobs.map((job) => (
                  <div key={job.jobId} className="px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="min-w-0">
                      <span className="font-mono font-bold text-slate-900 dark:text-white">
                        {job.orderNumber || job.jobType}
                      </span>
                      <span className="text-slate-500 dark:text-slate-400">
                        {' '}· {job.targetPrinter === 'kot' ? 'Kitchen KOT' : 'Counter Bill'} · From {job.sourceDeviceName}
                      </span>
                      {job.errorMessage && (
                        <div className="text-[11px] text-rose-600 dark:text-rose-400">{job.errorMessage}</div>
                      )}
                    </div>
                    <span
                      className={`font-mono text-[11px] font-extrabold uppercase ${
                        job.status === 'printed'
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : job.status === 'failed'
                          ? 'text-rose-600 dark:text-rose-400'
                          : 'text-amber-600 dark:text-amber-400'
                      }`}
                    >
                      {job.status}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>
      )}

      {showAddModal && (
        <QuickAddPrinterModal
          shopName={shop.name}
          printers={draft}
          onSavePrinters={(next) => {
            setDraft(next);
            onSavePrinters(next);
            setStatusMessage('New printer added and activated in POS!');
          }}
          onClose={() => setShowAddModal(false)}
        />
      )}
    </div>
  );
};
