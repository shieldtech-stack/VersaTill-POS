export type VerticalPreset = 'RETAIL' | 'RESTAURANT' | 'PHARMACY' | 'SALON';

export type BusinessCapability =
  | 'RETAIL'
  | 'RESTAURANT'
  | 'PHARMACY'
  | 'SALON'
  | 'SERVICES'
  | 'ELECTRONICS'
  | 'CYBER';

export type UserRole = 'MANAGER' | 'CASHIER' | 'PHARMACIST' | 'STYLIST';

export type TaxMode = 'INCLUSIVE' | 'EXCLUSIVE';

export type PaymentMethod = 'CASH' | 'MPESA' | 'CARD' | 'CREDIT';

export type OrderStatus = 'OPEN' | 'HELD' | 'COMPLETED' | 'VOIDED';

export interface FeatureFlags {
  barcodeFirst: boolean;
  showQuickGrid: boolean;
  enableBatchesExpiry: boolean;
  blockExpiredSales: boolean;
  requireRxForControlled: boolean;
  enableTableTags: boolean;
  enableKitchenTicket: boolean;
  enableStaffCommission: boolean;
  defaultTaxMode: TaxMode;
  vatRegistered: boolean;
  defaultVatRateBps: number;
}

export interface BusinessConfig {
  version: number;
  capabilities: BusinessCapability[];
}

export interface OutletProfile {
  id: string;
  business_id: string;
  business_name: string;
  branch_name: string;
  tax_pin: string;
  phone: string;
  currency_code: string;
  receipt_header: string;
  receipt_footer: string;
  vertical_preset: VerticalPreset;
  capabilities: BusinessCapability[];
  config_version: number;
  feature_flags: FeatureFlags;
  updated_at: string;
}

export interface SetupDraft {
  step: number;
  business_name: string;
  branch_name: string;
  phone: string;
  tax_pin: string;
  business_types: VerticalPreset[];
  currency_code: string;
  vat_registered: boolean;
  default_tax_mode: TaxMode;
  default_vat_rate_bps: number;
  receipt_header: string;
  receipt_footer: string;
  terminal_name: string;
  printer_mode: PrinterMode;
  printer_host: string;
  printer_port: number;
  printer_paper_width: 32 | 42;
  owner_full_name: string;
  owner_username: string;
}

export interface SetupStatus {
  needs_setup: boolean;
  completed_at: string | null;
  draft: SetupDraft | null;
}

export interface CompleteSetupInput extends Omit<SetupDraft, 'step'> {
  owner_pin: string;
  owner_pin_confirm: string;
}

export interface BusinessProfileInput {
  business_name: string;
  branch_name: string;
  phone: string;
  tax_pin: string;
  currency_code: string;
  receipt_header: string;
  receipt_footer: string;
  capabilities: BusinessCapability[];
}

export interface User {
  id: string;
  full_name: string;
  username: string;
  role: UserRole;
  commission_rate_bps: number;
  is_active: number;
}

export interface Shift {
  id: string;
  terminal_name: string;
  terminal_id?: string | null;
  opened_by_user_id: string;
  opened_by_name?: string;
  closed_by_user_id: string | null;
  opening_float_minor: number;
  expected_cash_minor: number | null;
  counted_cash_minor: number | null;
  counted_float_minor: number | null;
  variance_minor: number | null;
  status: 'OPEN' | 'CLOSED';
  opened_at: string;
  closed_at: string | null;
}

export interface Category {
  id: string;
  name: string;
  vertical_scope: 'ALL' | VerticalPreset;
  color_hex: string;
}

export interface AuditLogEntry {
  id: string;
  actor_user_id: string | null;
  actor_name: string;
  actor_role: string;
  action: string;
  permission: string;
  entity_type: string | null;
  entity_id: string | null;
  summary: string;
  details_json: string | null;
  created_at: string;
}


export interface SerialUnit {
  id: string;
  item_id: string;
  serial_number: string;
  status: 'IN_STOCK' | 'SOLD' | 'RETURNED';
  order_id: string | null;
  order_item_id: string | null;
  customer_id: string | null;
  sold_at: string | null;
  warranty_expiry: string | null;
  notes: string | null;
  created_at: string;
}

export interface ItemBatch {
  id: string;
  item_id: string;
  batch_number: string;
  expiry_date: string;
  qty_remaining: number;
  cost_price_minor: number;
}

export interface CatalogItem {
  id: string;
  category_id: string | null;
  category_name?: string;
  sku: string;
  barcode: string | null;
  name: string;
  generic_name: string | null;
  item_type: 'STOCKED' | 'NON_STOCK' | 'SERVICE' | 'BATCHED';
  vertical_scope: 'ALL' | VerticalPreset;
  base_uom_id: string | null;
  qty_precision: number;
  allow_fractional: number;
  parent_item_id: string | null;
  selling_price_minor: number;
  cost_price_minor: number;
  tax_rate_bps: number;
  stock_qty: number;
  reorder_level: number;
  printer_route: 'RECEIPT' | 'KITCHEN' | 'BAR';
  is_controlled_drug: number;
  service_duration_mins: number | null;
  is_active: number;
  is_serialized?: number;
  warranty_months?: number;
  batches?: ItemBatch[];
}

