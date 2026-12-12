import React, { useEffect, useState } from 'react';
import {
  Bluetooth,
  Check,
  Printer,
  Radar,
  RefreshCw,
  Sparkles,
  Usb,
  Wifi,
  X,
} from 'lucide-react';
import type {
  EscPosCompatMode,
  PrinterConnectionType,
  PrinterSettings,
  ReceiptTextSize,
  SavedPrinterProfile,
} from '../types/pos';
import {
  applySavedPrinterToSettings,
  discoverHardwarePrinter,
  dispatchThermalPrintJob,
  isLegacyEscPosPrinter,
  isUnconfiguredPlaceholderPrinter,
  pairSerialPrinter,
  probeLanPrinters,
  scanAllAvailablePrinters,
  type DiscoveredPrinterCandidate,
  type DiscoveryScanSummary,
} from '../services/printerService';
import { playPosBeep } from '../services/soundService';

interface QuickAddPrinterModalProps {
  shopName: string;
  printers: PrinterSettings;
  defaultRole?: 'customer' | 'kot';
  onSavePrinters: (next: PrinterSettings) => void;
  onClose: () => void;
}

const CONNECTION_TYPES: Array<{
  id: PrinterConnectionType;
  label: string;
  hint: string;
  Icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'system', label: 'System / OS', hint: 'Windows, Mac, Android, BlissOS', Icon: Printer },
  { id: 'usb', label: 'USB / COM', hint: 'BIXOLON, Epson, Xprinter 80mm', Icon: Usb },
  { id: 'bluetooth', label: 'Bluetooth', hint: 'Portable 58mm / 80mm BT', Icon: Bluetooth },
  { id: 'network', label: 'Ethernet / Wi-Fi', hint: 'LAN Cable 192.168.x.x:9100', Icon: Wifi },
];

const QUICK_BRAND_PRESETS: Array<{
  id: string;
  label: string;
  printerName: string;
  connectionType: PrinterConnectionType;
  paperWidth: '80mm' | '58mm';
  escposColumns?: 32 | 42 | 48;
  escposCompat?: EscPosCompatMode;
  mode: 'browser' | 'bridge';
}> = [
  {
    id: 'dtp-220-usb',
    label: 'Fujitsu DTP-220 (80mm USB)',
    printerName: 'DTP 220',
    connectionType: 'usb',
    paperWidth: '80mm',
    escposColumns: 42,
    escposCompat: 'legacy_safe',
    mode: 'browser',
  },
  {
    id: 'bixolon-lan',
    label: 'BIXOLON SRP-352plusIII Ethernet (:9100)',
    printerName: '192.168.1.100:9100',
    connectionType: 'network',
    paperWidth: '80mm',
    escposColumns: 42,
    escposCompat: 'standard',
    mode: 'bridge',
  },
  {
    id: 'bixolon-80',
    label: 'BIXOLON SRP-352plusIII USB',
    printerName: 'BIXOLON SRP-352plusIII',
    connectionType: 'usb',
    paperWidth: '80mm',
    escposColumns: 42,
    escposCompat: 'standard',
    mode: 'browser',
  },
  {
    id: 'lan-80',
    label: 'Epson / Xprinter Ethernet (:9100)',
    printerName: '192.168.1.100:9100',
    connectionType: 'network',
    paperWidth: '80mm',
    escposColumns: 42,
    escposCompat: 'standard',
    mode: 'bridge',
  },
  {
    id: 'sys-80',
    label: 'Windows / Android Print (80mm)',
    printerName: 'System Default Printer',
    connectionType: 'system',
    paperWidth: '80mm',
    escposColumns: 42,
    escposCompat: 'standard',
    mode: 'browser',
  },
  {
    id: 'bt-58',
    label: 'Bluetooth 58mm Pocket',
    printerName: 'MTP-II / RPP02N 58mm',
    connectionType: 'bluetooth',
    paperWidth: '58mm',
    escposColumns: 32,
    escposCompat: 'standard',
    mode: 'browser',
  },
];

