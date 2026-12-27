export type RoleId = 'admin' | 'sales' | 'store_keeper';

export type TabId = 'billing' | 'quotations' | 'dues' | 'returns' | 'storekeeper' | 'catalog' | 'report' | 'admin';

export type ProductCategory = 'Tiles' | 'Pipes' | 'Fittings';

export type ProductUnit = 'Box' | 'Length' | 'Pc';

export type CustomerType = 'New Customer' | 'Existing Customer' | 'Wholesale';

export type PaymentStatus = 'Paid' | 'Partial' | 'Due';

export type QuotationStatus = 'Open' | 'Converted';

export type ProductRequestStatus = 'Pending' | 'Approved' | 'Rejected';

export const MENU_ITEMS: { id: TabId; label: string }[] = [
  { id: 'billing', label: 'Sales Billing' },
  { id: 'quotations', label: 'Quotations' },
  { id: 'dues', label: 'Customer Dues' },
  { id: 'returns', label: 'Returns & Refunds' },
  { id: 'storekeeper', label: 'Storekeeper' },
  { id: 'catalog', label: 'Stock Catalog' },
  { id: 'report', label: 'Daily Report' },
  { id: 'admin', label: 'Admin Roles' },
];

export const ROLE_PERMISSIONS: Record<RoleId, TabId[]> = {
  admin: ['billing', 'quotations', 'dues', 'returns', 'storekeeper', 'catalog', 'report', 'admin'],
  sales: ['billing', 'quotations', 'dues', 'returns', 'catalog'],
  store_keeper: ['storekeeper', 'catalog'],
};

export const ROLE_LABELS: Record<RoleId, 'Admin' | 'Sales' | 'Stock Keeper'> = {
  admin: 'Admin',
  sales: 'Sales',
  store_keeper: 'Stock Keeper',
};

export const PRODUCT_CATEGORIES: ProductCategory[] = ['Tiles', 'Pipes', 'Fittings'];
export const PRODUCT_UNITS: ProductUnit[] = ['Box', 'Length', 'Pc'];
export const CUSTOMER_TYPES: CustomerType[] = ['New Customer', 'Existing Customer', 'Wholesale'];

export interface ShopSettings {
  shopName: string;
  tagline?: string;
  address?: string;
  phone?: string;
  gstin?: string;
  seededDefaultCatalog?: boolean;
  updatedAt?: unknown;
  updatedBy: string;
}

export interface UserProfile {
  uid: string;
  staffId?: string;
  isOwner?: boolean;
  username: string;
  displayName: string;
  email: string;
  roleId: RoleId;
  active: boolean;
  createdAt?: unknown;
  createdBy: string;
  updatedAt?: unknown;
}

export interface StaffAccount {
  id: string;
  username: string;
  displayName: string;
  roleId: RoleId;
  passwordHash: string;
  active: boolean;
  createdAt?: unknown;
  createdBy: string;
  updatedAt?: unknown;
}

export interface Product {
  id: string;
  sku_name: string;
  category: ProductCategory;
  size_spec: string;
  unit: ProductUnit;
  default_rate: number;
  current_stock: number;
  updatedAt?: unknown;
  updatedBy: string;
}

export interface PurchaseRecord {
  id: string;
  purchase_no: string;
  date: string;
  supplier: string;
  product_id: string;
  sku_name: string;
  unit: ProductUnit;
  qty_added: number;
  unit_cost: number;
  entered_by: string;
  uid: string;
  createdAt?: unknown;
}

export interface SaleLineItem {
  product_id: string;
  sku_name: string;
  size_spec: string;
  unit: ProductUnit;
  qty_sold: number;
  unit_price: number;
  line_total: number;
}

export interface SaleInvoice {
  id: string;
  invoice_no: string;
  date: string;
  customer_name: string;
  customer_phone: string;
  customer_type: CustomerType;
  sales_person: string;
  items: SaleLineItem[];
  subtotal: number;
  advance_cash: number;
  advance_upi: number;
  advance_bank: number;
  advance_paid: number;
  balance_due: number;
  payment_status: PaymentStatus;
  uid: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface ReturnLineItem {
  product_id: string;
  sku_name: string;
  qty_returned: number;
  unit_price: number;
  line_total: number;
}

export interface ReturnRecord {
  id: string;
  return_no: string;
  date: string;
  sale_id: string;
  invoice_no: string;
  customer_name: string;
  items: ReturnLineItem[];
  return_value: number;
  refund_cash: number;
  refund_upi: number;
  refund_bank: number;
  refund_total: number;
  reason: string;
  created_by: string;
  uid: string;
  createdAt?: unknown;
}

export interface Quotation {
  id: string;
  quotation_no: string;
  date: string;
  customer_name: string;
  customer_phone: string;
  customer_type: CustomerType;
  sales_person: string;
  items: SaleLineItem[];
  subtotal: number;
  notes?: string;
  status: QuotationStatus;
  converted_sale_id?: string;
  converted_invoice_no?: string;
  created_by: string;
  updated_by: string;
  uid: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface ProductRequest {
  id: string;
  sku_name: string;
  category: ProductCategory;
  size_spec: string;
  unit: ProductUnit;
  default_rate: number;
  current_stock: number;
  status: ProductRequestStatus;
  requested_by: string;
  requested_by_username: string;
  uid: string;
  approved_product_id?: string;
  admin_note?: string;
  reviewed_by?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
  reviewedAt?: unknown;
}

export const INTERNAL_EMAIL_DOMAIN = 'tileshop.local';
export const DEFAULT_SHOP_NAME = 'ATR Billings';
export const MIN_SALE_ROWS = 10;

export const DEFAULT_STARTER_PRODUCTS: Omit<Product, 'id' | 'updatedAt' | 'updatedBy'>[] = [
  { sku_name: 'Kajaria Statuario GVT', category: 'Tiles', size_spec: '600x1200mm Glossy', unit: 'Box', default_rate: 1250, current_stock: 120 },
  { sku_name: 'Cool Roof Thermal Tile', category: 'Tiles', size_spec: '300x300mm Matte White', unit: 'Box', default_rate: 680, current_stock: 85 },
  { sku_name: 'Moroccan Wall Tile', category: 'Tiles', size_spec: '300x600mm Satin', unit: 'Box', default_rate: 790, current_stock: 42 },
  { sku_name: 'Astral CPVC Pro Pipe', category: 'Pipes', size_spec: '1 inch SDR-11 (3m)', unit: 'Length', default_rate: 410, current_stock: 150 },
  { sku_name: 'Supreme UPVC Schedule 40', category: 'Pipes', size_spec: '1.5 inch (3m)', unit: 'Length', default_rate: 520, current_stock: 90 },
  { sku_name: 'Finolex SWR PVC Pipe', category: 'Pipes', size_spec: '110mm Type B (3m)', unit: 'Length', default_rate: 640, current_stock: 60 },
  { sku_name: 'CPVC 90° Elbow', category: 'Fittings', size_spec: '1 inch SDR-11', unit: 'Pc', default_rate: 38, current_stock: 400 },
  { sku_name: 'UPVC Equal Tee', category: 'Fittings', size_spec: '1.5 inch Sch-40', unit: 'Pc', default_rate: 65, current_stock: 220 },
  { sku_name: 'PVC Door Bend', category: 'Fittings', size_spec: '110mm SWR', unit: 'Pc', default_rate: 145, current_stock: 18 },
];