export interface CatalogItemInput {
  sku: string;
  name: string;
  category_id?: string | null;
  barcode?: string | null;
  generic_name?: string | null;
  item_type: 'STOCKED' | 'NON_STOCK' | 'SERVICE' | 'BATCHED';
  vertical_scope: 'ALL' | VerticalPreset;
  selling_price_minor: number;
  cost_price_minor: number;
  tax_rate_bps: number;
  stock_qty?: number;
  reorder_level: number;
  printer_route: 'RECEIPT' | 'KITCHEN' | 'BAR';
  is_controlled_drug: number;
  service_duration_mins?: number | null;
  is_serialized?: number;
  warranty_months?: number;
}

export interface CartLineInput {
  item_id: string;
  quantity: number;
  discount_minor: number;
  assigned_staff_id?: string | null;
  notes?: string | null;
  kitchen_status?: 'NONE' | 'PENDING' | 'PRINTED';
  uom_id?: string | null;
  uom_conversion_id?: string | null;
  serial_numbers?: string[] | null;
  modifiers?: Array<{ modifier_id?: string | null; modifier_name: string; price_delta_minor: number }> | null;
}

export interface PaymentInput {
  payment_method: PaymentMethod;
  amount_minor: number;      // Amount applied toward the bill
  tendered_minor: number;    // Cash handed over (for CASH >= amount_minor)
  reference_code?: string | null;
}

export interface ParkOrderRequest {
  existing_order_id?: string | null;
  user_id: string;
  table_tag?: string | null;
  customer_name?: string | null;
  customer_phone?: string | null;
  notes?: string | null;
  items: CartLineInput[];
}

export interface CheckoutRequest {
  existing_order_id?: string | null;
  user_id: string;
  customer_id?: string | null;
  order_type: 'DIRECT_SALE' | 'DINE_IN' | 'TAKEAWAY' | 'SERVICE_CHECKOUT';
  table_tag?: string | null;
  customer_name?: string | null;
  customer_phone?: string | null;
  notes?: string | null;
  items: CartLineInput[];
  payments: PaymentInput[];
}

export interface OrderRecord {
  id: string;
  shift_id: string;
  user_id: string;
  terminal_id?: string | null;
  cashier_name?: string;
  order_number: string;
  vertical_type: VerticalPreset;
  order_type: string;
  table_tag: string | null;
  customer_id: string | null;
  customer_name: string | null;
  customer_phone: string | null;
  status: OrderStatus;
  subtotal_minor: number;
  discount_minor: number;
  tax_minor: number;
  grand_total_minor: number;
  amount_paid_minor: number;
  change_minor: number;
  notes: string | null;
  created_at: string;
  completed_at: string | null;
}

export interface OrderItemRecord {
  id: string;
  order_id: string;
  item_id: string;
  batch_id: string | null;
  batch_number?: string | null;
  expiry_date?: string | null;
  printer_route?: 'RECEIPT' | 'KITCHEN' | 'BAR';
  assigned_staff_id: string | null;
  assigned_staff_name: string | null;
  item_name: string;
  quantity: number;
  base_quantity: number | null;
  uom_id: string | null;
  unit_price_minor: number;
  discount_minor: number;
  tax_rate_bps: number;
  tax_amount_minor: number;
  line_total_minor: number;
  commission_minor: number;
  notes: string | null;
  kitchen_status: 'NONE' | 'PENDING' | 'PRINTED';
  serial_number?: string | null;
  modifiers?: Array<{ modifier_id?: string | null; modifier_name: string; price_delta_minor: number }>;
}

export interface PaymentRecord {
  id: string;
  order_id: string;
  shift_id: string;
  payment_method: PaymentMethod;
  amount_minor: number;
  tendered_minor: number;
  change_minor: number;
  reference_code: string | null;
  customer_id?: string | null;
  created_at: string;
}

export interface Customer {
  id: string;
  customer_code: string | null;
  full_name: string;
  phone: string | null;
  email: string | null;
  address: string | null;
  credit_limit_minor: number;
  credit_balance_minor: number;
  notes: string | null;
  is_active: number;
  created_at: string;
}

export interface CreateCustomerInput {
  customer_code?: string | null;
  full_name: string;
  phone?: string | null;
  email?: string | null;
  address?: string | null;
  credit_limit_minor: number;
  notes?: string | null;
}

