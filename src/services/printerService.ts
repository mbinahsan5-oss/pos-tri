import QRCode from 'qrcode';
import type {
  EscPosCompatMode,
  Order,
  PrinterConnectionType,
  PrinterDeviceConfig,
  PrinterSettings,
  ReceiptTextSize,
  SavedPrinterProfile,
  ShopConfig,
} from '../types/pos';
import {
  computeItemLineTotals,
  computeItemUnitTotal,
  formatMoney,
  roundMoney,
} from '../core/posEngine';
import { buildCode128SvgMarkup } from '../utils/barcode128';
import { convertDataUrlToEscPosRasterBytes } from '../utils/thermalImage';
import { buildShopWebsiteUrl, getShopWebsiteDisplayDomain } from './shopUrlService';
import { playPosBeep } from './soundService';

export interface ElectronPrinterInfo {
  name: string;
  displayName: string;
  description?: string;
  isDefault?: boolean;
}

export interface AndroidUsbPrinterInfo {
  deviceName: string;
  vendorId: number;
  productId: number;
  manufacturerName?: string;
  productName?: string;
  displayName: string;
  hasPermission?: boolean;
  isPrinterClass?: boolean;
}

interface AndroidUsbPermissionCallbackPayload {
  granted?: boolean;
  deviceName?: string;
  vendorId?: number;
  productId?: number;
  productName?: string;
  manufacturerName?: string;
}

declare global {
  interface Window {
    butterElectron?: {
      isDesktop: boolean;
      platform: string;
      listPrinters?: () => Promise<{ ok: boolean; printers: ElectronPrinterInfo[] }>;
      silentPrint: (payload: {
        printerName: string;
        jobType: string;
        connectionType?: PrinterConnectionType;
        mode?: 'browser' | 'bridge';
        escposBase64?: string;
      }) => Promise<{ ok: boolean; target?: string; error?: string }>;
    };
    TrivoxAndroidPrinter?: {
      listUsbPrinters: () => string;
      requestUsbPermission: (deviceName: string, vendorId: number, productId: number) => string;
      printUsbEscPos: (deviceName: string, vendorId: number, productId: number, base64Bytes: string) => string;
      printTcpEscPos: (host: string, port: number, base64Bytes: string) => string;
      printHtml?: (htmlContent: string, jobName: string) => string;
    };
    __trivoxUsbPermissionResult?: (payload: AndroidUsbPermissionCallbackPayload) => void;
  }
}

export interface DiscoveredPrinterCandidate {
  id: string;
  label: string;
  printerName: string;
  connectionType: PrinterConnectionType;
  source: 'electron' | 'os_spooler' | 'android_usb' | 'webusb' | 'webserial' | 'bluetooth' | 'lan_tcp' | 'bridge';
  ipAddress?: string;
  port?: number;
  usbDeviceName?: string;
  usbVendorId?: number;
  usbProductId?: number;
  note: string;
}

export interface DiscoveryScanSummary {
  candidates: DiscoveredPrinterCandidate[];
  subnets: string[];
  platform: string;
  inIframe: boolean;
  capabilities: {
    usb: boolean;
    androidUsb: boolean;
    serial: boolean;
    bluetooth: boolean;
    electron: boolean;
  };
}

export interface HardwareDiscoveryResult {
  ok: boolean;
  name?: string;
  usbDeviceName?: string;
  usbVendorId?: number;
  usbProductId?: number;
  connectionType: PrinterConnectionType;
  message: string;
}

interface WebUsbEndpointLike {
  direction: string;
  type?: string;
  endpointNumber: number;
  packetSize?: number;
}

interface WebUsbInterfaceLike {
  interfaceNumber: number;
  alternate: {
    interfaceClass?: number;
    endpoints: WebUsbEndpointLike[];
  };
  alternates?: Array<{
    alternateSetting?: number;
    interfaceClass?: number;
    endpoints: WebUsbEndpointLike[];
  }>;
}

interface WebUsbDeviceLike {
  opened?: boolean;
  vendorId?: number;
  productId?: number;
  productName?: string;
  manufacturerName?: string;
  configuration?: {
    interfaces: WebUsbInterfaceLike[];
  };
  open: () => Promise<void>;
  selectConfiguration: (num: number) => Promise<void>;
  claimInterface: (num: number) => Promise<void>;
  selectAlternateInterface?: (ifaceNum: number, altSetting: number) => Promise<void>;
  clearHalt?: (direction: 'in' | 'out', endpointNumber: number) => Promise<void>;
  controlTransferOut?: (
    setup: {
      requestType: 'standard' | 'class' | 'vendor';
      recipient: 'device' | 'interface' | 'endpoint' | 'other';
      request: number;
      value: number;
      index: number;
    },
    data?: BufferSource
  ) => Promise<unknown>;
  transferOut: (endpoint: number, data: BufferSource) => Promise<unknown>;
}

interface WebSerialPortLike {
  readable?: unknown;
  writable?: WritableStream<Uint8Array>;
  open: (opts: { baudRate: number; dataBits?: number; stopBits?: number; parity?: string }) => Promise<void>;
  setSignals?: (signals: { dataTerminalReady?: boolean; requestToSend?: boolean }) => Promise<void>;
  getInfo?: () => { usbVendorId?: number; usbProductId?: number };
}

// Runtime handles for paired hardware devices in the current session
let activeUsbDevice: {
  device: WebUsbDeviceLike;
  interfaceNumber: number;
  alternateSetting?: number;
  commInterfaceNumber?: number;
  endpointOut: number;
  packetSize?: number;
  isCdcSerial?: boolean;
  vendorId?: number;
  productId?: number;
  productName?: string;
} | null = null;
let lastWebUsbError = '';
let lastAndroidUsbError = '';
let activeSerialPort: WebSerialPortLike | null = null;
let activeBtCharacteristic: {
  writeValueWithoutResponse?: (data: BufferSource) => Promise<void>;
  writeValue?: (data: BufferSource) => Promise<void>;
} | null = null;

export interface StructuredReceiptPrintData {
  order: Order;
  shop: ShopConfig;
  cashierName: string;
  websiteQrUrl?: string;
  websiteDisplay?: string;
  showQr?: boolean;
  showBarcode?: boolean;
  textSize?: ReceiptTextSize;
  useFontB?: boolean;
}

function toAsciiThermal(text: string): string {
  return (text || '')
    .replace(/[·•]/g, '-')
    .replace(/[—–]/g, '-')
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/×/g, 'x')
    .replace(/[^\x20-\x7E\n]/g, ' ');
}

