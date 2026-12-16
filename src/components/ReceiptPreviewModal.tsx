import React, { useState } from 'react';
import { Barcode, Check, Copy, ExternalLink, Globe, MessageCircle, Printer, QrCode, ReceiptText, Send, X } from 'lucide-react';
import type {
  KdsTicket,
  Order,
  PrintStationConfig,
  PrinterSettings,
  ReceiptTextSize,
  RemotePrintJobType,
  ShopConfig,
} from '../types/pos';
import {
  computeItemLineTotals,
  computeItemUnitTotal,
  formatCustomerReceiptText,
  formatKitchenKotText,
  formatMoney,
  formatWhatsAppInvoice,
  roundMoney,
} from '../core/posEngine';
import {
  dispatchThermalPrintJob,
  getSavedPrintersList,
  resolveEffectiveKotPrinter,
} from '../services/printerService';
import { playPosBeep } from '../services/soundService';
import { buildShopWebsiteUrl, getShopWebsiteDisplayDomain } from '../services/shopUrlService';
import { ProductBarcodeSvg, ReceiptQrSvg } from './MenuArtwork';

interface ReceiptPreviewModalProps {
  order: Order;
  tickets: KdsTicket[];
  shop: ShopConfig;
  printers: PrinterSettings;
  cashierName: string;
  printStation?: PrintStationConfig;
  /** True only when this device is signed into a verified Google cloud account — relay prints require it. */
  canRelayPrints?: boolean;
  onSendRemotePrint?: (params: {
    jobType: RemotePrintJobType;
    targetPrinter: 'customer' | 'kot';
    order?: Order;
    textPayload: string;
  }) => Promise<{ ok: boolean; message: string }>;
  onClose: () => void;
}

const ShopEmblemFallbackSvg: React.FC<{ shopName: string }> = ({ shopName }) => {
  const initials = shopName
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w.charAt(0).toUpperCase())
    .join('') || 'POS';

  return (
    <svg
      width="44"
      height="44"
      viewBox="0 0 44 44"
      role="img"
      aria-label={`${shopName} brand emblem`}
      className="mx-auto mb-1.5"
    >
      <rect x="2" y="2" width="40" height="40" rx="10" fill="#0F172A" />
      <rect x="5" y="5" width="34" height="34" rx="7" fill="none" stroke="#FFFFFF" strokeWidth="1.2" strokeOpacity="0.6" />
      <text
        x="22"
        y="26.5"
        textAnchor="middle"
        fontSize="14"
        fontWeight="800"
        fontFamily="Plus Jakarta Sans, sans-serif"
        fill="#FFFFFF"
        letterSpacing="0.8"
      >
        {initials}
      </text>
    </svg>
  );
};

