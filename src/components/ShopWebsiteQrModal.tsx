import React, { useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  Globe,
  Printer,
  QrCode,
  Store,
  Utensils,
  X,
} from 'lucide-react';
import type { FloorTable, ShopConfig } from '../types/pos';
import { buildShopWebsiteUrl } from '../services/shopUrlService';
import { ReceiptQrSvg } from './MenuArtwork';
import { playPosBeep } from '../services/soundService';

interface ShopWebsiteQrModalProps {
  shop: ShopConfig;
  tables?: FloorTable[];
  initialTableName?: string;
  onOpenStorefront?: (tableName?: string) => void;
  onClose: () => void;
}

export const ShopWebsiteQrModal: React.FC<ShopWebsiteQrModalProps> = ({
  shop,
  tables = [],
  initialTableName = '',
  onOpenStorefront,
  onClose,
}) => {
  const [selectedTable, setSelectedTable] = useState(initialTableName);
  const [preferSlugLink, setPreferSlugLink] = useState(false);
  const [copied, setCopied] = useState(false);
  const [qrPngUrl, setQrPngUrl] = useState('');
  const hasCustomQr = Boolean(shop.customBillQrImageDataUrl);
  const [showCustomQrMode, setShowCustomQrMode] = useState(hasCustomQr);

  const targetUrl = useMemo(
    () =>
      buildShopWebsiteUrl(shop, {
        tableName: selectedTable || undefined,
        preferSlugLink,
      }),
    [shop, selectedTable, preferSlugLink]
  );

  useEffect(() => {
    let active = true;
    QRCode.toDataURL(targetUrl, {
      width: 560,
      margin: 2,
      errorCorrectionLevel: 'M',
      color: { dark: '#0f172a', light: '#ffffff' },
    })
      .then((url) => {
        if (active) setQrPngUrl(url);
      })
      .catch(() => {
        if (active) setQrPngUrl('');
      });
    return () => {
      active = false;
    };
  }, [targetUrl]);

  const handleCopy = async () => {
    playPosBeep('tap');
    try {
      await navigator.clipboard.writeText(targetUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard blocked
    }
  };

  const partnerDomain = (shop.billPartnerDomain || 'trivoxsolutions.online').trim();
  const isRestaurant = shop.businessType !== 'mart_grocery';
  const fileTag = selectedTable
    ? `${shop.websiteSlug || shop.shop_id}-${selectedTable.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`
    : shop.websiteSlug || shop.shop_id;
  const activeCustomLabel = (shop.customBillQrLabel || 'Scan Shop QR Code').trim();
  const activeDownloadUrl = showCustomQrMode && shop.customBillQrImageDataUrl ? shop.customBillQrImageDataUrl : qrPngUrl;

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Shop Website QR Code and Poster"
    >
      <div className="glass-bubble-panel rounded-[28px] w-full max-w-3xl max-h-[92vh] flex flex-col shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-200/70 dark:border-slate-800 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="h-10 w-10 rounded-xl btn-3d-primary flex items-center justify-center shrink-0">
              <QrCode className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h2 className="text-base font-extrabold text-slate-900 dark:text-white truncate">
                {showCustomQrMode ? 'Custom Shop QR & Standee' : 'Scan-to-Website QR Code'} · {shop.name}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                {showCustomQrMode
                  ? 'Showing the custom QR image uploaded for this shop (printed on customer bills)'
                  : `Anyone scanning this QR code redirects straight to ${shop.name}'s online store`}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => {
              playPosBeep('tap');
              onClose();
            }}
            aria-label="Close QR modal"
            className="h-9 w-9 rounded-full btn-3d-surface flex items-center justify-center shrink-0"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 overflow-y-auto pos-scroll p-6 grid grid-cols-1 md:grid-cols-12 gap-6 items-start">
          {/* Printable QR Poster Card */}
          <div className="md:col-span-6 flex flex-col items-center">
            <div
              id="thermal-print-area"
              className="w-full max-w-[310px] rounded-[24px] border-2 border-slate-900 bg-white text-slate-900 p-6 text-center space-y-3 shadow-md"
            >
              <div className="flex flex-col items-center gap-1.5">
                {shop.logoDataUrl ? (
                  <img
                    src={shop.logoDataUrl}
                    alt={`${shop.name} logo`}
                    className="h-12 w-12 rounded-xl object-contain bg-white border border-slate-200 p-0.5 grayscale contrast-200"
                  />
                ) : (
                  <div className="h-11 w-11 rounded-xl bg-slate-900 text-white flex items-center justify-center font-extrabold text-base">
                    {shop.name.charAt(0).toUpperCase()}
                  </div>
                )}
                <div className="text-base font-extrabold tracking-tight text-slate-950">
                  {shop.name}
                </div>
                <div className="text-[11px] font-semibold text-slate-600">
                  {shop.branch} · {shop.city}
                </div>
              </div>

              <div className="py-1">
                <div className="inline-block p-2 rounded-2xl border border-slate-200 bg-white">
                  {showCustomQrMode && shop.customBillQrImageDataUrl ? (
                    <img
                      src={shop.customBillQrImageDataUrl}
                      alt={activeCustomLabel}
                      className="h-[188px] w-[188px] object-contain [image-rendering:pixelated]"
                    />
                  ) : (
                    <ReceiptQrSvg value={targetUrl} size={188} className="border-0 rounded-none" />
                  )}
                </div>
              </div>

              <div className="space-y-1">
                <div className="text-xs font-extrabold uppercase tracking-wider text-slate-950">
                  {showCustomQrMode
                    ? activeCustomLabel
                    : selectedTable
                    ? `${selectedTable} · Scan to Order`
                    : 'Scan QR to Visit Website'}
                </div>
                <div className="text-[10.5px] text-slate-600">
                  {showCustomQrMode
                    ? (shop.customBillQrValue?.trim() || 'Shop custom payment, menu, review, or WhatsApp QR')
                    : isRestaurant
                    ? 'Browse live menu, customize items & order instantly'
                    : 'Browse live products, check prices & order online'}
                </div>
                {!showCustomQrMode && (
                  <div className="pt-1 font-mono text-[10px] font-bold text-blue-700 break-all">
                    {targetUrl}
                  </div>
                )}
              </div>

              <div className="pt-2 border-t border-dashed border-slate-300 text-[9.5px] font-extrabold tracking-wide text-slate-700 uppercase">
                Partner: {partnerDomain}
              </div>
            </div>
          </div>

          {/* Controls & Customization */}
          <div className="md:col-span-6 space-y-4">
            {hasCustomQr && (
              <div className="space-y-1.5">
                <span className="text-xs font-bold text-slate-700 dark:text-slate-300">
                  QR Standee Mode
                </span>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      playPosBeep('tap');
                      setShowCustomQrMode(true);
                    }}
                    className={`h-10 rounded-xl text-xs font-bold px-3 ${
                      showCustomQrMode ? 'btn-3d-primary' : 'btn-3d-surface'
                    }`}
                  >
                    Custom Uploaded QR
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      playPosBeep('tap');
                      setShowCustomQrMode(false);
                    }}
                    className={`h-10 rounded-xl text-xs font-bold px-3 ${
                      !showCustomQrMode ? 'btn-3d-primary' : 'btn-3d-surface'
                    }`}
                  >
                    Website Auto QR
                  </button>
                </div>
              </div>
            )}

            {isRestaurant && tables.length > 0 && (
              <div className="space-y-1.5">
                <label
                  htmlFor="qr-table-select"
                  className="text-xs font-bold text-slate-700 dark:text-slate-300 flex items-center gap-1.5"
                >
                  <Utensils className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                  <span>QR Destination (Counter vs. Dining Table)</span>
                </label>
                <select
                  id="qr-table-select"
                  value={selectedTable}
                  onChange={(e) => {
                    playPosBeep('tap');
                    setSelectedTable(e.target.value);
                    setShowCustomQrMode(false);
                  }}
                  className="w-full h-11 rounded-2xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 text-xs font-bold text-slate-900 dark:text-white"
                >
                  <option value="">General Shop Website (Takeaway / Delivery)</option>
                  {tables.map((t) => (
                    <option key={t.id} value={t.name}>
                      {t.name} ({t.zone}) — Auto-Tag Table Order
                    </option>
                  ))}
                </select>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Selecting a table embeds that table into the QR link so guests ordering from their phone go straight to POS with their table number.
                </p>
              </div>
            )}

            {shop.websiteCustomDomain && (
              <div className="space-y-1.5">
                <span className="text-xs font-bold text-slate-700 dark:text-slate-300">
                  Target Website Link Mode
                </span>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      playPosBeep('tap');
                      setPreferSlugLink(false);
                    }}
                    className={`h-10 rounded-xl text-xs font-bold px-3 ${
                      !preferSlugLink ? 'btn-3d-primary' : 'btn-3d-surface'
                    }`}
                  >
                    Custom Domain
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      playPosBeep('tap');
                      setPreferSlugLink(true);
                    }}
                    className={`h-10 rounded-xl text-xs font-bold px-3 ${
                      preferSlugLink ? 'btn-3d-primary' : 'btn-3d-surface'
                    }`}
                  >
                    Direct App URL
                  </button>
                </div>
              </div>
            )}

            <div className="space-y-1.5">
              <span className="text-xs font-bold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                <Globe className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                <span>Redirect Website URL Encoded in QR</span>
              </span>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  readOnly
                  value={targetUrl}
                  aria-label="Redirect Website URL"
                  className="flex-1 min-w-0 h-10 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 text-xs font-mono text-slate-800 dark:text-slate-200"
                />
                <button
                  type="button"
                  onClick={() => void handleCopy()}
                  className="h-10 px-4 rounded-full btn-3d-surface text-xs font-bold flex items-center gap-1.5 shrink-0"
                >
                  {copied ? (
                    <Check className="h-3.5 w-3.5 text-emerald-600" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  <span>{copied ? 'Copied' : 'Copy'}</span>
                </button>
              </div>
            </div>

            {!shop.websitePublished && (
              <div className="rounded-2xl border border-amber-200 dark:border-amber-800 bg-amber-50/90 dark:bg-amber-950/50 px-4 py-3 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2">
                <Store className="h-4 w-4 shrink-0 mt-0.5" />
                <span>
                  Contact your Trivox provider admin if external mobile storefront publishing has not been enabled for this shop yet.
                </span>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-2">
              {activeDownloadUrl && (
                <a
                  href={activeDownloadUrl}
                  download={`${fileTag}-${showCustomQrMode ? 'custom' : 'website'}-qr.png`}
                  onClick={() => playPosBeep('add')}
                  className="h-11 px-4 rounded-full btn-3d-surface text-xs font-bold flex items-center justify-center gap-2"
                >
                  <Download className="h-4 w-4" />
                  <span>Download QR PNG</span>
                </a>
              )}

              <button
                type="button"
                onClick={() => {
                  playPosBeep('tap');
                  window.print();
                }}
                className="h-11 px-4 rounded-full btn-3d-dark text-xs font-bold flex items-center justify-center gap-2"
              >
                <Printer className="h-4 w-4" />
                <span>Print QR Standee</span>
              </button>

              {onOpenStorefront && (
                <button
                  type="button"
                  onClick={() => {
                    playPosBeep('tap');
                    onOpenStorefront(selectedTable || undefined);
                  }}
                  className="sm:col-span-2 h-11 px-4 rounded-full btn-3d-primary text-xs font-bold flex items-center justify-center gap-2"
                >
                  <ExternalLink className="h-4 w-4" />
                  <span>Test &amp; Open Website Now</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