function escapeHtml(text: string): string {
  return (text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function isLegacyEscPosPrinter(
  labelOrName?: string,
  explicitCompat?: EscPosCompatMode
): boolean {
  if (explicitCompat === 'legacy_safe') return true;
  if (explicitCompat === 'standard') return false;
  return /dtp[-_\s]?220|fujitsu|04c5/i.test(labelOrName || '');
}

export function buildQrRasterEscPosBytes(
  payload: string,
  moduleSize = 4
): Uint8Array | null {
  if (!payload) return null;
  try {
    const qr = QRCode.create(payload, { errorCorrectionLevel: 'M' });
    const modCount = qr.modules.size;
    const data = qr.modules.data;
    if (!modCount || !data) return null;

    const quiet = 2;
    const scale = Math.max(2, Math.min(8, Math.round(moduleSize)));
    const totalMods = modCount + quiet * 2;
    const pixelSize = totalMods * scale;
    const bytesPerRow = Math.ceil(pixelSize / 8);
    const raster = new Uint8Array(bytesPerRow * pixelSize);

    for (let y = 0; y < pixelSize; y++) {
      const my = Math.floor(y / scale) - quiet;
      if (my < 0 || my >= modCount) continue;
      for (let xByte = 0; xByte < bytesPerRow; xByte++) {
        let byteVal = 0;
        for (let bit = 0; bit < 8; bit++) {
          const x = xByte * 8 + bit;
          if (x >= pixelSize) continue;
          const mx = Math.floor(x / scale) - quiet;
          if (mx >= 0 && mx < modCount && data[my * modCount + mx]) {
            byteVal |= 1 << (7 - bit);
          }
        }
        raster[y * bytesPerRow + xByte] = byteVal;
      }
    }

    const xL = bytesPerRow & 0xff;
    const xH = (bytesPerRow >> 8) & 0xff;
    const yL = pixelSize & 0xff;
    const yH = (pixelSize >> 8) & 0xff;
    // ESC a 1 (center) + GS v 0 0 xL xH yL yH + raster + LF
    const out = new Uint8Array(3 + 8 + raster.length + 1);
    out.set([0x1b, 0x61, 0x01], 0);
    out.set([0x1d, 0x76, 0x30, 0x00, xL, xH, yL, yH], 3);
    out.set(raster, 11);
    out[out.length - 1] = 0x0a;
    return out;
  } catch {
    return null;
  }
}

function buildEscPosPayloadBytes(
  textPayload: string,
  compatMode: EscPosCompatMode = 'standard'
): Uint8Array {
  const encoder = new TextEncoder();
  const clean = toAsciiThermal(textPayload);
  const feedStr = compatMode === 'legacy_safe' ? '\n\n\n\n\n' : '\n\n\n\n';
  const body = encoder.encode(`${clean}${feedStr}`);
  const init = new Uint8Array([0x1b, 0x40]); // ESC @
  const cut =
    compatMode === 'legacy_safe'
      ? new Uint8Array([0x1d, 0x56, 0x01]) // GS V 1 partial cut (Fujitsu DTP-220 safe)
      : new Uint8Array([0x1d, 0x56, 0x42, 0x00]); // GS V 66 0
  const combined = new Uint8Array(init.length + body.length + cut.length);
  combined.set(init, 0);
  combined.set(body, init.length);
  combined.set(cut, init.length + body.length);
  return combined;
}

export function buildCashDrawerKickBytes(pin: 2 | 5 = 2): Uint8Array {
  return new Uint8Array([0x1b, 0x70, pin === 5 ? 1 : 0, 0x19, 0xfa]);
}

export async function buildLogoEscPosRasterBytes(
  logoDataUrl?: string,
  maxWidthDots = 240,
  maxHeightDots = 110
): Promise<Uint8Array | null> {
  return await convertDataUrlToEscPosRasterBytes(logoDataUrl, maxWidthDots, maxHeightDots, 'logo');
}

export async function buildCustomQrEscPosRasterBytes(
  qrImageDataUrl?: string,
  paperWidth: '80mm' | '58mm' = '80mm'
): Promise<Uint8Array | null> {
  const sizeDots = paperWidth === '58mm' ? 176 : 208;
  return await convertDataUrlToEscPosRasterBytes(qrImageDataUrl, sizeDots, sizeDots, 'qr');
}

export function resolveSafeThermalColumns(
  paperWidth: '80mm' | '58mm',
  columnsOverride?: 32 | 42 | 48,
  useFontB = false
): number {
  const nominalCols: 32 | 42 | 48 = columnsOverride || (paperWidth === '58mm' ? 32 : 42);
  if (useFontB) {
    return paperWidth === '58mm' || nominalCols <= 32 ? 38 : 48;
  }
  if (nominalCols <= 32) return 30;
  if (nominalCols === 42) return 38;
  return 46;
}

export function buildStructuredCustomerReceiptEscPosBytes(
  data: StructuredReceiptPrintData,
  paperWidth: '80mm' | '58mm',
  columnsOverride?: 32 | 42 | 48,
  textSizeOverride?: ReceiptTextSize,
  useFontBOverride?: boolean,
  compatMode: EscPosCompatMode = 'standard',
  customQrRasterBytes?: Uint8Array | null
): Uint8Array {
  const { order, shop, cashierName } = data;
  const textSize: ReceiptTextSize = textSizeOverride ?? data.textSize ?? 'standard';
  const useFontB = Boolean(useFontBOverride ?? data.useFontB ?? (textSize === 'compact'));
  const safeCols = resolveSafeThermalColumns(paperWidth, columnsOverride, useFontB);
  const divider = '-'.repeat(safeCols);
  const dblDivider = '='.repeat(safeCols);
  const encoder = new TextEncoder();
  const chunks: number[] = [];

  const pushBytes = (...bytes: number[]) => {
    for (const b of bytes) chunks.push(b);
  };
  const pushText = (txt: string) => {
    const encoded = encoder.encode(toAsciiThermal(txt));
    for (const b of encoded) chunks.push(b);
  };
  const pushLine = (txt = '') => {
    pushText(txt);
    pushBytes(0x0a);
  };
  const setAlign = (mode: 1 | 2) => pushBytes(0x1b, 0x61, mode); // ESC a n (full-bleed centered block, never ESC a 0)
  const setBold = (on: boolean) => pushBytes(0x1b, 0x45, on ? 1 : 0); // ESC E n
  const setSize = (wMul: 0 | 1, hMul: 0 | 1) => pushBytes(0x1d, 0x21, (wMul << 4) | hMul); // GS ! n
  const setFont = (font: 'A' | 'B') => pushBytes(0x1b, 0x4d, font === 'B' ? 0x01 : 0x00); // ESC M n

  const padRight = (txt: string, len: number) => {
    const clean = toAsciiThermal(txt);
    return clean.length >= len ? clean.slice(0, len) : clean + ' '.repeat(len - clean.length);
  };
  const padLeftNumber = (txt: string, len: number) => {
    const clean = toAsciiThermal(txt);
    return clean.length >= len ? clean : ' '.repeat(len - clean.length) + clean;
  };
  const shortenWordBoundary = (txt: string, maxLen: number): string => {
    if (maxLen <= 0) return '';
    if (txt.length <= maxLen) return txt;
    const candidate = txt.slice(0, maxLen);
    const lastSpace = candidate.lastIndexOf(' ');
    if (lastSpace > 0) {
      return candidate.slice(0, lastSpace).trimEnd();
    }
    return candidate.trimEnd();
  };
  const wrapText = (txt: string, width: number): string[] => {
    const clean = toAsciiThermal(txt).trim();
    if (!clean) return [];
    const safeW = Math.max(8, width);
    const words = clean.split(/\s+/);
    const lines: string[] = [];
    let current = '';
    for (const word of words) {
      if (!current) {
        current = word.slice(0, safeW);
      } else if (current.length + 1 + word.length <= safeW) {
        current += ` ${word}`;
      } else {
        lines.push(current);
        current = word.slice(0, safeW);
      }
    }
    if (current) lines.push(current);
    return lines;
  };

  // Full-bleed row under ESC a 1: label starts at col 1, value ends at col safeCols; value is NEVER truncated.
  const pushRow = (left: string, right: string) => {
    const cleanL = toAsciiThermal(left).trim();
    const cleanR = toAsciiThermal(right).trim();
    if (!cleanR) {
      for (const line of wrapText(cleanL, safeCols)) {
        pushLine(padRight(line, safeCols));
      }
      return;
    }
    if (cleanR.length > safeCols - 2) {
      pushLine(cleanR);
      return;
    }
    const maxLabel = safeCols - cleanR.length - 1;
    const label = shortenWordBoundary(cleanL, maxLabel);
    const gap = Math.max(1, safeCols - label.length - cleanR.length);
    pushLine(`${label}${' '.repeat(gap)}${cleanR}`);
  };
  const pushBand = () => {
    setAlign(1);
    pushLine(dblDivider);
  };

  const websiteDisplay = data.websiteDisplay || getShopWebsiteDisplayDomain(shop);
  const websiteQrUrl =
    data.websiteQrUrl || buildShopWebsiteUrl(shop, { orderNumber: order.orderNumber });
  const customQrRaw = (shop.customBillQrValue || '').trim();
  const hasCustomQrImage = Boolean(customQrRasterBytes?.length || shop.customBillQrImageDataUrl);
  const activeQrPayload = customQrRaw || websiteQrUrl;
  const activeQrHeading =
    customQrRaw || hasCustomQrImage
      ? (shop.customBillQrLabel?.trim() || 'SCAN QR CODE').toUpperCase()
      : 'SCAN QR TO VISIT OUR WEBSITE';
  const partnerDomain = (shop.billPartnerDomain || 'trivoxsolutions.online').trim();
  const orderTime = new Date(order.settledAt || order.createdAt).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

  // Reset printer & select crisp Font A or compact Font B
  pushBytes(0x1b, 0x40);
  setFont(useFontB ? 'B' : 'A');

  // Header block (centered, bold, word-boundary wrapped so long titles never break mid-word)
  setAlign(1);
  setBold(true);
  const cleanShopTitle = toAsciiThermal(shop.name.toUpperCase()).trim();
  const maxDoubleWidthChars = Math.floor((safeCols - 2) / 2);
  if (cleanShopTitle.length <= maxDoubleWidthChars && textSize !== 'compact') {
    setSize(1, 1);
    pushLine(cleanShopTitle);
  } else {
    setSize(0, 1);
    for (const titleLine of wrapText(cleanShopTitle, safeCols - 2)) {
      pushLine(titleLine);
    }
  }
  setSize(0, 0);
  setBold(false);

  if (shop.tagline) {
    for (const tLine of wrapText(shop.tagline, safeCols - 2)) pushLine(tLine);
  }
  for (const bLine of wrapText(`${shop.branch} - ${shop.city}`, safeCols - 2)) {
    pushLine(bLine);
  }
  for (const addrLine of wrapText(shop.address, safeCols - 2)) {
    pushLine(addrLine);
  }
  pushLine(`Tel: ${shop.phone}`);
  if (websiteDisplay) {
    setBold(true);
    pushLine(websiteDisplay.slice(0, safeCols));
    setBold(false);
  }
  if (shop.ntnTaxId) pushLine(`NTN / Tax ID: ${shop.ntnTaxId}`.slice(0, safeCols));
  if (shop.receiptHeader) {
    for (const hLine of wrapText(shop.receiptHeader, safeCols - 2)) pushLine(hLine);
  }

  pushBand();
  setBold(true);
  setSize(0, 1);
  pushLine(`TOKEN #${String(order.tokenNumber).padStart(3, '0')}`);
  setSize(0, 0);
  setBold(false);
  if (order.status === 'refunded') {
    setBold(true);
    pushLine('*** REFUNDED RECEIPT ***');
    setBold(false);
  } else if (order.status === 'voided') {
    setBold(true);
    pushLine('*** VOIDED RECEIPT ***');
    setBold(false);
  }

  // Metadata rows (full-width under ESC a 1 — ink spans both margins, numbers never truncated)
  pushRow(`INV: ${order.orderNumber}`, orderTime);
  pushRow(
    `TYPE: ${order.orderType.replace('_', ' ').toUpperCase()}`,
    order.tableName
      ? `TBL: ${order.tableName}${order.guestCount ? ` (${order.guestCount}p)` : ''}`
      : 'COUNTER'
  );
  const custDisplay = order.deliveryInfo?.customerName || order.customerName || '';
  const custPhone = (order.deliveryInfo?.phone || order.customerPhone || '').trim();
  pushRow(
    `CASHIER: ${cashierName}`,
    custDisplay ? `GUEST: ${custDisplay}` : ''
  );
  if (custPhone && order.orderType !== 'delivery') {
    for (const pLine of wrapText(`CUST TEL: ${custPhone}`, safeCols)) {
      pushLine(padRight(pLine, safeCols));
    }
  }
  if (order.orderType === 'delivery' || order.deliveryInfo) {
    pushLine(divider);
    setBold(true);
    pushLine('DELIVERY DETAILS');
    setBold(false);
    if (custDisplay) {
      for (const cLine of wrapText(`Customer: ${custDisplay}`, safeCols)) {
        pushLine(padRight(cLine, safeCols));
      }
    }
    if (custPhone) {
      setBold(true);
      for (const pLine of wrapText(`Cust Tel: ${custPhone}`, safeCols)) {
        pushLine(padRight(pLine, safeCols));
      }
      setBold(false);
    }
    if (order.deliveryInfo?.address) {
      for (const dLine of wrapText(`Address: ${order.deliveryInfo.address}`, safeCols)) {
        pushLine(padRight(dLine, safeCols));
      }
    }
    if (order.deliveryInfo?.zone) {
      for (const zLine of wrapText(`Zone: ${order.deliveryInfo.zone}`, safeCols)) {
        pushLine(padRight(zLine, safeCols));
      }
    }
    if (order.deliveryInfo?.riderName) {
      for (const rLine of wrapText(`Rider: ${order.deliveryInfo.riderName}`, safeCols)) {
        pushLine(padRight(rLine, safeCols));
      }
    }
    if (order.deliveryInfo?.riderPhone) {
      for (const rpLine of wrapText(`Rider Tel: ${order.deliveryInfo.riderPhone}`, safeCols)) {
        pushLine(padRight(rpLine, safeCols));
      }
    }
    if (order.deliveryInfo?.dispatchStatus) {
      pushLine(
        padRight(
          `Status: ${order.deliveryInfo.dispatchStatus.replace(/_/g, ' ').toUpperCase()}`,
          safeCols
        )
      );
    }
    const isPaidDelivery = order.status === 'settled' && order.payments.length > 0;
    pushLine(
      padRight(
        isPaidDelivery
          ? 'Payment: PAID IN FULL'
          : `COD Collect: ${formatMoney(order.grandTotal, shop.currency)}`,
        safeCols
      )
    );
  }
  if (order.orderNote) {
    for (const nLine of wrapText(`NOTE: ${order.orderNote}`, safeCols)) {
      pushLine(padRight(nLine, safeCols));
    }
  }

  // Exact full-width item table scaled to safeCols (30, 38, 46, or 48 cols)
  pushLine(divider);
  setBold(true);
  const hasRateCol = safeCols > 32;
  const qtyWidth = safeCols >= 46 ? 4 : 3;
  const rateWidth = hasRateCol ? (safeCols >= 46 ? 8 : 7) : 0;
  const amtWidth = hasRateCol ? (safeCols >= 46 ? 10 : 9) : 10;
  const spacesWidth = hasRateCol ? 3 : 2;
  const nameBudget = Math.max(10, safeCols - qtyWidth - rateWidth - amtWidth - spacesWidth);
  const nameWidth = nameBudget;
  const tableWidth = safeCols;

  if (!hasRateCol) {
    pushLine(`${padRight('ITEM', nameWidth)} ${padLeftNumber('QTY', qtyWidth)} ${padLeftNumber('AMOUNT', amtWidth)}`);
  } else {
    pushLine(
      `${padRight('ITEM', nameWidth)} ${padLeftNumber('QTY', qtyWidth)} ${padLeftNumber('RATE', rateWidth)} ${padLeftNumber('AMOUNT', amtWidth)}`
    );
  }
  setBold(false);
  pushLine(divider);

  for (const item of order.items) {
    const unitRate = roundMoney(computeItemUnitTotal(item));
    const totals = computeItemLineTotals(item);
    const fullName = `${item.name}${item.variantName ? ` (${item.variantName})` : ''}`;
    const qtyStr = String(item.quantity);
    const rateStr = unitRate.toLocaleString('en-US');
    const amtStr = roundMoney(totals.netLine).toLocaleString('en-US');

    // Never truncate amounts or quantities; adjust name chunk width if a huge number needs extra cols
    const numericOverflow = hasRateCol
      ? Math.max(0, qtyStr.length - qtyWidth) +
        Math.max(0, rateStr.length - rateWidth) +
        Math.max(0, amtStr.length - amtWidth)
      : Math.max(0, qtyStr.length - qtyWidth) + Math.max(0, amtStr.length - amtWidth);
    const rowNameWidth = Math.max(6, nameWidth - numericOverflow);

    const wrappedName = wrapText(fullName, rowNameWidth);
    const firstChunk = wrappedName[0] || item.name.slice(0, rowNameWidth);

    if (!hasRateCol) {
      pushLine(
        `${padRight(firstChunk, rowNameWidth)} ${padLeftNumber(qtyStr, qtyWidth)} ${padLeftNumber(amtStr, amtWidth)}`
      );
    } else {
      pushLine(
        `${padRight(firstChunk, rowNameWidth)} ${padLeftNumber(qtyStr, qtyWidth)} ${padLeftNumber(rateStr, rateWidth)} ${padLeftNumber(amtStr, amtWidth)}`
      );
    }

    for (let i = 1; i < wrappedName.length; i++) {
      pushLine(padRight(`  ${wrappedName[i]}`, tableWidth));
    }
    if (!hasRateCol && unitRate > 0) {
      pushLine(padRight(`  @ ${rateStr} each`, tableWidth));
    }
    if (item.modifiers.length > 0) {
      for (const modLine of wrapText(`+ ${item.modifiers.map((m) => m.name).join(', ')}`, tableWidth - 2)) {
        pushLine(padRight(`  ${modLine}`, tableWidth));
      }
    }
    if (item.kitchenNote) {
      for (const noteLine of wrapText(`Note: ${item.kitchenNote}`, tableWidth - 2)) {
        pushLine(padRight(`  ${noteLine}`, tableWidth));
      }
    }
    if (totals.itemDiscountAmount > 0) {
      pushLine(padRight(`  (Item Disc -${formatMoney(totals.itemDiscountAmount, shop.currency)})`, tableWidth));
    }
  }

  // Summary breakdown (full-width rows under ESC a 1)
  pushLine(divider);
  pushRow('Subtotal', formatMoney(order.subtotal, shop.currency));
  if (order.discountTotal > 0) {
    pushRow('Discount', `-${formatMoney(order.discountTotal, shop.currency)}`);
  }
  if ((order.serviceChargeAmount || 0) > 0) {
    pushRow('Service Charge', formatMoney(order.serviceChargeAmount || 0, shop.currency));
  }
  if ((order.deliveryFeeAmount || 0) > 0) {
    pushRow('Delivery Fee', formatMoney(order.deliveryFeeAmount || 0, shop.currency));
  }
  if ((order.tipAmount || 0) > 0) {
    pushRow('Staff Tip', formatMoney(order.tipAmount || 0, shop.currency));
  }
  pushRow(`Tax (${shop.taxRate}% ${shop.taxMode})`, formatMoney(order.taxTotal, shop.currency));
  if (order.roundOffAmount && Math.abs(order.roundOffAmount) > 0.0001) {
    const delta = order.roundOffAmount;
    const signedRoundOff = `${delta > 0 ? '+' : '-'}${formatMoney(Math.abs(delta), shop.currency)}`;
    pushRow('Round Off', signedRoundOff);
  }

  // Grand Total highlight (Double-height bold across exact safeCols, single-width so amount never wraps!)
  pushBand();
  setBold(true);
  setSize(0, 1);
  pushRow('GRAND TOTAL', formatMoney(order.grandTotal, shop.currency));
  setSize(0, 0);
  setBold(false);
  pushBand();

  for (const p of order.payments) {
    pushRow(`Paid (${p.method.toUpperCase()})`, formatMoney(p.amount, shop.currency));
  }
  if (order.changeDue > 0) {
    setBold(true);
    pushRow('Change Returned', formatMoney(order.changeDue, shop.currency));
    setBold(false);
  }
  if (order.loyaltyPointsEarned > 0 || order.loyaltyPointsRedeemed > 0) {
    pushRow(
      'Loyalty Points',
      `+${order.loyaltyPointsEarned}${order.loyaltyPointsRedeemed > 0 ? ` / -${order.loyaltyPointsRedeemed}` : ''}`
    );
  }

  // Barcode: Native Code 128B (GS k 73) in standard mode, or legacy-safe Code 39 (GS k 4) on DTP-220
  if (data.showBarcode !== false) {
    pushLine(divider);
    setAlign(1);
    if (compatMode === 'legacy_safe') {
      const cleanCode39 =
        toAsciiThermal(order.orderNumber)
          .toUpperCase()
          .replace(/[^A-Z0-9\-. $/+%]/g, '') || 'ORD000';
      const code39Bytes = encoder.encode(cleanCode39.slice(0, 20));
      pushBytes(0x1d, 0x68, 52); // GS h 52 (height)
      pushBytes(0x1d, 0x77, 2); // GS w 2 (module width)
      pushBytes(0x1d, 0x48, 2); // GS H 2 (HRI below)
      pushBytes(0x1d, 0x6b, 0x04); // GS k 4 (Code 39, NUL terminated)
      for (const b of code39Bytes) pushBytes(b);
      pushBytes(0x00);
      pushLine('');
    } else {
      const cleanCode =
        toAsciiThermal(order.orderNumber).replace(/[^A-Za-z0-9\-_.]/g, '') || 'ORD-000';
      const barcodePayload = encoder.encode(`{B${cleanCode}`);
      pushBytes(0x1d, 0x68, 56); // GS h 56 (height)
      pushBytes(0x1d, 0x77, 2); // GS w 2 (module width)
      pushBytes(0x1d, 0x48, 2); // GS H 2 (HRI below)
      pushBytes(0x1d, 0x66, useFontB ? 1 : 0); // GS f HRI font
      pushBytes(0x1d, 0x6b, 73, barcodePayload.length);
      for (const b of barcodePayload) pushBytes(b);
      pushLine('');
    }
  }

  // QR Code: Uploaded shop custom QR raster image takes priority; else raster GS v 0 on DTP-220 or native GS ( k Model 2
  if (data.showQr !== false && (customQrRasterBytes?.length || activeQrPayload)) {
    if (customQrRasterBytes?.length) {
      for (const b of customQrRasterBytes) chunks.push(b);
      setAlign(1);
    } else if (compatMode === 'legacy_safe') {
      const qrRaster = buildQrRasterEscPosBytes(
        activeQrPayload,
        paperWidth === '58mm' ? 3 : 4
      );
      if (qrRaster) {
        for (const b of qrRaster) chunks.push(b);
      }
      setAlign(1);
    } else {
      const qrBytes = encoder.encode(activeQrPayload);
      const pLen = qrBytes.length + 3;
      const pL = pLen & 0xff;
      const pH = (pLen >> 8) & 0xff;
      const moduleSize = paperWidth === '58mm' ? 5 : 6;

      setAlign(1);
      // Select QR Model 2
      pushBytes(0x1d, 0x28, 0x6b, 0x04, 0x00, 0x31, 0x41, 0x32, 0x00);
      // Set module size
      pushBytes(0x1d, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x43, moduleSize);
      // Error correction M (0x31)
      pushBytes(0x1d, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x45, 0x31);
      // Store QR data
      pushBytes(0x1d, 0x28, 0x6b, pL, pH, 0x31, 0x50, 0x30);
      for (const b of qrBytes) pushBytes(b);
      // Print QR symbol
      pushBytes(0x1d, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x51, 0x30);
      pushLine('');
    }

    setBold(true);
    for (const hLine of wrapText(activeQrHeading, safeCols - 2)) {
      pushLine(hLine);
    }
    setBold(false);
    if (!hasCustomQrImage && !customQrRaw && websiteDisplay) {
      pushLine(websiteDisplay.slice(0, safeCols));
    } else if (customQrRaw && customQrRaw.length <= safeCols - 2) {
      pushLine(customQrRaw);
    }
  }

  // Footer
  pushLine(divider);
  setAlign(1);
  if (shop.receiptFooter) {
    for (const fLine of wrapText(shop.receiptFooter, safeCols - 2)) {
      pushLine(fLine);
    }
  }
  setBold(true);
  pushLine(`Partner: ${partnerDomain}`.slice(0, safeCols));
  setBold(false);

  // Feed and Auto-Cut
  if (compatMode === 'legacy_safe') {
    pushBytes(0x0a, 0x0a, 0x0a, 0x0a, 0x0a);
    pushBytes(0x1d, 0x56, 0x01); // GS V 1 (Partial Cut — legacy ESC/POS safe)
  } else {
    pushBytes(0x0a, 0x0a, 0x0a, 0x0a);
    pushBytes(0x1d, 0x56, 0x42, 0x00); // GS V 66 0
  }

  return new Uint8Array(chunks);
}

function uint8ArrayToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function listNativeAndroidUsbPrinters(): AndroidUsbPrinterInfo[] {
  if (typeof window === 'undefined' || !window.TrivoxAndroidPrinter?.listUsbPrinters) {
    return [];
  }
  try {
    const raw = window.TrivoxAndroidPrinter.listUsbPrinters();
    const parsed = JSON.parse(raw) as AndroidUsbPrinterInfo[];
    if (!Array.isArray(parsed)) return [];
    // Sort dedicated Printer Class / POS vendors before generic bulk USB devices
    return [...parsed].sort((a, b) => Number(Boolean(b.isPrinterClass)) - Number(Boolean(a.isPrinterClass)));
  } catch {
    return [];
  }
}

function waitForAndroidUsbPermission(
  timeoutMs = 12000,
  targetHint?: { deviceName?: string; vendorId?: number; productId?: number }
): Promise<AndroidUsbPermissionCallbackPayload | null> {
  return new Promise((resolve) => {
    if (typeof window === 'undefined') {
      resolve(null);
      return;
    }
    let settled = false;
    const prev = window.__trivoxUsbPermissionResult;
    const finish = (payload: AndroidUsbPermissionCallbackPayload | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      window.clearInterval(pollTimer);
      window.__trivoxUsbPermissionResult = prev;
      resolve(payload);
    };

    const timer = window.setTimeout(() => {
      finish(null);
    }, timeoutMs);

    // Poll UsbManager.hasPermission every 400ms as backup in case OS permission broadcast is delayed
    const pollTimer = window.setInterval(() => {
      const devices = listNativeAndroidUsbPrinters();
      const matched =
        (targetHint?.deviceName
          ? devices.find((d) => d.deviceName === targetHint.deviceName)
          : undefined) ||
        (targetHint?.vendorId
          ? devices.find(
              (d) =>
                d.vendorId === targetHint.vendorId &&
                (!targetHint.productId || d.productId === targetHint.productId)
            )
          : undefined) ||
        devices[0];
      if (matched?.hasPermission) {
        finish({
          granted: true,
          deviceName: matched.deviceName,
          vendorId: matched.vendorId,
          productId: matched.productId,
          productName: matched.productName,
          manufacturerName: matched.manufacturerName,
        });
      }
    }, 400);

    window.__trivoxUsbPermissionResult = (payload: AndroidUsbPermissionCallbackPayload) => {
      finish(payload || null);
    };
  });
}

function isRunningInIframe(): boolean {
  try {
    return typeof window !== 'undefined' && window.self !== window.top;
  } catch {
    return true;
  }
}

async function buildRichThermalReceiptHtml(
  data: StructuredReceiptPrintData,
  paperWidth: '80mm' | '58mm'
): Promise<string> {
  const { order, shop, cashierName } = data;
  const textSize: ReceiptTextSize = data.textSize ?? 'standard';
  const sz =
    textSize === 'compact'
      ? { body: '9.5px', title: '13.5px', meta: '9px', item: '9.5px', total: '11.5px', token: '10px', th: '8.5px' }
      : textSize === 'large'
      ? { body: '11.5px', title: '17px', meta: '11px', item: '11.5px', total: '14.5px', token: '12.5px', th: '10px' }
      : { body: '10.5px', title: '15px', meta: '9.5px', item: '10.5px', total: '13px', token: '11px', th: '9px' };
  const websiteDisplay = data.websiteDisplay || getShopWebsiteDisplayDomain(shop);
  const websiteQrUrl =
    data.websiteQrUrl || buildShopWebsiteUrl(shop, { orderNumber: order.orderNumber });
  const customQrRaw = (shop.customBillQrValue || '').trim();
  const customQrImage = (shop.customBillQrImageDataUrl || '').trim();
  const activeQrPayload = customQrRaw || websiteQrUrl;
  const activeQrHeading =
    customQrRaw || customQrImage
      ? (shop.customBillQrLabel?.trim() || 'SCAN QR CODE').toUpperCase()
      : 'SCAN QR TO VISIT OUR WEBSITE';
  const partnerDomain = (shop.billPartnerDomain || 'trivoxsolutions.online').trim();
  const orderTime = new Date(order.settledAt || order.createdAt).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

  let qrSvg = '';
  if (data.showQr !== false && !customQrImage && activeQrPayload) {
    try {
      qrSvg = await QRCode.toString(activeQrPayload, {
        type: 'svg',
        margin: 1,
        width: paperWidth === '58mm' ? 96 : 114,
      });
    } catch {
      qrSvg = '';
    }
  }
  const barcodeSvg = data.showBarcode !== false ? buildCode128SvgMarkup(order.orderNumber, 44) : '';
  const isNarrow = paperWidth === '58mm';

  const itemRows = order.items
    .map((item) => {
      const unitRate = computeItemUnitTotal(item);
      const line = computeItemLineTotals(item);
      const mods = [item.variantName, ...item.modifiers.map((m) => m.name)].filter(Boolean).join(' · ');
      const rateFormatted = roundMoney(unitRate).toLocaleString('en-US');
      const amtFormatted = roundMoney(line.netLine).toLocaleString('en-US');
      if (isNarrow) {
        return `
          <tr style="border-bottom:1px dotted #cbd5e1;">
            <td style="padding:4px 4px 4px 0;vertical-align:top;font-weight:700;word-break:break-word;">
              <div>${escapeHtml(item.name)}</div>
              ${mods ? `<div style="font-size:${sz.meta};font-weight:400;color:#334155;">+ ${escapeHtml(mods)}</div>` : ''}
              <div style="font-size:${sz.meta};font-weight:500;color:#475569;">${item.quantity} × ${rateFormatted}</div>
            </td>
            <td style="padding:4px 0 4px 4px;vertical-align:top;text-align:right;font-weight:800;white-space:nowrap;">${amtFormatted}</td>
          </tr>
        `;
      }
      return `
        <tr style="border-bottom:1px dotted #cbd5e1;">
          <td style="padding:4px 4px 4px 0;vertical-align:top;font-weight:700;word-break:break-word;">
            <div>${escapeHtml(item.name)}</div>
            ${mods ? `<div style="font-size:${sz.meta};font-weight:400;color:#334155;">+ ${escapeHtml(mods)}</div>` : ''}
            ${line.itemDiscountAmount > 0 ? `<div style="font-size:${sz.meta};font-weight:600;color:#334155;">Disc: -${escapeHtml(formatMoney(line.itemDiscountAmount, shop.currency))}</div>` : ''}
          </td>
          <td style="padding:4px 2px;vertical-align:top;text-align:right;white-space:nowrap;">${item.quantity}</td>
          <td style="padding:4px 2px;vertical-align:top;text-align:right;white-space:nowrap;">${rateFormatted}</td>
          <td style="padding:4px 0 4px 4px;vertical-align:top;text-align:right;font-weight:800;white-space:nowrap;">${amtFormatted}</td>
        </tr>
      `;
    })
    .join('');

  return `
    <div style="font-family:'JetBrains Mono',ui-monospace,monospace;color:#000000;background:#ffffff;font-size:${sz.body};line-height:1.38;width:100%;font-variant-numeric:tabular-nums;">
      <div style="text-align:center;border-top:2px solid #000;border-bottom:1.5px solid #000;padding:8px 2px;">
        ${shop.showLogoOnReceipt !== false && shop.logoDataUrl ? `<img src="${shop.logoDataUrl}" alt="${escapeHtml(shop.name)}" style="max-height:50px;max-width:136px;margin:0 auto 5px;object-fit:contain;filter:grayscale(100%) contrast(280%) brightness(85%);" />` : ''}
        <div style="font-size:${sz.title};font-weight:900;letter-spacing:0.2px;line-height:1.2;word-break:normal;overflow-wrap:break-word;">${escapeHtml(shop.name.toUpperCase())}</div>
        ${shop.tagline ? `<div style="font-size:${sz.meta};font-weight:600;margin-top:2px;">${escapeHtml(shop.tagline)}</div>` : ''}
        <div style="font-size:${sz.meta};margin-top:2px;">${escapeHtml(shop.branch)} · ${escapeHtml(shop.city)}</div>
        <div style="font-size:${sz.meta};">${escapeHtml(shop.address)}</div>
        <div style="font-size:${sz.meta};font-weight:700;">Tel: ${escapeHtml(shop.phone)}</div>
        ${websiteDisplay ? `<div style="font-size:${sz.meta};font-weight:800;margin-top:1px;">${escapeHtml(websiteDisplay)}</div>` : ''}
        ${shop.ntnTaxId ? `<div style="font-size:${sz.meta};">NTN / Tax ID: ${escapeHtml(shop.ntnTaxId)}</div>` : ''}
        ${shop.receiptHeader ? `<div style="font-size:${sz.meta};font-style:italic;margin-top:3px;">${escapeHtml(shop.receiptHeader)}</div>` : ''}
      </div>

      <div style="padding:7px 0;border-bottom:1px dashed #334155;font-size:${sz.meta};">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;font-weight:800;margin-bottom:4px;">
          <span style="font-size:${sz.body};">INV: ${escapeHtml(order.orderNumber)}</span>
          <span style="background:#000;color:#fff;padding:2px 7px;border-radius:3px;font-size:${sz.token};letter-spacing:0.4px;">TOKEN #${String(order.tokenNumber).padStart(3, '0')}</span>
        </div>
        <div style="display:flex;justify-content:space-between;gap:6px;">
          <span><strong>Type:</strong> ${escapeHtml(order.tableName ? `${order.tableName}${order.guestCount ? ` (${order.guestCount}p)` : ''}` : order.orderType.replace('_', ' ').toUpperCase())}</span>
          <span style="text-align:right;">${escapeHtml(orderTime)}</span>
        </div>
        <div style="display:flex;justify-content:space-between;gap:6px;margin-top:1px;">
          <span><strong>Cashier:</strong> ${escapeHtml(cashierName)}</span>
          <span>${(order.deliveryInfo?.customerName || order.customerName) ? `<strong>Guest:</strong> ${escapeHtml(order.deliveryInfo?.customerName || order.customerName || '')}` : 'Walk-in'}</span>
        </div>
        ${(order.deliveryInfo?.phone || order.customerPhone) && order.orderType !== 'delivery' ? `<div style="margin-top:2px;"><strong>Customer Tel:</strong> ${escapeHtml(order.deliveryInfo?.phone || order.customerPhone || '')}</div>` : ''}
        ${(order.orderType === 'delivery' || order.deliveryInfo) ? `
          <div style="margin-top:5px;padding:5px 6px;border:1.5px solid #000;border-radius:3px;font-size:${sz.meta};line-height:1.4;">
            <div style="font-weight:900;text-transform:uppercase;letter-spacing:0.4px;border-bottom:1px dotted #475569;padding-bottom:2px;margin-bottom:3px;">Delivery Details</div>
            ${(order.deliveryInfo?.customerName || order.customerName) ? `<div><strong>Customer:</strong> ${escapeHtml(order.deliveryInfo?.customerName || order.customerName || '')}</div>` : ''}
            ${(order.deliveryInfo?.phone || order.customerPhone) ? `<div><strong>Phone:</strong> <span style="font-weight:900;">${escapeHtml(order.deliveryInfo?.phone || order.customerPhone || '')}</span></div>` : ''}
            ${order.deliveryInfo?.address ? `<div><strong>Address:</strong> ${escapeHtml(order.deliveryInfo.address)}</div>` : ''}
            ${order.deliveryInfo?.zone ? `<div><strong>Zone / Area:</strong> ${escapeHtml(order.deliveryInfo.zone)}</div>` : ''}
            ${order.deliveryInfo?.riderName ? `<div><strong>Rider:</strong> ${escapeHtml(order.deliveryInfo.riderName)}${order.deliveryInfo.riderPhone ? ` (${escapeHtml(order.deliveryInfo.riderPhone)})` : ''}</div>` : ''}
            ${order.deliveryInfo?.dispatchStatus ? `<div><strong>Dispatch:</strong> ${escapeHtml(order.deliveryInfo.dispatchStatus.replace(/_/g, ' ').toUpperCase())}</div>` : ''}
            <div style="font-weight:800;margin-top:2px;">${order.status === 'settled' && order.payments.length > 0 ? 'Payment: PAID IN FULL' : `COD Collect Due: ${escapeHtml(formatMoney(order.grandTotal, shop.currency))}`}</div>
          </div>
        ` : ''}
        ${order.orderNote ? `<div style="margin-top:3px;padding-top:3px;border-top:1px dotted #94a3b8;font-weight:700;">Note: ${escapeHtml(order.orderNote)}</div>` : ''}
      </div>

      <table style="width:100%;table-layout:fixed;border-collapse:collapse;margin-top:5px;font-size:${sz.item};">
        <thead>
          <tr style="border-bottom:1.5px solid #000;font-size:${sz.th};text-transform:uppercase;letter-spacing:0.3px;">
            ${isNarrow ? `
              <th style="text-align:left;padding:4px 4px 4px 0;width:68%;">Item</th>
              <th style="text-align:right;padding:4px 0 4px 4px;width:32%;">Amount</th>
            ` : `
              <th style="text-align:left;padding:4px 4px 4px 0;width:46%;">Item</th>
              <th style="text-align:right;padding:4px 2px;width:12%;">Qty</th>
              <th style="text-align:right;padding:4px 2px;width:19%;">Rate</th>
              <th style="text-align:right;padding:4px 0 4px 4px;width:23%;">Amount</th>
            `}
          </tr>
        </thead>
        <tbody>${itemRows}</tbody>
      </table>

      <div style="border-top:1.5px solid #000;margin-top:4px;padding-top:6px;font-size:${sz.body};">
        <div style="display:flex;justify-content:space-between;margin-bottom:2px;"><span>Subtotal</span><span style="font-weight:600;">${escapeHtml(formatMoney(order.subtotal, shop.currency))}</span></div>
        ${order.discountTotal > 0 ? `<div style="display:flex;justify-content:space-between;margin-bottom:2px;"><span>Discount</span><span>-${escapeHtml(formatMoney(order.discountTotal, shop.currency))}</span></div>` : ''}
        ${(order.serviceChargeAmount || 0) > 0 ? `<div style="display:flex;justify-content:space-between;margin-bottom:2px;"><span>Service Charge</span><span>${escapeHtml(formatMoney(order.serviceChargeAmount || 0, shop.currency))}</span></div>` : ''}
        ${(order.deliveryFeeAmount || 0) > 0 ? `<div style="display:flex;justify-content:space-between;margin-bottom:2px;"><span>Delivery Fee</span><span>${escapeHtml(formatMoney(order.deliveryFeeAmount || 0, shop.currency))}</span></div>` : ''}
        ${(order.tipAmount || 0) > 0 ? `<div style="display:flex;justify-content:space-between;margin-bottom:2px;"><span>Staff Tip</span><span>${escapeHtml(formatMoney(order.tipAmount || 0, shop.currency))}</span></div>` : ''}
        <div style="display:flex;justify-content:space-between;"><span>Tax (${shop.taxRate}% ${escapeHtml(shop.taxMode)})</span><span>${escapeHtml(formatMoney(order.taxTotal, shop.currency))}</span></div>
        ${order.roundOffAmount && Math.abs(order.roundOffAmount) > 0.0001 ? `<div style="display:flex;justify-content:space-between;margin-top:2px;"><span>Round Off</span><span>${order.roundOffAmount > 0 ? '+' : '-'}${escapeHtml(formatMoney(Math.abs(order.roundOffAmount), shop.currency))}</span></div>` : ''}
        <div style="margin-top:6px;padding:6px 4px;border-top:2px solid #000;border-bottom:2px solid #000;display:flex;justify-content:space-between;align-items:center;font-weight:900;font-size:${sz.total};">
          <span>GRAND TOTAL</span>
          <span>${escapeHtml(formatMoney(order.grandTotal, shop.currency))}</span>
        </div>
      </div>

      <div style="margin-top:6px;font-size:${sz.meta};">
        ${order.payments.map((p) => `<div style="display:flex;justify-content:space-between;margin-bottom:1px;"><span>Paid (${escapeHtml(p.method.toUpperCase())})</span><span style="font-weight:800;">${escapeHtml(formatMoney(p.amount, shop.currency))}</span></div>`).join('')}
        ${order.changeDue > 0 ? `<div style="display:flex;justify-content:space-between;font-weight:800;"><span>Change Returned</span><span>${escapeHtml(formatMoney(order.changeDue, shop.currency))}</span></div>` : ''}
      </div>

      ${(barcodeSvg || customQrImage || qrSvg) ? `
        <div style="margin-top:8px;padding-top:8px;border-top:1px dashed #334155;text-align:center;">
          ${barcodeSvg ? `<div style="margin-bottom:8px;">${barcodeSvg}</div>` : ''}
          ${customQrImage ? `<div style="display:inline-block;padding:4px;border:1px solid #cbd5e1;margin:0 auto 4px;background:#fff;"><img src="${customQrImage}" alt="${escapeHtml(activeQrHeading)}" style="width:${isNarrow ? '98px' : '114px'};height:${isNarrow ? '98px' : '114px'};object-fit:contain;image-rendering:pixelated;display:block;" /></div><div style="font-size:${sz.meta};font-weight:800;letter-spacing:0.3px;">${escapeHtml(activeQrHeading)}</div>${customQrRaw ? `<div style="font-size:8.5px;word-break:break-all;">${escapeHtml(customQrRaw)}</div>` : ''}` : (qrSvg ? `<div style="display:inline-block;padding:4px;border:1px solid #cbd5e1;margin:0 auto 4px;">${qrSvg}</div><div style="font-size:${sz.meta};font-weight:800;letter-spacing:0.3px;">${escapeHtml(activeQrHeading)}</div><div style="font-size:8.5px;word-break:break-all;">${escapeHtml(customQrRaw ? customQrRaw : (websiteDisplay || websiteQrUrl))}</div>` : '')}
        </div>
      ` : ''}

      <div style="margin-top:8px;padding-top:6px;border-top:1.5px solid #000;text-align:center;font-size:${sz.meta};">
        ${shop.receiptFooter ? `<div style="font-weight:600;margin-bottom:2px;">${escapeHtml(shop.receiptFooter)}</div>` : ''}
        ${websiteDisplay ? `<div style="font-weight:700;margin-bottom:2px;">Order Online: ${escapeHtml(websiteDisplay)}</div>` : ''}
        <div style="font-weight:800;letter-spacing:0.3px;">PARTNER: ${escapeHtml(partnerDomain.toUpperCase())}</div>
      </div>
    </div>
  `;
}

async function triggerCleanThermalBrowserPrint(
  textPayload: string,
  paperWidth: '80mm' | '58mm',
  structuredReceipt?: StructuredReceiptPrintData
): Promise<boolean> {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return false;
  }

  // Native Android PrintManager bridge inside Capacitor APK (window.print() is a silent no-op in Android WebView)
  if (window.TrivoxAndroidPrinter?.printHtml) {
    const bodyHtml = structuredReceipt
      ? await buildRichThermalReceiptHtml(structuredReceipt, paperWidth)
      : `<pre style="font-family:monospace;font-size:11px;line-height:1.45;white-space:pre-wrap;margin:0;">${escapeHtml(textPayload)}</pre>`;
    const fullHtml = `<!doctype html><html><head><meta charset="utf-8"><style>@page{margin:2mm;}body{margin:0;padding:4px;background:#fff;color:#000;max-width:${paperWidth === '58mm' ? '54mm' : '74mm'};}</style></head><body>${bodyHtml}</body></html>`;
    const jobTitle = structuredReceipt
      ? `Receipt ${structuredReceipt.order.orderNumber}`
      : 'Trivox POS Receipt';
    try {
      const res = JSON.parse(window.TrivoxAndroidPrinter.printHtml(fullHtml, jobTitle)) as { ok?: boolean };
      if (res.ok) return true;
    } catch {
      // Fall through to browser print
    }
  }

  if (typeof window.print !== 'function') {
    return false;
  }

  const existingArea = document.getElementById('thermal-print-area');
  if (existingArea && structuredReceipt) {
    existingArea.setAttribute('data-paper-width', paperWidth);
    window.print();
    return true;
  }

  // Temporarily pause any existing Customer Bill preview so KOT / Z-report / Test Print prints its own slip
  const pausedExistingId = existingArea && !structuredReceipt ? existingArea : null;
  if (pausedExistingId) {
    pausedExistingId.id = 'thermal-print-area-paused';
  }

  // Dynamically mount a clean #thermal-print-area slip when printing KOT, Z-Report, or Test Print
  const tempEl = document.createElement('div');
  tempEl.id = 'thermal-print-area';
  tempEl.setAttribute('data-paper-width', paperWidth);
  tempEl.style.position = 'fixed';
  tempEl.style.left = '-9999px';
  tempEl.style.top = '0';
  tempEl.style.width = paperWidth === '58mm' ? '54mm' : '74mm';
  tempEl.style.padding = '6px';
  tempEl.style.background = '#ffffff';
  tempEl.style.color = '#000000';
  if (structuredReceipt) {
    tempEl.innerHTML = await buildRichThermalReceiptHtml(structuredReceipt, paperWidth);
  } else {
    tempEl.style.fontFamily = 'JetBrains Mono, monospace';
    tempEl.style.fontSize = '11px';
    tempEl.style.lineHeight = '1.45';
    tempEl.style.whiteSpace = 'pre-wrap';
    tempEl.textContent = textPayload;
  }
  document.body.appendChild(tempEl);

  const cleanup = () => {
    tempEl.remove();
    if (pausedExistingId && pausedExistingId.id === 'thermal-print-area-paused') {
      pausedExistingId.id = 'thermal-print-area';
    }
    window.removeEventListener('afterprint', cleanup);
  };
  window.addEventListener('afterprint', cleanup);
  window.print();
  setTimeout(cleanup, 3000);
  return true;
}

export function getSavedPrintersList(printers: PrinterSettings): SavedPrinterProfile[] {
  const existing = printers.savedPrinters || [];
  if (existing.length > 0) return existing;

  return [
    {
      id: 'preset-customer-default',
      label: printers.customerPrinter.label || 'Counter Thermal 80mm',
      role: 'customer',
      connectionType:
        printers.customerPrinter.connectionType ||
        (printers.customerPrinter.mode === 'bridge' ? 'usb' : 'system'),
      paperWidth: printers.customerPrinter.paperWidth || '80mm',
      escposColumns: printers.customerPrinter.escposColumns,
      receiptTextSize: printers.customerPrinter.receiptTextSize ?? printers.receiptTextSize,
      useFontB: printers.customerPrinter.useFontB,
      escposCompat: printers.customerPrinter.escposCompat,
      mode: printers.customerPrinter.mode || 'browser',
      printerName: printers.customerPrinter.printerName || 'Default System Printer',
      bridgeUrl: printers.customerPrinter.bridgeUrl || 'http://localhost:9100/print',
      ipAddress: printers.customerPrinter.ipAddress,
      port: printers.customerPrinter.port || 9100,
      autoPrintOnAction: Boolean(printers.customerPrinter.autoPrintOnAction),
      addedAt: new Date().toISOString(),
    },
    {
      id: 'preset-kot-default',
      label: printers.kotPrinter.label || 'Kitchen KOT Thermal',
      role: 'kot',
      connectionType: printers.kotPrinter.connectionType || 'network',
      paperWidth: printers.kotPrinter.paperWidth || '80mm',
      escposColumns: printers.kotPrinter.escposColumns,
      receiptTextSize: printers.kotPrinter.receiptTextSize,
      useFontB: printers.kotPrinter.useFontB,
      escposCompat: printers.kotPrinter.escposCompat,
      mode: printers.kotPrinter.mode || 'browser',
      printerName: printers.kotPrinter.printerName || 'Kitchen_Thermal_80',
      bridgeUrl: printers.kotPrinter.bridgeUrl || 'http://localhost:9100/print',
      ipAddress: printers.kotPrinter.ipAddress,
      port: printers.kotPrinter.port || 9100,
      autoPrintOnAction: Boolean(printers.kotPrinter.autoPrintOnAction),
      addedAt: new Date().toISOString(),
    },
  ];
}

const PLACEHOLDER_PRINTER_NAMES = new Set([
  '',
  'default system printer',
  'system default printer',
  'epson-tm-t88v',
  'xprinter-kot-80',
  'xprinter-pack-80',
  'kot-80',
  'kitchen_thermal_80',
  'pos-80',
]);

export function isUnconfiguredPlaceholderPrinter(printer: PrinterDeviceConfig): boolean {
  if (printer.usbDeviceName || printer.usbVendorId || printer.ipAddress?.trim()) {
    return false;
  }
  const cleanName = (printer.printerName || '').trim().toLowerCase();
  if (!printer.connectionType) {
    return !cleanName || PLACEHOLDER_PRINTER_NAMES.has(cleanName);
  }
  if (printer.connectionType === 'network') {
    return !printer.ipAddress?.trim();
  }
  if (printer.connectionType === 'system') {
    return PLACEHOLDER_PRINTER_NAMES.has(cleanName);
  }
  return false;
}

export function resolveEffectiveKotPrinter(printers: PrinterSettings): PrinterDeviceConfig {
  const kot = printers.kotPrinter;
  if (!isUnconfiguredPlaceholderPrinter(kot)) {
    return kot;
  }

  const counter = printers.customerPrinter;
  if (!isUnconfiguredPlaceholderPrinter(counter)) {
    return {
      ...counter,
      id: 'kot',
      label: `${counter.label} (KOT)`,
      autoPrintOnAction: kot.autoPrintOnAction,
    };
  }

  const androidUsb = listNativeAndroidUsbPrinters();
  if (androidUsb.length > 0) {
    return {
      ...kot,
      connectionType: 'usb',
      usbDeviceName: androidUsb[0].deviceName,
      usbVendorId: androidUsb[0].vendorId,
      usbProductId: androidUsb[0].productId,
      printerName: androidUsb[0].displayName,
    };
  }

  return kot;
}

export function applySavedPrinterToSettings(
  printers: PrinterSettings,
  profile: SavedPrinterProfile
): PrinterSettings {
  const saved = getSavedPrintersList(printers);
  const exists = saved.some((p) => p.id === profile.id);
  const nextSaved = exists
    ? saved.map((p) => (p.id === profile.id ? profile : p))
    : [profile, ...saved];

  const mappedDevice: PrinterDeviceConfig = {
    id: profile.role,
    label: profile.label,
    paperWidth: profile.paperWidth,
    escposColumns: profile.escposColumns,
    receiptTextSize: profile.receiptTextSize ?? printers.receiptTextSize,
    useFontB: profile.useFontB,
    escposCompat: profile.escposCompat,
    mode: profile.mode,
    connectionType: profile.connectionType,
    ipAddress: profile.ipAddress,
    port: profile.port,
    bridgeUrl: profile.bridgeUrl,
    printerName: profile.printerName,
    usbDeviceName: profile.usbDeviceName,
    usbVendorId: profile.usbVendorId,
    usbProductId: profile.usbProductId,
    autoPrintOnAction: profile.autoPrintOnAction,
    copies: 1,
  };

  return {
    ...printers,
    savedPrinters: nextSaved,
    customerPrinter: profile.role === 'customer' ? mappedDevice : printers.customerPrinter,
    kotPrinter: profile.role === 'kot' ? mappedDevice : printers.kotPrinter,
  };
}

export async function scanAllAvailablePrinters(): Promise<DiscoveryScanSummary> {
  const nav = typeof navigator !== 'undefined' ? (navigator as unknown as Record<string, unknown>) : {};
  const hasNativeAndroidUsb = Boolean(typeof window !== 'undefined' && window.TrivoxAndroidPrinter);
  const capabilities = {
    usb: Boolean(nav.usb) || hasNativeAndroidUsb,
    androidUsb: hasNativeAndroidUsb,
    serial: Boolean(nav.serial),
    bluetooth: Boolean(nav.bluetooth),
    electron: Boolean(typeof window !== 'undefined' && window.butterElectron?.isDesktop),
  };
  const candidates: DiscoveredPrinterCandidate[] = [];
  let subnets = ['192.168.1'];
  let platform = hasNativeAndroidUsb ? 'android' : 'web';

  // 0. Native Android / BlissOS USB Host Printers (direct UsbManager)
  const nativeUsbList = listNativeAndroidUsbPrinters();
  for (const dev of nativeUsbList) {
    candidates.push({
      id: `android-usb-${dev.vendorId}-${dev.productId}-${dev.deviceName}`,
      label: dev.displayName,
      printerName: dev.displayName,
      connectionType: 'usb',
      source: 'android_usb',
      usbDeviceName: dev.deviceName,
      usbVendorId: dev.vendorId,
      usbProductId: dev.productId,
      note: dev.hasPermission
        ? 'Direct Android USB · Permitted & Ready'
        : 'Direct Android USB · Tap Pair/Add to allow USB',
    });
  }

  // 1. Electron Desktop Printers (Windows / Mac / Linux)
  if (typeof window !== 'undefined' && window.butterElectron?.listPrinters) {
    try {
      const res = await window.butterElectron.listPrinters();
      if (res.ok && res.printers.length > 0) {
        for (const p of res.printers) {
          candidates.push({
            id: `el-${p.name}`,
            label: p.displayName || p.name,
            printerName: p.name,
            connectionType: 'system',
            source: 'electron',
            note: p.isDefault ? 'Default OS Printer (Silent Print)' : p.description || 'Desktop System Printer',
          });
        }
      }
    } catch {
      // Ignore Electron query failures
    }
  }

  // 2. Host Backend OS Spooler + Bridge Check (/api/printers/discover)
  try {
    const resp = await fetch('/api/printers/discover');
    if (resp.ok) {
      const json = (await resp.json()) as {
        ok?: boolean;
        platform?: string;
        subnets?: string[];
        localBridgeActive?: boolean;
        osPrinters?: Array<{ name: string; port?: string; driver?: string }>;
      };
      if (json.platform) platform = json.platform;
      if (Array.isArray(json.subnets) && json.subnets.length > 0) subnets = json.subnets;
      if (Array.isArray(json.osPrinters)) {
        for (const osp of json.osPrinters) {
          if (!candidates.some((c) => c.printerName === osp.name)) {
            const isDirectLinuxUsb =
              osp.name.startsWith('/dev/') || osp.driver === 'Direct Linux USB Printer';
            candidates.push({
              id: `os-${osp.name}`,
              label: osp.name,
              printerName: osp.name,
              connectionType: isDirectLinuxUsb ? 'usb' : 'system',
              source: 'os_spooler',
              note: [osp.driver, osp.port].filter(Boolean).join(' · ') || 'Installed OS Printer',
            });
          }
        }
      }
      if (json.localBridgeActive) {
        candidates.push({
          id: 'bridge-local-9100',
          label: 'Local ESC/POS Bridge (127.0.0.1:9100)',
          printerName: 'Local_Bridge_9100',
          connectionType: 'usb',
          source: 'bridge',
          ipAddress: '127.0.0.1',
          port: 9100,
          note: 'Active local thermal spooler detected on port 9100',
        });
      }
    }
  } catch {
    // Offline / static Capacitor runtime
  }

  // 3. Previously Paired WebUSB Devices
  try {
    const usbApi = nav.usb as { getDevices?: () => Promise<WebUsbDeviceLike[]> } | undefined;
    if (usbApi?.getDevices) {
      const usbDevices = await usbApi.getDevices();
      for (const dev of usbDevices) {
        const name = [dev.manufacturerName, dev.productName].filter(Boolean).join(' ') || 'USB Thermal Printer';
        candidates.push({
          id: `usb-${dev.vendorId || 0}-${dev.productId || 0}-${name}`,
          label: name,
          printerName: name,
          connectionType: 'usb',
          source: 'webusb',
          usbVendorId: dev.vendorId,
          usbProductId: dev.productId,
          note: 'Paired USB Printer (Direct ESC/POS)',
        });
      }
    }
  } catch {
    // WebUSB permissions blocked
  }

  // 4. Previously Paired WebSerial COM Ports
  try {
    const serialApi = nav.serial as { getPorts?: () => Promise<WebSerialPortLike[]> } | undefined;
    if (serialApi?.getPorts) {
      const ports = await serialApi.getPorts();
      ports.forEach((p, idx) => {
        const info = p.getInfo?.() || {};
        const label = info.usbProductId
          ? `USB-Serial Printer (${info.usbVendorId?.toString(16)}:${info.usbProductId.toString(16)})`
          : `Serial COM Printer #${idx + 1}`;
        candidates.push({
          id: `serial-${idx}-${info.usbVendorId || 0}-${info.usbProductId || 0}`,
          label,
          printerName: label,
          connectionType: 'usb',
          source: 'webserial',
          usbVendorId: info.usbVendorId,
          usbProductId: info.usbProductId,
          note: 'Paired Serial/COM Thermal Port',
        });
      });
    }
  } catch {
    // WebSerial permissions blocked
  }

  return {
    candidates,
    subnets,
    platform,
    inIframe: isRunningInIframe(),
    capabilities,
  };
}

export async function probeLanPrinters(
  ipOrSubnet: string,
  port = 9100
): Promise<{ ok: boolean; found: DiscoveredPrinterCandidate[]; message: string }> {
  const clean = ipOrSubnet.trim();
  if (!clean) {
    return { ok: false, found: [], message: 'Enter a LAN IP (e.g. 192.168.1.100) or subnet (e.g. 192.168.1).' };
  }
  const isFullIp = /^\d{1,3}(\.\d{1,3}){3}$/.test(clean);
  try {
    const resp = await fetch('/api/printers/probe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(
        isFullIp ? { ip: clean, port } : { scanSubnet: clean.replace(/\.$/, ''), port }
      ),
    });
    const json = (await resp.json()) as {
      ok?: boolean;
      error?: string;
      found?: Array<{ ip: string; port: number }>;
    };
    if (!resp.ok || !json.ok) {
      return {
        ok: false,
        found: [],
        message: json.error || 'LAN scan unavailable in offline browser mode.',
      };
    }
    const found: DiscoveredPrinterCandidate[] = (json.found || []).map((item) => ({
      id: `lan-${item.ip}:${item.port}`,
      label: `LAN Thermal (${item.ip})`,
      printerName: `${item.ip}:${item.port}`,
      connectionType: 'network',
      source: 'lan_tcp',
      ipAddress: item.ip,
      port: item.port,
      note: `Responding on TCP port ${item.port}`,
    }));
    return {
      ok: true,
      found,
      message:
        found.length > 0
          ? `Found ${found.length} network thermal printer(s) ready on port ${port}!`
          : `No printer responded on ${clean}:${port}. Make sure the printer is ON and on the same Wi-Fi/LAN.`,
    };
  } catch {
    return {
      ok: false,
      found: [],
      message: 'LAN auto-scan requires the local Node server; you can still type your IP manually below.',
    };
  }
}