export interface UpdateCustomerInput {
  customer_code?: string | null;
  full_name?: string;
  phone?: string | null;
  email?: string | null;
  address?: string | null;
  credit_limit_minor?: number;
  notes?: string | null;
}

export interface CustomerHistory {
  customer: Customer;
  balance_minor: number;
  ledger: CustomerLedgerEntry[];
  orders: OrderRecord[];
  returns: ReturnRecord[];
  payments: CustomerLedgerEntry[];
}

export interface CustomerLedgerEntry {
  id: string;
  customer_id: string;
  entry_type: 'CREDIT_SALE' | 'PAYMENT' | 'ADJUSTMENT';
  amount_minor: number;
  reference_id: string | null;
  reference_code: string | null;
  payment_method: string | null;
  shift_id: string | null;
  user_id: string;
  notes: string | null;
  created_at: string;
}

export interface CustomerPaymentRequest {
  customer_id: string;
  user_id: string;
  amount_minor: number;
  payment_method: 'CASH' | 'MPESA' | 'CARD';
  reference_code?: string | null;
  notes?: string | null;
}

export interface OrderDetail {
  order: OrderRecord;
  items: OrderItemRecord[];
  payments: PaymentRecord[];
}

export interface ReturnLineInput {
  order_item_id?: string | null;
  orderItemId?: string | null;
  item_id?: string | null;
  itemId?: string | null;
  quantity?: number;
  qty?: number;
}

export interface ReturnRequest {
  original_order_id?: string | null;
  originalOrderId?: string | null;
  order_id?: string | null;
  orderId?: string | null;
  user_id?: string | null;
  userId?: string | null;
  manager_pin?: string | null;
  managerPin?: string | null;
  pin?: string | null;
  reason?: string | null;
  refund_method?: PaymentMethod | 'CREDIT' | 'STORE_CREDIT' | 'ACCOUNT_CREDIT' | null;
  refundMethod?: PaymentMethod | 'CREDIT' | 'STORE_CREDIT' | 'ACCOUNT_CREDIT' | null;
  refunds?: PaymentInput[] | null;
  idempotency_key?: string | null;
  idempotencyKey?: string | null;
  items?: ReturnLineInput[] | null;
  return_items?: ReturnLineInput[] | null;
  returnItems?: ReturnLineInput[] | null;
}

export interface ReturnRecord {
  id: string;
  return_number: string;
  original_order_id: string;
  shift_id: string | null;
  user_id: string;
  status: 'PENDING' | 'COMPLETED' | 'CANCELLED';
  reason: string | null;
  refund_method: string | null;
  total_minor: number;
  tax_minor: number;
  discount_minor: number;
  idempotency_key: string | null;
  created_at: string;
  completed_at: string | null;
}

export interface ReturnItemRecord {
  id: string;
  return_id: string;
  original_order_item_id: string;
  item_id: string;
  batch_id: string | null;
  quantity: number;
  unit_price_minor: number;
  discount_minor: number;
  tax_rate_bps: number;
  tax_amount_minor: number;
  line_total_minor: number;
  created_at: string;
}

export interface ReturnRefundRecord {
  id: string;
  return_id: string;
  payment_method: string;
  amount_minor: number;
  tendered_minor: number;
  reference_code: string | null;
  customer_id: string | null;
  created_at: string;
}

export interface CreditNoteRecord {
  id: string;
  note_number: string;
  return_id: string;
  original_order_id: string;
  status: 'DRAFT' | 'ISSUED' | 'VOIDED';
  total_minor: number;
  tax_minor: number;
  created_at: string;
}

export interface ReturnDetail {
  return: ReturnRecord;
  items: ReturnItemRecord[];
  refunds: ReturnRefundRecord[];
  credit_note: CreditNoteRecord;
}

export type StocktakeStatus = 'OPEN' | 'FINALISED' | 'CANCELLED';

export interface StocktakeSession {
  id: string;
  status: StocktakeStatus;
  started_by_user_id: string;
  finalised_by_user_id: string | null;
  category_id: string | null;
  notes: string | null;
  started_at: string;
  finalised_at: string | null;
}

export interface StocktakeLine {
  id: string;
  session_id: string;
  item_id: string;
  system_qty: number;
  counted_qty: number | null;
  variance_qty: number | null;
  status: 'PENDING' | 'COUNTED';
  counted_by_user_id: string | null;
  counted_at: string | null;
  notes: string | null;
}

export interface StocktakeDetail {
  session: StocktakeSession;
  lines: StocktakeLine[];
}

export interface StartStocktakeRequest {
  user_id: string;
  category_id?: string | null;
  item_ids?: string[] | null;
  notes?: string | null;
}

export interface RecordStocktakeCountRequest {
  session_id: string;
  item_id: string;
  counted_qty: number;
  user_id: string;
  notes?: string | null;
}