export const ReceiptPreviewModal: React.FC<ReceiptPreviewModalProps> = ({
  order,
  tickets,
  shop,
  printers,
  cashierName,
  printStation,
  canRelayPrints,
  onSendRemotePrint,
  onClose,
}) => {
  const [printStatus, setPrintStatus] = useState('');
  const [printStatusOk, setPrintStatusOk] = useState(true);
  const [copiedWa, setCopiedWa] = useState(false);
  const [copiedReceipt, setCopiedReceipt] = useState(false);
  const [paperWidth, setPaperWidth] = useState<'80mm' | '58mm'>(
    printers.customerPrinter.paperWidth || '80mm'
  );
  const [textSize, setTextSize] = useState<ReceiptTextSize>(
    printers.customerPrinter.receiptTextSize ?? printers.receiptTextSize ?? 'standard'
  );
  const [showQrOnSlip, setShowQrOnSlip] = useState(printers.showQrOnReceipt !== false);
  const [showBarcodeOnSlip, setShowBarcodeOnSlip] = useState(
    printers.showBarcodeOnReceipt !== false
  );
  const savedCustomerPrinters = getSavedPrintersList(printers).filter((p) => p.role === 'customer');
  const [selectedPrinterId, setSelectedPrinterId] = useState<string>(
    savedCustomerPrinters.find((p) => p.label === printers.customerPrinter.label)?.id || ''
  );

  const activeCustomerDevice = (() => {
    const picked = savedCustomerPrinters.find((p) => p.id === selectedPrinterId);
    if (!picked) {
      return {
        ...printers.customerPrinter,
        paperWidth,
        receiptTextSize: textSize,
        useFontB: textSize === 'compact',
      };
    }
    return {
      ...printers.customerPrinter,
      label: picked.label,
      paperWidth,
      escposColumns: picked.escposColumns ?? printers.customerPrinter.escposColumns,
      receiptTextSize: textSize,
      useFontB: textSize === 'compact',
      escposCompat: picked.escposCompat,
      mode: picked.mode,
      connectionType: picked.connectionType,
      bridgeUrl: picked.bridgeUrl,
      ipAddress: picked.ipAddress,
      port: picked.port,
      printerName: picked.printerName,
      usbDeviceName: picked.usbDeviceName,
      usbVendorId: picked.usbVendorId,
      usbProductId: picked.usbProductId,
    };
  })();

  const receiptText = formatCustomerReceiptText(
    order,
    shop,
    cashierName,
    paperWidth === '58mm' ? 32 : textSize === 'compact' ? 48 : 42
  );
  const whatsAppText = formatWhatsAppInvoice(order, shop);

  const websiteDisplay = getShopWebsiteDisplayDomain(shop);
  const websiteQrUrl = buildShopWebsiteUrl(shop, { orderNumber: order.orderNumber });
  const customQrRaw = (shop.customBillQrValue || '').trim();
  const activeQrPayload = customQrRaw || websiteQrUrl;
  const activeQrHeading = customQrRaw
    ? (shop.customBillQrLabel?.trim() || 'Scan QR Code')
    : 'Scan QR to Visit Our Website';
  const partnerDomain = (shop.billPartnerDomain || 'trivoxsolutions.online').trim();
  const showLogo = shop.showLogoOnReceipt !== false;
  const waPhoneDigits = (order.customerPhone || order.deliveryInfo?.phone || '').replace(/\D/g, '');
  const waShareHref = waPhoneDigits
    ? `https://wa.me/${waPhoneDigits}?text=${encodeURIComponent(whatsAppText)}`
    : `https://wa.me/?text=${encodeURIComponent(whatsAppText)}`;

  const shouldRelayToCounter = Boolean(
    printStation?.role === 'mobile_client' &&
      printStation.autoRoutePrintsToCounter !== false &&
      onSendRemotePrint &&
      canRelayPrints
  );

  const handleRelayCustomerToCounter = async () => {
    if (!onSendRemotePrint) return;
    playPosBeep('tap');
    const res = await onSendRemotePrint({
      jobType: 'customer_receipt',
      targetPrinter: 'customer',
      order,
      textPayload: receiptText,
    });
    setPrintStatusOk(res.ok);
    setPrintStatus(res.message);
    if (!res.ok) playPosBeep('error');
  };

  const handlePrintCustomer = async () => {
    playPosBeep('tap');
    if (shouldRelayToCounter) {
      await handleRelayCustomerToCounter();
      return;
    }
    const res = await dispatchThermalPrintJob(
      activeCustomerDevice,
      'customer_receipt',
      receiptText,
      {
        order,
        shop,
        cashierName,
        websiteQrUrl,
        websiteDisplay,
        showQr: showQrOnSlip,
        showBarcode: showBarcodeOnSlip,
        textSize,
        useFontB: textSize === 'compact',
      }
    );
    setPrintStatusOk(res.ok);
    setPrintStatus(res.message);
    if (!res.ok) playPosBeep('error');
  };

  const effectiveKotPrinter = resolveEffectiveKotPrinter({
    ...printers,
    customerPrinter: activeCustomerDevice,
  });

  const handlePrintKot = async () => {
    if (tickets.length === 0) return;
    playPosBeep('tap');
    const combinedKot = tickets.map((t) => formatKitchenKotText(t, shop)).join('\n\n');
    if (shouldRelayToCounter && onSendRemotePrint) {
      const res = await onSendRemotePrint({
        jobType: 'kitchen_kot',
        targetPrinter: 'kot',
        order,
        textPayload: combinedKot,
      });
      setPrintStatusOk(res.ok);
      setPrintStatus(res.message);
      if (!res.ok) playPosBeep('error');
      return;
    }
    const res = await dispatchThermalPrintJob(effectiveKotPrinter, 'kitchen_kot', combinedKot);
    setPrintStatusOk(res.ok);
    setPrintStatus(res.message);
    if (!res.ok) playPosBeep('error');
  };

  const handleCopyReceiptText = async () => {
    playPosBeep('add');
    try {
      await navigator.clipboard.writeText(receiptText);
      setCopiedReceipt(true);
      setPrintStatus('Thermal ESC/POS receipt text copied to clipboard.');
      setTimeout(() => setCopiedReceipt(false), 2500);
    } catch {
      setPrintStatus('Clipboard access blocked by browser.');
    }
  };

  const handleCopyWhatsApp = async () => {
    playPosBeep('add');
    try {
      await navigator.clipboard.writeText(whatsAppText);
      setCopiedWa(true);
      setPrintStatus('WhatsApp formatted invoice copied to clipboard.');
      setTimeout(() => setCopiedWa(false), 2500);
    } catch {
      setPrintStatus('Clipboard copy unavailable; see WhatsApp text preview.');
    }
  };

  const orderTimestamp = new Date(order.settledAt || order.createdAt).toLocaleString([], {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-md flex items-center justify-center p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Dual Printer Receipt and KOT Preview"
        className="glass-bubble-panel animate-modal-pop rounded-[28px] w-full max-w-5xl max-h-[92vh] flex flex-col shadow-2xl overflow-hidden"
      >
        <div className="px-6 py-4 border-b border-slate-200/70 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div>
            <h2 className="text-base font-extrabold text-slate-900 dark:text-white">
              {order.status === 'settled'
                ? 'Bill & Kitchen Output'
                : order.status === 'refunded'
                ? 'Refunded Receipt Copy'
                : order.status === 'voided'
                ? 'Voided Receipt Copy'
                : 'Proforma Pre-Bill Check'}{' '}
              · {order.orderNumber} (Token #{String(order.tokenNumber).padStart(3, '0')})
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Active Printer: <strong className="text-slate-800 dark:text-slate-200">{activeCustomerDevice.label}</strong> ({paperWidth}) · Kitchen KOT ({effectiveKotPrinter.label})
            </p>
          </div>
          <div className="flex items-center gap-2">
            {savedCustomerPrinters.length > 0 && (
              <select
                aria-label="Choose Customer Printer"
                value={selectedPrinterId}
                onChange={(e) => {
                  playPosBeep('tap');
                  setSelectedPrinterId(e.target.value);
                  const found = savedCustomerPrinters.find((p) => p.id === e.target.value);
                  if (found) setPaperWidth(found.paperWidth);
                }}
                className="h-9 rounded-full border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs font-semibold"
              >
                {savedCustomerPrinters.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label} ({p.paperWidth})
                  </option>
                ))}
              </select>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close receipt modal"
              className="h-10 w-10 rounded-full btn-3d-surface flex items-center justify-center"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto pos-scroll p-6 grid grid-cols-1 lg:grid-cols-2 gap-6 bg-slate-100/70 dark:bg-slate-950/45">
          {/* Printer 1: Customer Billing Receipt */}
          <div className="flex flex-col items-center">
            <div className="w-full max-w-[440px] space-y-2 mb-3.5">
              {/* Row 1: Roll Size + Text Size S/M/L */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1 p-1 bubble-dock rounded-full">
                  {(['80mm', '58mm'] as const).map((w) => (
                    <button
                      key={w}
                      type="button"
                      onClick={() => {
                        playPosBeep('tap');
                        setPaperWidth(w);
                      }}
                      className={`h-7 px-3 rounded-full text-[11px] font-bold transition-all ${
                        paperWidth === w
                          ? 'btn-3d-primary'
                          : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      {w}
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-1 p-1 bubble-dock rounded-full" role="group" aria-label="Receipt Text Size">
                  {([
                    { id: 'compact', label: 'S · Fit' },
                    { id: 'standard', label: 'M · Crisp' },
                    { id: 'large', label: 'L · Bold' },
                  ] as const).map((sz) => (
                    <button
                      key={sz.id}
                      type="button"
                      onClick={() => {
                        playPosBeep('tap');
                        setTextSize(sz.id);
                      }}
                      className={`h-7 px-2.5 rounded-full text-[11px] font-bold transition-all ${
                        textSize === sz.id
                          ? 'btn-3d-dark'
                          : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      {sz.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Row 2: Aligned Action Buttons */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      playPosBeep('tap');
                      setShowQrOnSlip((v) => !v);
                    }}
                    title="Toggle QR code on this bill"
                    className={`h-9 px-3 rounded-full text-[11px] font-bold ${
                      showQrOnSlip ? 'btn-3d-emerald' : 'btn-3d-surface'
                    }`}
                  >
                    <QrCode className="h-3.5 w-3.5" />
                    <span>QR {showQrOnSlip ? 'On' : 'Off'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      playPosBeep('tap');
                      setShowBarcodeOnSlip((v) => !v);
                    }}
                    title="Toggle Code-128B barcode on this bill"
                    className={`h-9 px-3 rounded-full text-[11px] font-bold ${
                      showBarcodeOnSlip ? 'btn-3d-surface border-blue-400 text-blue-700 dark:text-blue-300' : 'btn-3d-surface opacity-70'
                    }`}
                  >
                    <Barcode className="h-3.5 w-3.5" />
                    <span>Barcode {showBarcodeOnSlip ? 'On' : 'Off'}</span>
                  </button>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={handleCopyReceiptText}
                    className="h-9 px-3 rounded-full btn-3d-surface text-[11px] font-bold"
                  >
                    {copiedReceipt ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <ReceiptText className="h-3.5 w-3.5" />}
                    <span>{copiedReceipt ? 'Copied' : 'Copy Text'}</span>
                  </button>
                  {onSendRemotePrint && (
                    <button
                      type="button"
                      onClick={() => void handleRelayCustomerToCounter()}
                      title="Queue bill on Counter Tablet thermal printer"
                      className="h-9 px-3 rounded-full btn-3d-emerald text-[11px] font-bold whitespace-nowrap"
                    >
                      <Send className="h-3.5 w-3.5" />
                      <span>Counter Print</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handlePrintCustomer}
                    className="h-9 px-4 rounded-full btn-3d-primary text-xs font-bold whitespace-nowrap"
                  >
                    <Printer className="h-3.5 w-3.5" />
                    <span>{shouldRelayToCounter ? 'Print (Counter)' : 'Print Bill'}</span>
                  </button>
                </div>
              </div>
            </div>

            {/* Executive Thermal Receipt Paper */}
            <div
              id="thermal-print-area"
              data-paper-width={paperWidth}
              className={`bg-white border border-slate-300 shadow-lg p-5 font-mono text-slate-950 transition-all tabular-nums ${
                paperWidth === '58mm' ? 'w-[276px]' : 'w-[376px]'
              } ${
                textSize === 'compact'
                  ? 'text-[9.5px] leading-[1.35]'
                  : textSize === 'large'
                  ? 'text-[11.5px] leading-[1.48]'
                  : 'text-[10.5px] leading-[1.42]'
              }`}
            >
              {/* Centered Brand Header */}
              <div className="border-t-2 border-b-[1.5px] border-slate-950 py-3 text-center space-y-0.5">
                {showLogo &&
                  (shop.logoDataUrl ? (
                    <img
                      src={shop.logoDataUrl}
                      alt={`${shop.name} logo`}
                      className="max-h-14 max-w-[140px] mx-auto mb-1.5 object-contain grayscale contrast-200 brightness-90"
                    />
                  ) : (
                    <ShopEmblemFallbackSvg shopName={shop.name} />
                  ))}
                <div
                  className={`font-black tracking-wide text-slate-950 leading-tight break-words ${
                    textSize === 'compact'
                      ? 'text-[13.5px]'
                      : textSize === 'large'
                      ? 'text-[17px]'
                      : 'text-[15px]'
                  }`}
                >
                  {shop.name.toUpperCase()}
                </div>
                {shop.tagline && (
                  <div className="text-[10px] font-semibold text-slate-700">{shop.tagline}</div>
                )}
                <div className="text-[10px] text-slate-700">
                  {shop.branch} · {shop.city}
                </div>
                <div className="text-[10px] text-slate-600 leading-snug">{shop.address}</div>
                <div className="text-[10px] text-slate-900 font-bold">Tel: {shop.phone}</div>
                {websiteDisplay && (
                  <div className="pt-0.5 text-[10px] font-extrabold text-slate-950 flex items-center justify-center gap-1">
                    <Globe className="h-3 w-3 inline shrink-0" />
                    <span>{websiteDisplay}</span>
                  </div>
                )}
                {shop.ntnTaxId && (
                  <div className="text-[9.5px] text-slate-700">NTN / Tax ID: {shop.ntnTaxId}</div>
                )}
                {shop.receiptHeader && (
                  <div className="pt-0.5 text-[9.5px] italic text-slate-700">{shop.receiptHeader}</div>
                )}
              </div>

              {/* Proforma / Voided / Refunded Status Strip */}
              {order.status !== 'settled' && (
                <div className="py-1 text-center border-b border-dashed border-slate-950 font-black tracking-widest text-[10px] uppercase text-slate-950">
                  {order.status === 'refunded'
                    ? '*** REFUNDED RECEIPT ***'
                    : order.status === 'voided'
                    ? '*** VOIDED BILL COPY ***'
                    : '*** PROFORMA PRE-BILL (UNPAID) ***'}
                </div>
              )}

              {/* Token & Order Metadata Grid */}
              <div className="py-2.5 border-b border-dashed border-slate-400 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-extrabold text-slate-950">
                    {order.status === 'settled' ? 'INV' : 'CHECK'}: {order.orderNumber}
                  </span>
                  <span className="px-2.5 py-0.5 bg-slate-950 text-white rounded font-extrabold text-[11px] tracking-wider shrink-0">
                    TOKEN #{String(order.tokenNumber).padStart(3, '0')}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-x-2 gap-y-0.5 text-[10px] text-slate-800">
                  <div className="truncate">
                    <span className="font-semibold text-slate-600">Type:</span>{' '}
                    {order.tableName
                      ? `${order.tableName}${order.guestCount ? ` (${order.guestCount}p)` : ''}`
                      : order.orderType.replace('_', ' ').toUpperCase()}
                  </div>
                  <div className="text-right tabular-nums">{orderTimestamp}</div>
                  <div className="truncate">
                    <span className="font-semibold text-slate-600">Cashier:</span> {cashierName}
                  </div>
                  <div className="text-right truncate">
                    {order.deliveryInfo?.customerName || order.customerName
                      ? `Guest: ${order.deliveryInfo?.customerName || order.customerName}`
                      : 'Walk-in Guest'}
                  </div>
                </div>
                {(order.deliveryInfo?.phone || order.customerPhone) && order.orderType !== 'delivery' && (
                  <div className="text-[9.5px] text-slate-900">
                    <strong>Customer Tel:</strong> {order.deliveryInfo?.phone || order.customerPhone}
                  </div>
                )}
                {(order.orderType === 'delivery' || order.deliveryInfo) && (
                  <div className="rounded border-[1.5px] border-slate-950 p-2 space-y-0.5 text-[9.5px] text-slate-900 bg-slate-50/80">
                    <div className="font-black uppercase tracking-wider text-[9px] border-b border-dotted border-slate-400 pb-0.5 mb-1">
                      Delivery Details
                    </div>
                    {(order.deliveryInfo?.customerName || order.customerName) && (
                      <div>
                        <strong>Customer:</strong> {order.deliveryInfo?.customerName || order.customerName}
                      </div>
                    )}
                    {(order.deliveryInfo?.phone || order.customerPhone) && (
                      <div>
                        <strong>Phone:</strong>{' '}
                        <span className="font-black">{order.deliveryInfo?.phone || order.customerPhone}</span>
                      </div>
                    )}
                    {order.deliveryInfo?.address && (
                      <div>
                        <strong>Address:</strong> {order.deliveryInfo.address}
                      </div>
                    )}
                    {order.deliveryInfo?.landmark && (
                      <div>
                        <strong>Landmark:</strong> {order.deliveryInfo.landmark}
                      </div>
                    )}
                    {order.deliveryInfo?.zone && (
                      <div>
                        <strong>Zone / Area:</strong> {order.deliveryInfo.zone}
                        {order.deliveryInfo.estimatedMinutes ? ` · ETA ~${order.deliveryInfo.estimatedMinutes}m` : ''}
                      </div>
                    )}
                    {order.deliveryInfo?.deliveryPriority === 'scheduled' && order.deliveryInfo.scheduledTime && (
                      <div>
                        <strong>Scheduled Time:</strong> {order.deliveryInfo.scheduledTime}
                      </div>
                    )}
                    {order.deliveryInfo?.deliveryInstructions && (
                      <div>
                        <strong>Drop Note:</strong> {order.deliveryInfo.deliveryInstructions}
                      </div>
                    )}
                    {(order.deliveryInfo?.packagingFee || 0) > 0 && (
                      <div>
                        <strong>Packaging Fee:</strong> {formatMoney(order.deliveryInfo?.packagingFee || 0, shop.currency)}
                      </div>
                    )}
                    {order.deliveryInfo?.riderName && (
                      <div>
                        <strong>Rider:</strong> {order.deliveryInfo.riderName}
                        {order.deliveryInfo.riderPhone ? ` (${order.deliveryInfo.riderPhone})` : ''}
                      </div>
                    )}
                    {order.deliveryInfo?.dispatchStatus && (
                      <div>
                        <strong>Dispatch:</strong>{' '}
                        {order.deliveryInfo.dispatchStatus.replace(/_/g, ' ').toUpperCase()}
                      </div>
                    )}
                    <div className="font-extrabold pt-0.5">
                      {order.status === 'settled' && order.payments.length > 0
                        ? 'Payment: PAID IN FULL'
                        : `COD Collect Due: ${formatMoney(order.grandTotal, shop.currency)}`}
                    </div>
                  </div>
                )}
                {order.orderNote && (
                  <div className="text-[9.5px] text-slate-900 font-bold border-t border-dotted border-slate-300 pt-1">
                    Note: {order.orderNote}
                  </div>
                )}
              </div>

              {/* Razor-Aligned Item Table (adapts columns cleanly for 58mm vs 80mm) */}
              {paperWidth === '58mm' ? (
                <table className="w-full table-fixed border-collapse mt-2 tabular-nums">
                  <thead>
                    <tr className="border-b-[1.5px] border-slate-950 text-[9px] font-extrabold uppercase text-slate-700">
                      <th className="text-left py-1 pr-1 w-[68%]">Item</th>
                      <th className="text-right py-1 pl-1 w-[32%]">Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-dotted divide-slate-300">
                    {order.items.map((item) => {
                      const unitRate = roundMoney(computeItemUnitTotal(item));
                      const line = computeItemLineTotals(item);
                      return (
                        <tr key={item.lineId}>
                          <td className="py-1.5 pr-1 align-top">
                            <div className="font-bold text-slate-950 leading-tight break-words">
                              {item.name}
                            </div>
                            {(item.variantName || item.modifiers.length > 0) && (
                              <div className="text-[9px] text-slate-600 leading-tight mt-0.5">
                                + {[item.variantName, ...item.modifiers.map((m) => m.name)]
                                  .filter(Boolean)
                                  .join(', ')}
                              </div>
                            )}
                            {item.kitchenNote && (
                              <div className="text-[9px] italic text-slate-600 leading-tight mt-0.5">
                                Note: {item.kitchenNote}
                              </div>
                            )}
                            <div className="text-[9px] text-slate-500 mt-0.5">
                              {item.quantity} × {unitRate.toLocaleString('en-US')}
                            </div>
                          </td>
                          <td className="py-1.5 pl-1 align-top text-right font-extrabold text-slate-950 whitespace-nowrap">
                            {roundMoney(line.netLine).toLocaleString('en-US')}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              ) : (
                <table className="w-full table-fixed border-collapse mt-2 tabular-nums">
                  <thead>
                    <tr className="border-b-[1.5px] border-slate-950 text-[9px] font-extrabold uppercase text-slate-700">
                      <th className="text-left py-1 pr-1 w-[46%]">Item</th>
                      <th className="text-right py-1 px-1 w-[12%]">Qty</th>
                      <th className="text-right py-1 px-1 w-[19%]">Rate</th>
                      <th className="text-right py-1 pl-1 w-[23%]">Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-dotted divide-slate-300">
                    {order.items.map((item) => {
                      const unitRate = roundMoney(computeItemUnitTotal(item));
                      const line = computeItemLineTotals(item);
                      return (
                        <tr key={item.lineId}>
                          <td className="py-1.5 pr-1 align-top">
                            <div className="font-bold text-slate-950 leading-tight break-words">
                              {item.name}
                            </div>
                            {(item.variantName || item.modifiers.length > 0) && (
                              <div className="text-[9px] text-slate-600 leading-tight mt-0.5">
                                + {[item.variantName, ...item.modifiers.map((m) => m.name)]
                                  .filter(Boolean)
                                  .join(', ')}
                              </div>
                            )}
                            {item.kitchenNote && (
                              <div className="text-[9px] italic text-slate-600 leading-tight mt-0.5">
                                Note: {item.kitchenNote}
                              </div>
                            )}
                            {line.itemDiscountAmount > 0 && (
                              <div className="text-[9px] font-semibold text-slate-700 mt-0.5">
                                Disc: -{formatMoney(line.itemDiscountAmount, shop.currency)}
                              </div>
                            )}
                          </td>
                          <td className="py-1.5 px-1 align-top text-right text-slate-800 whitespace-nowrap">
                            {item.quantity}
                          </td>
                          <td className="py-1.5 px-1 align-top text-right text-slate-700 whitespace-nowrap">
                            {unitRate.toLocaleString('en-US')}
                          </td>
                          <td className="py-1.5 pl-1 align-top text-right font-extrabold text-slate-950 whitespace-nowrap">
                            {roundMoney(line.netLine).toLocaleString('en-US')}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}

              {/* Totals Breakdown */}
              <div className="mt-2 pt-2 border-t-[1.5px] border-slate-950 space-y-1 tabular-nums">
                <div className="flex justify-between">
                  <span className="text-slate-700">Subtotal</span>
                  <span className="font-semibold">{formatMoney(order.subtotal, shop.currency)}</span>
                </div>
                {order.discountTotal > 0 && (
                  <div className="flex justify-between text-slate-700">
                    <span>Discount</span>
                    <span>-{formatMoney(order.discountTotal, shop.currency)}</span>
                  </div>
                )}
                {(order.serviceChargeAmount || 0) > 0 && (
                  <div className="flex justify-between">
                    <span>Service Charge</span>
                    <span>{formatMoney(order.serviceChargeAmount || 0, shop.currency)}</span>
                  </div>
                )}
                {(order.deliveryFeeAmount || 0) > 0 && (
                  <div className="flex justify-between">
                    <span>Delivery Fee</span>
                    <span>{formatMoney(order.deliveryFeeAmount || 0, shop.currency)}</span>
                  </div>
                )}
                {(order.tipAmount || 0) > 0 && (
                  <div className="flex justify-between">
                    <span>Staff Tip</span>
                    <span>{formatMoney(order.tipAmount || 0, shop.currency)}</span>
                  </div>
                )}
                <div className="flex justify-between">
                  <span className="text-slate-700">
                    Tax ({shop.taxRate}% {shop.taxMode})
                  </span>
                  <span>{formatMoney(order.taxTotal, shop.currency)}</span>
                </div>
                {order.roundOffAmount && Math.abs(order.roundOffAmount) > 0.0001 && (
                  <div className="flex justify-between text-slate-800">
                    <span>Round Off</span>
                    <span>
                      {order.roundOffAmount > 0 ? '+' : '-'}
                      {formatMoney(Math.abs(order.roundOffAmount), shop.currency)}
                    </span>
                  </div>
                )}

                <div
                  className={`mt-1.5 py-2 border-y-2 border-slate-950 flex justify-between items-center font-black text-slate-950 ${
                    textSize === 'compact'
                      ? 'text-[11.5px]'
                      : textSize === 'large'
                      ? 'text-[14.5px]'
                      : 'text-[13px]'
                  }`}
                >
                  <span>GRAND TOTAL</span>
                  <span>{formatMoney(order.grandTotal, shop.currency)}</span>
                </div>
              </div>

              {/* Payments & Loyalty */}
              <div className="mt-2 pt-1 space-y-0.5 text-[10px] tabular-nums">
                {order.payments.map((p) => (
                  <div key={p.id} className="flex justify-between">
                    <span className="text-slate-700">Paid ({p.method.toUpperCase()})</span>
                    <span className="font-bold text-slate-950">{formatMoney(p.amount, shop.currency)}</span>
                  </div>
                ))}
                {order.changeDue > 0 && (
                  <div className="flex justify-between font-bold text-slate-950">
                    <span>Change Returned</span>
                    <span>{formatMoney(order.changeDue, shop.currency)}</span>
                  </div>
                )}
                {(order.loyaltyPointsEarned > 0 || order.loyaltyPointsRedeemed > 0) && (
                  <div className="flex justify-between text-[9.5px] text-slate-600 pt-0.5">
                    <span>Loyalty Points</span>
                    <span>
                      +{order.loyaltyPointsEarned} earned
                      {order.loyaltyPointsRedeemed > 0 ? ` / -${order.loyaltyPointsRedeemed} used` : ''}
                    </span>
                  </div>
                )}
              </div>

              {/* Scannable Code 128B Barcode & Website Redirect QR Code */}
              {(showBarcodeOnSlip || showQrOnSlip) && (
                <div className="mt-3 pt-2.5 border-t border-dashed border-slate-400 flex flex-col items-center gap-3 text-center">
                  {showBarcodeOnSlip && (
                    <div className="w-full flex flex-col items-center">
                      <ProductBarcodeSvg
                        code={order.orderNumber}
                        height={44}
                        showLabel
                        className="w-full max-w-[236px] border-0 px-0"
                      />
                    </div>
                  )}
                  {showQrOnSlip && (shop.customBillQrImageDataUrl || activeQrPayload) && (
                    <div className="w-full pt-2 border-t border-dotted border-slate-300 flex flex-col items-center space-y-1">
                      <div className="p-1.5 border border-slate-300 bg-white">
                        {shop.customBillQrImageDataUrl ? (
                          <img
                            src={shop.customBillQrImageDataUrl}
                            alt={shop.customBillQrLabel?.trim() || 'Shop QR Code'}
                            className="h-[102px] w-[102px] object-contain [image-rendering:pixelated]"
                          />
                        ) : (
                          <ReceiptQrSvg value={activeQrPayload} size={102} className="border-0" />
                        )}
                      </div>
                      <div className="text-[9.5px] font-extrabold uppercase tracking-wide text-slate-950">
                        {shop.customBillQrImageDataUrl || customQrRaw
                          ? (shop.customBillQrLabel?.trim() || 'SCAN QR CODE').toUpperCase()
                          : activeQrHeading}
                      </div>
                      {(!shop.customBillQrImageDataUrl || customQrRaw) && (
                        <div className="text-[8.5px] font-mono text-slate-700 break-all leading-tight px-1">
                          {customQrRaw ? customQrRaw : websiteDisplay}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Footer + Partner */}
              <div className="mt-3 pt-2 border-t-2 border-slate-950 text-center space-y-0.5">
                {shop.receiptFooter && (
                  <div className="text-[10px] font-semibold text-slate-800">{shop.receiptFooter}</div>
                )}
                {websiteDisplay && (
                  <div className="text-[9.5px] font-bold text-slate-950">
                    Order Online: {websiteDisplay}
                  </div>
                )}
                <div className="pt-1 text-[9px] font-extrabold tracking-wide text-slate-950 uppercase">
                  Partner: {partnerDomain}
                </div>
              </div>
            </div>
          </div>

          {/* Printer 2: Kitchen KOT Slip(s) + WhatsApp Invoice */}
          <div className="space-y-4 flex flex-col items-center">
            <div className="w-full max-w-[356px] flex items-center justify-between">
              <span className="text-xs font-bold text-slate-700 dark:text-slate-300">
                Printer 2: {effectiveKotPrinter.label}
              </span>
              <button
                type="button"
                onClick={handlePrintKot}
                disabled={tickets.length === 0}
                className="h-9 px-4 rounded-full btn-3d-dark text-xs font-bold flex items-center gap-1.5"
              >
                <Printer className="h-3.5 w-3.5" />
                <span>Print KOT</span>
              </button>
            </div>

            {tickets.length > 0 ? (
              <div className="space-y-3 w-full flex flex-col items-center">
                {tickets.map((t) => (
                  <div
                    key={t.id}
                    className="w-full max-w-[356px] bg-white border border-slate-300 p-4 font-mono text-[11px] text-slate-900"
                  >
                    <div className="text-center font-bold text-xs bg-slate-900 text-white py-1">
                      KITCHEN KOT · {t.station.replace('_', ' ').toUpperCase()}
                    </div>
                    <div className="mt-2 flex justify-between items-center">
                      <span className="text-lg font-bold">#{String(t.tokenNumber).padStart(3, '0')}</span>
                      <span className="font-bold">{t.tableName || t.orderType.toUpperCase()}</span>
                    </div>
                    <div className="text-[10px] text-slate-600 flex justify-between">
                      <span>{t.orderNumber}</span>
                      <span>Server: {t.waiterName}</span>
                    </div>
                    <div className="my-2 border-t border-dashed border-slate-400" />
                    <div className="space-y-2">
                      {t.items.map((item) => (
                        <div key={item.lineId}>
                          <div className="font-bold text-xs">
                            {item.quantity}x {item.name.toUpperCase()}
                            {item.variantName ? ` [${item.variantName}]` : ''}
                          </div>
                          {item.modifiers.length > 0 && (
                            <div className="text-rose-700 font-bold pl-3">
                              + {item.modifiers.map((m) => m.name.toUpperCase()).join(', ')}
                            </div>
                          )}
                          {item.kitchenNote && (
                            <div className="text-rose-700 font-bold pl-3">NOTE: {item.kitchenNote}</div>
                          )}
                        </div>
                      ))}
                    </div>
                    <div className="mt-3 pt-1.5 border-t border-dashed border-slate-300 text-center text-[10px] text-slate-500">
                      PRICES HIDDEN ON KITCHEN TICKET
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="w-full max-w-[356px] rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-4 text-xs text-slate-500 text-center">
                No KOT items generated for this order.
              </div>
            )}

            {/* 1-Click WhatsApp Formatted Invoice */}
            <div className="w-full max-w-[356px] rounded-[20px] border border-emerald-200 dark:border-emerald-800 bg-white/90 dark:bg-[#111827] p-3.5 space-y-2.5 shadow-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-emerald-800 dark:text-emerald-300 flex items-center gap-1.5">
                  <MessageCircle className="h-4 w-4" />
                  WhatsApp Digital Invoice
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={handleCopyWhatsApp}
                    className="h-8 px-3 rounded-full btn-3d-surface text-[11px] font-bold flex items-center gap-1"
                  >
                    {copiedWa ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
                    <span>{copiedWa ? 'Copied' : 'Copy'}</span>
                  </button>
                  <a
                    href={waShareHref}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="h-8 px-3 rounded-full btn-3d-emerald text-[11px] font-bold flex items-center gap-1"
                  >
                    <ExternalLink className="h-3 w-3" />
                    <span>Send</span>
                  </a>
                </div>
              </div>
              <pre className="text-[10px] font-mono text-slate-600 dark:text-slate-300 whitespace-pre-wrap max-h-36 overflow-y-auto pos-scroll bg-slate-50 dark:bg-slate-900 p-2.5 rounded-xl">
                {whatsAppText}
              </pre>
            </div>
          </div>
        </div>

        <div className="px-6 py-3.5 border-t border-slate-200/70 dark:border-slate-800 bg-white/75 dark:bg-[#111827]/85 flex items-center justify-between gap-3 text-xs">
          <span
            className={
              printStatus && !printStatusOk
                ? 'text-rose-600 dark:text-rose-400 font-bold'
                : 'text-slate-600 dark:text-slate-400'
            }
          >
            {printStatus || `Ready · Partner: ${partnerDomain}`}
          </span>
          <button
            type="button"
            onClick={onClose}
            className="h-10 px-6 rounded-full btn-3d-dark font-bold"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
