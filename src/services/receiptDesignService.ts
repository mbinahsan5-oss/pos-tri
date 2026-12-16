import type {
  ReceiptAlign,
  ReceiptDesign,
  ReceiptDividerStyle,
  ReceiptLogoSize,
  ReceiptTemplateStyle,
  ShopConfig,
} from '../types/pos';

/** Fully-resolved bill design — every option has a concrete value. */
export interface ResolvedReceiptDesign {
  template: ReceiptTemplateStyle;
  divider: ReceiptDividerStyle;
  headerAlign: ReceiptAlign;
  footerAlign: ReceiptAlign;
  logoSize: ReceiptLogoSize;
  showLogo: boolean;
  showShopName: boolean;
  showContact: boolean;
  showHeaderNote: boolean;
  showToken: boolean;
  showOrderMeta: boolean;
  showItemHeader: boolean;
  showSummaryDetail: boolean;
  showPayment: boolean;
  showQr: boolean;
  showBarcode: boolean;
  showThankYou: boolean;
  thankYouText: string;
  showPartnerLine: boolean;
  showShopIdLine: boolean;
}

export const DEFAULT_THANK_YOU_TEXT = 'Thank you for your visit!';

export const DEFAULT_RECEIPT_DESIGN: ResolvedReceiptDesign = {
  template: 'classic',
  divider: 'solid',
  headerAlign: 'center',
  footerAlign: 'center',
  logoSize: 'md',
  showLogo: true,
  showShopName: true,
  showContact: true,
  showHeaderNote: true,
  showToken: true,
  showOrderMeta: true,
  showItemHeader: true,
  showSummaryDetail: true,
  showPayment: true,
  showQr: true,
  showBarcode: true,
  showThankYou: false,
  thankYouText: DEFAULT_THANK_YOU_TEXT,
  showPartnerLine: true,
  showShopIdLine: true,
};

export interface ReceiptFallbackToggles {
  showQr?: boolean;
  showBarcode?: boolean;
}

/**
 * Merge a shop's stored design over the classic defaults.
 * QR/barcode fall back to the printer settings toggles when the design has no
 * explicit value, so older shops keep behaving exactly as before.
 */
export function resolveReceiptDesign(
  shop: ShopConfig | undefined | null,
  fallback?: ReceiptFallbackToggles
): ResolvedReceiptDesign {
  const d: ReceiptDesign = shop?.receiptDesign || {};
  return {
    template: d.template ?? DEFAULT_RECEIPT_DESIGN.template,
    divider: d.divider ?? DEFAULT_RECEIPT_DESIGN.divider,
    headerAlign: d.headerAlign ?? DEFAULT_RECEIPT_DESIGN.headerAlign,
    footerAlign: d.footerAlign ?? DEFAULT_RECEIPT_DESIGN.footerAlign,
    logoSize: d.logoSize ?? DEFAULT_RECEIPT_DESIGN.logoSize,
    showLogo: d.showLogo ?? shop?.showLogoOnReceipt ?? DEFAULT_RECEIPT_DESIGN.showLogo,
    showShopName: d.showShopName ?? DEFAULT_RECEIPT_DESIGN.showShopName,
    showContact: d.showContact ?? DEFAULT_RECEIPT_DESIGN.showContact,
    showHeaderNote: d.showHeaderNote ?? DEFAULT_RECEIPT_DESIGN.showHeaderNote,
    showToken: d.showToken ?? DEFAULT_RECEIPT_DESIGN.showToken,
    showOrderMeta: d.showOrderMeta ?? DEFAULT_RECEIPT_DESIGN.showOrderMeta,
    showItemHeader: d.showItemHeader ?? DEFAULT_RECEIPT_DESIGN.showItemHeader,
    showSummaryDetail: d.showSummaryDetail ?? DEFAULT_RECEIPT_DESIGN.showSummaryDetail,
    showPayment: d.showPayment ?? DEFAULT_RECEIPT_DESIGN.showPayment,
    showQr: d.showQr ?? fallback?.showQr ?? DEFAULT_RECEIPT_DESIGN.showQr,
    showBarcode: d.showBarcode ?? fallback?.showBarcode ?? DEFAULT_RECEIPT_DESIGN.showBarcode,
    showThankYou: d.showThankYou ?? DEFAULT_RECEIPT_DESIGN.showThankYou,
    thankYouText:
      (d.thankYouText ?? '').trim() || shop?.receiptFooter?.trim() || DEFAULT_THANK_YOU_TEXT,
    showPartnerLine: d.showPartnerLine ?? DEFAULT_RECEIPT_DESIGN.showPartnerLine,
    showShopIdLine: d.showShopIdLine ?? DEFAULT_RECEIPT_DESIGN.showShopIdLine,
  };
}

/**
 * QR / barcode visibility for one print job.
 * Precedence: explicit per-job toggle → shop design → printer settings → on.
 */
export function effectiveReceiptToggles(
  shop: ShopConfig | undefined | null,
  printers?: { showQrOnReceipt?: boolean; showBarcodeOnReceipt?: boolean }
): { showQr: boolean; showBarcode: boolean } {
  const d = shop?.receiptDesign || {};
  return {
    showQr: d.showQr ?? printers?.showQrOnReceipt ?? DEFAULT_RECEIPT_DESIGN.showQr,
    showBarcode:
      d.showBarcode ?? printers?.showBarcodeOnReceipt ?? DEFAULT_RECEIPT_DESIGN.showBarcode,
  };
}