export interface FinaliseStocktakeRequest {
  session_id: string;
  user_id: string;
  manager_pin: string;
}

export type PurchaseStatus = 'DRAFT' | 'PARTIAL' | 'RECEIVED' | 'CANCELLED';

export interface Supplier {
  id: string;
  supplier_code: string | null;
  name: string;
  contact_name: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  is_active: number;
  created_at: string;
  updated_at: string;
}

export interface CreateSupplierInput {
  supplier_code?: string | null;
  name: string;
  contact_name?: string | null;
  phone?: string | null;
  email?: string | null;
  address?: string | null;
}

export interface SupplierHistory {
  supplier: Supplier;
  purchases: PurchaseDetail[];
  purchase_count: number;
  last_purchase_at: string | null;
  total_purchased_minor: number;
  total_received_minor: number;
}

export interface PurchaseLine {
  id: string;
  purchase_id: string;
  item_id: string;
  quantity: number;
  received_qty: number;
  unit_cost_minor: number;
  notes: string | null;
}

export interface Purchase {
  id: string;
  supplier_id: string;
  reference: string | null;
  status: PurchaseStatus;
  notes: string | null;
  created_by_user_id: string;
  created_at: string;
  updated_at: string;
}

export interface PurchaseDetail {
  purchase: Purchase;
  lines: PurchaseLine[];
}

export interface CreatePurchaseRequest {
  supplier_id: string;
  reference?: string | null;
  notes?: string | null;
  user_id: string;
  lines: Array<{ item_id: string; quantity: number; unit_cost_minor: number; notes?: string | null }>;
}

export interface ReceivePurchaseRequest {
  purchase_id: string;
  user_id: string;
  manager_pin: string;
  lines?: Array<{ line_id: string; quantity: number }> | null;
}

export type CashMovementDirection = 'IN' | 'OUT';
export type CashMethod = 'CASH' | 'BANK' | 'MPESA' | 'CARD' | 'OTHER';

export interface CashMovement {
  id: string;
  shift_id: string | null;
  user_id: string;
  direction: CashMovementDirection;
  category: string;
  method: CashMethod;
  amount_minor: number;
  reference_code: string | null;
  notes: string | null;
  expense_id: string | null;
  created_at: string;
}

export interface CashMovementRequest {
  user_id?: string;
  userId?: string;
  shift_id?: string | null;
  shiftId?: string | null;
  direction?: CashMovementDirection;
  movement_type?: 'CASH_IN' | 'CASH_OUT';
  category?: string;
  method?: CashMethod;
  account?: CashMethod;
  amount_minor?: number;
  amount?: number;
  reference_code?: string | null;
  notes?: string | null;
}

export interface Expense {
  id: string;
  shift_id: string | null;
  user_id: string;
  category: string;
  description: string | null;
  amount_minor: number;
  payment_method: CashMethod;
  reference_code: string | null;
  created_at: string;
}

export interface ExpenseRequest {
  user_id?: string;
  userId?: string;
  shift_id?: string | null;
  shiftId?: string | null;
  category?: string;
  description?: string | null;
  notes?: string | null;
  amount_minor?: number;
  amount?: number;
  payment_method?: CashMethod;
  method?: CashMethod;
  reference_code?: string | null;
}

export interface ExpenseCategorySummary {
  category: string;
  total_minor: number;
  count: number;
}

export interface ExpenseMethodSummary {
  payment_method: string;
  total_minor: number;
  count: number;
}

export interface ExpenseSummary {
  expense_count: number;
  total_minor: number;
  cash_total_minor: number;
  non_cash_total_minor: number;
  by_category: ExpenseCategorySummary[];
  by_method: ExpenseMethodSummary[];
}

export interface StaffCommissionSummary {
  staff_id: string;
  staff_name: string;
  item_count: number;
  sales_minor: number;
  commission_minor: number;
}

export interface ZReportSummary {
  shift: Shift;
  order_count: number;
  void_count: number;
  gross_sales_minor: number;
  discount_total_minor: number;
  tax_total_minor: number;
  cash_sales_minor: number;
  mpesa_sales_minor: number;
  card_sales_minor: number;
  credit_sales_minor: number;
  service_sales_minor: number;
  product_sales_minor: number;
  debt_collected_minor: number;
  debt_collected_cash_minor: number;
  cash_refunds_minor: number;
  drawer_cash_in_minor: number;
  drawer_cash_out_minor: number;
  expenses_total_minor: number;
  cash_expenses_minor: number;
  expected_cash_minor: number;
  staff_commissions: StaffCommissionSummary[];
}

export interface StockAdjustmentRequest {
  item_id: string;
  user_id: string;
  movement_type: 'RESTOCK_IN' | 'ADJUSTMENT';
  qty_delta: number;
  notes?: string;
  batch_number?: string;
  expiry_date?: string;
  cost_price_minor?: number;
  manager_pin?: string;
  managerPin?: string;
}

