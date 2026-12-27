import { useMemo, useState } from 'react';
import { deleteDoc, doc, serverTimestamp, writeBatch } from 'firebase/firestore';
import { FileSpreadsheet } from 'lucide-react';
import type { Product, ProductRequest, UserProfile } from '../types';
import { DEFAULT_STARTER_PRODUCTS, PRODUCT_CATEGORIES } from '../types';
import { db, extractFriendlyError, handleFirestoreError, OperationType } from '../lib/firebase';
import { formatMoney } from '../lib/utils';
import { ImportProductsExcelModal } from './ImportProductsExcelModal';
import { ProductRequestsPanel } from './ProductRequestsPanel';

interface StockCatalogTabProps {
  products: Product[];
  productRequests: ProductRequest[];
  profile: UserProfile;
  isAdmin: boolean;
  onNotify: (kind: 'success' | 'error', text: string) => void;
}

type BulkActionMode = 'delete-selected' | 'delete-all' | 'zero-all' | null;

export function StockCatalogTab({
  products,
  productRequests,
  profile,
  isAdmin,
  onNotify,
}: StockCatalogTabProps) {
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('All');
  const [seeding, setSeeding] = useState(false);

  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [deletingProduct, setDeletingProduct] = useState<Product | null>(null);
  const [bulkMode, setBulkMode] = useState<BulkActionMode>(null);
  const [processingDelete, setProcessingDelete] = useState(false);
  const [showImportModal, setShowImportModal] = useState(false);

  const filteredProducts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return products.filter(
      (p) =>
        (categoryFilter === 'All' || p.category === categoryFilter) &&
        (!q || p.sku_name.toLowerCase().includes(q) || p.size_spec.toLowerCase().includes(q)),
    );
  }, [products, search, categoryFilter]);

  const selectedVisibleCount = useMemo(() => {
    let count = 0;
    for (const p of filteredProducts) {
      if (selectedIds.has(p.id)) count += 1;
    }
    return count;
  }, [filteredProducts, selectedIds]);

  const allVisibleSelected =
    filteredProducts.length > 0 && selectedVisibleCount === filteredProducts.length;

  function toggleSelectOne(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }

  function toggleSelectAllVisible() {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allVisibleSelected) {
        for (const p of filteredProducts) next.delete(p.id);
      } else {
        for (const p of filteredProducts) next.add(p.id);
      }
      return next;
    });
  }

  async function handleSeedStarterCatalog() {
    if (!isAdmin) return;
    setSeeding(true);
    try {
      const batch = writeBatch(db);
      const now = serverTimestamp();
      DEFAULT_STARTER_PRODUCTS.forEach((item, index) => {
        const prefix = item.category === 'Tiles' ? 'P-10' : item.category === 'Pipes' ? 'P-20' : 'P-30';
        const subIndex = (index % 3) + 1;
        const id = `${prefix}${subIndex}`;
        batch.set(doc(db, 'products', id), {
          ...item,
          updatedAt: now,
          updatedBy: (profile.username || 'owner').trim() || 'owner',
        });
      });
      await batch.commit();
      onNotify('success', 'Loaded starter catalog (9 SKUs).');
    } catch (err) {
      onNotify('error', extractFriendlyError(err, 'Could not load starter catalog.'));
    } finally {
      setSeeding(false);
    }
  }

  async function handleConfirmDeleteSingle() {
    if (!isAdmin || !deletingProduct) return;
    const target = deletingProduct;
    setProcessingDelete(true);
    try {
      await deleteDoc(doc(db, 'products', target.id));
      setSelectedIds((prev) => {
        const next = new Set(prev);
        next.delete(target.id);
        return next;
      });
      onNotify('success', `Deleted stock item "${target.sku_name}".`);
      setDeletingProduct(null);
    } catch (err) {
      if (err instanceof Error && err.message.includes('permission-denied')) {
        try {
          handleFirestoreError(err, OperationType.DELETE, `products/${target.id}`);
        } catch (wrapped) {
          onNotify('error', extractFriendlyError(wrapped, 'Could not delete stock item.'));
          return;
        }
      }
      onNotify('error', extractFriendlyError(err, 'Could not delete stock item.'));
    } finally {
      setProcessingDelete(false);
    }
  }

  async function handleConfirmBulkAction() {
    if (!isAdmin || !bulkMode) return;
    setProcessingDelete(true);
    const updatedBy = (profile.username || 'owner').trim() || 'owner';

    try {
      if (bulkMode === 'zero-all') {
        const nonZero = products.filter((p) => p.current_stock !== 0);
        if (nonZero.length === 0) {
          onNotify('success', 'All stock quantities are already 0.');
          setBulkMode(null);
          return;
        }
        const now = serverTimestamp();
        for (let i = 0; i < nonZero.length; i += 450) {
          const chunk = nonZero.slice(i, i + 450);
          const batch = writeBatch(db);
          for (const prod of chunk) {
            batch.update(doc(db, 'products', prod.id), {
              current_stock: 0,
              updatedAt: now,
              updatedBy,
            });
          }
          await batch.commit();
        }
        onNotify('success', `Reset stock balance to 0 for ${nonZero.length} item(s).`);
        setBulkMode(null);
        return;
      }

      const targetIds =
        bulkMode === 'delete-all'
          ? products.map((p) => p.id)
          : Array.from(selectedIds).filter((id) => products.some((p) => p.id === id));

      if (targetIds.length === 0) {
        setBulkMode(null);
        return;
      }

      for (let i = 0; i < targetIds.length; i += 450) {
        const chunk = targetIds.slice(i, i + 450);
        const batch = writeBatch(db);
        for (const id of chunk) {
          batch.delete(doc(db, 'products', id));
        }
        await batch.commit();
      }

      setSelectedIds(new Set());
      onNotify(
        'success',
        `Deleted ${targetIds.length} stock item(s) from catalog.`,
      );
      setBulkMode(null);
    } catch (err) {
      if (err instanceof Error && err.message.includes('permission-denied')) {
        try {
          handleFirestoreError(err, OperationType.DELETE, 'products');
        } catch (wrapped) {
          onNotify('error', extractFriendlyError(wrapped, 'Could not complete stock deletion.'));
          return;
        }
      }
      onNotify('error', extractFriendlyError(err, 'Could not complete stock deletion.'));
    } finally {
      setProcessingDelete(false);
    }
  }

  const activeSelectedCount = Array.from(selectedIds).filter((id) =>
    products.some((p) => p.id === id),
  ).length;

  return (
    <div className="space-y-6">
      {isAdmin && (
        <ProductRequestsPanel
          requests={productRequests}
          profile={profile}
          onNotify={onNotify}
        />
      )}
      <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-5 space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-slate-900">Stock Catalog</h2>
          <p className="text-xs text-slate-500">
            Live inventory balances across Tiles, Pipes, and Fittings.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search SKU or size..."
            aria-label="Search SKU or size"
            className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm bg-white"
          />
          <select
            aria-label="Filter catalog by category"
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
            className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm bg-white"
          >
            <option value="All">All Categories</option>
            {PRODUCT_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>

          {isAdmin && activeSelectedCount > 0 && (
            <button
              type="button"
              onClick={() => setBulkMode('delete-selected')}
              className="rounded-lg bg-rose-600 hover:bg-rose-500 text-white px-3 py-1.5 text-xs font-bold cursor-pointer whitespace-nowrap transition"
            >
              Delete Selected ({activeSelectedCount})
            </button>
          )}

          {isAdmin && products.length > 0 && (
            <button
              type="button"
              onClick={() => setBulkMode('delete-all')}
              className="rounded-lg border border-rose-300 bg-rose-50 hover:bg-rose-100 text-rose-700 px-3 py-1.5 text-xs font-bold cursor-pointer whitespace-nowrap transition"
            >
              Clear / Delete Stocks
            </button>
          )}

          {isAdmin && (
            <button
              type="button"
              onClick={() => setShowImportModal(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white px-3 py-1.5 text-xs font-bold cursor-pointer whitespace-nowrap transition"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              Import Excel
            </button>
          )}

          {isAdmin && products.length === 0 && (
            <button
              type="button"
              disabled={seeding}
              onClick={() => void handleSeedStarterCatalog()}
              className="rounded-lg bg-amber-500 hover:bg-amber-400 disabled:opacity-60 text-slate-950 px-3 py-1.5 text-xs font-bold cursor-pointer"
            >
              {seeding ? 'Loading SKUs...' : '+ Load Starter SKUs'}
            </button>
          )}
        </div>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-sm text-left min-w-[680px]">
          <thead className="bg-slate-50 text-slate-600 text-xs uppercase border-b border-slate-200">
            <tr>
              {isAdmin && (
                <th className="px-3 py-2.5 w-10 text-center">
                  <input
                    type="checkbox"
                    aria-label="Select all visible products"
                    checked={allVisibleSelected}
                    onChange={toggleSelectAllVisible}
                    className="h-4 w-4 rounded border-slate-300 text-rose-600 focus:ring-rose-500 cursor-pointer"
                  />
                </th>
              )}
              <th className="px-3 py-2.5">SKU Name</th>
              <th className="px-3 py-2.5">Category</th>
              <th className="px-3 py-2.5">Size / Spec</th>
              <th className="px-3 py-2.5">Unit</th>
              <th className="px-3 py-2.5 text-right">Default Rate (₹)</th>
              <th className="px-3 py-2.5 text-right">Current Stock</th>
              {isAdmin && <th className="px-3 py-2.5 text-center">Action</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {filteredProducts.length === 0 ? (
              <tr>
                <td colSpan={isAdmin ? 8 : 6} className="px-3 py-8 text-center text-slate-400">
                  {products.length === 0
                    ? 'No products in catalog yet. Add products from the Storekeeper tab.'
                    : 'No products match your search filter.'}
                </td>
              </tr>
            ) : (
              filteredProducts.map((p) => {
                const isSelected = selectedIds.has(p.id);
                return (
                  <tr
                    key={p.id}
                    className={isSelected ? 'bg-rose-50/50 hover:bg-rose-50' : 'hover:bg-slate-50'}
                  >
                    {isAdmin && (
                      <td className="px-3 py-2.5 text-center">
                        <input
                          type="checkbox"
                          aria-label={`Select ${p.sku_name}`}
                          checked={isSelected}
                          onChange={() => toggleSelectOne(p.id)}
                          className="h-4 w-4 rounded border-slate-300 text-rose-600 focus:ring-rose-500 cursor-pointer"
                        />
                      </td>
                    )}
                    <td className="px-3 py-2.5 font-semibold text-slate-900">{p.sku_name}</td>
                    <td className="px-3 py-2.5">
                      <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 text-xs font-medium">
                        {p.category}
                      </span>
                    </td>
                    <td className="px-3 py-2.5 text-slate-600">{p.size_spec}</td>
                    <td className="px-3 py-2.5 text-slate-600">{p.unit}</td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                      ₹{formatMoney(Number(p.default_rate))}
                    </td>
                    <td
                      className={`px-3 py-2.5 text-right font-mono font-bold tabular-nums ${
                        p.current_stock <= 0
                          ? 'text-rose-600'
                          : p.current_stock <= 20
                            ? 'text-amber-600'
                            : 'text-emerald-700'
                      }`}
                    >
                      {p.current_stock}
                    </td>
                    {isAdmin && (
                      <td className="px-3 py-2.5 text-center">
                        <button
                          type="button"
                          onClick={() => setDeletingProduct(p)}
                          className="text-xs font-semibold text-rose-600 hover:text-rose-800 hover:bg-rose-50 px-2.5 py-1 rounded cursor-pointer transition"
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

      {/* Single Product Delete Confirmation Modal */}
      {isAdmin && deletingProduct && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl border border-rose-200 max-w-md w-full p-6 space-y-4">
            <div className="flex items-start justify-between border-b border-slate-100 pb-3">
              <div>
                <h3 className="text-lg font-bold text-slate-900">Delete Stock Item</h3>
                <p className="text-xs text-rose-600 font-medium">
                  Only Admin can permanently delete items from the stock catalog.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDeletingProduct(null)}
                disabled={processingDelete}
                className="text-slate-400 hover:text-slate-700 text-xl font-bold px-1 cursor-pointer"
                aria-label="Close"
              >
                ×
              </button>
            </div>

            <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 space-y-1.5 text-xs">
              <div className="flex justify-between">
                <span className="text-slate-500">SKU Name:</span>
                <span className="font-bold text-slate-900">{deletingProduct.sku_name}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Category / Spec:</span>
                <span className="font-medium text-slate-800">
                  {deletingProduct.category} • {deletingProduct.size_spec}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Current Stock:</span>
                <span className="font-mono font-bold text-slate-900">
                  {deletingProduct.current_stock} {deletingProduct.unit}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Default Rate:</span>
                <span className="font-mono font-semibold text-slate-900">
                  ₹{formatMoney(Number(deletingProduct.default_rate))}
                </span>
              </div>
            </div>

            <div className="flex gap-2 pt-1">
              <button
                type="button"
                onClick={() => setDeletingProduct(null)}
                disabled={processingDelete}
                className="flex-1 px-4 py-2.5 rounded-xl border border-slate-300 hover:bg-slate-100 text-slate-700 text-sm font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmDeleteSingle()}
                disabled={processingDelete}
                className="flex-1 bg-rose-600 hover:bg-rose-500 disabled:opacity-50 text-white font-bold py-2.5 rounded-xl text-sm transition cursor-pointer"
              >
                {processingDelete ? 'Deleting...' : 'Delete Stock'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Bulk Delete / Clear Stock Modal */}
      {isAdmin && bulkMode && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl border border-rose-200 max-w-md w-full p-6 space-y-4">
            <div className="flex items-start justify-between border-b border-slate-100 pb-3">
              <div>
                <h3 className="text-lg font-bold text-slate-900">
                  {bulkMode === 'delete-selected'
                    ? `Delete ${activeSelectedCount} Selected Stock Item(s)`
                    : bulkMode === 'zero-all'
                      ? 'Reset All Stock Quantities to 0'
                      : 'Clear or Delete All Stocks'}
                </h3>
                <p className="text-xs text-slate-500">Admin Stock Management</p>
              </div>
              <button
                type="button"
                onClick={() => setBulkMode(null)}
                disabled={processingDelete}
                className="text-slate-400 hover:text-slate-700 text-xl font-bold px-1 cursor-pointer"
                aria-label="Close"
              >
                ×
              </button>
            </div>

            {bulkMode !== 'delete-selected' && (
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setBulkMode('zero-all')}
                  className={`p-3 rounded-xl border text-left text-xs transition cursor-pointer ${
                    bulkMode === 'zero-all'
                      ? 'border-amber-500 bg-amber-50 text-amber-950 ring-1 ring-amber-500'
                      : 'border-slate-200 hover:bg-slate-50 text-slate-700'
                  }`}
                >
                  <div className="font-bold">Set All Qty to 0</div>
                  <div className="text-[11px] text-slate-500 mt-0.5">
                    Keep SKUs, clear counts
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => setBulkMode('delete-all')}
                  className={`p-3 rounded-xl border text-left text-xs transition cursor-pointer ${
                    bulkMode === 'delete-all'
                      ? 'border-rose-500 bg-rose-50 text-rose-950 ring-1 ring-rose-500'
                      : 'border-slate-200 hover:bg-slate-50 text-slate-700'
                  }`}
                >
                  <div className="font-bold">Delete All SKUs</div>
                  <div className="text-[11px] text-slate-500 mt-0.5">
                    Remove all {products.length} items
                  </div>
                </button>
              </div>
            )}

            <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-900">
              {bulkMode === 'zero-all' ? (
                <span>
                  This will set <strong>current_stock = 0</strong> for all {products.length} product(s) while keeping SKU names and default rates intact.
                </span>
              ) : bulkMode === 'delete-all' ? (
                <span>
                  <strong>Warning:</strong> This permanently deletes all <strong>{products.length}</strong> stock items from your Firestore catalog. Existing historical invoices will keep their item snapshots.
                </span>
              ) : (
                <span>
                  <strong>Warning:</strong> This permanently deletes the <strong>{activeSelectedCount}</strong> selected stock item(s) from your Firestore catalog.
                </span>
              )}
            </div>

            <div className="flex gap-2 pt-1">
              <button
                type="button"
                onClick={() => setBulkMode(null)}
                disabled={processingDelete}
                className="flex-1 px-4 py-2.5 rounded-xl border border-slate-300 hover:bg-slate-100 text-slate-700 text-sm font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmBulkAction()}
                disabled={processingDelete}
                className={`flex-1 font-bold py-2.5 rounded-xl text-sm transition cursor-pointer disabled:opacity-50 ${
                  bulkMode === 'zero-all'
                    ? 'bg-amber-500 hover:bg-amber-400 text-slate-950'
                    : 'bg-rose-600 hover:bg-rose-500 text-white'
                }`}
              >
                {processingDelete
                  ? 'Processing...'
                  : bulkMode === 'zero-all'
                    ? 'Reset All to 0'
                    : bulkMode === 'delete-all'
                      ? `Delete All (${products.length})`
                      : `Delete Selected (${activeSelectedCount})`}
              </button>
            </div>
          </div>
        </div>
      )}
      {isAdmin && (
        <ImportProductsExcelModal
          isOpen={showImportModal}
          onClose={() => setShowImportModal(false)}
          existingProducts={products}
          profile={profile}
          onNotify={onNotify}
        />
      )}
      </div>
    </div>
  );
}
