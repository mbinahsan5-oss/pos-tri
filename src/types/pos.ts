export type StaffRole = 'owner' | 'cashier' | 'waiter' | 'kitchen';

export type TaxMode = 'inclusive' | 'exclusive';

export type OrderType = 'dine_in' | 'takeaway' | 'delivery';

export type OrderStatus = 'open' | 'settled' | 'held' | 'voided';

export type KdsStatus = 'queued' | 'cooking' | 'ready' | 'served';

export type KotStation = 'hot_kitchen' | 'bar_cafe' | 'dessert';

export type PaymentMethod = 'cash' | 'card' | 'raast' | 'jazzcash' | 'easypaisa' | 'bank';

export type ExpenseCategory = 'Raw Materials' | 'Gas/Fuel' | 'Packaging' | 'Staff' | 'Utilities';

export type TableStatus = 'available' | 'occupied' | 'prebill';

export type ShopBusinessType = 'restaurant' | 'mart_grocery';

export type ProductUnit = 'pcs' | 'kg' | 'g' | 'ltr' | 'pack' | 'box';

export type NavTab =
  | 'pos'
  | 'tables'
  | 'kds'
  | 'orders'
  | 'inventory'
  | 'shift_expenses'
  | 'customers'
  | 'printers'
  | 'backups'
  | 'settings';

export type WebsiteAccentColor = 'blue' | 'emerald' | 'amber' | 'rose' | 'slate';

export type ShopLicensePlan = 'standard' | 'pro_website' | 'enterprise';

export interface ShopLicenseState {
  keyHash: string;
  keyPreview: string;
  shopId: string;
  plan: ShopLicensePlan;
  status: 'active' | 'revoked' | 'suspended';
  expiresAt: string; // YYYY-MM-DD
  activatedAt: string;
  lastCheckedAt?: string;
}

export interface ShopConfig {
  shop_id: string;
  name: string;
  tagline?: string;
  branch: string;
  city: string;
  address: string;
  phone: string;
  email?: string;
  website?: string;
  billPartnerDomain?: string;
  ntnTaxId: string;
  logoDataUrl?: string;
  showLogoOnReceipt?: boolean;
  currency: string;
  taxRate: number;
  taxMode: TaxMode;
  serviceChargePercent?: number;
  deliveryFee?: number;
  receiptHeader: string;
  receiptFooter: string;
  autoLockMinutes: number;
  requirePinOnStaffTap?: boolean;
  hideQuickLoginOnLock?: boolean;
  loyaltyEarnRate: number; // points per 100 currency units
  loyaltyPointValue: number; // currency value per 1 point
  businessType?: ShopBusinessType;
  websitePublished?: boolean;
  websiteSlug?: string;
  websiteHeadline?: string;
  websiteAccent?: WebsiteAccentColor;
  websiteCustomDomain?: string;
  websiteWhatsapp?: string;
  websiteAllowTakeaway?: boolean;
  websiteAllowDelivery?: boolean;
  cloudOwnerEmail?: string;
  customBillQrValue?: string;
  customBillQrLabel?: string;
  license?: ShopLicenseState;
  createdAt: string;
}

export interface StaffUser {
  id: string;
  name: string;
  username: string;
  password: string;
  pin: string;
  role: StaffRole;
  active: boolean;
}

export interface Category {
  id: string;
  name: string;
  kotStation: KotStation;
  sortOrder: number;
}

export interface MenuVariant {
  id: string;
  name: string;
  priceOverride: number;
}

export interface MenuModifier {
  id: string;
  name: string;
  priceDelta: number;
}

export interface MenuItem {
  id: string;
  categoryId: string;
  name: string;
  sku: string;
  barcode?: string;
  price: number;
  costPrice?: number;
  unit?: ProductUnit;
  allowDecimalQty?: boolean;
  expiryDate?: string;
  imageUrl?: string;
  iconKey?:
    | 'burger'
    | 'pizza'
    | 'coffee'
    | 'fries'
    | 'chicken'
    | 'dessert'
    | 'drink'
    | 'wrap'
    | 'grocery'
    | 'dairy'
    | 'produce'
    | 'bakery'
    | 'pantry'
    | 'household';
  isFavorite?: boolean;
  trackStock: boolean;
  stockQty: number;
  lowStockThreshold: number;
  available: boolean;
  variants: MenuVariant[];
  modifiers: MenuModifier[];
}