function findWebUsbInterfaceAndEndpoint(device: WebUsbDeviceLike): {
  interfaceNumber: number;
  alternateSetting?: number;
  currentAltSetting?: number;
  commInterfaceNumber?: number;
  endpointOut: number;
  packetSize?: number;
  isCdcSerial: boolean;
} | null {
  const ifaces = device.configuration?.interfaces || [];
  let commInterfaceNumber: number | undefined;
  for (const iface of ifaces) {
    if (iface.alternate?.interfaceClass === 2) {
      commInterfaceNumber = iface.interfaceNumber;
      break;
    }
  }

  const getAlternates = (iface: WebUsbInterfaceLike) => {
    const list: Array<{
      alternateSetting?: number;
      interfaceClass?: number;
      endpoints: WebUsbEndpointLike[];
    }> = [];
    if (iface.alternate) list.push(iface.alternate);
    for (const alt of iface.alternates || []) {
      if (alt !== iface.alternate) list.push(alt);
    }
    return list;
  };

  const pickBulkOut = (endpoints: WebUsbEndpointLike[]): WebUsbEndpointLike | null => {
    const exactBulk = endpoints.find((e) => e.direction === 'out' && e.type === 'bulk');
    if (exactBulk) return exactBulk;
    const anyOut = endpoints.find((e) => e.direction === 'out');
    return anyOut || null;
  };

  // Pass 1: Dedicated USB Printer Class (7) across all alternates
  for (const iface of ifaces) {
    for (const alt of getAlternates(iface)) {
      if (alt.interfaceClass === 7) {
        const ep = pickBulkOut(alt.endpoints || []);
        if (ep) {
          return {
            interfaceNumber: iface.interfaceNumber,
            alternateSetting: alt.alternateSetting,
            commInterfaceNumber,
            endpointOut: ep.endpointNumber,
            packetSize: ep.packetSize,
            isCdcSerial: false,
          };
        }
      }
    }
  }

  // Pass 2: CDC Data Class (10) (Virtual COM thermal printers like Fujitsu DTP-220)
  for (const iface of ifaces) {
    for (const alt of getAlternates(iface)) {
      if (alt.interfaceClass === 10) {
        const ep = pickBulkOut(alt.endpoints || []);
        if (ep) {
          return {
            interfaceNumber: iface.interfaceNumber,
            alternateSetting: alt.alternateSetting,
            commInterfaceNumber,
            endpointOut: ep.endpointNumber,
            packetSize: ep.packetSize,
            isCdcSerial: true,
          };
        }
      }
    }
  }

  // Pass 3: Any printable non-HID/non-hub/non-storage/non-wireless interface with OUT endpoint
  const excludedClasses = new Set([1, 3, 6, 8, 9, 11, 13, 14, 15, 220, 224]);
  for (const iface of ifaces) {
    for (const alt of getAlternates(iface)) {
      const cls = alt.interfaceClass ?? 0;
      if (excludedClasses.has(cls)) continue;
      const ep = pickBulkOut(alt.endpoints || []);
      if (ep) {
        const isSerialChip =
          device.vendorId === 0x0403 ||
          device.vendorId === 0x1a86 ||
          device.vendorId === 0x067b ||
          device.vendorId === 0x10c4 ||
          cls === 255;
        return {
          interfaceNumber: iface.interfaceNumber,
          alternateSetting: alt.alternateSetting,
          commInterfaceNumber,
          endpointOut: ep.endpointNumber,
          packetSize: ep.packetSize,
          isCdcSerial: isSerialChip,
        };
      }
    }
  }

  return null;
}