export const QuickAddPrinterModal: React.FC<QuickAddPrinterModalProps> = ({
  shopName,
  printers,
  defaultRole = 'customer',
  onSavePrinters,
  onClose,
}) => {
  const [role, setRole] = useState<'customer' | 'kot'>(defaultRole);
  const [connectionType, setConnectionType] = useState<PrinterConnectionType>('system');
  const [label, setLabel] = useState(
    defaultRole === 'customer' ? 'Counter Thermal 80mm' : 'Kitchen KOT Printer'
  );
  const [paperWidth, setPaperWidth] = useState<'80mm' | '58mm'>('80mm');
  const [escposColumns, setEscposColumns] = useState<32 | 42 | 48>(42);
  const [receiptTextSize, setReceiptTextSize] = useState<ReceiptTextSize>(
    printers.receiptTextSize || 'standard'
  );
  const [escposCompat, setEscposCompat] = useState<EscPosCompatMode>('standard');
  const [printerName, setPrinterName] = useState('Default System Printer');
  const [ipAddress, setIpAddress] = useState('192.168.1.100');
  const [port, setPort] = useState('9100');
  const [bridgeUrl, setBridgeUrl] = useState('http://localhost:9100/print');
  const [autoPrint, setAutoPrint] = useState(true);
  const [alsoUseForKot, setAlsoUseForKot] = useState(
    defaultRole === 'customer' && isUnconfiguredPlaceholderPrinter(printers.kotPrinter)
  );

  const [usbDeviceName, setUsbDeviceName] = useState<string | undefined>(undefined);
  const [usbVendorId, setUsbVendorId] = useState<number | undefined>(undefined);
  const [usbProductId, setUsbProductId] = useState<number | undefined>(undefined);

  const [scanSummary, setScanSummary] = useState<DiscoveryScanSummary | null>(null);
  const [scanningAuto, setScanningAuto] = useState(false);
  const [lanTarget, setLanTarget] = useState('192.168.1');
  const [scanningLan, setScanningLan] = useState(false);
  const [lanFound, setLanFound] = useState<DiscoveredPrinterCandidate[]>([]);
  const [scanStatus, setScanStatus] = useState('');
  const [scanStatusOk, setScanStatusOk] = useState(true);
  const [detecting, setDetecting] = useState(false);

  const runAutoScan = async () => {
    setScanningAuto(true);
    const summary = await scanAllAvailablePrinters();
    setScanSummary(summary);
    if (summary.subnets[0]) {
      setLanTarget(summary.subnets[0]);
    }
    setScanningAuto(false);
  };

  useEffect(() => {
    void runAutoScan();
  }, []);

  const allDiscovered = [
    ...(scanSummary?.candidates || []),
    ...lanFound.filter(
      (l) => !(scanSummary?.candidates || []).some((c) => c.id === l.id)
    ),
  ];

  const handleSelectCandidate = (c: DiscoveredPrinterCandidate) => {
    playPosBeep('scan');
    setConnectionType(c.connectionType);
    setLabel(c.label);
    setPrinterName(c.printerName);
    setUsbDeviceName(c.usbDeviceName);
    setUsbVendorId(c.usbVendorId);
    setUsbProductId(c.usbProductId);
    setEscposCompat(isLegacyEscPosPrinter(c.label) ? 'legacy_safe' : 'standard');
    if (c.ipAddress) setIpAddress(c.ipAddress);
    if (c.port) setPort(String(c.port));
    setScanStatusOk(true);
    setScanStatus(`Selected "${c.label}" — click "Add & Show in POS" or "Save & Test Print" below.`);
  };

  const handleQuickAddCandidate = async (c: DiscoveredPrinterCandidate) => {
    let resolvedUsbName = c.usbDeviceName;
    let resolvedVendorId = c.usbVendorId;
    let resolvedProductId = c.usbProductId;

    if (c.source === 'android_usb' && typeof window !== 'undefined' && window.TrivoxAndroidPrinter) {
      const pairRes = await discoverHardwarePrinter('usb', {
        usbDeviceName: c.usbDeviceName,
        usbVendorId: c.usbVendorId,
        usbProductId: c.usbProductId,
      });
      if (pairRes.ok) {
        resolvedUsbName = pairRes.usbDeviceName || resolvedUsbName;
        resolvedVendorId = pairRes.usbVendorId || resolvedVendorId;
        resolvedProductId = pairRes.usbProductId || resolvedProductId;
      } else {
        playPosBeep('error');
        setScanStatusOk(false);
        setScanStatus(pairRes.message);
        return;
      }
    }

    const compat: EscPosCompatMode = isLegacyEscPosPrinter(c.label) ? 'legacy_safe' : 'standard';
    const profile: SavedPrinterProfile = {
      id: `prt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      label: c.label,
      role,
      connectionType: c.connectionType,
      paperWidth,
      escposColumns,
      receiptTextSize,
      useFontB: receiptTextSize === 'compact',
      escposCompat: compat,
      mode:
        c.source === 'lan_tcp' || c.source === 'bridge' || c.source === 'os_spooler' || c.source === 'usb_pnp'
          ? 'bridge'
          : 'browser',
      printerName: c.printerName,
      bridgeUrl: c.ipAddress ? `http://${c.ipAddress}:${c.port || 9100}` : bridgeUrl,
      ipAddress: c.ipAddress,
      port: c.port,
      usbDeviceName: resolvedUsbName,
      usbVendorId: resolvedVendorId,
      usbProductId: resolvedProductId,
      autoPrintOnAction: autoPrint,
      addedAt: new Date().toISOString(),
    };
    let nextSettings = applySavedPrinterToSettings(
      { ...printers, receiptTextSize },
      profile
    );
    if (alsoUseForKot && profile.role === 'customer') {
      nextSettings = {
        ...nextSettings,
        kotPrinter: {
          ...nextSettings.customerPrinter,
          id: 'kot',
          label: `${nextSettings.customerPrinter.label} (KOT)`,
          autoPrintOnAction: printers.kotPrinter.autoPrintOnAction,
        },
      };
    }
    onSavePrinters(nextSettings);
    playPosBeep('add');
    onClose();
  };

  const handleScanLan = async () => {
    playPosBeep('tap');
    setScanningLan(true);
    setScanStatusOk(true);
    setScanStatus('Scanning local Wi-Fi / Ethernet network on port 9100...');
    const res = await probeLanPrinters(lanTarget, Number(port) || 9100);
    setScanningLan(false);
    setScanStatusOk(res.ok && res.found.length > 0);
    setScanStatus(res.message);
    if (res.found.length > 0) {
      playPosBeep('scan');
      setLanFound(res.found);
      handleSelectCandidate(res.found[0]);
    }
  };

  const handleDetectHardware = async (kind: 'usb' | 'bluetooth' | 'serial') => {
    playPosBeep('tap');
    setDetecting(true);
    const res =
      kind === 'serial'
        ? await pairSerialPrinter()
        : await discoverHardwarePrinter(kind, {
            usbDeviceName,
            usbVendorId,
            usbProductId,
          });
    setDetecting(false);
    setScanStatusOk(res.ok);
    setScanStatus(res.message);
    if (res.ok && res.name) {
      playPosBeep('scan');
      setPrinterName(res.name);
      setLabel(res.name);
      setUsbDeviceName(res.usbDeviceName);
      setUsbVendorId(res.usbVendorId);
      setUsbProductId(res.usbProductId);
      if (isLegacyEscPosPrinter(res.name)) {
        setEscposCompat('legacy_safe');
      }
      void runAutoScan();
    } else if (!res.ok) {
      playPosBeep('error');
    }
  };

  const buildProfile = (): SavedPrinterProfile => {
    const isNetwork = connectionType === 'network';
    const cleanIp = ipAddress.trim() || '192.168.1.100';
    const cleanPort = Math.max(1, Number(port) || 9100);
    const useBridge = isNetwork;
    const finalLabel = label.trim() || (role === 'customer' ? 'POS Bill Printer' : 'Kitchen KOT Printer');
    const resolvedCompat: EscPosCompatMode =
      escposCompat === 'legacy_safe' || isLegacyEscPosPrinter(finalLabel)
        ? 'legacy_safe'
        : 'standard';
    return {
      id: `prt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      label: finalLabel,
      role,
      connectionType,
      paperWidth,
      escposColumns,
      receiptTextSize,
      useFontB: receiptTextSize === 'compact',
      escposCompat: resolvedCompat,
      mode: useBridge ? 'bridge' : 'browser',
      printerName: isNetwork
        ? `${cleanIp}:${cleanPort}`
        : printerName.trim() || 'Default System Printer',
      bridgeUrl: isNetwork
        ? `http://${cleanIp}:${cleanPort}`
        : bridgeUrl.trim() || 'http://localhost:9100/print',
      ipAddress: isNetwork ? cleanIp : undefined,
      port: isNetwork ? cleanPort : undefined,
      usbDeviceName: connectionType === 'usb' ? usbDeviceName : undefined,
      usbVendorId: connectionType === 'usb' ? usbVendorId : undefined,
      usbProductId: connectionType === 'usb' ? usbProductId : undefined,
      autoPrintOnAction: autoPrint,
      addedAt: new Date().toISOString(),
    };
  };

  const handleSaveAndActivate = (e: React.FormEvent) => {
    e.preventDefault();
    const profile = buildProfile();
    let nextSettings = applySavedPrinterToSettings(
      { ...printers, receiptTextSize },
      profile
    );
    if (alsoUseForKot && profile.role === 'customer') {
      nextSettings = {
        ...nextSettings,
        kotPrinter: {
          ...nextSettings.customerPrinter,
          id: 'kot',
          label: `${nextSettings.customerPrinter.label} (KOT)`,
          autoPrintOnAction: printers.kotPrinter.autoPrintOnAction,
        },
      };
    }
    onSavePrinters(nextSettings);
    playPosBeep('add');
    onClose();
  };

  const handleSaveAndTestPrint = async () => {
    const profile = buildProfile();
    let nextSettings = applySavedPrinterToSettings(
      { ...printers, receiptTextSize },
      profile
    );
    if (alsoUseForKot && profile.role === 'customer') {
      nextSettings = {
        ...nextSettings,
        kotPrinter: {
          ...nextSettings.customerPrinter,
          id: 'kot',
          label: `${nextSettings.customerPrinter.label} (KOT)`,
          autoPrintOnAction: printers.kotPrinter.autoPrintOnAction,
        },
      };
    }
    onSavePrinters(nextSettings);
    const targetDevice =
      profile.role === 'customer' ? nextSettings.customerPrinter : nextSettings.kotPrinter;
    const sample = `${shopName}\n--------------------------------\nPRINTER TEST SLIP\nPrinter: ${profile.label}\nType: ${profile.connectionType.toUpperCase()} (${profile.paperWidth})\nStatus: CONNECTED & READY\n--------------------------------`;
    const res = await dispatchThermalPrintJob(targetDevice, 'test_print', sample);
    setScanStatusOk(res.ok);
    setScanStatus(res.message);
    if (!res.ok) playPosBeep('error');
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-md flex items-center justify-center p-4">
      <form
        onSubmit={handleSaveAndActivate}
        role="dialog"
        aria-modal="true"
        aria-label="Smart Add POS Printer"
        className="glass-bubble-panel animate-modal-pop rounded-[28px] w-full max-w-2xl max-h-[92vh] flex flex-col shadow-2xl overflow-hidden"
      >
        <div className="px-6 py-4 border-b border-slate-200/70 dark:border-slate-800 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="h-9 w-9 rounded-full btn-3d-primary flex items-center justify-center">
              <Printer className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-base font-extrabold text-slate-900 dark:text-white">
                Smart Printer Finder &amp; Quick Add
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Auto-detects installed OS, USB, Bluetooth &amp; Wi-Fi LAN (:9100) printers
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close add printer dialog"
            className="h-9 w-9 rounded-full btn-3d-surface flex items-center justify-center"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto pos-scroll p-6 space-y-4">
          {/* Role Switch */}
          <div>
            <span className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5">
              1. Assign Printer To
            </span>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => {
                  playPosBeep('tap');
                  setRole('customer');
                  if (label.includes('Kitchen')) setLabel('Counter Thermal 80mm');
                }}
                className={`h-10 rounded-full text-xs font-bold ${
                  role === 'customer' ? 'btn-3d-primary' : 'btn-3d-surface'
                }`}
              >
                POS Customer Bill Printer
              </button>
              <button
                type="button"
                onClick={() => {
                  playPosBeep('tap');
                  setRole('kot');
                  if (label.includes('Counter')) setLabel('Kitchen KOT Printer');
                }}
                className={`h-10 rounded-full text-xs font-bold ${
                  role === 'kot' ? 'btn-3d-amber' : 'btn-3d-surface'
                }`}
              >
                Kitchen KOT Printer
              </button>
            </div>
          </div>

          {/* Live Discovered Printers Section */}
          <div className="rounded-2xl border border-blue-200/80 dark:border-blue-900 bg-blue-50/55 dark:bg-blue-950/30 p-3.5 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-extrabold text-slate-900 dark:text-white">
                <Radar className={`h-4 w-4 text-blue-600 dark:text-blue-400 ${scanningAuto ? 'animate-spin' : ''}`} />
                <span>
                  {scanningAuto
                    ? 'Scanning for installed printers...'
                    : `Detected Printers (${allDiscovered.length})`}
                </span>
              </div>
              <button
                type="button"
                onClick={() => {
                  playPosBeep('tap');
                  void runAutoScan();
                }}
                className="h-7 px-3 rounded-full btn-3d-surface text-[11px] font-bold flex items-center gap-1"
              >
                <RefreshCw className={`h-3 w-3 ${scanningAuto ? 'animate-spin' : ''}`} />
                <span>Re-Scan</span>
              </button>
            </div>

            {allDiscovered.length > 0 ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {allDiscovered.map((c) => (
                  <div
                    key={c.id}
                    className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-2.5 flex items-center justify-between gap-2"
                  >
                    <button
                      type="button"
                      onClick={() => handleSelectCandidate(c)}
                      className="text-left min-w-0 flex-1"
                    >
                      <div className="text-xs font-bold text-slate-900 dark:text-white truncate">
                        {c.label}
                      </div>
                      <div className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
                        {c.note}
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleQuickAddCandidate(c)}
                      className="h-7 px-2.5 rounded-full btn-3d-emerald text-[10px] font-extrabold shrink-0"
                    >
                      Add Now
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              <div className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">
                No direct driver exposed to the browser sandbox yet — pick <strong>System / OS</strong> below (works with every Windows, Mac, Android, or BlissOS printer via the native print dialog), or pair <strong>USB / Bluetooth / LAN IP</strong> below.
              </div>
            )}

            {/* Quick 1-Tap Brand Presets */}
            <div className="pt-1 border-t border-blue-200/60 dark:border-blue-900/60">
              <div className="text-[10px] font-bold text-slate-500 dark:text-slate-400 mb-1.5 flex items-center gap-1">
                <Sparkles className="h-3 w-3 text-blue-600" />
                <span>1-Tap Thermal Presets:</span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {QUICK_BRAND_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => {
                      playPosBeep('tap');
                      setConnectionType(preset.connectionType);
                      setLabel(preset.label);
                      setPrinterName(preset.printerName);
                      setPaperWidth(preset.paperWidth);
                      setEscposColumns(preset.escposColumns || (preset.paperWidth === '58mm' ? 32 : 42));
                      setEscposCompat(preset.escposCompat || 'standard');
                    }}
                    className="h-7 px-2.5 rounded-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:border-blue-500 text-[11px] font-semibold text-slate-700 dark:text-slate-200"
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Connection Type */}
          <div>
            <span className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5">
              2. Connection Method
            </span>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {CONNECTION_TYPES.map(({ id, label: cLabel, hint, Icon }) => {
                const active = connectionType === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => {
                      playPosBeep('tap');
                      setConnectionType(id);
                      setScanStatus('');
                    }}
                    className={`p-2.5 rounded-2xl border text-left transition-all ${
                      active
                        ? 'border-blue-500 bg-blue-50/90 dark:bg-blue-950/45 text-blue-800 dark:text-blue-200 shadow-xs'
                        : 'border-slate-200 dark:border-slate-800 bg-white/75 dark:bg-slate-900/70 text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    <Icon className="h-4 w-4 mb-1" />
                    <div className="text-xs font-bold leading-tight">{cLabel}</div>
                    <div className="text-[10px] opacity-75 mt-0.5 leading-tight">{hint}</div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* USB / Serial / Bluetooth Pair Actions */}
          {(connectionType === 'usb' || connectionType === 'bluetooth') && (
            <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/70 p-3 flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs text-slate-700 dark:text-slate-300 font-medium">
                {scanSummary?.inIframe
                  ? 'Preview iframe may block browser USB/BT popups — try Pair or use System / OS mode for instant printing.'
                  : `Pair your ${connectionType.toUpperCase()} thermal printer for direct ESC/POS output`}
              </div>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  disabled={detecting}
                  onClick={() => void handleDetectHardware(connectionType)}
                  className="h-8 px-3 rounded-full btn-3d-primary text-[11px] font-bold flex items-center gap-1"
                >
                  <Radar className="h-3 w-3" />
                  <span>{detecting ? 'Pairing...' : `Pair ${connectionType.toUpperCase()}`}</span>
                </button>
                {connectionType === 'usb' && (
                  <button
                    type="button"
                    disabled={detecting}
                    onClick={() => void handleDetectHardware('serial')}
                    className="h-8 px-3 rounded-full btn-3d-surface text-[11px] font-bold"
                  >
                    Pair Serial / COM
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Easy Ethernet Cable / LAN Auto Scanner */}
          {connectionType === 'network' && (
            <div className="rounded-2xl border border-blue-200/80 dark:border-blue-900 bg-blue-50/70 dark:bg-slate-900/80 p-3.5 space-y-2.5">
              <div className="text-xs font-extrabold text-slate-900 dark:text-white flex items-center gap-1.5">
                <Wifi className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                <span>Easy Ethernet Cable Setup (Port {port || 9100})</span>
              </div>
              <ol className="text-[11px] text-slate-700 dark:text-slate-300 space-y-1 list-decimal list-inside leading-relaxed">
                <li>Plug the Ethernet LAN cable into your router/switch and turn the printer ON.</li>
                <li>Hold the <strong>FEED</strong> button while powering ON (or press rear reset) to print the printer&apos;s IP sheet.</li>
                <li>Enter that IP below (e.g. <span className="font-mono font-bold">192.168.1.100</span>) or auto-scan your subnet:</li>
              </ol>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={lanTarget}
                  onChange={(e) => setLanTarget(e.target.value)}
                  placeholder="Subnet (192.168.1) or Exact IP (192.168.1.100)"
                  className="flex-1 min-w-[180px] h-9 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 font-mono text-xs"
                />
                <button
                  type="button"
                  disabled={scanningLan}
                  onClick={() => void handleScanLan()}
                  className="h-9 px-4 rounded-full btn-3d-primary text-xs font-bold flex items-center gap-1.5"
                >
                  <Wifi className="h-3.5 w-3.5" />
                  <span>{scanningLan ? 'Scanning...' : 'Scan LAN (:9100)'}</span>
                </button>
              </div>
            </div>
          )}

          {/* Printer Details */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                Display Name in POS
              </label>
              <input
                type="text"
                required
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="e.g. Epson TM-T82 Counter"
                className="w-full h-10 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs font-semibold"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                Paper Roll Size
              </label>
              <div className="grid grid-cols-2 gap-2">
                {(['80mm', '58mm'] as const).map((sz) => (
                  <button
                    key={sz}
                    type="button"
                    onClick={() => {
                      playPosBeep('tap');
                      setPaperWidth(sz);
                      setEscposColumns(sz === '58mm' ? 32 : 42);
                    }}
                    className={`h-10 rounded-full text-xs font-bold ${
                      paperWidth === sz ? 'btn-3d-dark' : 'btn-3d-surface'
                    }`}
                  >
                    {sz} Thermal
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                Receipt Column Width (Alignment)
              </label>
              <select
                value={escposColumns}
                onChange={(e) => setEscposColumns(Number(e.target.value) as 32 | 42 | 48)}
                className="w-full h-10 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs font-semibold"
              >
                <option value={42}>42 Cols · 80mm Standard / BIXOLON (Best)</option>
                <option value={32}>32 Cols · 58mm Compact</option>
                <option value={48}>48 Cols · 80mm Extra-Wide</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                Bill Text Size &amp; Font
              </label>
              <select
                value={receiptTextSize}
                onChange={(e) => setReceiptTextSize(e.target.value as ReceiptTextSize)}
                className="w-full h-10 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs font-semibold"
              >
                <option value="standard">Medium · Balanced Font A (Best)</option>
                <option value="compact">Small · Crisp Fit (Font B)</option>
                <option value="large">Large · Bold Readable</option>
              </select>
            </div>

            {connectionType === 'network' ? (
              <>
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    Printer IP Address
                  </label>
                  <input
                    type="text"
                    value={ipAddress}
                    onChange={(e) => setIpAddress(e.target.value)}
                    placeholder="192.168.1.100"
                    className="w-full h-10 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    Raw Port (Usually 9100)
                  </label>
                  <input
                    type="number"
                    value={port}
                    onChange={(e) => setPort(e.target.value)}
                    className="w-full h-10 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 font-mono text-xs"
                  />
                </div>
              </>
            ) : (
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  Device / OS Queue Name
                </label>
                <input
                  type="text"
                  value={printerName}
                  onChange={(e) => setPrinterName(e.target.value)}
                  placeholder="Default System Printer or POS-80"
                  className="w-full h-10 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 font-mono text-xs"
                />
              </div>
            )}
            <div className="sm:col-span-2">
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                ESC/POS Driver Compatibility Mode
              </label>
              <select
                value={escposCompat}
                onChange={(e) => setEscposCompat(e.target.value as EscPosCompatMode)}
                className="w-full h-10 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs font-semibold"
              >
                <option value="standard">Standard ESC/POS (BIXOLON, Epson, Xprinter)</option>
                <option value="legacy_safe">Legacy Safe Mode (Fujitsu DTP-220 · Raster QR &amp; Partial Cut)</option>
              </select>
            </div>
          </div>

          <label className="flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-300 cursor-pointer pt-1">
            <input
              type="checkbox"
              checked={autoPrint}
              onChange={(e) => setAutoPrint(e.target.checked)}
              className="h-4 w-4 rounded"
            />
            <span>Auto-print automatically when bill is settled (or KOT sent)</span>
          </label>

          {role === 'customer' && (
            <label className="flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={alsoUseForKot}
                onChange={(e) => setAlsoUseForKot(e.target.checked)}
                className="h-4 w-4 rounded"
              />
              <span>Also use this printer for Kitchen KOT receipts (direct thermal print, no PDF dialog)</span>
            </label>
          )}

          {scanStatus && (
            <div
              className={`rounded-xl border px-3.5 py-2.5 text-xs font-semibold ${
                scanStatusOk
                  ? 'border-emerald-200 dark:border-emerald-800 bg-emerald-50/90 dark:bg-emerald-950/45 text-emerald-800 dark:text-emerald-300'
                  : 'border-rose-300 dark:border-rose-800 bg-rose-50/90 dark:bg-rose-950/45 text-rose-800 dark:text-rose-300'
              }`}
            >
              {scanStatus}
            </div>
          )}
        </div>

        <div className="px-6 py-4 border-t border-slate-200/70 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 bg-slate-50/70 dark:bg-slate-900/70">
          <button
            type="button"
            onClick={() => void handleSaveAndTestPrint()}
            className="h-10 px-4 rounded-full btn-3d-surface text-xs font-bold flex items-center gap-1.5"
          >
            <Printer className="h-3.5 w-3.5" />
            <span>Save &amp; Test Print</span>
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="h-10 px-4 rounded-full btn-3d-surface text-xs font-bold"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="h-10 px-5 rounded-full btn-3d-primary text-xs font-extrabold flex items-center gap-1.5"
            >
              <Check className="h-4 w-4" />
              <span>Add &amp; Show in POS</span>
            </button>
          </div>
        </div>
      </form>
    </div>
  );
};