export interface DiscountRule {
  type: 'percent' | 'fixed';
  value: number;
  reason?: string;
}

export interface OrderItem {
  lineId: string;
  menuItemId: string;
  name: string;
  categoryId: string;
  kotStation: KotStation;
  quantity: number;
  unitPrice: number;
  variantName?: string;
  modifiers: MenuModifier[];
  kitchenNote?: string;
  itemDiscount?: DiscountRule;
  kdsChecked?: boolean;
}

export interface PaymentSplit {
  id: string;
  method: PaymentMethod;
  amount: number;
  reference?: string;
}

export interface DeliveryInfo {
  customerName: string;
  phone: string;
  address: string;
  riderName: string;
}

export interface Order {
  id: string;
  shop_id: string;
  orderNumber: string;
  tokenNumber: number;
  orderType: OrderType;
  tableId?: string;
  tableName?: string;
  guestCount?: number;
  orderNote?: string;
  status: OrderStatus;
  items: OrderItem[];
  billDiscount?: DiscountRule;
  subtotal: number;
  discountTotal: number;
  serviceChargeAmount?: number;
  deliveryFeeAmount?: number;
  tipAmount?: number;
  taxTotal: number;
  grandTotal: number;
  payments: PaymentSplit[];
  paidTotal: number;
  changeDue: number;
  loyaltyPointsEarned: number;
  loyaltyPointsRedeemed: number;
  loyaltyDiscountAmount: number;
  customerId?: string;
  customerPhone?: string;
  customerName?: string;
  deliveryInfo?: DeliveryInfo;
  createdByUserId: string;
  createdByName: string;
  settledByUserId?: string;
  settledByName?: string;
  createdAt: string;
  settledAt?: string;
  kotSentAt?: string;
  voidReason?: string;
}

export interface FloorTable {
  id: string;
  name: string;
  zone: 'Main Hall' | 'Patio' | 'VIP Lounge';
  seats: number;
  status: TableStatus;
  activeOrderId?: string;
  occupiedSince?: string;
}

export interface KdsTicket {
  id: string;
  orderId: string;
  orderNumber: string;
  tokenNumber: number;
  orderType: OrderType;
  tableName?: string;
  waiterName: string;
  station: KotStation;
  status: KdsStatus;
  items: OrderItem[];
  createdAt: string;
  startedAt?: string;
  readyAt?: string;
  servedAt?: string;
}

export interface ShiftSession {
  id: string;
  openedByUserId: string;
  openedByName: string;
  openedAt: string;
  openingFloat: number;
  cashPayouts: number;
  closedAt?: string;
  closedByName?: string;
  countedCash?: number;
  expectedCash?: number;
  variance?: number;
  status: 'open' | 'closed';
}

export interface ExpenseEntry {
  id: string;
  category: ExpenseCategory;
  description: string;
  amount: number;
  paidFromDrawer: boolean;
  recordedBy: string;
  createdAt: string;
}

export interface CustomerProfile {
  id: string;
  name: string;
  phone: string;
  orderCount: number;
  totalSpend: number;
  loyaltyPoints: number;
  lastVisitAt: string;
}

export type PrinterConnectionType = 'system' | 'usb' | 'bluetooth' | 'network';

export type ReceiptTextSize = 'compact' | 'standard' | 'large';

export type EscPosCompatMode = 'standard' | 'legacy_safe';

export interface PrinterDeviceConfig {
  id: 'customer' | 'kot';
  label: string;
  paperWidth: '80mm' | '58mm';
  escposColumns?: 32 | 42 | 48;
  receiptTextSize?: ReceiptTextSize;
  useFontB?: boolean;
  escposCompat?: EscPosCompatMode;
  mode: 'browser' | 'bridge';
  connectionType?: PrinterConnectionType;
  ipAddress?: string;
  port?: number;
  bridgeUrl: string;
  printerName: string;
  usbDeviceName?: string;
  usbVendorId?: number;
  usbProductId?: number;
  autoPrintOnAction: boolean;
  copies: number;
}

export interface SavedPrinterProfile {
  id: string;
  label: string;
  role: 'customer' | 'kot';
  connectionType: PrinterConnectionType;
  paperWidth: '80mm' | '58mm';
  escposColumns?: 32 | 42 | 48;
  receiptTextSize?: ReceiptTextSize;
  useFontB?: boolean;
  escposCompat?: EscPosCompatMode;
  mode: 'browser' | 'bridge';
  printerName: string;
  bridgeUrl: string;
  ipAddress?: string;
  port?: number;
  usbDeviceName?: string;
  usbVendorId?: number;
  usbProductId?: number;
  autoPrintOnAction: boolean;
  addedAt: string;
}

