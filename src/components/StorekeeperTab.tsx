import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { doc, runTransaction, serverTimestamp, setDoc } from 'firebase/firestore';
import type {
  Product,
  ProductCategory,
  ProductRequest,
  ProductUnit,
  PurchaseRecord,
  UserProfile,
} from '../types';
import { PRODUCT_CATEGORIES, PRODUCT_UNITS } from '../types';
import { db, extractFriendlyError, handleFirestoreError, OperationType } from '../lib/firebase';
import {
  computeNextSequentialCode,
  formatMoney,
  formatTimestampIST,
  generateSafeDocId,
  roundMoney,
  todayIST,
} from '../lib/utils';

const SUPPLIER_OPTIONS = [
  'CERA',
  'ORIENTBELL',
  'MAPEI',
  'KWATRA',
  'ELEGANCE BATH',
  'OTHERS',
] as const;

interface StorekeeperTabProps {
  products: Product[];
  purchases: PurchaseRecord[];
  productRequests: ProductRequest[];
  profile: UserProfile;
  isAdmin?: boolean;
  onNotify: (kind: 'success' | 'error', text: string) => void;
}

export function StorekeeperTab({
  products,
  purchases,
  productRequests,
  profile,
  isAdmin = false,
  onNotify,
}: StorekeeperTabProps) {
  const [purDate, setPurDate] = useState(todayIST());
  const [purSupplier, setPurSupplier] = useState('');
  const [purOtherSupplier, setPurOtherSupplier] = useState('');
  const [purProductId, setPurProductId] = useState('');
  const [purSearchText, setPurSearchText] = useState('');
  const [showPurSuggestions, setShowPurSuggestions] = useState(false);
  const [highlightIndex, setHighlightIndex] = useState(0);
  const [purQtyStr, setPurQtyStr] = useState('');
  const [purCostStr, setPurCostStr] = useState('');
  const [savingPurchase, setSavingPurchase] = useState(false);

  const productSearchContainerRef = useRef<HTMLDivElement | null>(null);
  const purQtyInputRef = useRef<HTMLInputElement | null>(null);

  const [deletingPurchase, setDeletingPurchase] = useState<PurchaseRecord | null>(null);
  const [reverseStockOnDelete, setReverseStockOnDelete] = useState(true);
  const [deletingPurchaseBusy, setDeletingPurchaseBusy] = useState(false);

  const [prodName, setProdName] = useState('');
  const [prodCat, setProdCat] = useState<ProductCategory>('Tiles');
  const [prodUnit, setProdUnit] = useState<ProductUnit>('Box');
  const [prodSpec, setProdSpec] = useState('');
  const [prodRateStr, setProdRateStr] = useState('');
  const [prodStockStr, setProdStockStr] = useState('0');
  const [savingProduct, setSavingProduct] = useState(false);

  useEffect(() => {
    function handleDocClick(e: MouseEvent) {
      if (
        productSearchContainerRef.current &&
        !productSearchContainerRef.current.contains(e.target as Node)
      ) {
        setShowPurSuggestions(false);
      }
    }
    document.addEventListener('mousedown', handleDocClick);
    return () => document.removeEventListener('mousedown', handleDocClick);
  }, []);

  const productMap = useMemo(() => {
    const map = new Map<string, Product>();
    for (const p of products) map.set(p.id, p);
    return map;
  }, [products]);

  const selectedPurProduct = useMemo(
    () => (purProductId ? productMap.get(purProductId) ?? null : null),
    [purProductId, productMap],
  );

  const productSuggestions = useMemo(() => {
    const q = purSearchText.trim().toLowerCase();
    return products
      .filter(
        (p) =>
          !q ||
          p.sku_name.toLowerCase().includes(q) ||
          p.category.toLowerCase().includes(q) ||
          p.size_spec.toLowerCase().includes(q),
      )
      .slice(0, 10);
  }, [products, purSearchText]);

  function handleSelectPurProduct(product: Product) {
    setPurProductId(product.id);
    setPurSearchText(`${product.sku_name} (${product.size_spec})`);
    setPurCostStr(String(product.default_rate ?? 0));
    setShowPurSuggestions(false);
    setHighlightIndex(0);
  }

  function handlePurSearchInput(val: string) {
    setPurSearchText(val);
    const currentLabel = selectedPurProduct
      ? `${selectedPurProduct.sku_name} (${selectedPurProduct.size_spec})`
      : '';
    if (val !== currentLabel) {
      setPurProductId('');
      setPurCostStr('');
    }
    setShowPurSuggestions(true);
    setHighlightIndex(0);
  }

  function handlePurSearchKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!showPurSuggestions) {
        setShowPurSuggestions(true);
        setHighlightIndex(0);
      } else if (productSuggestions.length > 0) {
        setHighlightIndex((prev) => (prev + 1) % productSuggestions.length);
      }
      return;
    }

    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (!showPurSuggestions) {
        setShowPurSuggestions(true);
        setHighlightIndex(Math.max(0, productSuggestions.length - 1));
      } else if (productSuggestions.length > 0) {
        setHighlightIndex((prev) => (prev - 1 + productSuggestions.length) % productSuggestions.length);
      }
      return;
    }

    if (e.key === 'Escape') {
      setShowPurSuggestions(false);
      return;
    }

    if (e.key === 'Enter') {
      if (showPurSuggestions && productSuggestions.length > 0) {
        e.preventDefault();
        const idx = Math.min(highlightIndex, productSuggestions.length - 1);
        const chosen = productSuggestions[Math.max(0, idx)];
        if (chosen) {
          handleSelectPurProduct(chosen);
          requestAnimationFrame(() => {
            purQtyInputRef.current?.focus();
            purQtyInputRef.current?.select();
          });
        }
      }
    }
  }

  async function handleAddPurchase(e: React.FormEvent) {
    e.preventDefault();
    const product = selectedPurProduct;
    if (!product) {
      onNotify('error', 'Search and select a product first.');
      return;
    }

    const supplier =
      purSupplier === 'OTHERS' ? purOtherSupplier.trim().slice(0, 120) : purSupplier.trim();
    const qtyAdded = parseFloat(purQtyStr) || 0;
    const unitCost = roundMoney(Math.max(0, parseFloat(purCostStr) || 0));

    if (!purSupplier) {
      onNotify('error', 'Select a supplier.');
      return;
    }
    if (purSupplier === 'OTHERS' && !supplier) {
      onNotify('error', 'Enter the vendor name.');
      return;
    }
    if (qtyAdded <= 0) {
      onNotify('error', 'Enter a positive quantity.');
      return;
    }

    const purchaseNo = computeNextSequentialCode(
      'PUR',
      purchases.map((p) => p.purchase_no),
      1001,
    );
    let targetPurchaseId = purchaseNo;

    setSavingPurchase(true);
    try {
      await runTransaction(db, async (tx) => {
        const prodRef = doc(db, 'products', product.id);
        const prodSnap = await tx.get(prodRef);
        if (!prodSnap.exists()) {
          throw new Error('Selected product no longer exists.');
        }

        let purRef = doc(db, 'purchases', targetPurchaseId);
        const existingPurSnap = await tx.get(purRef);
        if (existingPurSnap.exists()) {
          targetPurchaseId = generateSafeDocId('PUR');
          purRef = doc(db, 'purchases', targetPurchaseId);
        }

        const now = serverTimestamp();
        const curStock = Number(prodSnap.data().current_stock) || 0;
        const nextStock = roundMoney(curStock + qtyAdded);

        tx.update(prodRef, {
          current_stock: nextStock,
          updatedAt: now,
          updatedBy: (profile.username || 'owner').trim() || 'owner',
        });

        const resolvedEnteredBy = (profile.displayName || profile.username || 'Owner').trim() || 'Owner';

        tx.set(purRef, {
          purchase_no: purchaseNo,
          date: purDate || todayIST(),
          supplier,
          product_id: product.id,
          sku_name: product.sku_name,
          unit: product.unit,
          qty_added: qtyAdded,
          unit_cost: unitCost,
          entered_by: resolvedEnteredBy,
          uid: profile.uid || 'owner',
          createdAt: now,
        });
      });

      onNotify('success', `Added ${qtyAdded} ${product.unit} to ${product.sku_name}.`);
      setPurSupplier('');
      setPurOtherSupplier('');
      setPurProductId('');
      setPurSearchText('');
      setShowPurSuggestions(false);
      setHighlightIndex(0);
      setPurQtyStr('');
      setPurCostStr('');
      setPurDate(todayIST());
    } catch (err) {
      if (err instanceof Error && err.message.includes('permission-denied')) {
        try {
          handleFirestoreError(err, OperationType.WRITE, `purchases/${targetPurchaseId}`);
        } catch (wrapped) {
          onNotify('error', extractFriendlyError(wrapped, 'Could not record purchase.'));
          return;
        }
      }
      onNotify('error', extractFriendlyError(err, 'Could not record purchase.'));
    } finally {
      setSavingPurchase(false);
    }
  }

  async function handleAddProduct(e: React.FormEvent) {
    e.preventDefault();
    const skuName = prodName.trim().slice(0, 140);
    const sizeSpec = prodSpec.trim().slice(0, 100);
    const defaultRate = roundMoney(Math.max(0, Math.min(10000000, parseFloat(prodRateStr) || 0)));
    const openingStock = Math.max(0, Math.min(10000000, parseInt(prodStockStr, 10) || 0));

    if (!skuName || !sizeSpec) {
      onNotify('error', 'Enter SKU Name and Size / Spec.');
      return;
    }

    setSavingProduct(true);
    if (isAdmin) {
      const productId = generateSafeDocId('P');
      try {
        await setDoc(doc(db, 'products', productId), {
          sku_name: skuName,
          category: prodCat,
          size_spec: sizeSpec,
          unit: prodUnit,
          default_rate: defaultRate,
          current_stock: openingStock,
          updatedAt: serverTimestamp(),
          updatedBy: (profile.username || 'owner').trim().slice(0, 64) || 'owner',
        });

        onNotify('success', `Product "${skuName}" added to catalog.`);
        setProdName('');
        setProdSpec('');
        setProdRateStr('');
        setProdStockStr('0');
      } catch (err) {
        if (err instanceof Error && err.message.includes('permission-denied')) {
          try {
            handleFirestoreError(err, OperationType.CREATE, `products/${productId}`);
          } catch (wrapped) {
            onNotify('error', extractFriendlyError(wrapped, 'Could not add product.'));
            return;
          }
        }
        onNotify('error', extractFriendlyError(err, 'Could not add product.'));
      } finally {
        setSavingProduct(false);
      }
      return;
    }

    const requestId = generateSafeDocId('PR');
    const requestedBy = (profile.displayName || profile.username || 'Storekeeper').trim().slice(0, 80) || 'Storekeeper';
    const requestedByUsername = (profile.username || 'staff').trim().slice(0, 64) || 'staff';
    try {
      const now = serverTimestamp();
      await setDoc(doc(db, 'product_requests', requestId), {
        sku_name: skuName,
        category: prodCat,
        size_spec: sizeSpec,
        unit: prodUnit,
        default_rate: defaultRate,
        current_stock: openingStock,
        status: 'Pending',
        requested_by: requestedBy,
        requested_by_username: requestedByUsername,
        uid: profile.uid || 'owner',
        createdAt: now,
        updatedAt: now,
      });

      onNotify('success', `Product request "${skuName}" sent for Admin approval.`);
      setProdName('');
      setProdSpec('');
      setProdRateStr('');
      setProdStockStr('0');
    } catch (err) {
      if (err instanceof Error && err.message.includes('permission-denied')) {
        try {
          handleFirestoreError(err, OperationType.CREATE, `product_requests/${requestId}`);
        } catch (wrapped) {
          onNotify('error', extractFriendlyError(wrapped, 'Could not submit product request.'));
          return;
        }
      }
      onNotify('error', extractFriendlyError(err, 'Could not submit product request.'));
    } finally {
      setSavingProduct(false);
    }
  }

  async function handleConfirmDeletePurchase() {
    if (!isAdmin || !deletingPurchase) return;
    const target = deletingPurchase;
    setDeletingPurchaseBusy(true);

    try {
      await runTransaction(db, async (tx) => {
        const purRef = doc(db, 'purchases', target.id);
        const prodRef = doc(db, 'products', target.product_id);

        let prodExists = false;
        let currentStock = 0;
        if (reverseStockOnDelete) {
          const prodSnap = await tx.get(prodRef);
          if (prodSnap.exists()) {
            prodExists = true;
            currentStock = Number(prodSnap.data().current_stock) || 0;
          }
        }

        if (reverseStockOnDelete && prodExists) {
          tx.update(prodRef, {
            current_stock: roundMoney(currentStock - target.qty_added),
            updatedAt: serverTimestamp(),
            updatedBy: (profile.username || 'owner').trim() || 'owner',
          });
        }

        tx.delete(purRef);
      });

      onNotify(
        'success',
        `Deleted purchase entry ${target.purchase_no}${reverseStockOnDelete ? ' and deducted stock' : ''}.`,
      );
      setDeletingPurchase(null);
    } catch (err) {
      if (err instanceof Error && err.message.includes('permission-denied')) {
        try {
          handleFirestoreError(err, OperationType.DELETE, `purchases/${target.id}`);
        } catch (wrapped) {
          onNotify('error', extractFriendlyError(wrapped, 'Could not delete purchase entry.'));
          return;
        }
      }
      onNotify('error', extractFriendlyError(err, 'Could not delete purchase entry.'));
    } finally {
      setDeletingPurchaseBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-5">
          <h2 className="text-lg font-bold text-slate-900">Record Incoming Stock (Purchase)</h2>
          <form onSubmit={(e) => void handleAddPurchase(e)} className="space-y-3.5 mt-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="pur-date" className="block text-xs font-semibold text-slate-600 mb-1">
                  Purchase Date *
                </label>
                <input
                  id="pur-date"
                  type="date"
                  required
                  value={purDate}
                  onChange={(e) => setPurDate(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white"
                />
              </div>
              <div>
                <label htmlFor="pur-by" className="block text-xs font-semibold text-slate-600 mb-1">
                  Entered By *
                </label>
                <input
                  id="pur-by"
                  type="text"
                  readOnly
                  required
                  value={(profile.displayName || profile.username || 'Owner').trim() || 'Owner'}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-slate-100 text-slate-700"
                />
              </div>
            </div>

            <div className="space-y-3">
              <div>
                <label htmlFor="pur-supplier" className="block text-xs font-semibold text-slate-600 mb-1">
                  Supplier Name *
                </label>
                <select
                  id="pur-supplier"
                  required
                  value={purSupplier}
                  onChange={(e) => {
                    const nextVal = e.target.value;
                    setPurSupplier(nextVal);
                    if (nextVal !== 'OTHERS') {
                      setPurOtherSupplier('');
                    }
                  }}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white font-medium"
                >
                  <option value="">Select supplier...</option>
                  {SUPPLIER_OPTIONS.map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </select>
              </div>

              {purSupplier === 'OTHERS' && (
                <div>
                  <label htmlFor="pur-other-supplier" className="block text-xs font-semibold text-slate-600 mb-1">
                    Vendor Name *
                  </label>
                  <input
                    id="pur-other-supplier"
                    type="text"
                    required
                    autoFocus
                    maxLength={120}
                    value={purOtherSupplier}
                    onChange={(e) => setPurOtherSupplier(e.target.value)}
                    placeholder="Enter vendor name..."
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white"
                  />
                </div>
              )}
            </div>

            <div ref={productSearchContainerRef} className="relative">
              <label htmlFor="pur-product-search" className="block text-xs font-semibold text-slate-600 mb-1">
                Search &amp; Select Product *
              </label>
              <div className="relative">
                <input
                  id="pur-product-search"
                  type="text"
                  autoComplete="off"
                  value={purSearchText}
                  disabled={products.length === 0}
                  onFocus={() => {
                    setShowPurSuggestions(true);
                    setHighlightIndex(0);
                  }}
                  onChange={(e) => handlePurSearchInput(e.target.value)}
                  onKeyDown={handlePurSearchKeyDown}
                  placeholder={
                    products.length === 0
                      ? 'No products available'
                      : 'Search by SKU name, category, or size...'
                  }
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 pr-8 text-sm bg-white disabled:bg-slate-100"
                />
                {purSearchText && (
                  <button
                    type="button"
                    aria-label="Clear selected product"
                    onClick={() => {
                      setPurProductId('');
                      setPurSearchText('');
                      setPurCostStr('');
                      setShowPurSuggestions(true);
                      setHighlightIndex(0);
                    }}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 font-bold text-base cursor-pointer"
                  >
                    ×
                  </button>
                )}
              </div>

              {showPurSuggestions && products.length > 0 && (
                <div className="suggestions-box absolute left-0 right-0 top-[62px] z-40 bg-white border border-slate-300 rounded-xl shadow-lg divide-y divide-slate-100 overflow-hidden max-h-72 overflow-y-auto">
                  {productSuggestions.length > 0 ? (
                    <>
                      {productSuggestions.map((p, sIdx) => {
                        const safeHighlight = Math.min(highlightIndex, productSuggestions.length - 1);
                        return (
                          <button
                            key={p.id}
                            type="button"
                            onMouseDown={(e) => e.preventDefault()}
                            onMouseEnter={() => setHighlightIndex(sIdx)}
                            onClick={() => handleSelectPurProduct(p)}
                            className={`w-full text-left p-2.5 cursor-pointer flex justify-between items-center gap-2 transition-colors ${
                              sIdx === safeHighlight
                                ? 'bg-amber-100 border-l-4 border-l-amber-500'
                                : 'hover:bg-amber-50'
                            }`}
                          >
                            <div>
                              <div className="font-semibold text-slate-800 text-xs">{p.sku_name}</div>
                              <div className="text-[11px] text-slate-500">
                                {p.category} • {p.size_spec}
                              </div>
                            </div>
                            <div className="text-right shrink-0 tabular-nums">
                              <div className="text-xs font-mono font-bold text-slate-900">
                                ₹{p.default_rate}
                              </div>
                              <div
                                className={`text-[11px] ${
                                  p.current_stock <= 20
                                    ? 'text-rose-600 font-bold'
                                    : 'text-emerald-700'
                                }`}
                              >
                                Stock: {p.current_stock} {p.unit}
                              </div>
                            </div>
                          </button>
                        );
                      })}
                      <div className="px-2.5 py-1 bg-slate-50 text-[10px] text-slate-500 flex justify-between sticky bottom-0">
                        <span>Press Enter to select</span>
                        <span>↑↓ to navigate</span>
                      </div>
                    </>
                  ) : (
                    <div className="p-3 text-xs text-slate-500">No matching products found.</div>
                  )}
                </div>
              )}

              {selectedPurProduct ? (
                <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px] bg-emerald-50 border border-emerald-200 rounded-lg px-2.5 py-1 text-emerald-900">
                  <span>
                    Selected: <strong>{selectedPurProduct.category}</strong> • {selectedPurProduct.size_spec}
                  </span>
                  <span className="font-mono font-bold tabular-nums">
                    Rate: ₹{formatMoney(selectedPurProduct.default_rate)}/{selectedPurProduct.unit} • Stock:{' '}
                    {selectedPurProduct.current_stock} {selectedPurProduct.unit}
                  </span>
                </div>
              ) : (
                purSearchText.trim() !== '' &&
                !showPurSuggestions && (
                  <p className="mt-1 text-[11px] text-rose-600 font-medium">
                    Please pick a matching product from the suggestions.
                  </p>
                )
              )}
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="pur-qty" className="block text-xs font-semibold text-slate-600 mb-1">
                  Quantity Added *
                </label>
                <input
                  ref={purQtyInputRef}
                  id="pur-qty"
                  type="number"
                  min="1"
                  step="1"
                  required
                  value={purQtyStr}
                  onChange={(e) => setPurQtyStr(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono tabular-nums"
                />
              </div>
              <div>
                <label htmlFor="pur-cost" className="block text-xs font-semibold text-slate-600 mb-1">
                  Unit Cost (₹{selectedPurProduct ? ` / ${selectedPurProduct.unit}` : ''}) *
                </label>
                <input
                  id="pur-cost"
                  type="number"
                  min="0"
                  step="0.01"
                  required
                  value={purCostStr}
                  onChange={(e) => setPurCostStr(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono tabular-nums"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={savingPurchase || products.length === 0}
              className="w-full bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white font-bold py-2.5 rounded-xl transition cursor-pointer"
            >
              {savingPurchase ? 'Recording Purchase...' : '+ Record Purchase & Update Stock'}
            </button>
          </form>
        </div>

        <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-5">
          <h2 className="text-lg font-bold text-slate-900">
            {isAdmin ? 'Quick Add New Product' : 'Request New Product'}
          </h2>
          {!isAdmin && (
            <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5 mt-2">
              New products require Admin approval before appearing in the product database.
            </p>
          )}
          <form onSubmit={(e) => void handleAddProduct(e)} className="space-y-3.5 mt-3">
            <div>
              <label htmlFor="prod-name" className="block text-xs font-semibold text-slate-600 mb-1">
                SKU Name *
              </label>
              <input
                id="prod-name"
                type="text"
                required
                value={prodName}
                onChange={(e) => setProdName(e.target.value)}
                placeholder="e.g., Italian Marble GVT Ivory"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="prod-cat" className="block text-xs font-semibold text-slate-600 mb-1">
                  Category *
                </label>
                <select
                  id="prod-cat"
                  required
                  value={prodCat}
                  onChange={(e) => setProdCat(e.target.value as ProductCategory)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white"
                >
                  {PRODUCT_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="prod-unit" className="block text-xs font-semibold text-slate-600 mb-1">
                  Unit *
                </label>
                <select
                  id="prod-unit"
                  required
                  value={prodUnit}
                  onChange={(e) => setProdUnit(e.target.value as ProductUnit)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white"
                >
                  {PRODUCT_UNITS.map((u) => (
                    <option key={u} value={u}>
                      {u}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label htmlFor="prod-spec" className="block text-xs font-semibold text-slate-600 mb-1">
                Size / Spec *
              </label>
              <input
                id="prod-spec"
                type="text"
                required
                value={prodSpec}
                onChange={(e) => setProdSpec(e.target.value)}
                placeholder="e.g., 600x1200mm"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="prod-rate" className="block text-xs font-semibold text-slate-600 mb-1">
                  Default Sale Rate (₹) *
                </label>
                <input
                  id="prod-rate"
                  type="number"
                  min="0"
                  step="0.01"
                  required
                  value={prodRateStr}
                  onChange={(e) => setProdRateStr(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono tabular-nums"
                />
              </div>
              <div>
                <label htmlFor="prod-stock" className="block text-xs font-semibold text-slate-600 mb-1">
                  Opening Stock *
                </label>
                <input
                  id="prod-stock"
                  type="number"
                  min="0"
                  step="1"
                  required
                  value={prodStockStr}
                  onChange={(e) => setProdStockStr(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono tabular-nums"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={savingProduct}
              className={`w-full disabled:opacity-60 font-bold py-2.5 rounded-xl transition cursor-pointer ${
                isAdmin
                  ? 'bg-slate-900 hover:bg-slate-800 text-white'
                  : 'bg-amber-500 hover:bg-amber-400 text-slate-950'
              }`}
            >
              {savingProduct
                ? isAdmin
                  ? 'Adding Product...'
                  : 'Submitting Request...'
                : isAdmin
                  ? '+ Add Product to Catalog'
                  : 'Submit for Admin Approval'}
            </button>
          </form>
        </div>
      </div>

      {!isAdmin && productRequests.length > 0 && (
        <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-5">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <h3 className="text-base font-bold text-slate-900">Product Approval Requests</h3>
            <span className="text-xs text-slate-500">
              {productRequests.filter((r) => r.status === 'Pending').length} Pending
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left min-w-[660px]">
              <thead className="bg-slate-50 text-slate-600 text-xs uppercase border-b border-slate-200">
                <tr>
                  <th className="px-3 py-2">Submitted</th>
                  <th className="px-3 py-2">SKU Name</th>
                  <th className="px-3 py-2">Category / Size</th>
                  <th className="px-3 py-2 text-right">Rate (₹)</th>
                  <th className="px-3 py-2 text-right">Opening Stock</th>
                  <th className="px-3 py-2 text-center">Status</th>
                  <th className="px-3 py-2">Admin Note</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {productRequests.map((req) => (
                  <tr key={req.id} className="hover:bg-slate-50">
                    <td className="px-3 py-2 text-xs text-slate-500 whitespace-nowrap tabular-nums">
                      {formatTimestampIST(req.createdAt)}
                    </td>
                    <td className="px-3 py-2 font-semibold text-slate-900">{req.sku_name}</td>
                    <td className="px-3 py-2 text-xs text-slate-600">
                      {req.category} • {req.size_spec} ({req.unit})
                    </td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums">
                      ₹{formatMoney(Number(req.default_rate))}
                    </td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums">
                      {req.current_stock} {req.unit}
                    </td>
                    <td className="px-3 py-2 text-center">
                      <span
                        className={`inline-block px-2 py-0.5 rounded-md text-xs font-bold ${
                          req.status === 'Pending'
                            ? 'bg-amber-100 text-amber-800 border border-amber-200'
                            : req.status === 'Approved'
                              ? 'bg-emerald-100 text-emerald-800 border border-emerald-200'
                              : 'bg-rose-100 text-rose-800 border border-rose-200'
                        }`}
                      >
                        {req.status}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-xs text-slate-500">
                      {req.admin_note || (req.status === 'Approved' ? 'Added to catalog' : '—')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-5">
        <h3 className="text-base font-bold text-slate-900 mb-3">Purchase History</h3>
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left min-w-[600px]">
            <thead className="bg-slate-50 text-slate-600 text-xs uppercase border-b border-slate-200">
              <tr>
                <th className="px-3 py-2">Date</th>
                <th className="px-3 py-2">Supplier</th>
                <th className="px-3 py-2">Product</th>
                <th className="px-3 py-2 text-right">Qty Added</th>
                <th className="px-3 py-2 text-right">Unit Cost</th>
                <th className="px-3 py-2">Entered By</th>
                {isAdmin && <th className="px-3 py-2 text-center">Action</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {purchases.length === 0 ? (
                <tr>
                  <td colSpan={isAdmin ? 7 : 6} className="px-3 py-6 text-center text-slate-400">
                    No purchases logged yet.
                  </td>
                </tr>
              ) : (
                purchases.map((pur) => {
                  const p = productMap.get(pur.product_id);
                  return (
                    <tr key={pur.id} className="hover:bg-slate-50">
                      <td className="px-3 py-2 text-slate-600 tabular-nums">{pur.date}</td>
                      <td className="px-3 py-2 font-medium text-slate-900">{pur.supplier}</td>
                      <td className="px-3 py-2">{p ? p.sku_name : pur.sku_name}</td>
                      <td className="px-3 py-2 text-right font-mono font-bold text-emerald-700 tabular-nums">
                        +{pur.qty_added} {p ? p.unit : pur.unit}
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums">
                        ₹{formatMoney(Number(pur.unit_cost))}
                      </td>
                      <td className="px-3 py-2 text-slate-500">{pur.entered_by}</td>
                      {isAdmin && (
                        <td className="px-3 py-2 text-center">
                          <button
                            type="button"
                            onClick={() => {
                              setReverseStockOnDelete(true);
                              setDeletingPurchase(pur);
                            }}
                            className="text-xs font-semibold text-rose-600 hover:text-rose-800 hover:bg-rose-50 px-2 py-0.5 rounded cursor-pointer transition"
                          >
                            Delete
                          </button>
                        </td>
                      )}
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {isAdmin && deletingPurchase && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl border border-rose-200 max-w-md w-full p-6 space-y-4">
            <div className="flex items-start justify-between border-b border-slate-100 pb-3">
              <div>
                <h3 className="text-lg font-bold text-slate-900">Delete Stock Purchase Entry</h3>
                <p className="text-xs text-rose-600 font-medium">
                  Admin confirmation required to remove {deletingPurchase.purchase_no}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDeletingPurchase(null)}
                disabled={deletingPurchaseBusy}
                className="text-slate-400 hover:text-slate-700 text-xl font-bold px-1 cursor-pointer"
                aria-label="Close"
              >
                ×
              </button>
            </div>

            <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 space-y-1.5 text-xs">
              <div className="flex justify-between">
                <span className="text-slate-500">Product:</span>
                <span className="font-bold text-slate-900">{deletingPurchase.sku_name}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Supplier:</span>
                <span className="font-medium text-slate-800">{deletingPurchase.supplier}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Quantity Added:</span>
                <span className="font-mono font-bold text-emerald-700">
                  +{deletingPurchase.qty_added} {deletingPurchase.unit}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Date:</span>
                <span className="text-slate-800 tabular-nums">{deletingPurchase.date}</span>
              </div>
            </div>

            <label className="flex items-start gap-2.5 p-3 rounded-xl border border-slate-200 bg-amber-50/40 cursor-pointer">
              <input
                type="checkbox"
                checked={reverseStockOnDelete}
                onChange={(e) => setReverseStockOnDelete(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-slate-300 text-amber-600 focus:ring-amber-500"
              />
              <div>
                <span className="text-xs font-bold text-slate-900">
                  Deduct +{deletingPurchase.qty_added} {deletingPurchase.unit} from current stock
                </span>
                <p className="text-[11px] text-slate-600">
                  Reverses the stock addition in the product catalog when deleting this purchase log.
                </p>
              </div>
            </label>

            <div className="flex gap-2 pt-1">
              <button
                type="button"
                onClick={() => setDeletingPurchase(null)}
                disabled={deletingPurchaseBusy}
                className="flex-1 px-4 py-2.5 rounded-xl border border-slate-300 hover:bg-slate-100 text-slate-700 text-sm font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmDeletePurchase()}
                disabled={deletingPurchaseBusy}
                className="flex-1 bg-rose-600 hover:bg-rose-500 disabled:opacity-50 text-white font-bold py-2.5 rounded-xl text-sm transition cursor-pointer"
              >
                {deletingPurchaseBusy ? 'Deleting...' : 'Delete Entry'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