async function openAndClaimWebUsbDevice(device: WebUsbDeviceLike) {
  lastWebUsbError = '';
  try {
    if (!device.opened) {
      await device.open();
    }
    if (!device.configuration) {
      await device.selectConfiguration(1);
    }
    const found = findWebUsbInterfaceAndEndpoint(device);
    if (!found) {
      lastWebUsbError = 'No printable USB bulk OUT endpoint found on selected device.';
      return null;
    }

    if (found.commInterfaceNumber !== undefined && found.commInterfaceNumber !== found.interfaceNumber) {
      try {
        await device.claimInterface(found.commInterfaceNumber);
      } catch {
        // Comm interface already claimed or optional
      }
    }
    await device.claimInterface(found.interfaceNumber);
    if (found.alternateSetting !== undefined && found.alternateSetting > 0 && device.selectAlternateInterface) {
      try {
        await device.selectAlternateInterface(found.interfaceNumber, found.alternateSetting);
      } catch {
        // Ignore if already active
      }
    }

    if (found.isCdcSerial && device.controlTransferOut) {
      const ctrlIdx = found.commInterfaceNumber ?? found.interfaceNumber;
      try {
        if (device.vendorId === 0x0403) {
          // FTDI reset + DTR/RTS + 9600 bps
          await device.controlTransferOut({ requestType: 'vendor', recipient: 'device', request: 0x00, value: 0x0000, index: 0 });
          await device.controlTransferOut({ requestType: 'vendor', recipient: 'device', request: 0x01, value: 0x0303, index: 0 });
          await device.controlTransferOut({ requestType: 'vendor', recipient: 'device', request: 0x03, value: 0x4138, index: 0 });
        } else if (device.vendorId === 0x10c4) {
          // CP210x UART Enable + DTR/RTS + 9600 bps
          await device.controlTransferOut({ requestType: 'vendor', recipient: 'interface', request: 0x00, value: 0x0001, index: ctrlIdx });
          await device.controlTransferOut({ requestType: 'vendor', recipient: 'interface', request: 0x07, value: 0x0303, index: ctrlIdx });
        } else if (device.vendorId === 0x1a86) {
          // CH340 init + 9600 bps + DTR/RTS
          await device.controlTransferOut({ requestType: 'vendor', recipient: 'device', request: 0xA1, value: 0x0000, index: 0 });
          await device.controlTransferOut({ requestType: 'vendor', recipient: 'device', request: 0x9A, value: 0x1312, index: 0xB282 });
          await device.controlTransferOut({ requestType: 'vendor', recipient: 'device', request: 0x9A, value: 0x0F2C, index: 0x0008 });
          await device.controlTransferOut({ requestType: 'vendor', recipient: 'device', request: 0xA4, value: 0x009F, index: 0 });
        } else {
          // Standard CDC-ACM SET_LINE_CODING (9600 8N1) + DTR/RTS ON
          const lineCoding = new Uint8Array([0x80, 0x25, 0x00, 0x00, 0x00, 0x00, 0x08]);
          await device.controlTransferOut(
            {
              requestType: 'class',
              recipient: 'interface',
              request: 0x20,
              value: 0,
              index: ctrlIdx,
            },
            lineCoding
          );
          await device.controlTransferOut({
            requestType: 'class',
            recipient: 'interface',
            request: 0x22,
            value: 0x03,
            index: ctrlIdx,
          });
        }
        await new Promise((r) => setTimeout(r, 20));
      } catch {
        // Vendor serial bridges may ignore CDC control requests
      }
    }

    const productName = [device.manufacturerName, device.productName].filter(Boolean).join(' ');
    activeUsbDevice = {
      device,
      interfaceNumber: found.interfaceNumber,
      alternateSetting: found.alternateSetting,
      commInterfaceNumber: found.commInterfaceNumber,
      endpointOut: found.endpointOut,
      packetSize: found.packetSize,
      isCdcSerial: found.isCdcSerial,
      vendorId: device.vendorId,
      productId: device.productId,
      productName,
    };
    return activeUsbDevice;
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : 'Unable to claim USB printer interface';
    const isDriverLock = /access denied|security|claim|unable to claim|protected/i.test(rawMsg);
    lastWebUsbError = isDriverLock
      ? 'OS printer driver has locked raw WebUSB access. Click "Pair Serial / COM", choose your installed printer under "System / OS", or print from Android APK / local server.'
      : rawMsg;
    throw err;
  }
}

