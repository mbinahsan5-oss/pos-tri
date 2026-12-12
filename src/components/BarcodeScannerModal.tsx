import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Camera,
  CameraOff,
  CheckCircle2,
  Plus,
  ScanBarcode,
  Sparkles,
  X,
  Zap,
} from 'lucide-react';
import type { MenuItem } from '../types/pos';
import { findCatalogItemByScan, formatMoney } from '../core/posEngine';
import { playPosBeep } from '../services/soundService';

interface BarcodeDetectorLike {
  detect(source: ImageBitmapSource): Promise<Array<{ rawValue?: string; format?: string }>>;
}

interface ScanFeedEntry {
  id: string;
  code: string;
  label: string;
  qty: number;
  found: boolean;
  timestamp: string;
}

interface BarcodeScannerModalProps {
  menuItems: MenuItem[];
  currency: string;
  mode?: 'cart' | 'inventory_lookup';
  onScanMatched: (item: MenuItem, quantity: number, rawCode: string) => void;
  onCreateWithBarcode?: (barcode: string) => void;
  onClose: () => void;
}

export const BarcodeScannerModal: React.FC<BarcodeScannerModalProps> = ({
  menuItems,
  currency,
  mode = 'cart',
  onScanMatched,
  onCreateWithBarcode,
  onClose,
}) => {
  const [manualInput, setManualInput] = useState('');
  const [continuousMode, setContinuousMode] = useState(mode === 'cart');
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraStatus, setCameraStatus] = useState<string>(
    'Hardware USB scanners auto-type below. Activate webcam for live optical barcode detection.'
  );
  const [lastUnknownCode, setLastUnknownCode] = useState<string | null>(null);
  const [scanFeed, setScanFeed] = useState<ScanFeedEntry[]>([]);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);
  const lastDetectedRef = useRef<{ code: string; at: number }>({ code: '', at: 0 });

  useEffect(() => {
    inputRef.current?.focus();
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        stopCamera();
        onClose();
      }
    };
    window.addEventListener('keydown', handleEsc);
    return () => {
      window.removeEventListener('keydown', handleEsc);
      stopCamera();
    };
  }, []);

  const stopCamera = () => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraActive(false);
  };

  const processRawCode = (raw: string) => {
    const clean = raw.trim();
    if (!clean) return;

    const match = findCatalogItemByScan(menuItems, clean);
    if (match) {
      setLastUnknownCode(null);
      playPosBeep('add');
      onScanMatched(match.item, match.quantity, match.code);
      setScanFeed((prev) => [
        {
          id: `sc-${Date.now()}-${Math.random()}`,
          code: match.code,
          label: match.item.name,
          qty: match.quantity,
          found: true,
          timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
        },
        ...prev.slice(0, 7),
      ]);
      setManualInput('');
      if (!continuousMode || mode === 'inventory_lookup') {
        stopCamera();
        onClose();
      } else {
        inputRef.current?.focus();
      }
      return;
    }

    playPosBeep('error');
    setLastUnknownCode(clean);
    setScanFeed((prev) => [
      {
        id: `sc-${Date.now()}-${Math.random()}`,
        code: clean,
        label: 'Unregistered barcode',
        qty: 1,
        found: false,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
      },
      ...prev.slice(0, 7),
    ]);
    setManualInput('');
    inputRef.current?.focus();
  };

  const startCamera = async () => {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setCameraStatus('Camera API is unavailable in this browser context. Use USB wedge or quick test barcodes below.');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
      streamRef.current = stream;
      setCameraActive(true);

      const DetectorCtor = (
        window as unknown as {
          BarcodeDetector?: new (opts?: { formats: string[] }) => BarcodeDetectorLike;
        }
      ).BarcodeDetector;

      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => {});
      }

      if (!DetectorCtor) {
        setCameraStatus(
          'Live video active. Native BarcodeDetector not supported in this browser engine — type or scan with USB reader below.'
        );
        return;
      }

      const detector = new DetectorCtor({
        formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'qr_code'],
      });
      setCameraStatus('Optical laser active — hold product barcode steady inside the frame.');

      const tick = async () => {
        if (!videoRef.current || !streamRef.current) return;
        if (videoRef.current.readyState >= 2) {
          try {
            const barcodes = await detector.detect(videoRef.current);
            const first = barcodes.find((b) => Boolean(b.rawValue));
            if (first?.rawValue) {
              const now = Date.now();
              if (
                first.rawValue !== lastDetectedRef.current.code ||
                now - lastDetectedRef.current.at > 1400
              ) {
                lastDetectedRef.current = { code: first.rawValue, at: now };
                processRawCode(first.rawValue);
              }
            }
          } catch {
            // ignore transient frame read errors
          }
        }
        rafRef.current = requestAnimationFrame(tick);
      };
      rafRef.current = requestAnimationFrame(tick);
    } catch {
      stopCamera();
      setCameraStatus('Camera permission declined or no webcam attached. USB barcode scanner & manual entry remain ready.');
    }
  };

  const quickTestItems = menuItems.filter((m) => m.barcode || m.sku).slice(0, 6);

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-md flex items-center justify-center p-4">
      <div className="glass-bubble-panel rounded-[28px] w-full max-w-3xl max-h-[92vh] flex flex-col overflow-hidden shadow-2xl">
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-200/70 dark:border-slate-800 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-full btn-3d-primary flex items-center justify-center shrink-0">
              <ScanBarcode className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-extrabold text-slate-900 dark:text-white">
                {mode === 'inventory_lookup'
                  ? 'Scan Product Barcode (Inventory)'
                  : 'Retail Barcode & Camera Scanner'}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Supports EAN-13, UPC, SKU, weighted scale barcodes &amp; Qty multipliers (e.g. 3*8964000101012)
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => {
              stopCamera();
              onClose();
            }}
            aria-label="Close scanner"
            className="h-9 w-9 rounded-full btn-3d-surface flex items-center justify-center"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto pos-scroll p-6 grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Left: Optical Camera + USB Wedge Input */}
          <div className="lg:col-span-7 space-y-4">
            <div className="relative rounded-2xl overflow-hidden border border-slate-300/80 dark:border-slate-700 bg-slate-950 aspect-video flex items-center justify-center">
              <video
                ref={videoRef}
                playsInline
                muted
                className={`h-full w-full object-cover ${cameraActive ? 'block' : 'hidden'}`}
              />
              {cameraActive ? (
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                  <div className="w-64 h-36 rounded-2xl border-2 border-emerald-400/90 shadow-[0_0_0_9999px_rgba(2,6,23,0.42)] relative overflow-hidden">
                    <div className="absolute inset-x-2 top-1/2 h-0.5 bg-rose-500 shadow-[0_0_8px_#f43f5e] animate-pulse" />
                  </div>
                </div>
              ) : (
                <div className="text-center px-6 py-8">
                  <div className="mx-auto h-12 w-12 rounded-2xl bg-slate-800/90 border border-slate-700 flex items-center justify-center text-blue-400 mb-3">
                    <Camera className="h-6 w-6" />
                  </div>
                  <p className="text-sm font-bold text-white">Camera Optical Reader Standby</p>
                  <p className="mt-1 text-xs text-slate-400 max-w-xs mx-auto">{cameraStatus}</p>
                </div>
              )}

              <div className="absolute bottom-3 right-3 flex items-center gap-2">
                {cameraActive ? (
                  <button
                    type="button"
                    onClick={stopCamera}
                    className="h-9 px-3.5 rounded-full btn-3d-rose text-xs font-bold flex items-center gap-1.5"
                  >
                    <CameraOff className="h-3.5 w-3.5" />
                    Stop Camera
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={startCamera}
                    className="h-9 px-4 rounded-full btn-3d-primary text-xs font-bold flex items-center gap-1.5"
                  >
                    <Camera className="h-3.5 w-3.5" />
                    Enable Camera
                  </button>
                )}
              </div>
            </div>

            {/* USB / Manual Barcode Input */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                processRawCode(manualInput);
              }}
              className="space-y-2"
            >
              <div className="flex items-center justify-between">
                <label
                  htmlFor="modal-barcode-input"
                  className="text-xs font-bold text-slate-700 dark:text-slate-300"
                >
                  USB Scanner / Manual Barcode Entry
                </label>
                {mode === 'cart' && (
                  <button
                    type="button"
                    onClick={() => setContinuousMode((v) => !v)}
                    className={`h-7 px-3 rounded-full text-[11px] font-bold flex items-center gap-1 ${
                      continuousMode ? 'btn-3d-emerald' : 'btn-3d-surface'
                    }`}
                  >
                    <Zap className="h-3 w-3" />
                    {continuousMode ? 'Rapid Multi-Scan On' : 'Single Scan Mode'}
                  </button>
                )}
              </div>
              <div className="flex gap-2">
                <input
                  ref={inputRef}
                  id="modal-barcode-input"
                  type="text"
                  value={manualInput}
                  onChange={(e) => setManualInput(e.target.value)}
                  placeholder="Barcode, SKU or 3*8964000101012"
                  className="flex-1 h-11 rounded-2xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-4 font-mono text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
                <button
                  type="submit"
                  className="h-11 px-5 rounded-full btn-3d-primary text-xs font-bold whitespace-nowrap"
                >
                  Scan Now
                </button>
              </div>
            </form>

            {lastUnknownCode && (
              <div className="rounded-2xl border border-amber-300/80 dark:border-amber-800 bg-amber-50/90 dark:bg-amber-950/40 p-3.5 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-semibold text-amber-900 dark:text-amber-200">
                  <AlertCircle className="h-4 w-4 text-amber-600 shrink-0" />
                  <span>
                    Barcode <strong className="font-mono">{lastUnknownCode}</strong> not found in catalog.
                  </span>
                </div>
                {onCreateWithBarcode && (
                  <button
                    type="button"
                    onClick={() => {
                      stopCamera();
                      onClose();
                      onCreateWithBarcode(lastUnknownCode);
                    }}
                    className="h-8 px-3.5 rounded-full btn-3d-amber text-xs font-bold flex items-center gap-1"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Create Product
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Right: Live Scan Feed + Quick 1-Tap Shelf Test */}
          <div className="lg:col-span-5 flex flex-col gap-4">
            <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white/80 dark:bg-slate-900/75 p-4">
              <div className="flex items-center gap-1.5 text-xs font-extrabold text-slate-700 dark:text-slate-200 mb-2.5">
                <Sparkles className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                <span>Quick Simulate Shelf Barcode Scan</span>
              </div>
              <div className="space-y-1.5 max-h-48 overflow-y-auto pos-scroll pr-1">
                {quickTestItems.map((item) => {
                  const code = item.barcode || item.sku;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => processRawCode(code)}
                      className="w-full px-3 py-2 rounded-xl tile-3d flex items-center justify-between text-left gap-2"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-bold text-slate-900 dark:text-slate-100 truncate">
                          {item.name}
                        </div>
                        <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                          {code}
                        </div>
                      </div>
                      <span className="font-mono text-xs font-extrabold text-blue-600 dark:text-blue-400 shrink-0 tabular-nums">
                        {formatMoney(item.price, currency)}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex-1 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white/80 dark:bg-slate-900/75 p-4 flex flex-col min-h-[160px]">
              <div className="text-xs font-extrabold text-slate-700 dark:text-slate-200 mb-2">
                Recent Scan Activity
              </div>
              {scanFeed.length === 0 ? (
                <div className="flex-1 flex items-center justify-center text-xs text-slate-400 text-center px-4">
                  Scanned items will appear here in real time.
                </div>
              ) : (
                <div className="space-y-2 overflow-y-auto pos-scroll max-h-44">
                  {scanFeed.map((entry) => (
                    <div
                      key={entry.id}
                      className="flex items-center justify-between gap-2 text-xs py-1.5 border-b border-slate-100 dark:border-slate-800 last:border-0"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        {entry.found ? (
                          <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                        ) : (
                          <AlertCircle className="h-3.5 w-3.5 text-rose-500 shrink-0" />
                        )}
                        <div className="min-w-0">
                          <div className="font-semibold text-slate-800 dark:text-slate-100 truncate">
                            {entry.found ? `${entry.qty}× ${entry.label}` : entry.label}
                          </div>
                          <div className="font-mono text-[10px] text-slate-400">{entry.code}</div>
                        </div>
                      </div>
                      <span className="font-mono text-[10px] text-slate-400 shrink-0">
                        {entry.timestamp}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