export type PrinterMode = 'OS' | 'ESC_POS_LAN' | 'ESC_POS_SERIAL';

export interface PrinterTargetConfig {
  mode: PrinterMode;
  host: string;
  port: number;
  serial_path: string;
  paper_width: 32 | 42;
  drawer_kick: boolean;
}

export interface PrinterConfig {
  receipt: PrinterTargetConfig;
  kitchen: PrinterTargetConfig;
  bar: PrinterTargetConfig;
}

export interface SyncConfig {
  enabled: boolean;
  url: string;
  token: string;
}

export interface TerminalPresence {
  user_id: string;
  user_name: string;
  role: UserRole;
  shift_id: string | null;
}

export interface SyncStatus {
  configured: boolean;
  enabled: boolean;
  pending: number;
  in_flight: number;
  synced: number;
  dead_letter: number;
  last_error: string | null;
  last_success_at: string | null;
  last_pull_at: string | null;
  last_pull_error: string | null;
  pull_cursor: number;
  endpoint: string;
  stock_conflicts: number;
}

export type RemoteFeatureId = 'cloud_sync' | 'offsite_backup' | 'remote_reporting' | 'support_access';

export interface RemoteFeatureConfig {
  enabled: boolean;
  endpoint: string;
  token: string;
}

export interface RemoteServicesConfig {
  enabled: boolean;
  features: Record<RemoteFeatureId, RemoteFeatureConfig>;
}

export interface RemoteFeatureStatus {
  id: RemoteFeatureId;
  label: string;
  purpose: string;
  data_sent: string[];
  implemented: boolean;
  configured: boolean;
  enabled: boolean;
  state: 'DISABLED' | 'NOT_CONFIGURED' | 'ENABLED' | 'UNAVAILABLE';
  state_label: string;
  endpoint: string;
}

export interface RemoteServicesStatus {
  remote_enabled: boolean;
  note: string;
  features: RemoteFeatureStatus[];
}

export interface LocalServerConfig {
  enabled: boolean;
  host: string;
  port: number;
  enforce_stock: boolean;
}

export interface LocalClientConfig {
  registered: boolean;
  url: string;
  business_id: string;
  terminal_id: string;
  terminal_name: string;
  route_transactions: boolean;
}

// Server-side context for routed transactions (WO-VT-031).
// The local server sets these values from the registered terminal, never from the client body.
export interface TerminalContext {
  terminal_id?: string | null;
  terminal_name?: string | null;
  enforce_stock?: boolean;
}

export interface LocalServerStatus {
  running: boolean;
  enabled: boolean;
  host: string;
  port: number;
  urls: string[];
  business_id: string;
  business_name: string;
  pairing_code: string;
  registered_terminals: number;
  last_error: string | null;
  started_at: string | null;
}

export interface RegisteredTerminal {
  id: string;
  terminal_name: string;
  business_id: string;
  is_active: number;
  created_at: string;
  last_seen_at: string | null;
}

export interface LocalServerRegistrationInput {
  url: string;
  business_id: string;
  pairing_code: string;
  terminal_name?: string;
}

export interface LocalServerTestInput {
  url?: string;
  business_id?: string;
}

export interface LocalServerConnectionResult {
  ok: boolean;
  message: string;
  business_id: string | null;
  business_name: string | null;
  terminal_id: string | null;
}

export type BackupKind = 'backup' | 'pre-restore';

export interface BackupStatus {
  backup_dir: string;
  last_success_at: string | null;
  last_backup_filename: string | null;
  last_backup_size_bytes: number | null;
  last_verified_at: string | null;
  last_attempt_at: string | null;
  last_error: string | null;
}

export interface BackupFileInfo {
  filename: string;
  path: string;
  size_bytes: number;
  modified_at: string;
  kind: BackupKind;
}

export interface BackupVerificationResult {
  ok: boolean;
  integrity: string;
  error: string | null;
  counts: Record<string, number>;
}

export interface BackupResult {
  filename: string;
  path: string;
  size_bytes: number;
  created_at: string;
  verification: BackupVerificationResult;
}

export interface RestoreResult {
  restored_at: string;
  backup_filename: string;
  safety_backup_filename: string;
  counts: Record<string, number>;
}

export interface CustomerDisplayLine {
  name: string;
  quantity: number;
  unit_price_minor: number;
  line_total_minor: number;
}

export interface CustomerDisplayPaid {
  order_number: string;
  grand_total_minor: number;
  amount_paid_minor: number;
  change_minor: number;
}

export interface CustomerDisplayState {
  business_name: string;
  branch_name: string;
  lines: CustomerDisplayLine[];
  subtotal_minor: number;
  discount_total_minor: number;
  tax_total_minor: number;
  grand_total_minor: number;
  paid: CustomerDisplayPaid | null;
}