async function ensureActiveWebUsbDevice(printer: PrinterDeviceConfig) {
  if (activeUsbDevice?.device?.opened) {
    const vidMatch =
      !printer.usbVendorId ||
      !activeUsbDevice.vendorId ||
      (activeUsbDevice.vendorId === printer.usbVendorId &&
        (!printer.usbProductId || activeUsbDevice.productId === printer.usbProductId));
    if (vidMatch) return activeUsbDevice;
  }

  if (typeof navigator === 'undefined' || !('usb' in navigator)) return null;
  try {
    const usbNav = navigator as unknown as { usb?: { getDevices?: () => Promise<WebUsbDeviceLike[]> } };
    const devices = (await usbNav.usb?.getDevices?.()) || [];
    if (devices.length === 0) return null;

    const targetLabel = (printer.printerName || printer.label || '').toLowerCase();
    const match =
      (printer.usbVendorId
        ? devices.find(
            (d) =>
              d.vendorId === printer.usbVendorId &&
              (!printer.usbProductId || d.productId === printer.usbProductId)
          )
        : undefined) ||
      (targetLabel
        ? devices.find((d) => {
            const nm = [d.manufacturerName, d.productName].filter(Boolean).join(' ').toLowerCase();
            return Boolean(nm) && (targetLabel.includes(nm) || nm.includes(targetLabel));
          })
        : undefined) ||
      devices[0];

    if (!match) return null;
    return await openAndClaimWebUsbDevice(match);
  } catch (err) {
    if (!lastWebUsbError && err instanceof Error) {
      lastWebUsbError = err.message;
    }
    return null;
  }
}

