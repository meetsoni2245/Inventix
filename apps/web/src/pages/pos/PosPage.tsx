import { useEffect, useRef, useState, type FormEvent } from "react";
import { ApiError } from "../../lib/api";
import { useOrganization } from "../../features/organization/OrganizationContext";
import { canLoadTenantDashboard, getOrganizationContextMessage } from "../../features/organization/selection";
import { getInventory } from "../../services/api/inventory";
import { getProducts } from "../../services/api/products";
import { loadProductsPageData, type ProductsPageData } from "../products/products-page-state";
import { checkout } from "../../services/api/sales";
import type { InventoryItem, Product, CheckoutResult } from "../../types";
import { Button } from "../../components/ui/Button";
import { Modal } from "../../components/ui/Modal";
import { BarcodeScanner } from "../../components/BarcodeScanner";
import { Card, CardContent, CardHeader } from "../../components/ui/Card";

// Simple INR formatter
const formatCurrency = (cents: number) =>
  new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", minimumFractionDigits: 2 }).format(cents / 100);

function parseCashReceivedInCents(value: string): number | null {
  const normalized = value.trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(normalized)) return null;
  const [rupees, paise = ""] = normalized.split(".");
  const cents = Number(rupees) * 100 + Number(paise.padEnd(2, "0"));
  return Number.isSafeInteger(cents) ? cents : null;
}

// ----- Cart Hook -----------------------------------------------------------
interface CartItem {
  product: Product;
  quantity: number;
}

function useCart(initialItems: CartItem[] = []) {
  const [items, setItems] = useState<CartItem[]>(initialItems);

  const addItem = (product: Product, quantity: number = 1, maxAvailable: number) => {
    setItems((current) => {
      const existing = current.find((i) => i.product.id === product.id);
      if (existing) {
        const newQty = Math.min(existing.quantity + quantity, maxAvailable);
        return current.map((i) => (i.product.id === product.id ? { ...i, quantity: newQty } : i));
      }
      const initQty = Math.min(quantity, maxAvailable);
      return [...current, { product, quantity: initQty }];
    });
  };

  const removeItem = (productId: string) => {
    setItems((current) => current.filter((i) => i.product.id !== productId));
  };

  const updateQuantity = (productId: string, quantity: number, maxAvailable: number) => {
    if (!Number.isSafeInteger(quantity) || maxAvailable < 1) return;
    setItems((current) => current.map((item) => item.product.id === productId
      ? { ...item, quantity: Math.min(Math.max(1, quantity), maxAvailable) }
      : item));
  };

  const clear = () => setItems([]);

  const subtotal = items.reduce((sum, i) => sum + i.product.unitPriceInCents * i.quantity, 0);
  // No tax rate is configured by the API, so checkout does not invent a tax amount.
  const tax = 0;
  const total = subtotal + tax;

  return { items, addItem, removeItem, updateQuantity, clear, subtotal, tax, total };
}

export function PosPage() {
  const { selectedOrganization, status } = useOrganization();
  const organizationId = selectedOrganization?.organizationId ?? null;

  if (!canLoadTenantDashboard(status, organizationId) || !selectedOrganization || !organizationId) {
    return (
      <section className="pos-page" aria-labelledby="pos-heading">
        <h1 id="pos-heading">POS</h1>
        <p role="status">{getOrganizationContextMessage(status) ?? "Select a verified organization to use POS."}</p>
      </section>
    );
  }

  return (
    <PosForOrganization
      key={organizationId}
      organizationId={organizationId}
      organizationName={selectedOrganization.organizationName}
    />
  );
}

