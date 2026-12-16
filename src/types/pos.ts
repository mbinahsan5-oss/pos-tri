export type StaffRole = 'owner' | 'cashier' | 'waiter' | 'kitchen';

export type TaxMode = 'inclusive' | 'exclusive';

export type OrderType = 'dine_in' | 'takeaway' | 'delivery';

export type OrderStatus = 'open' | 'settled' | 'held' | 'voided' | 'refunded';

export type KdsStatus = 'queued' | 'cooking' | 'ready' | 'served';

export type KotStation = 'hot_kitchen' | 'bar_cafe' | 'dessert';

export type PaymentMethod = 'cash' | 'card' | 'raast' | 'jazzcash' | 'easypaisa' | 'bank';

export type ExpenseCategory = 'Raw Materials' | 'Gas/Fuel' | 'Packaging' | 'Staff' | 'Utilities';

export type TableStatus = 'available' | 'occupied' | 'prebill' | 'reserved' | 'cleaning';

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

export interface DeliveryRiderProfile {
  id: string;
  name: string;
  phone?: string;
  commissionPerDelivery?: number;
}

export interface DeliveryZoneOption {
  id: string;
  name: string;
  fee: number;
  etaMinutes?: number;
}

export interface EmailBackupConfig {
  enabled: boolean;
  connectedEmail?: string;
  backupOnSettlement: boolean;
  backupOnShiftClose: boolean;
  intervalMinutes: 0 | 5 | 15 | 30 | 60;
  lastEmailBackupAt?: string;
  lastEmailChecksum?: string;
  lastError?: string;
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
  defaultPackagingFee?: number;
  deliveryZones?: DeliveryZoneOption[];
  deliveryRiders?: string[];
  deliveryRiderDirectory?: DeliveryRiderProfile[];
  openingTime?: string; // HH:MM (e.g. "16:00" for 4:00 PM)
  closingTime?: string; // HH:MM (e.g. "04:00" for 4:00 AM next calendar day)
  kdsAutoServeMinutes?: number; // Default 40 min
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
  websiteAddress?: string;
  websiteWebhookToken?: string;
  websiteWhatsapp?: string;
  whatsappBusinessNumber?: string;
  whatsappPhoneNumberId?: string;
  whatsappVerifyToken?: string;
  autoLandOnlineOrders?: boolean;
  websiteAllowTakeaway?: boolean;
  websiteAllowDelivery?: boolean;
  cloudOwnerEmail?: string;
  emailBackup?: EmailBackupConfig;
  customBillQrValue?: string;
  customBillQrLabel?: string;
  customBillQrImageDataUrl?: string;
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

export type DeliveryDispatchStatus = 'pending' | 'out_for_delivery' | 'delivered';

export interface DeliveryInfo {
  customerName: string;
  phone: string;
  address: string;
  landmark?: string;
  deliveryInstructions?: string;
  deliveryPriority?: 'asap' | 'scheduled';
  scheduledTime?: string;
  estimatedMinutes?: number;
  packagingFee?: number;
  riderName: string;
  riderPhone?: string;
  zone?: string;
  dispatchStatus?: DeliveryDispatchStatus;
  dispatchedAt?: string;
  deliveredAt?: string;
  codSettled?: boolean;
  codSettledAt?: string;
  codSettledBy?: string;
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
  sourceChannel?: 'pos' | 'website' | 'whatsapp';
  externalOrderId?: string;
  items: OrderItem[];
  billDiscount?: DiscountRule;
  subtotal: number;
  discountTotal: number;
  serviceChargeAmount?: number;
  deliveryFeeAmount?: number;
  tipAmount?: number;
  taxTotal: number;
  roundOffAmount?: number;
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
  refundedAt?: string;
  refund?: {
    amount: number;
    reason: string;
    by: string;
    at: string;
    method: PaymentMethod;
  };
}

export interface TableReservation {
  guestName: string;
  phone?: string;
  partySize: number;
  timeLabel: string;
  notes?: string;
}

export interface FloorTable {
  id: string;
  name: string;
  zone: 'Main Hall' | 'Patio' | 'VIP Lounge';
  seats: number;
  status: TableStatus;
  shape?: 'round' | 'square' | 'booth';
  currentGuests?: number;
  assignedWaiterName?: string;
  reservation?: TableReservation;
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
  autoServed?: boolean;
}

export interface ShiftOpeningPayments {
  cash: number;
  bank: number;
  card: number;
  online: number;
}

export interface ShiftClosingSummary {
  grossSales: number;
  cashSales: number;
  cardSales: number;
  bankSales: number;
  onlineSales: number;
  deliveryFees: number;
  taxCollected: number;
  totalExpenses: number;
  netProfit: number;
  settledOrders: number;
  voidedOrders: number;
}

export interface ShiftCashMovement {
  id: string;
  type: 'in' | 'out';
  amount: number;
  reason: string;
  by: string;
  at: string;
}

export interface ShiftSession {
  id: string;
  openedByUserId: string;
  openedByName: string;
  openedAt: string;
  businessDateKey?: string;
  shiftLabel?: string;
  registerName?: string;
  openingFloat: number;
  openingPayments?: ShiftOpeningPayments;
  openingNote?: string;
  cashTopUps?: number;
  cashPayouts: number;
  cashMovements?: ShiftCashMovement[];
  closedAt?: string;
  closedByName?: string;
  closingNote?: string;
  countedCash?: number;
  expectedCash?: number;
  variance?: number;
  totalRevenueAtClose?: number;
  closingSummary?: ShiftClosingSummary;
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
    | 'ORDER_REFUNDED'
    | 'DISCOUNT_APPLIED'
    | 'TABLE_TRANSFERRED'
    | 'TABLE_MERGED'
    | 'STOCK_RESTOCKED'
    | 'STOCK_ADJUSTED'
    | 'MENU_IMPORTED'
    | 'EXPENSE_LOGGED'
    | 'SHIFT_OPENED'
    | 'SHIFT_CLOSED'
    | 'BACKUP_EXPORTED'
    | 'BACKUP_RESTORED'
    | 'EMAIL_BACKUP_SENT'
    | 'EMAIL_BACKUP_RESTORED'
    | 'CLOUD_SYNC_PUSH'
    | 'CLOUD_SYNC_PULL'
    | 'SETTINGS_UPDATED'
    | 'ORDER_DELIVERY_UPDATED'
    | 'RIDER_COD_SETTLED'
    | 'KDS_AUTO_SERVED'
    | 'REMOTE_PRINT_QUEUED'
    | 'REMOTE_PRINT_COMPLETED'
    | 'STAFF_CREATED'
    | 'STAFF_UPDATED'
    | 'STAFF_DELETED'
    | 'LICENSE_ACTIVATED'
    | 'LICENSE_REVOKED';
  details: string;
}

export type StockAdjustmentReason = 'purchase' | 'wastage' | 'damage' | 'audit' | 'sale' | 'refund';

export interface StockAdjustmentEntry {
  id: string;
  menuItemId: string;
  itemName: string;
  sku: string;
  delta: number;
  previousQty: number;
  newQty: number;
  reason: StockAdjustmentReason;
  note?: string;
  supplierName?: string;
  costPrice?: number;
  recordedBy: string;
  createdAt: string;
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
  | 'shift_open'
  | 'shift_close'
  | 'void_refund'
  | 'catalog_change'
  | 'app_hide'
  | 'online_retry'
  | 'scheduled'
  | 'manual'
  | 'pre_restore'
  | 'restore_sync';

export interface AutoBackupSettings {
  enabled: boolean;
  intervalMinutes: 0 | 1 | 5 | 15 | 30 | 60;
  backupOnSettlement: boolean;
  backupOnShiftOpen?: boolean;
  backupOnShiftClose: boolean;
  backupOnCatalogChange?: boolean;
  backupOnAppHide?: boolean;
  autoRetryOnReconnect?: boolean;
  maxLocalSnapshots: number;
  lastAutoBackupAt?: string;
  lastAutoBackupReason?: AutoBackupTriggerReason;
  lastAutoBackupChecksum?: string;
  lastDiskBackupAt?: string;
  lastFirebaseBackupAt?: string;
  pendingCloudRetry?: boolean;
  pendingEmailRetry?: boolean;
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
  stockAdjustments?: StockAdjustmentEntry[];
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

export type PrintStationRole = 'counter_host' | 'mobile_client';

export interface PrintStationConfig {
  deviceId: string;
  deviceName: string;
  role: PrintStationRole;
  autoPrintRemoteBills: boolean;
  autoPrintRemoteKots: boolean;
  autoRoutePrintsToCounter: boolean;
}

export type RemotePrintJobStatus = 'pending' | 'printing' | 'printed' | 'failed';

export type RemotePrintJobType = 'customer_receipt' | 'kitchen_kot' | 'delivery_slip';

export interface RemotePrintJob {
  jobId: string;
  shopId: string;
  ownerUid: string;
  sourceDeviceId: string;
  sourceDeviceName: string;
  jobType: RemotePrintJobType;
  targetPrinter: 'customer' | 'kot';
  status: RemotePrintJobStatus;
  orderNumber?: string;
  tokenNumber?: number;
  copies?: number;
  orderSnapshotJson?: string;
  textPayload: string;
  errorMessage?: string;
  printedByDevice?: string;
  printedAtIso?: string;
  createdAtIso?: string;
  /** Epoch ms of createdAt, resolved by the Firestore subscribers (server timestamp may be pending). */
  createdAtMs?: number;
}