async function writeChunkedWebUsb(
  bytes: Uint8Array,
  printer: PrinterDeviceConfig
): Promise<boolean> {
  const sendChunks = async (target: NonNullable<typeof activeUsbDevice>) => {
    const chunkSize = Math.min(256, Math.max(64, target.packetSize || 64));
    for (let i = 0; i < bytes.length; i += chunkSize) {
      const slice = bytes.subarray(i, i + chunkSize);
      const res = (await target.device.transferOut(
        target.endpointOut,
        slice as unknown as BufferSource
      )) as { status?: string; bytesWritten?: number } | undefined;
      if (res?.status && res.status !== 'ok') {
        if (res.status === 'stall' && target.device.clearHalt) {
          await target.device.clearHalt('out', target.endpointOut).catch(() => {});
        }
        throw new Error(`USB transfer status: ${res.status}`);
      }
    }
  };

  let target = await ensureActiveWebUsbDevice(printer);
  if (!target) return false;

  try {
    await sendChunks(target);
    return true;
  } catch (err) {
    // Reopen once on stale handle after USB replug
    activeUsbDevice = null;
    target = await ensureActiveWebUsbDevice(printer);
    if (!target) return false;
    try {
      await sendChunks(target);
      return true;
    } catch (retryErr) {
      lastWebUsbError =
        retryErr instanceof Error
          ? retryErr.message
          : err instanceof Error
          ? err.message
          : 'WebUSB transfer failed';
      return false;
    }
  }
}

async function ensureActiveSerialPort(printer: PrinterDeviceConfig): Promise<WebSerialPortLike | null> {
  if (activeSerialPort) return activeSerialPort;
  if (typeof navigator === 'undefined' || !('serial' in navigator)) return null;
  try {
    const serialNav = navigator as unknown as { serial?: { getPorts?: () => Promise<WebSerialPortLike[]> } };
    const ports = (await serialNav.serial?.getPorts?.()) || [];
    if (ports.length === 0) return null;
    const match =
      (printer.usbVendorId
        ? ports.find((p) => {
            const info = p.getInfo?.();
            return (
              info?.usbVendorId === printer.usbVendorId &&
              (!printer.usbProductId || info?.usbProductId === printer.usbProductId)
            );
          })
        : undefined) || ports[0];
    if (match) {
      activeSerialPort = match;
      return match;
    }
  } catch {
    // Serial API unavailable
  }
  return null;
}

async function writeChunkedWebSerial(
  bytes: Uint8Array,
  printer: PrinterDeviceConfig
): Promise<boolean> {
  const port = await ensureActiveSerialPort(printer);
  if (!port) return false;
  try {
    if (!port.writable) {
      try {
        await port.open({ baudRate: 9600 });
      } catch {
        await port.open({ baudRate: 19200 });
      }
      try {
        await port.setSignals?.({ dataTerminalReady: true, requestToSend: true });
      } catch {
        // Optional modem control signals
      }
    }
    if (!port.writable) return false;
    const writer = port.writable.getWriter();
    try {
      const chunkSize = 512;
      for (let i = 0; i < bytes.length; i += chunkSize) {
        await writer.write(bytes.subarray(i, i + chunkSize));
      }
    } finally {
      writer.releaseLock();
    }
    return true;
  } catch {
    activeSerialPort = null;
    return false;
  }
}