export interface ModifierGroup {
  id: string;
  name: string;
  min_select: number;
  max_select: number;
  created_at: string;
}

export interface Modifier {
  id: string;
  modifier_group_id: string;
  name: string;
  price_delta_minor: number;
  linked_ingredient_item_id: string | null;
  linked_ingredient_qty: number;
  is_active: number;
  created_at: string;
}

export interface ItemModifierGroup {
  item_id: string;
  modifier_group_id: string;
}

export interface RecipeBom {
  id: string;
  parent_item_id: string;
  ingredient_item_id: string;
  quantity_required: number;
  uom_id: string | null;
  created_at: string;
}

export interface OrderItemModifier {
  id: string;
  order_item_id: string;
  modifier_id: string | null;
  modifier_name: string;
  price_delta_minor: number;
  created_at: string;
}

export interface CreateModifierGroupInput {
  name: string;
  min_select?: number;
  max_select?: number;
}

export interface CreateModifierInput {
  modifier_group_id: string;
  name: string;
  price_delta_minor?: number;
  linked_ingredient_item_id?: string | null;
  linked_ingredient_qty?: number;
}

export interface CreateRecipeInput {
  parent_item_id: string;
  ingredient_item_id: string;
  quantity_required: number;
  uom_id?: string | null;
}

