
/**
 * Common types and interfaces used across the Inventix application.
 */

// ========================================
// User & Authentication
// ========================================

// Registration response: excludes passwordHash.
export interface User {
  id: string;
  name: string;
  email: string;
  role: string;
  isActive: number;
  createdAt: string;
  updatedAt: string;
}

// Login and user-management response.
export type PublicUser = Omit<User, 'isActive'>;

// Backward-compatible alias.
export type LoginUser = PublicUser;

export type RegisterResponse = User;

export interface LoginRequest {
  email: string;
  password: string;
}

export type LoginInput = LoginRequest;

export interface RegisterInput {
  name: string;
  email: string;
  password: string;
}

export interface AuthResponse {
  user: PublicUser;
  token: string;
}

export type LoginResponse = AuthResponse;


// ========================================
// Products
// ========================================

export interface Product {
  id: string;
  sku: string;
  name: string;
  description?: string;
  categoryId: string;
  supplierId?: string;
  unitPrice: number;
  costPrice?: number;
  reorderPoint: number;
  safetyStock: number;
  leadTimeDays?: number;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ProductCreate {
  sku: string;
  name: string;
  description?: string;
  categoryId: string;
  supplierId?: string;
  unitPrice: number;
  costPrice?: number;
  reorderPoint: number;
  safetyStock: number;
  leadTimeDays?: number;
}

export interface ProductUpdate {
  name?: string;
  description?: string;
  categoryId?: string;
  supplierId?: string;
  unitPrice?: number;
  costPrice?: number;
  reorderPoint?: number;
  safetyStock?: number;
  leadTimeDays?: number;
  isActive?: boolean;
}

export interface ProductWithCategory extends Product {
  category: Category;
}

// ========================================
// Inventory
// ========================================

export interface Inventory {
  id: string;
  productId: string;
  locationId: string;
  quantity: number;
  allocatedQuantity: number;
  lowStockAlert: boolean;
  lastUpdated: string;
}

export interface InventoryMovement {
  id: string;
  productId: string;
  fromLocationId?: string;
  toLocationId?: string;
  quantity: number;
  movementType: 'RECEIVE' | 'SHIP' | 'ADJUSTMENT' | 'TRANSFER';
  referenceType?: 'PURCHASE_ORDER' | 'SALES_ORDER' | 'STOCK_TAKE';
  referenceId?: string;
  notes?: string;
  userId: string;
  createdAt: string;
}

export interface LowStockItem {
  productId: string;
  productName: string;
  currentQuantity: number;
  reorderPoint: number;
  safetyStock: number;
  lowStockAlert: boolean;
}

// ========================================
// Sales Orders
// ========================================

export interface SalesOrder {
  id: string;
  orderNumber: string;
  customerId?: string;
  orderDate: string;
  requiredDate?: string;
  shippedDate?: string;
  status: 'DRAFT' | 'PROCESSING' | 'SHIPPED' | 'COMPLETED' | 'CANCELLED';
  totalAmount: number;
  createdAt: string;
  updatedAt: string;
}

export interface SalesOrderItem {
  id: string;
  salesOrderId: string;
  productId: string;
  quantity: number;
  unitPrice: number;
  discount?: number;
  allocatedQuantity?: number;
}

// ========================================
// Purchase Orders
// ========================================

export interface PurchaseOrder {
  id: string;
  orderNumber: string;
  supplierId: string;
  orderDate: string;
  expectedDate?: string;
  receivedDate?: string;
  status: 'DRAFT' | 'PLACED' | 'RECEIVED' | 'COMPLETED' | 'CANCELLED';
  totalAmount: number;
  createdAt: string;
  updatedAt: string;
}

export interface PurchaseOrderItem {
  id: string;
  purchaseOrderId: string;
  productId: string;
  quantity: number;
  unitPrice: number;
  receivedQuantity?: number;
}

// ========================================
// Customers
// ========================================

export interface Customer {
  id: string;
  name: string;
  email?: string;
  phone?: string;
  address?: string;
  city?: string;
  state?: string;
  zipCode?: string;
  country?: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

// ========================================
// Suppliers
// ========================================

export interface Supplier {
  id: string;
  name: string;
  email?: string;
  phone?: string;
  address?: string;
  city?: string;
  state?: string;
  zipCode?: string;
  country?: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

// ========================================
// Locations
// ========================================

export interface Location {
  id: string;
  name: string;
  type: 'WAREHOUSE' | 'STORE' | 'BIN' | 'OTHER';
  address?: string;
  city?: string;
  state?: string;
  zipCode?: string;
  country?: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

// ========================================
// Categories
// ========================================

export interface Category {
  id: string;
  name: string;
  description?: string;
  parentId?: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

// ========================================
// Forecasts
// ========================================

export interface Forecast {
  id: string;
  productId: string;
  locationId: string;
  forecastDate: string;
  forecastType: 'DAILY' | 'WEEKLY' | 'MONTHLY';
  quantity: number;
  confidenceLevel?: number;
  method: 'MOVING_AVERAGE' | 'EXPONENTIAL_SMOOTHING' | 'ARIMA' | 'PROPHET' | 'ML_REGRESSION';
  createdAt: string;
}

export interface ForecastingRequest {
  productId: string;
  locationId: string;
  startDate: string;
  endDate: string;
  forecastType: 'DAILY' | 'WEEKLY' | 'MONTHLY';
  method: 'MOVING_AVERAGE' | 'EXPONENTIAL_SMOOTHING' | 'ARIMA' | 'PROPHET' | 'ML_REGRESSION';
  historicalData?: {
    date: string;
    quantity: number;
  }[];
}

export interface ForecastingResponse {
  forecasts: Forecast[];
  metrics?: {
    meanAbsoluteError?: number;
    meanAbsolutePercentageError?: number;
    rootMeanSquaredError?: number;
    trainingDataPoints?: number;
  };
  modelParameters?: any;
}

// ========================================
// Replenishment
// ========================================

export interface ReplenishmentOrder {
  id: string;
  productId: string;
  sourceLocationId?: string;
  destinationLocationId: string;
  quantity: number;
  orderDate: string;
  expectedDate?: string;
  status: 'PENDING' | 'IN_PROGRESS' | 'COMPLETED';
  createdAt: string;
  updatedAt: string;
}

export interface ReplenishmentCalculation {
  productId: string;
  currentStock: number;
  allocatedStock: number;
  forecastedDemand: number;
  safetyStock: number;
  reorderPoint: number;
  replenishmentQuantity: number;
  orderType: 'NEW' | 'REPLENISH';
  priority: 'HIGH' | 'MEDIUM' | 'LOW';
}

// ========================================
// Reports & Analytics
// ========================================

export interface SalesReport {
  period: string;
  totalSales: number;
  totalOrders: number;
  averageOrderValue: number;
  topProducts: ProductSales[];
}

export interface ProductSales {
  productId: string;
  productName: string;
  quantitySold: number;
  totalRevenue: number;
  averagePrice: number;
}

export interface InventoryTurnoverReport {
  period: string;
  totalStockValue: number;
  totalSales: number;
  turnoverRatio: number;
  daysInInventory: number;
}

// ========================================
// AI/ML Features
// ========================================

export interface DemandPattern {
  dayOfWeek: string;
  peakHours: string[];
  lowPeriods: string[];
  seasonalTrends: string[];
}

export interface Anomaly {
  id: string;
  productId: string;
  locationId: string;
  anomalyDate: string;
  anomalyType: 'SPIKE' | 'DROP' | 'NO_ACTIVITY';
  observedValue: number;
  expectedValue: number;
  severity: 'LOW' | 'MEDIUM' | 'HIGH';
  notes?: string;
}

export interface PromotionImpact {
  promotionId: string;
  productId: string;
  liftPercentage: number;
  durationDays: number;
}

// ========================================
// API Response Structures
// ========================================

export interface PaginatedResponse<T> {
  data: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  hasNext: boolean;
  hasPrevious: boolean;
}

export interface ApiResponse<T> {
  success: boolean;
  data?: T;
  error?: {
    code: string;
    message: string;
    details?: any;
  };
  meta?: any;
}

// ========================================
// Validation Rules
// ========================================

export interface ValidationRule {
  field: string;
  validator: (value: any) => {
    isValid: boolean;
    message: string;
  };
  required?: boolean;
}