export async function pairSerialPrinter(): Promise<HardwareDiscoveryResult> {
  if (typeof navigator === 'undefined' || !('serial' in navigator)) {
    return {
      ok: false,
      connectionType: 'usb',
      message: 'Web Serial COM port picker is unavailable here. Use System Print or enter the printer name below.',
    };
  }
  try {
    const serialNav = navigator as unknown as {
      serial: {
        requestPort: () => Promise<WebSerialPortLike>;
      };
    };
    const port = await serialNav.serial.requestPort();
    activeSerialPort = port;
    const info = port.getInfo?.() || {};
    const name = info.usbProductId
      ? `Serial Thermal (${info.usbVendorId?.toString(16)}:${info.usbProductId.toString(16)})`
      : 'COM / USB-Serial Thermal Printer';
    return {
      ok: true,
      name,
      usbVendorId: info.usbVendorId,
      usbProductId: info.usbProductId,
      connectionType: 'usb',
      message: `Connected ${name} for direct ESC/POS printing.`,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Cancelled';
    return {
      ok: false,
      connectionType: 'usb',
      message: `Serial port picker closed (${msg}). Use System / Android Print to see all installed printers.`,
    };
  }
}

export async function discoverHardwarePrinter(
  connectionType: PrinterConnectionType,
  targetHint?: { usbDeviceName?: string; usbVendorId?: number; usbProductId?: number }
): Promise<HardwareDiscoveryResult> {
  if (typeof navigator === 'undefined') {
    return {
      ok: false,
      connectionType,
      message: 'Hardware detection is only available in a browser/app runtime.',
    };
  }

  try {
    // 0. Native Android / BlissOS APK USB Host discovery (UsbManager)
    if (connectionType === 'usb' && typeof window !== 'undefined' && window.TrivoxAndroidPrinter) {
      const usbList = listNativeAndroidUsbPrinters();
      if (usbList.length === 0) {
        return {
          ok: false,
          connectionType: 'usb',
          message:
            'No USB printer detected on BlissOS / Android. Check that the printer power is ON and the USB cable is plugged firmly into your laptop.',
        };
      }
      const preferred =
        (targetHint?.usbDeviceName
          ? usbList.find((u) => u.deviceName === targetHint.usbDeviceName)
          : undefined) ||
        (targetHint?.usbVendorId
          ? usbList.find(
              (u) =>
                u.vendorId === targetHint.usbVendorId &&
                (!targetHint.usbProductId || u.productId === targetHint.usbProductId)
            )
          : undefined) ||
        usbList[0];
      const permWaiter = waitForAndroidUsbPermission(12000, preferred);
      const reqJson = JSON.parse(
        window.TrivoxAndroidPrinter.requestUsbPermission(
          preferred.deviceName,
          preferred.vendorId,
          preferred.productId
        )
      ) as {
        ok?: boolean;
        granted?: boolean;
        pending?: boolean;
        deviceName?: string;
        vendorId?: number;
        productId?: number;
        displayName?: string;
        error?: string;
      };

      if (!reqJson.ok) {
        return {
          ok: false,
          connectionType: 'usb',
          message: reqJson.error || 'Could not request Android USB permission.',
        };
      }

      if (reqJson.granted) {
        return {
          ok: true,
          name: reqJson.displayName || preferred.displayName,
          usbDeviceName: reqJson.deviceName || preferred.deviceName,
          usbVendorId: reqJson.vendorId || preferred.vendorId,
          usbProductId: reqJson.productId || preferred.productId,
          connectionType: 'usb',
          message: `Connected "${reqJson.displayName || preferred.displayName}" via direct Android USB (ESC/POS + Auto-Cut)!`,
        };
      }

      if (reqJson.pending) {
        const callbackRes = await permWaiter;
        if (callbackRes?.granted) {
          const finalName =
            [callbackRes.manufacturerName, callbackRes.productName].filter(Boolean).join(' ') ||
            reqJson.displayName ||
            preferred.displayName;
          return {
            ok: true,
            name: finalName,
            usbDeviceName: callbackRes.deviceName || reqJson.deviceName || preferred.deviceName,
            usbVendorId: callbackRes.vendorId || reqJson.vendorId || preferred.vendorId,
            usbProductId: callbackRes.productId || reqJson.productId || preferred.productId,
            connectionType: 'usb',
            message: `USB permission granted! "${finalName}" is ready for 1-tap ESC/POS printing.`,
          };
        }
        return {
          ok: false,
          connectionType: 'usb',
          message:
            'Tap "OK / Allow" on the Android USB popup when prompted, then tap Pair USB again.',
        };
      }
    }

    if (connectionType === 'usb' && 'usb' in navigator) {
      const usbNav = navigator as unknown as {
        usb: {
          requestDevice: (opts: { filters: Array<Record<string, unknown>> }) => Promise<WebUsbDeviceLike>;
        };
      };
      const device = await usbNav.usb.requestDevice({ filters: [] });
      activeUsbDevice = null;
      let claimError = '';
      try {
        await openAndClaimWebUsbDevice(device);
      } catch (err) {
        claimError =
          lastWebUsbError || (err instanceof Error ? err.message : 'OS driver locked USB interface');
      }
      const name =
        [device.manufacturerName, device.productName].filter(Boolean).join(' ') ||
        'USB Thermal Printer';

      if (activeUsbDevice) {
        return {
          ok: true,
          name,
          usbVendorId: device.vendorId,
          usbProductId: device.productId,
          connectionType: 'usb',
          message: `Paired USB printer "${name}" for direct raw ESC/POS printing!`,
        };
      }

      // Check if local backend / Electron OS spooler can print directly to this printer
      let hasLocalRawSpooler = false;
      try {
        const summary = await scanAllAvailablePrinters();
        hasLocalRawSpooler = summary.candidates.some(
          (c) => c.source === 'os_spooler' || c.source === 'electron' || c.source === 'bridge'
        );
      } catch {
        hasLocalRawSpooler = false;
      }

      if (hasLocalRawSpooler) {
        return {
          ok: true,
          name,
          usbVendorId: device.vendorId,
          usbProductId: device.productId,
          connectionType: 'usb',
          message: `Detected "${name}" (via local OS spooler). Click "Save & Test Print" to verify direct output.`,
        };
      }

      return {
        ok: false,
        name,
        usbVendorId: device.vendorId,
        usbProductId: device.productId,
        connectionType: 'usb',
        message: `Detected "${name}", but browser cannot claim raw USB (${claimError}). Click "Pair Serial / COM", install the Android APK / Desktop app, or connect via Ethernet LAN (:9100).`,
      };
    }

    if (connectionType === 'bluetooth' && 'bluetooth' in navigator) {
      const btNav = navigator as unknown as {
        bluetooth: {
          requestDevice: (opts: {
            acceptAllDevices: boolean;
            optionalServices?: string[];
          }) => Promise<{
            name?: string;
            gatt?: {
              connect: () => Promise<{
                getPrimaryServices: () => Promise<
                  Array<{
                    getCharacteristics: () => Promise<
                      Array<{
                        properties: { write?: boolean; writeWithoutResponse?: boolean };
                        writeValueWithoutResponse?: (data: BufferSource) => Promise<void>;
                        writeValue?: (data: BufferSource) => Promise<void>;
                      }>
                    >;
                  }>
                >;
              }>;
            };
          }>;
        };
      };
      const device = await btNav.bluetooth.requestDevice({
        acceptAllDevices: true,
        optionalServices: [
          '000018f0-0000-1000-8000-00805f9b34fb',
          '49535343-fe7d-4ae5-8fa9-9fafd205e455',
          'e7810a71-73ae-499d-8c15-faa9aef0c3f2',
        ],
      });
      try {
        const server = await device.gatt?.connect();
        const services = (await server?.getPrimaryServices()) || [];
        for (const svc of services) {
          const chars = await svc.getCharacteristics();
          const writable = chars.find(
            (c) => c.properties.writeWithoutResponse || c.properties.write
          );
          if (writable) {
            activeBtCharacteristic = writable;
            break;
          }
        }
      } catch {
        // Some Bluetooth SPP printers pair at OS level rather than BLE GATT
      }
      const name = device.name || 'Bluetooth Thermal Printer';
      return {
        ok: true,
        name,
        connectionType: 'bluetooth',
        message: activeBtCharacteristic
          ? `Paired Bluetooth BLE printer "${name}"!`
          : `Detected Bluetooth device "${name}". Ready via System Print / SPP.`,
      };
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Cancelled';
    const iframeTip = isRunningInIframe()
      ? ' Note: Preview iframes block WebUSB/Bluetooth popups—open in a standalone tab or choose "System / Android Print" to see all printers immediately.'
      : '';
    return {
      ok: false,
      connectionType,
      message: `Hardware picker unavailable (${msg}).${iframeTip}`,
    };
  }

  return {
    ok: false,
    connectionType,
    message:
      connectionType === 'network'
        ? 'Use the LAN IP Scanner below or type your printer IP (e.g. 192.168.1.100).'
        : 'Direct browser USB/Bluetooth picker is unavailable on this browser. Choose "System / Android Print" — it automatically shows every printer installed on your PC, Mac, or Android!',
  };
}

function concatUint8Arrays(parts: Uint8Array[]): Uint8Array {
  const totalLen = parts.reduce((sum, p) => sum + p.length, 0);
  const merged = new Uint8Array(totalLen);
  let offset = 0;
  for (const p of parts) {
    merged.set(p, offset);
    offset += p.length;
  }
  return merged;
}

export async function dispatchCashDrawerKick(
  printer: PrinterDeviceConfig,
  pin: 2 | 5 = 2
): Promise<{ ok: boolean; message: string }> {
  const kickBytes = buildCashDrawerKickBytes(pin);
  const kickBase64 = uint8ArrayToBase64(kickBytes);

  if (printer.connectionType === 'usb' && typeof window !== 'undefined' && window.TrivoxAndroidPrinter) {
    try {
      const usbRes = JSON.parse(
        window.TrivoxAndroidPrinter.printUsbEscPos(
          printer.usbDeviceName || '',
          printer.usbVendorId || 0,
          printer.usbProductId || 0,
          kickBase64
        )
      ) as { ok?: boolean; error?: string; displayName?: string };
      if (usbRes.ok) {
        return { ok: true, message: `Cash drawer kicked via USB (${usbRes.displayName || printer.label})` };
      }
      return { ok: false, message: usbRes.error || 'Cash drawer USB pulse failed.' };
    } catch {
      return { ok: false, message: 'Cash drawer Android USB error.' };
    }
  }

  if (printer.connectionType === 'usb') {
    if (await writeChunkedWebUsb(kickBytes, printer)) {
      return { ok: true, message: `Cash drawer opened via WebUSB (${printer.label})` };
    }
    if (await writeChunkedWebSerial(kickBytes, printer)) {
      return { ok: true, message: `Cash drawer opened via Serial (${printer.label})` };
    }
  }

  if (
    printer.connectionType === 'network' &&
    printer.ipAddress?.trim() &&
    typeof window !== 'undefined' &&
    window.TrivoxAndroidPrinter?.printTcpEscPos
  ) {
    try {
      const tcpRes = JSON.parse(
        window.TrivoxAndroidPrinter.printTcpEscPos(
          printer.ipAddress.trim(),
          printer.port || 9100,
          kickBase64
        )
      ) as { ok?: boolean; error?: string };
      if (tcpRes.ok) {
        return {
          ok: true,
          message: `Cash drawer opened via LAN ${printer.ipAddress.trim()}:${printer.port || 9100}`,
        };
      }
    } catch {
      // Fall through
    }
  }

  if (printer.mode === 'bridge' || printer.connectionType === 'network') {
    const effectiveBridgeUrl =
      printer.connectionType === 'network' && printer.ipAddress?.trim()
        ? `http://${printer.ipAddress.trim()}:${printer.port || 9100}`
        : printer.bridgeUrl;
    try {
      const resp = await fetch('/api/print/escpos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bridgeUrl: effectiveBridgeUrl,
          ipAddress: printer.ipAddress,
          port: printer.port,
          connectionType: printer.connectionType,
          printerName: printer.printerName,
          jobType: 'cash_drawer_kick',
          content: '',
          escposBase64: kickBase64,
        }),
      });
      const json = await resp.json();
      if (json.ok && json.mode === 'hardware_bridge') {
        return { ok: true, message: `Cash drawer kicked on ${printer.label}` };
      }
    } catch {
      // No local bridge
    }
  }

  return {
    ok: false,
    message:
      'Connect a thermal printer (USB or Ethernet LAN :9100) with an RJ11 cash drawer cable to trigger drawer kick.',
  };
}