function PosForOrganization({ organizationId, organizationName }: { organizationId: string; organizationName: string }) {

  const [pageState, setPageState] = useState<(ProductsPageData & { organizationId: string; isLoading: boolean; error?: string }) | null>(null);
  const [refreshVersion, setRefreshVersion] = useState(0);
  const requestIdRef = useRef(0);
  const mountedRef = useRef(true);

  const [now, setNow] = useState(new Date());
  useEffect(() => {
    const interval = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!organizationId) return;
    let active = true;
    requestIdRef.current += 1;
    setPageState({ organizationId, products: [], inventory: null, inventoryError: null, inventoryAuthorizationError: false, isLoading: true });

    loadProductsPageData(organizationId, getProducts, getInventory).then(
      (data) => {
        if (!active) return;
        setPageState({ organizationId, ...data, isLoading: false });
      },
      (error) => {
        if (!active) return;
        setPageState({
          organizationId,
          products: [],
          inventory: null,
          inventoryError: String(error),
          inventoryAuthorizationError: false,
          isLoading: false,
          error: String(error),
        });
      },
    );

    return () => {
      active = false;
    };
  }, [organizationId, refreshVersion]);

  const visibleState = pageState?.organizationId === organizationId ? pageState : null;
  const rawProducts: Product[] = visibleState?.products ?? [];
  const inventoryMap = new Map<string, InventoryItem>(
    (visibleState?.inventory ?? []).map((i: InventoryItem) => [i.productId, i]),
  );

  const [searchTerm, setSearchTerm] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("");
  const filteredProducts = rawProducts.filter((p) => {
    const term = searchTerm.toLowerCase();
    const matchesSearch = p.name.toLowerCase().includes(term) || p.sku.toLowerCase().includes(term) || (p.barcode ?? '').toLowerCase().includes(term);
    const matchesCategory = categoryFilter ? p.category === categoryFilter : true;
    return matchesSearch && matchesCategory;
  });

  const cart = useCart();

  const [isScannerOpen, setIsScannerOpen] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const checkoutInFlightRef = useRef(false);
  const [paymentMethod, setPaymentMethod] = useState("Cash");
  const [cashReceivedInput, setCashReceivedInput] = useState("");
  const [receipt, setReceipt] = useState<{ result: CheckoutResult | null; visible: boolean }>({ result: null, visible: false });
  const [errorMsg, setErrorMsg] = useState<string>("");
  const cashReceived = parseCashReceivedInCents(cashReceivedInput);
  const validCashReceived = cashReceived !== null && cashReceived >= cart.total;

  const addProductToCart = (product: Product) => {
    const inv = inventoryMap.get(product.id);
    const available = inv ? inv.quantity - inv.reservedQuantity : 0;
    if (available <= 0) {
      setErrorMsg(`Product "${product.name}" is out of stock.`);
      return;
    }
    cart.addItem(product, 1, available);
  };

  const handleCheckout = async (e: FormEvent) => {
    e.preventDefault();
    if (cart.items.length === 0) return;
    if (checkoutInFlightRef.current) return;
    if (!organizationId) {
      setErrorMsg("No active organization selected.");
      return;
    }
    if (paymentMethod !== "Cash") {
      setErrorMsg("Payment method not available – integration pending.");
      return;
    }
    if (!validCashReceived) {
      setErrorMsg("Enter a valid cash amount that covers the total.");
      return;
    }
    const invalidQuantity = cart.items.some((item) => {
      const stock = inventoryMap.get(item.product.id);
      return !stock || !Number.isSafeInteger(item.quantity) || item.quantity < 1 || item.quantity > stock.quantity - stock.reservedQuantity;
    });
    if (invalidQuantity) {
      setErrorMsg("Cart quantities exceed current available stock. Update the cart and retry.");
      return;
    }
    setErrorMsg("");
    checkoutInFlightRef.current = true;
    setIsSubmitting(true);
    try {
      // Single atomic multi-item checkout request
      const checkoutResult = await checkout(organizationId, {
        items: cart.items.map((i) => ({ productId: i.product.id, quantity: i.quantity })),
      });
      setReceipt({ result: checkoutResult, visible: true });
      setPageState((current) => current?.organizationId === organizationId
        ? {
            ...current,
            inventory: (current.inventory ?? []).map((record) => {
              const soldItem = checkoutResult.items.find((item) => item.productId === record.productId);
              return soldItem ? { ...record, quantity: record.quantity - soldItem.quantity } : record;
            }),
          }
        : current);
      cart.clear();
      setCashReceivedInput("");
    } catch (error) {
      if (error instanceof ApiError) setErrorMsg(`Sale failed: ${error.message}`);
      else setErrorMsg(`Unexpected error: ${String(error)}`);
    } finally {
      checkoutInFlightRef.current = false;
      setIsSubmitting(false);
    }
  };

  const categories = Array.from(new Set(rawProducts.map((p) => p.category).filter((c): c is string => Boolean(c))));

  return (
    <section className="pos-page" aria-labelledby="pos-heading">
      <header className="pos-header">
        <div className="pos-header-title">
          <h1 id="pos-heading">Inventix POS</h1>
          <span>{now.toLocaleString('en-IN')}</span>
        </div>
        <div className="pos-header-meta">
          <span>{organizationName}</span>
        </div>
      </header>

      <Button onClick={() => setIsScannerOpen(true)}>Scan barcode</Button>

      <div className="pos-filters">
        <label className="visually-hidden" htmlFor="pos-product-search">Search products</label>
        <input
          id="pos-product-search"
          type="text"
          placeholder="Search by name or SKU"
          value={searchTerm}
          onChange={(e) => setSearchTerm(e.target.value)}
          className="pos-search"
        />
        <label className="visually-hidden" htmlFor="pos-category-filter">Filter by category</label>
        <select
          id="pos-category-filter"
          value={categoryFilter}
          onChange={(e) => setCategoryFilter(e.target.value)}
          className="pos-category"
        >
          <option value="">All Categories</option>
          {categories.map((c) => (
            <option key={c} value={c}>{c}</option>
          ))}
        </select>
      </div>

      <BarcodeScanner
        organizationId={organizationId}
        isOpen={isScannerOpen}
        onClose={() => setIsScannerOpen(false)}
        onProductFound={(product) => {
          addProductToCart(product);
          setIsScannerOpen(false);
        }}
      />

      <Card className="catalogue-card">
        <CardHeader title="Products" action={(visibleState?.error || visibleState?.inventoryError) ? <Button type="button" variant="outline" size="sm" disabled={visibleState.isLoading} isLoading={visibleState.isLoading} onClick={() => setRefreshVersion((version) => version + 1)}>Retry</Button> : undefined} />
        <CardContent>
          {visibleState?.isLoading && <p role="status">Loading products…</p>}
          {visibleState?.error && <p className="error" role="alert">{visibleState.error}</p>}
          {!visibleState?.isLoading && visibleState?.inventoryError && <p className="error" role="alert">Inventory availability could not be verified. Checkout is disabled until inventory loads successfully. {visibleState.inventoryError}</p>}
          {filteredProducts.length === 0 && !visibleState?.isLoading && <p>No products match your criteria.</p>}
          {filteredProducts.length > 0 && (
            <div className="pos-catalogue-grid">
              {filteredProducts.map((p) => {
                const inv = inventoryMap.get(p.id);
                const available = inv ? inv.quantity - inv.reservedQuantity : 0;
                return (
                  <div key={p.id} className="pos-product-card">
                    <h3>{p.name}</h3>
                    <p className="pos-product-sku">SKU: {p.sku}</p>
                    <p className="pos-product-price">{formatCurrency(p.unitPriceInCents)}</p>
                    <p className={`pos-product-stock ${!inv ? "unavailable" : available > 0 ? "available" : "empty"}`}>{!inv ? "Stock unavailable" : `Stock: ${available}`}</p>
                    <Button disabled={!inv || available <= 0 || Boolean(visibleState?.inventoryError)} onClick={() => addProductToCart(p)}>
                      {!inv ? "Stock unavailable" : available <= 0 ? "Out of Stock" : "Add"}
                    </Button>
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      <aside className="pos-cart">
        <h2>Cart</h2>
        {cart.items.length === 0 && <p>Cart is empty.</p>}
        {cart.items.length > 0 && (
          <form onSubmit={handleCheckout}>
            <ul>
              {cart.items.map((ci) => {
                const inv = inventoryMap.get(ci.product.id);
                const maxQty = inv ? inv.quantity - inv.reservedQuantity : ci.quantity;
                const warning = ci.quantity > maxQty ? "Exceeds stock" : "";
                return (
              <li key={ci.product.id} className="pos-cart-line">
                    <span className="pos-cart-product">{ci.product.name}</span>
                    <input
                      type="number"
                      min={1}
                      max={maxQty}
                      value={ci.quantity}
                      onChange={(e) => cart.updateQuantity(ci.product.id, Number(e.target.value), maxQty)}
                      className="pos-cart-quantity"
                    />
                    {warning && <span className="pos-cart-warning">{warning}</span>}
                    <span className="pos-cart-line-total">{formatCurrency(ci.product.unitPriceInCents * ci.quantity)}</span>
                    <Button type="button" onClick={() => cart.removeItem(ci.product.id)} variant="secondary" size="sm">Remove</Button>
                  </li>
                );
              })}
            </ul>
            <div className="pos-cart-summary">
              <p>Subtotal: {formatCurrency(cart.subtotal)}</p>
              <p className="font-bold">Total: {formatCurrency(cart.total)}</p>
            </div>
            <div className="pos-payment-methods">
              <p>Payment method</p>
              <label><input type="radio" name="payment" value="Cash" checked={paymentMethod === "Cash"} onChange={() => setPaymentMethod("Cash")} /> Cash</label>
              <label className="payment-unavailable"><input type="radio" name="payment" value="UPI" checked={paymentMethod === "UPI"} onChange={() => setPaymentMethod("UPI")} disabled /> UPI (pending)</label>
              <label className="payment-unavailable"><input type="radio" name="payment" value="Card" checked={paymentMethod === "Card"} onChange={() => setPaymentMethod("Card")} disabled /> Card (pending)</label>
            </div>
            {paymentMethod === "Cash" && (
              <div className="pos-cash-field">
                <label>
                  Amount Received (₹):
                  <input
                    type="number"
                    min={0}
                    step={0.01}
                    value={cashReceivedInput}
                    onChange={(e) => setCashReceivedInput(e.target.value)}
                    className="pos-cash-input"
                  />
                </label>
                {validCashReceived && cashReceived !== null && <p className="cash-change">Change: {formatCurrency(cashReceived - cart.total)}</p>}
                {!validCashReceived && <p className="cash-validation-error">Insufficient or invalid cash received.</p>}
              </div>
            )}
            {errorMsg && <p className="error" role="alert">{errorMsg}</p>}
            <div className="pos-cart-actions"><Button type="submit" isLoading={isSubmitting} disabled={isSubmitting || (paymentMethod === "Cash" && !validCashReceived)} className="pos-checkout-button">Place Order</Button>
            <Button type="button" variant="secondary" onClick={cart.clear} disabled={isSubmitting}>Clear Cart</Button></div>
          </form>
        )}
      </aside>

      <Modal isOpen={receipt.visible} onClose={() => setReceipt({ result: null, visible: false })} title="Receipt" maxWidth="md">
        <div className="receipt-content">
          <h3>Sale receipt</h3>
          {receipt.result && (
            <>
              <p className="receipt-transaction">Transaction #{receipt.result.transaction.id}</p>
              <table className="receipt-table">
                <thead>
                  <tr>
                    <th>Product</th>
                    <th>Qty</th>
                    <th className="numeric">Price</th>
                    <th className="numeric">Total</th>
                  </tr>
                </thead>
                <tbody>
                  {receipt.result.items.map((item) => {
                    const prod = rawProducts.find((p) => p.id === item.productId);
                    return (
                      <tr key={item.id}>
                        <td>{prod?.name ?? item.productId}</td>
                        <td>{item.quantity}</td>
                        <td className="numeric">{formatCurrency(item.unitPriceInCents)}</td>
                        <td className="numeric">{formatCurrency(item.totalPriceInCents)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <div className="receipt-summary">
                <p><strong>Total: {formatCurrency(receipt.result.transaction.totalPriceInCents)}</strong></p>
                <p>Date: {new Date(receipt.result.transaction.soldAt).toLocaleString('en-IN')}</p>
              </div>
            </>
          )}
          <Button onClick={() => setReceipt({ result: null, visible: false })}>Done</Button>
        </div>
      </Modal>
    </section>
  );
}

export default PosPage;