export interface PosApi {
  getDbPath: () => Promise<string>;
  getProfile: () => Promise<OutletProfile>;
  switchVerticalPreset: (preset: VerticalPreset, businessName?: string, managerPin?: string) => Promise<OutletProfile>;
  setVatConfig: (vatRegistered: boolean, defaultTaxMode: TaxMode, defaultVatRateBps: number, managerPin?: string) => Promise<OutletProfile>;
  updateBusinessCapabilities: (capabilities: BusinessCapability[], managerPin?: string) => Promise<OutletProfile>;
  updateBusinessProfile: (input: BusinessProfileInput, managerPin?: string) => Promise<OutletProfile>;
  getPayHeroConfig: () => Promise<PayHeroConfig>;
  savePayHeroConfig: (config: PayHeroConfig, managerPin?: string) => Promise<PayHeroConfig>;
  initiateMpesaStkPush: (input: { amountMinor: number; phone: string; merchantReference: string; customerName?: string }) => Promise<PaymentProviderTransaction>;
  getMpesaPaymentStatus: (reference: string) => Promise<PaymentProviderTransaction | null>;
  listMpesaPayments: (status?: PaymentProviderTransactionStatus | 'ALL') => Promise<PaymentProviderTransaction[]>;
  getSetupStatus: () => Promise<SetupStatus>;
  saveSetupDraft: (draft: Partial<SetupDraft>) => Promise<SetupStatus>;
  completeSetup: (input: CompleteSetupInput) => Promise<SetupStatus>;
  listUsers: () => Promise<User[]>;
  verifyPin: (pin: string) => Promise<User | null>;
  getActiveShift: () => Promise<Shift | null>;
  openShift: (userId: string, openingFloatMinor: number) => Promise<Shift>;
  getZReportPreview: (shiftId: string) => Promise<ZReportSummary>;
  closeShift: (
    shiftId: string,
    closedByUserId: string,
    countedCashMinor: number,
    countedFloatMinor: number
  ) => Promise<ZReportSummary>;
  listCatalog: (verticalFilter?: VerticalPreset | 'ALL') => Promise<CatalogItem[]>;
           listCategories: (verticalFilter?: VerticalPreset | 'ALL') => Promise<Category[]>;
      listAuditLog: (limit?: number, actorUserId?: string, action?: string) => Promise<AuditLogEntry[]>;
  createAppointment: (input: any) => Promise<any>;
  getAppointment: (id: string) => Promise<any>;
  listAppointments: (opts?: any) => Promise<any[]>;
  updateAppointmentStatus: (id: string, status: string, orderId?: string | null) => Promise<any>;
  cancelAppointment: (id: string) => Promise<any>;
  deleteAppointment: (id: string) => Promise<void>;
  linkAppointmentToOrder: (appointmentId: string, orderId: string) => Promise<void>;
  getCustomerVisitHistory: (customerId: string, limit?: number) => Promise<any[]>;
   createCategory: (name: string, verticalScope: string, colorHex: string | null, managerPin: string) => Promise<Category>;
   deleteCategory: (id: string, managerPin: string) => Promise<void>;
  parkOrder: (req: ParkOrderRequest) => Promise<OrderDetail>;
  completeCheckout: (req: CheckoutRequest) => Promise<OrderDetail>;
  listOrders: (status?: OrderStatus | 'ALL', shiftId?: string) => Promise<OrderRecord[]>;
  getOrderDetail: (orderId: string) => Promise<OrderDetail | null>;
  markKitchenPrinted: (orderId: string) => Promise<OrderDetail>;
  voidOrder: (orderId: string, managerPin: string, reason: string) => Promise<OrderDetail>;
  processReturn: (req: ReturnRequest) => Promise<ReturnDetail>;
  returnOrder: (req: ReturnRequest) => Promise<ReturnDetail>;
  getReturnDetail: (id: string) => Promise<ReturnDetail | null>;
  listReturns: (originalOrderId?: string) => Promise<ReturnDetail[]>;
  adjustStock: (req: StockAdjustmentRequest, managerPin?: string) => Promise<CatalogItem>;
  startStocktake: (req: StartStocktakeRequest) => Promise<StocktakeDetail>;
  recordStocktakeCount: (req: RecordStocktakeCountRequest) => Promise<StocktakeDetail>;
  finaliseStocktake: (req: FinaliseStocktakeRequest) => Promise<StocktakeDetail>;
  cancelStocktake: (sessionId: string, userId?: string) => Promise<StocktakeDetail>;
  getStocktakeDetail: (sessionId: string) => Promise<StocktakeDetail | null>;
  listStocktakeSessions: () => Promise<StocktakeDetail[]>;
  listSuppliers: (activeOnly?: boolean) => Promise<Supplier[]>;
  createSupplier: (input: CreateSupplierInput, managerPin?: string) => Promise<Supplier>;
  updateSupplier: (id: string, input: CreateSupplierInput, managerPin?: string) => Promise<Supplier>;
  deactivateSupplier: (id: string, managerPin?: string) => Promise<Supplier>;
  createPurchase: (req: CreatePurchaseRequest) => Promise<PurchaseDetail>;
  getPurchaseDetail: (id: string) => Promise<PurchaseDetail | null>;
  listPurchases: (supplierId?: string) => Promise<PurchaseDetail[]>;
  receivePurchase: (req: ReceivePurchaseRequest) => Promise<PurchaseDetail>;
  cancelPurchase: (purchaseId: string, managerPin: string) => Promise<PurchaseDetail>;
  createCatalogItem: (input: CatalogItemInput, managerPin: string) => Promise<CatalogItem>;
  updateCatalogItem: (id: string, input: CatalogItemInput, managerPin: string) => Promise<CatalogItem>;
  deactivateCatalogItem: (id: string, managerPin: string) => Promise<CatalogItem>;
  listSerialUnits: (itemId?: string) => Promise<SerialUnit[]>;
  createSerialUnit: (input: { item_id: string; serial_number: string; notes?: string | null }, managerPin: string) => Promise<SerialUnit>;
  deleteSerialUnit: (id: string, managerPin: string) => Promise<void>;
  setCatalogItemActive: (id: string, active: boolean, managerPin: string) => Promise<CatalogItem>;
  listCustomers: () => Promise<Customer[]>;
  getCustomer: (id: string) => Promise<Customer | null>;
  createCustomer: (input: CreateCustomerInput) => Promise<Customer>;
  updateCustomer: (id: string, input: UpdateCustomerInput) => Promise<Customer>;
  getCustomerBalance: (customerId: string) => Promise<number>;
  searchCustomers: (query: string) => Promise<Customer[]>;
  getCustomerHistory: (customerId: string) => Promise<CustomerHistory | null>;
  listCustomerLedger: (customerId: string) => Promise<CustomerLedgerEntry[]>;
  recordCustomerPayment: (req: CustomerPaymentRequest) => Promise<Customer>;
  getSupplier: (id: string) => Promise<Supplier | null>;
  searchSuppliers: (query: string) => Promise<Supplier[]>;
  getSupplierHistory: (supplierId: string) => Promise<SupplierHistory | null>;
  recordCashMovement: (req: CashMovementRequest) => Promise<CashMovement>;
  getCashMovement: (id: string) => Promise<CashMovement | null>;
  listCashMovements: (shiftId?: string) => Promise<CashMovement[]>;
  recordExpense: (req: ExpenseRequest) => Promise<Expense & { cash_movement_id: string }>;
  listExpenses: (shiftId?: string) => Promise<Expense[]>;
  getExpenseSummary: (shiftId?: string) => Promise<ExpenseSummary>;
  printHtml: (html: string, silent?: boolean) => Promise<{ ok: boolean; error?: string }>;
  printReceipt: (orderId: string, reprint?: boolean) => Promise<{ ok: boolean; error?: string }>;
  printKitchenTicket: (orderId: string, route: string) => Promise<{ ok: boolean; error?: string }>;
  getPrinterConfig: () => Promise<PrinterConfig>;
  setPrinterConfig: (config: PrinterConfig) => Promise<PrinterConfig>;
  getTerminalName: () => Promise<string>;
  setTerminalName: (name: string) => Promise<string>;
  setTerminalPresence: (presence: TerminalPresence | null) => Promise<void>;
  getSyncConfig: () => Promise<SyncConfig>;
  setSyncConfig: (config: SyncConfig) => Promise<SyncConfig>;
  	getSyncStatus: () => Promise<SyncStatus>;
	getRemoteServicesStatus: () => Promise<RemoteServicesStatus>;
	syncNow: () => Promise<SyncStatus>;
	retryFailedSync: () => Promise<SyncStatus>;
	getLocalServerConfig: () => Promise<LocalServerConfig>;
	setLocalServerConfig: (config: LocalServerConfig, managerPin: string) => Promise<LocalServerConfig>;
	getLocalServerStatus: () => Promise<LocalServerStatus>;
	getLocalClientConfig: () => Promise<LocalClientConfig>;
	setLocalClientRouting: (enabled: boolean) => Promise<LocalClientConfig>;
	regenerateLocalServerPairingCode: (managerPin: string) => Promise<LocalServerStatus>;
	listRegisteredTerminals: () => Promise<RegisteredTerminal[]>;
	revokeBusinessTerminal: (terminalId: string, managerPin: string) => Promise<RegisteredTerminal[]>;
	registerWithLocalServer: (input: LocalServerRegistrationInput) => Promise<LocalServerConnectionResult>;
	testLocalServerConnection: (input?: LocalServerTestInput) => Promise<LocalServerConnectionResult>;
	getBackupStatus: () => Promise<BackupStatus>;
	createBackup: () => Promise<BackupResult>;
	listBackups: () => Promise<BackupFileInfo[]>;
	verifyBackup: (backupPath: string) => Promise<BackupVerificationResult>;
	restoreBackup: (backupPath: string, managerPin: string) => Promise<RestoreResult>;
  isFullScreen: () => Promise<boolean>;
  toggleFullScreen: () => Promise<boolean>;
  onFullScreenChange: (callback: (isFullScreen: boolean) => void) => () => void;
  openCustomerDisplay: () => Promise<boolean>;
  closeCustomerDisplay: () => Promise<boolean>;
  isCustomerDisplayOpen: () => Promise<boolean>;
  getCustomerDisplayState: () => Promise<CustomerDisplayState | null>;
  updateCustomerDisplay: (state: CustomerDisplayState) => void;
  onCustomerDisplayUpdate: (callback: (state: CustomerDisplayState) => void) => () => void;
  onCustomerDisplayChange: (callback: (open: boolean) => void) => () => void;
  resetDemoDatabase: (managerPin?: string) => Promise<{ ok: boolean }>;
  // WO-VT-044: modifiers and recipes
  listModifierGroups: () => Promise<ModifierGroup[]>;
  createModifierGroup: (input: CreateModifierGroupInput, managerPin: string) => Promise<ModifierGroup>;
  updateModifierGroup: (id: string, input: CreateModifierGroupInput, managerPin: string) => Promise<ModifierGroup>;
  deleteModifierGroup: (id: string, managerPin: string) => Promise<void>;
  listModifiers: (groupId?: string) => Promise<Modifier[]>;
  createModifier: (input: CreateModifierInput, managerPin: string) => Promise<Modifier>;
  updateModifier: (id: string, input: Partial<CreateModifierInput>, managerPin: string) => Promise<Modifier>;
  deleteModifier: (id: string, managerPin: string) => Promise<void>;
  listItemModifierGroups: (itemId: string) => Promise<ModifierGroup[]>;
  setItemModifierGroups: (itemId: string, groupIds: string[], managerPin: string) => Promise<void>;
  listRecipes: (parentItemId?: string) => Promise<RecipeBom[]>;
  createRecipe: (input: CreateRecipeInput, managerPin: string) => Promise<RecipeBom>;
  deleteRecipe: (id: string, managerPin: string) => Promise<void>;
  transferTableTag: (orderId: string, newTableTag: string | null, managerPin?: string) => Promise<OrderDetail>;
  splitOrder: (originalOrderId: string, itemIds: string[], newTableTag: string | null, userId: string) => Promise<OrderDetail>;
}

declare global {
  interface Window {
    posApi: PosApi;
  }
}
export type PaymentProviderTransactionStatus =
  | 'PENDING'
  | 'QUEUED'
  | 'SUCCESS'
  | 'FAILED'
  | 'CANCELLED'
  | 'EXPIRED';

export interface PayHeroConfig {
  username: string;
  password: string;
  channelId: number;
  callbackUrl: string;
  enabled: boolean;
}

export interface PaymentProviderTransaction {
  id: string;
  provider: string;
  merchantReference: string;
  externalReference: string;
  providerReference: string;
  checkoutRequestId: string;
  phone: string;
  amountMinor: number;
  status: PaymentProviderTransactionStatus;
  mpesaReceipt: string;
  callbackPayload: string;
  createdAt: string;
  updatedAt: string;
}