export async function dispatchThermalPrintJob(
  printer: PrinterDeviceConfig,
  jobType:
    | 'customer_receipt'
    | 'kitchen_kot'
    | 'shift_z_report'
    | 'delivery_report'
    | 'delivery_slip'
    | 'rider_cod_settlement'
    | 'rider_manifest'
    | 'day_preview_report'
    | 'inventory_reorder'
    | 'test_print',
  textPayload: string,
  structuredReceipt?: StructuredReceiptPrintData,
  options?: { openCashDrawer?: boolean; drawerPin?: 2 | 5 }
): Promise<{ ok: boolean; modeUsed: string; message: string }> {
  playPosBeep('print');
  lastAndroidUsbError = '';

  const paperWidth = printer.paperWidth || '80mm';
  const compatMode: EscPosCompatMode = isLegacyEscPosPrinter(
    printer.printerName || printer.label,
    printer.escposCompat
  )
    ? 'legacy_safe'
    : 'standard';
  const resolvedTextSize: ReceiptTextSize | undefined =
    structuredReceipt?.textSize ?? printer.receiptTextSize;
  const resolvedUseFontB = structuredReceipt?.useFontB ?? printer.useFontB;
  const enrichedStructured = structuredReceipt
    ? {
        ...structuredReceipt,
        textSize: resolvedTextSize,
        useFontB: resolvedUseFontB,
      }
    : undefined;
  const customQrRasterBytes =
    enrichedStructured &&
    enrichedStructured.showQr !== false &&
    enrichedStructured.shop.customBillQrImageDataUrl
      ? await buildCustomQrEscPosRasterBytes(
          enrichedStructured.shop.customBillQrImageDataUrl,
          paperWidth
        )
      : null;

  const baseEscPosBytes = enrichedStructured
    ? buildStructuredCustomerReceiptEscPosBytes(
        enrichedStructured,
        paperWidth,
        printer.escposColumns,
        resolvedTextSize,
        resolvedUseFontB,
        compatMode,
        customQrRasterBytes
      )
    : buildEscPosPayloadBytes(textPayload, compatMode);

  const parts: Uint8Array[] = [];
  if (
    structuredReceipt &&
    structuredReceipt.shop.showLogoOnReceipt !== false &&
    structuredReceipt.shop.logoDataUrl
  ) {
    const logoMaxDots = paperWidth === '58mm' ? 184 : 240;
    const logoRaster = await buildLogoEscPosRasterBytes(
      structuredReceipt.shop.logoDataUrl,
      logoMaxDots,
      110
    );
    if (logoRaster && baseEscPosBytes.length >= 2) {
      parts.push(baseEscPosBytes.subarray(0, 2), logoRaster, baseEscPosBytes.subarray(2));
    } else {
      parts.push(baseEscPosBytes);
    }
  } else {
    parts.push(baseEscPosBytes);
  }

  if (options?.openCashDrawer) {
    parts.push(buildCashDrawerKickBytes(options.drawerPin ?? 2));
  }

  const escPosBytes = parts.length === 1 ? parts[0] : concatUint8Arrays(parts);
  const escPosBase64 = uint8ArrayToBase64(escPosBytes);

  // 1. Electron silent print for non-USB system queues (USB tries direct WebUSB/Serial first, then Electron raw spooler)
  if (
    window.butterElectron?.isDesktop &&
    printer.connectionType !== 'usb' &&
    printer.connectionType !== 'network' &&
    printer.printerName
  ) {
    const res = await window.butterElectron.silentPrint({
      printerName: printer.printerName,
      jobType,
      connectionType: printer.connectionType,
      mode: printer.mode,
      escposBase64: escPosBase64,
    });
    if (res.ok) {
      return {
        ok: true,
        modeUsed: 'electron_silent',
        message: `Printed silently to ${res.target || printer.printerName}`,
      };
    }
  }

  // 1b. Native Android / BlissOS APK Direct USB (UsbManager raw ESC/POS + Barcode + QR + Auto-Cut)
  if (printer.connectionType === 'usb' && typeof window !== 'undefined' && window.TrivoxAndroidPrinter) {
    const tryNativeUsbPrint = () => {
      try {
        return JSON.parse(
          window.TrivoxAndroidPrinter!.printUsbEscPos(
            printer.usbDeviceName || '',
            printer.usbVendorId || 0,
            printer.usbProductId || 0,
            escPosBase64
          )
        ) as {
          ok?: boolean;
          needsPermission?: boolean;
          displayName?: string;
          bytesSent?: number;
          error?: string;
        };
      } catch {
        return { ok: false, error: 'Android USB print bridge error.' };
      }
    };

    const permWaiter = waitForAndroidUsbPermission(12000, {
      deviceName: printer.usbDeviceName,
      vendorId: printer.usbVendorId,
      productId: printer.usbProductId,
    });
    let usbRes = tryNativeUsbPrint();
    if (usbRes.needsPermission) {
      const permRes = await permWaiter;
      if (permRes?.granted) {
        usbRes = tryNativeUsbPrint();
      }
    }

    if (usbRes.ok) {
      return {
        ok: true,
        modeUsed: 'android_usb_raw',
        message: `Printed directly over USB to ${usbRes.displayName || printer.label} (${usbRes.bytesSent || 0} bytes)`,
      };
    }

    // Native USB route failed (permission denied / device busy / not ready).
    // Remember why and keep trying every other local route below so a print
    // still happens instead of giving up — local printing always wins.
    lastAndroidUsbError =
      usbRes.error || 'USB printer not ready. Check USB cable, power, and USB permission.';
  }

  // 2. Direct paired WebUSB printer (supports multi-interface CDC-ACM & page reload recovery)
  if (printer.connectionType === 'usb') {
    if (await writeChunkedWebUsb(escPosBytes, printer)) {
      return {
        ok: true,
        modeUsed: 'webusb_raw',
        message: `Sent raw ESC/POS directly to USB printer (${printer.label})`,
      };
    }
    // 3. Direct paired WebSerial COM printer
    if (await writeChunkedWebSerial(escPosBytes, printer)) {
      return {
        ok: true,
        modeUsed: 'webserial_raw',
        message: `Sent raw ESC/POS over Serial port (${printer.label})`,
      };
    }
    // 3b. Electron desktop raw USB/OS spooler fallback
    if (window.butterElectron?.isDesktop) {
      const elRes = await window.butterElectron.silentPrint({
        printerName: printer.printerName,
        jobType,
        connectionType: printer.connectionType,
        mode: printer.mode,
        escposBase64: escPosBase64,
      });
      if (elRes.ok) {
        return {
          ok: true,
          modeUsed: 'electron_usb_raw',
          message: `Printed directly via OS USB spooler (${elRes.target || printer.label})`,
        };
      }
    }
  }

  // 4. Direct paired Bluetooth BLE GATT printer
  if (printer.connectionType === 'bluetooth' && activeBtCharacteristic) {
    try {
      const chunkSize = 180;
      for (let i = 0; i < escPosBytes.length; i += chunkSize) {
        const slice = escPosBytes.slice(i, i + chunkSize) as unknown as BufferSource;
        if (activeBtCharacteristic.writeValueWithoutResponse) {
          await activeBtCharacteristic.writeValueWithoutResponse(slice);
        } else if (activeBtCharacteristic.writeValue) {
          await activeBtCharacteristic.writeValue(slice);
        }
      }
      return {
        ok: true,
        modeUsed: 'bluetooth_raw',
        message: `Printed via Bluetooth to ${printer.label}`,
      };
    } catch {
      // Fall through
    }
  }

  // 5. Raw TCP Socket (:9100), Local USB/OS Raw Spooler, or Local ESC/POS Print Bridge
  const shouldTryServerBridge =
    printer.mode === 'bridge' ||
    printer.connectionType === 'network' ||
    printer.connectionType === 'usb' ||
    (printer.connectionType === 'system' && !isUnconfiguredPlaceholderPrinter(printer));

  if (shouldTryServerBridge) {
    const effectiveBridgeUrl =
      printer.connectionType === 'network' && printer.ipAddress?.trim()
        ? `http://${printer.ipAddress.trim()}:${printer.port || 9100}`
        : printer.bridgeUrl;

    if (
      printer.connectionType === 'network' &&
      printer.ipAddress?.trim() &&
      typeof window !== 'undefined' &&
      window.TrivoxAndroidPrinter?.printTcpEscPos
    ) {
      try {
        const tcpRes = JSON.parse(
          window.TrivoxAndroidPrinter.printTcpEscPos(
            printer.ipAddress.trim(),
            printer.port || 9100,
            escPosBase64
          )
        ) as { ok?: boolean; error?: string };
        if (tcpRes.ok) {
          return {
            ok: true,
            modeUsed: 'android_tcp_raw',
            message: `Printed via Wi-Fi / LAN TCP to ${printer.ipAddress.trim()}:${printer.port || 9100}`,
          };
        }
      } catch {
        // Fall through to HTTP bridge / OS print
      }
    }

    try {
      const resp = await fetch('/api/print/escpos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bridgeUrl: effectiveBridgeUrl,
          ipAddress: printer.ipAddress,
          port: printer.port,
          connectionType: printer.connectionType,
          printerName: printer.printerName,
          jobType,
          content: textPayload,
          escposBase64: escPosBase64,
        }),
      });
      const json = (await resp.json()) as {
        ok?: boolean;
        mode?: string;
        targetBridge?: string;
        message?: string;
      };
      if (json.ok && json.mode === 'hardware_bridge') {
        return {
          ok: true,
          modeUsed: 'hardware_bridge',
          message: `Printed directly via ESC/POS on ${printer.label} (${json.targetBridge || printer.printerName})`,
        };
      }
    } catch {
      // Fall through below
    }
  }

  // Guard: Do NOT silently open a PDF/browser print dialog when direct USB or explicit LAN printing was requested
  if (printer.connectionType === 'usb') {
    return {
      ok: false,
      modeUsed: 'usb_error',
      message:
        lastAndroidUsbError ||
        lastWebUsbError ||
        'USB printer is detected by your OS, but browser cannot write directly to it. Click Printers -> Pair Serial / COM, use the Android APK / Desktop app, or switch to System / OS mode.',
    };
  }

  if (printer.connectionType === 'network' && printer.ipAddress?.trim()) {
    return {
      ok: false,
      modeUsed: 'network_error',
      message: `Could not reach LAN printer at ${printer.ipAddress.trim()}:${printer.port || 9100}. Check the Ethernet cable, printer IP, and port 9100.`,
    };
  }

  // 6. Reliable System / OS / Android Print Dialog (for System Print mode)
  if (await triggerCleanThermalBrowserPrint(textPayload, paperWidth, enrichedStructured)) {
    return {
      ok: true,
      modeUsed: 'browser_print',
      message: `Opened ${paperWidth} print dialog for ${printer.label} (select your installed printer)`,
    };
  }

  return {
    ok: false,
    modeUsed: 'none',
    message: 'Printing is unavailable in this environment.',
  };
}

export const PRINT_STATION_STORAGE_KEY = 'trivox_pos_print_station_v1';

function detectDefaultStationRole(): 'counter_host' | 'mobile_client' {
  if (typeof window === 'undefined') return 'counter_host';
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const looksMobilePhone =
    window.innerWidth < 768 || (/Android|iPhone/i.test(ua) && window.innerWidth < 820);
  return looksMobilePhone ? 'mobile_client' : 'counter_host';
}

function getOrCreateStationDeviceId(): string {
  if (typeof window === 'undefined') return `dev_${Date.now()}`;
  const key = 'trivox_pos_station_device_id';
  const existing = window.localStorage.getItem(key);
  if (existing && existing.trim()) return existing.trim();
  const created = `DEV-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
  window.localStorage.setItem(key, created);
  return created;
}

export function loadDevicePrintStationConfig(): import('../types/pos').PrintStationConfig {
  const defaultRole = detectDefaultStationRole();
  const deviceId = getOrCreateStationDeviceId();
  const defaultName =
    defaultRole === 'counter_host' ? 'Counter Tablet (Main)' : 'Mobile Order Terminal';
  if (typeof window === 'undefined') {
    return {
      deviceId,
      deviceName: defaultName,
      role: defaultRole,
      autoPrintRemoteBills: true,
      autoPrintRemoteKots: true,
      autoRoutePrintsToCounter: true,
    };
  }
  try {
    const raw = window.localStorage.getItem(PRINT_STATION_STORAGE_KEY);
    if (!raw) {
      const fresh = {
        deviceId,
        deviceName: defaultName,
        role: defaultRole,
        autoPrintRemoteBills: true,
        autoPrintRemoteKots: true,
        autoRoutePrintsToCounter: true,
      };
      window.localStorage.setItem(PRINT_STATION_STORAGE_KEY, JSON.stringify(fresh));
      return fresh;
    }
    const parsed = JSON.parse(raw) as Partial<import('../types/pos').PrintStationConfig>;
    const role = parsed.role === 'mobile_client' || parsed.role === 'counter_host' ? parsed.role : defaultRole;
    return {
      deviceId: parsed.deviceId || deviceId,
      deviceName: parsed.deviceName || (role === 'counter_host' ? 'Counter Tablet (Main)' : 'Mobile Order Terminal'),
      role,
      autoPrintRemoteBills: parsed.autoPrintRemoteBills !== false,
      autoPrintRemoteKots: parsed.autoPrintRemoteKots !== false,
      autoRoutePrintsToCounter: parsed.autoRoutePrintsToCounter !== false,
    };
  } catch {
    return {
      deviceId,
      deviceName: defaultName,
      role: defaultRole,
      autoPrintRemoteBills: true,
      autoPrintRemoteKots: true,
      autoRoutePrintsToCounter: true,
    };
  }
}

export function saveDevicePrintStationConfig(cfg: import('../types/pos').PrintStationConfig): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PRINT_STATION_STORAGE_KEY, JSON.stringify(cfg));
  } catch {
    // Ignore storage quota error
  }
}