const DIVIDER_CHARS: Record<ReceiptDividerStyle, string> = {
  solid: '=',
  dashed: '-',
  stars: '*',
  blocks: '#',
  dots: '.',
  none: '',
};

/**
 * Character run used for ordinary section dividers.
 * The minimal template drops divider lines entirely for a clean look.
 */
export function receiptSectionDivider(design: ResolvedReceiptDesign, columns: number): string {
  if (design.template === 'minimal' || design.divider === 'none') return '';
  const ch = DIVIDER_CHARS[design.divider] || '=';
  return ch.repeat(Math.max(4, columns));
}

/** Emphasis band (around GRAND TOTAL / token). */
export function receiptBandDivider(design: ResolvedReceiptDesign, columns: number): string {
  const cols = Math.max(4, columns);
  if (design.template === 'minimal') return '';
  if (design.template === 'bold') return '#'.repeat(cols);
  if (design.template === 'modern') {
    const ch = design.divider === 'none' ? '-' : DIVIDER_CHARS[design.divider] || '-';
    return (ch === '-' ? '-' : ch).repeat(cols);
  }
  return '='.repeat(cols);
}

export function receiptAlignMode(align: ReceiptAlign): 0 | 1 | 2 {
  return align === 'left' ? 0 : align === 'right' ? 2 : 1;
}

export function receiptAlignClass(align: ReceiptAlign): string {
  return align === 'left' ? 'text-left' : align === 'right' ? 'text-right' : 'text-center';
}

export function receiptLogoPixelHeight(size: ReceiptLogoSize): number {
  return size === 'sm' ? 30 : size === 'lg' ? 62 : 46;
}

export const RECEIPT_TEMPLATE_META: Array<{
  id: ReceiptTemplateStyle;
  label: string;
  hint: string;
}> = [
  { id: 'classic', label: 'Classic', hint: 'Double rules & boxed grand total' },
  { id: 'modern', label: 'Modern', hint: 'Single rules, airy header' },
  { id: 'minimal', label: 'Minimal', hint: 'No rules, just clean spacing' },
  { id: 'bold', label: 'Bold', hint: 'Heavy blocks & solid grand total' },
];

export const RECEIPT_DIVIDER_META: Array<{ id: ReceiptDividerStyle; label: string; sample: string }> =
  [
    { id: 'solid', label: 'Solid', sample: '============' },
    { id: 'dashed', label: 'Dashed', sample: '------------' },
    { id: 'stars', label: 'Stars', sample: '************' },
    { id: 'blocks', label: 'Blocks', sample: '############' },
    { id: 'dots', label: 'Dots', sample: '............' },
    { id: 'none', label: 'None', sample: '            ' },
  ];

export const RECEIPT_ALIGN_META: Array<{ id: ReceiptAlign; label: string }> = [
  { id: 'left', label: 'Left' },
  { id: 'center', label: 'Center' },
  { id: 'right', label: 'Right' },
];

/** Toggle rows shown in the Bill Design Studio. */
export const RECEIPT_TOGGLE_META: Array<{
  key: keyof ResolvedReceiptDesign;
  label: string;
  hint: string;
}> = [
  { key: 'showLogo', label: 'Shop logo', hint: 'Brand mark at the top of the bill' },
  { key: 'showShopName', label: 'Shop name', hint: 'Large store title line' },
  { key: 'showContact', label: 'Contact block', hint: 'Branch, address, phone, website, NTN' },
  { key: 'showHeaderNote', label: 'Header note', hint: 'Your custom receipt header text' },
  { key: 'showToken', label: 'Token number', hint: 'Large TOKEN # badge for the kitchen' },
  { key: 'showOrderMeta', label: 'Order details', hint: 'INV, type, table, cashier, guest, note' },
  { key: 'showItemHeader', label: 'Item table header', hint: 'ITEM / QTY / RATE / AMOUNT row' },
  {
    key: 'showSummaryDetail',
    label: 'Tax & charges rows',
    hint: 'Subtotal, discount, service, delivery, tip, tax',
  },
  { key: 'showPayment', label: 'Payment block', hint: 'Paid method, change returned, loyalty' },
  { key: 'showBarcode', label: 'Barcode', hint: 'Scannable Code-128 / Code-39 of the order' },
  { key: 'showQr', label: 'QR code', hint: 'Website / custom QR with caption' },
  { key: 'showThankYou', label: 'Thank-you line', hint: 'Closing courtesy message' },
  { key: 'showPartnerLine', label: 'Partner line', hint: 'POS partner domain footer' },
  { key: 'showShopIdLine', label: 'Shop ID line', hint: 'Tenant ID footer for support' },
];

/** Build a partial design patch from the studio toggle set. */
export function patchReceiptDesign(
  current: ReceiptDesign | undefined,
  patch: Partial<ReceiptDesign>
): ReceiptDesign {
  return { ...(current || {}), ...patch };
}