export interface CashDrawerConfig {
  enabled: boolean;
  pin: 2 | 5;
  openOnCashSettlement: boolean;
  openOnAllSettlements: boolean;
}

export interface PrinterSettings {
  customerPrinter: PrinterDeviceConfig;
  kotPrinter: PrinterDeviceConfig;
  savedPrinters?: SavedPrinterProfile[];
  cashDrawer?: CashDrawerConfig;
  splitKotByCategory: boolean;
  showQrOnReceipt: boolean;
  showBarcodeOnReceipt?: boolean;
  receiptTextSize?: ReceiptTextSize;
}

export interface AuditLogEntry {
  id: string;
  timestamp: string;
  user_id: string;
  user_name: string;
  role: StaffRole;
  action:
    | 'USER_LOGIN'
    | 'ORDER_KOT_SENT'
    | 'ORDER_SETTLED'
    | 'ORDER_HELD'
    | 'ITEM_VOIDED'
    | 'ORDER_VOIDED'
    | 'DISCOUNT_APPLIED'
    | 'TABLE_TRANSFERRED'
    | 'TABLE_MERGED'
    | 'STOCK_RESTOCKED'
    | 'EXPENSE_LOGGED'
    | 'SHIFT_OPENED'
    | 'SHIFT_CLOSED'
    | 'BACKUP_EXPORTED'
    | 'BACKUP_RESTORED'
    | 'CLOUD_SYNC_PUSH'
    | 'CLOUD_SYNC_PULL'
    | 'SETTINGS_UPDATED'
    | 'STAFF_CREATED'
    | 'STAFF_UPDATED'
    | 'STAFF_DELETED'
    | 'LICENSE_ACTIVATED'
    | 'LICENSE_REVOKED';
  details: string;
}

export interface CloudSyncConfig {
  provider: 'builtin_server' | 'supabase' | 'custom_rest';
  endpointUrl: string;
  apiKey: string;
  autoSyncOnSettlement: boolean;
  lastSyncedAt?: string;
}

export type AutoBackupTriggerReason =
  | 'settlement'
  | 'shift_close'
  | 'scheduled'
  | 'manual'
  | 'pre_restore';

export interface AutoBackupSettings {
  enabled: boolean;
  intervalMinutes: 0 | 1 | 5 | 15 | 30 | 60;
  backupOnSettlement: boolean;
  backupOnShiftClose: boolean;
  maxLocalSnapshots: number;
  lastAutoBackupAt?: string;
  lastAutoBackupReason?: AutoBackupTriggerReason;
  lastAutoBackupChecksum?: string;
}

export interface AutoBackupSnapshotRecord {
  id: string;
  shopId: string;
  createdAt: string;
  reason: AutoBackupTriggerReason;
  label: string;
  ordersCount: number;
  settledRevenue: number;
  checksum: string;
  sizeBytes: number;
  envelope: BackupEnvelope;
}

export interface CloudBackupSnapshotMeta {
  backupId: string;
  shopId: string;
  ownerUid: string;
  ownerEmail: string;
  shopName: string;
  branch: string;
  reason: AutoBackupTriggerReason;
  checksum: string;
  ordersCount: number;
  settledRevenue: number;
  netProfit: number;
  exportedAt: string;
}

export interface ShopDatabase {
  shop: ShopConfig;
  users: StaffUser[];
  categories: Category[];
  menuItems: MenuItem[];
  tables: FloorTable[];
  orders: Order[];
  kdsTickets: KdsTicket[];
  shifts: ShiftSession[];
  expenses: ExpenseEntry[];
  customers: CustomerProfile[];
  printers: PrinterSettings;
  auditLogs: AuditLogEntry[];
  cloudSync: CloudSyncConfig;
  autoBackup?: AutoBackupSettings;
  nextTokenNumber: number;
  nextOrderSeq: number;
}

export interface BackupEnvelope {
  schema_version: string;
  shop_id: string;
  shop_name: string;
  exported_at: string;
  checksum: string;
  data: ShopDatabase;
}

export interface DiskAutoBackupStatus {
  linked: boolean;
  folderName?: string;
  lastWrittenAt?: string;
  lastFiles: string[];
  supported: boolean;
}
