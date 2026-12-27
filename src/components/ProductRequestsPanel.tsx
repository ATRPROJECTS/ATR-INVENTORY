import { useMemo, useState } from 'react';
import { deleteDoc, doc, serverTimestamp, writeBatch, updateDoc } from 'firebase/firestore';
import type {
  ProductCategory,
  ProductRequest,
  ProductUnit,
  UserProfile,
} from '../types';
import { PRODUCT_CATEGORIES, PRODUCT_UNITS } from '../types';
import { db, extractFriendlyError, handleFirestoreError, OperationType } from '../lib/firebase';
import { formatMoney, formatTimestampIST, generateSafeDocId, roundMoney } from '../lib/utils';

interface ProductRequestsPanelProps {
  requests: ProductRequest[];
  profile: UserProfile;
  onNotify: (kind: 'success' | 'error', text: string) => void;
}

export function ProductRequestsPanel({
  requests,
  profile,
  onNotify,
}: ProductRequestsPanelProps) {
  const [filterMode, setFilterMode] = useState<'Pending' | 'All'>('Pending');
  const [reviewingReq, setReviewingReq] = useState<ProductRequest | null>(null);
  const [editSkuName, setEditSkuName] = useState('');
  const [editCategory, setEditCategory] = useState<ProductCategory>('Tiles');
  const [editUnit, setEditUnit] = useState<ProductUnit>('Box');
  const [editSizeSpec, setEditSizeSpec] = useState('');
  const [editRateStr, setEditRateStr] = useState('0');
  const [editStockStr, setEditStockStr] = useState('0');
  const [adminNote, setAdminNote] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const [deletingReq, setDeletingReq] = useState<ProductRequest | null>(null);
  const [deletingBusy, setDeletingBusy] = useState(false);

  const pendingCount = useMemo(
    () => requests.filter((r) => r.status === 'Pending').length,
    [requests],
  );

  const visibleRequests = useMemo(() => {
    const filtered =
      filterMode === 'Pending'
        ? requests.filter((r) => r.status === 'Pending')
        : requests;
    return [...filtered].sort((a, b) => {
      if (a.status === 'Pending' && b.status !== 'Pending') return -1;
      if (a.status !== 'Pending' && b.status === 'Pending') return 1;
      return 0;
    });
  }, [requests, filterMode]);

  function openReviewModal(req: ProductRequest) {
    setReviewingReq(req);
    setEditSkuName(req.sku_name);
    setEditCategory(req.category);
    setEditUnit(req.unit);
    setEditSizeSpec(req.size_spec);
    setEditRateStr(String(req.default_rate ?? 0));
    setEditStockStr(String(req.current_stock ?? 0));
    setAdminNote(req.admin_note || '');
  }

  function closeReviewModal() {
    if (submitting) return;
    setReviewingReq(null);
  }

  async function handleApprove() {
    if (!reviewingReq) return;
    const skuName = editSkuName.trim().slice(0, 140);
    const sizeSpec = editSizeSpec.trim().slice(0, 100);
    const defaultRate = roundMoney(Math.max(0, Math.min(10000000, parseFloat(editRateStr) || 0)));
    const openingStock = Math.max(0, Math.min(10000000, Math.round(parseFloat(editStockStr) || 0)));
    const cleanNote = adminNote.trim().slice(0, 300);

    if (!skuName || !sizeSpec) {
      onNotify('error', 'SKU Name and Size / Spec are required.');
      return;
    }

    const updatedBy = (profile.username || 'owner').trim().slice(0, 64) || 'owner';
    const reviewedBy = (profile.displayName || profile.username || 'Admin').trim().slice(0, 80) || 'Admin';
    const productId = generateSafeDocId('P');

    setSubmitting(true);
    try {
      const batch = writeBatch(db);
      const now = serverTimestamp();

      batch.set(doc(db, 'products', productId), {
        sku_name: skuName,
        category: editCategory,
        size_spec: sizeSpec,
        unit: editUnit,
        default_rate: defaultRate,
        current_stock: openingStock,
        updatedAt: now,
        updatedBy,
      });

      const reqUpdatePayload: Record<string, unknown> = {
        sku_name: skuName,
        category: editCategory,
        size_spec: sizeSpec,
        unit: editUnit,
        default_rate: defaultRate,
        current_stock: openingStock,
        status: 'Approved',
        approved_product_id: productId,
        reviewed_by: reviewedBy,
        updatedAt: now,
        reviewedAt: now,
      };
      if (cleanNote) {
        reqUpdatePayload.admin_note = cleanNote;
      }

      batch.update(doc(db, 'product_requests', reviewingReq.id), reqUpdatePayload);

      await batch.commit();
      onNotify('success', `Approved and saved "${skuName}" to the product catalog.`);
      setReviewingReq(null);
    } catch (err) {
      if (err instanceof Error && err.message.includes('permission-denied')) {
        try {
          handleFirestoreError(err, OperationType.WRITE, `product_requests/${reviewingReq.id}`);
        } catch (wrapped) {
          onNotify('error', extractFriendlyError(wrapped, 'Could not approve product request.'));
          return;
        }
      }
      onNotify('error', extractFriendlyError(err, 'Could not approve product request.'));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleReject() {
    if (!reviewingReq) return;
    const cleanNote = adminNote.trim().slice(0, 300);
    const reviewedBy = (profile.displayName || profile.username || 'Admin').trim().slice(0, 80) || 'Admin';

    setSubmitting(true);
    try {
      const now = serverTimestamp();
      const rejectPayload: Record<string, unknown> = {
        status: 'Rejected',
        reviewed_by: reviewedBy,
        updatedAt: now,
        reviewedAt: now,
      };
      if (cleanNote) {
        rejectPayload.admin_note = cleanNote;
      }

      await updateDoc(doc(db, 'product_requests', reviewingReq.id), rejectPayload);
      onNotify('success', `Rejected product request "${reviewingReq.sku_name}".`);
      setReviewingReq(null);
    } catch (err) {
      if (err instanceof Error && err.message.includes('permission-denied')) {
        try {
          handleFirestoreError(err, OperationType.UPDATE, `product_requests/${reviewingReq.id}`);
        } catch (wrapped) {
          onNotify('error', extractFriendlyError(wrapped, 'Could not reject product request.'));
          return;
        }
      }
      onNotify('error', extractFriendlyError(err, 'Could not reject product request.'));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleConfirmDeleteRequest() {
    if (!deletingReq) return;
    setDeletingBusy(true);
    try {
      await deleteDoc(doc(db, 'product_requests', deletingReq.id));
      onNotify('success', `Removed request for "${deletingReq.sku_name}".`);
      setDeletingReq(null);
    } catch (err) {
      if (err instanceof Error && err.message.includes('permission-denied')) {
        try {
          handleFirestoreError(err, OperationType.DELETE, `product_requests/${deletingReq.id}`);
        } catch (wrapped) {
          onNotify('error', extractFriendlyError(wrapped, 'Could not delete request record.'));
          return;
        }
      }
      onNotify('error', extractFriendlyError(err, 'Could not delete request record.'));
    } finally {
      setDeletingBusy(false);
    }
  }

  if (requests.length === 0) {
    return null;
  }

  return (
    <div
      className={`rounded-2xl shadow-sm border p-5 space-y-4 ${
        pendingCount > 0
          ? 'bg-amber-50/70 border-amber-300'
          : 'bg-white border-slate-200'
      }`}
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
            Storekeeper Product Approval Requests
            {pendingCount > 0 && (
              <span className="bg-amber-500 text-slate-950 text-xs font-bold px-2 py-0.5 rounded-md tabular-nums">
                {pendingCount} Pending
              </span>
            )}
          </h3>
          <p className="text-xs text-slate-600 mt-0.5">
            Review, edit if needed, and approve new products submitted by storekeepers before they enter the catalog.
          </p>
        </div>

        <div className="flex items-center gap-1.5 bg-white/80 p-1 rounded-lg border border-slate-200 self-start sm:self-auto">
          <button
            type="button"
            onClick={() => setFilterMode('Pending')}
            className={`px-3 py-1 rounded-md text-xs font-semibold cursor-pointer transition ${
              filterMode === 'Pending'
                ? 'bg-slate-900 text-white'
                : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            Pending ({pendingCount})
          </button>
          <button
            type="button"
            onClick={() => setFilterMode('All')}
            className={`px-3 py-1 rounded-md text-xs font-semibold cursor-pointer transition ${
              filterMode === 'All'
                ? 'bg-slate-900 text-white'
                : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            All ({requests.length})
          </button>
        </div>
      </div>

      <div className="overflow-x-auto bg-white rounded-xl border border-slate-200">
        <table className="w-full text-sm text-left min-w-[740px]">
          <thead className="bg-slate-50 text-slate-600 text-xs uppercase border-b border-slate-200">
            <tr>
              <th className="px-3 py-2.5">Submitted</th>
              <th className="px-3 py-2.5">Requested By</th>
              <th className="px-3 py-2.5">SKU Name</th>
              <th className="px-3 py-2.5">Category / Size</th>
              <th className="px-3 py-2.5 text-right">Rate (₹)</th>
              <th className="px-3 py-2.5 text-right">Opening Stock</th>
              <th className="px-3 py-2.5 text-center">Status</th>
              <th className="px-3 py-2.5 text-center">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {visibleRequests.length === 0 ? (
              <tr>
                <td colSpan={8} className="px-3 py-5 text-center text-xs text-slate-500">
                  No pending product requests right now.
                </td>
              </tr>
            ) : (
              visibleRequests.map((req) => (
                <tr key={req.id} className="hover:bg-slate-50">
                  <td className="px-3 py-2.5 text-xs text-slate-500 whitespace-nowrap tabular-nums">
                    {formatTimestampIST(req.createdAt)}
                  </td>
                  <td className="px-3 py-2.5">
                    <div className="text-xs font-semibold text-slate-800">{req.requested_by}</div>
                    <div className="text-[11px] font-mono text-slate-400">
                      {req.requested_by_username}
                    </div>
                  </td>
                  <td className="px-3 py-2.5">
                    <div className="font-semibold text-slate-900">{req.sku_name}</div>
                    {req.admin_note && (
                      <div className="text-[11px] text-slate-500 mt-0.5">
                        Note: {req.admin_note}
                      </div>
                    )}
                  </td>
                  <td className="px-3 py-2.5 text-xs text-slate-600">
                    <span className="font-medium text-slate-800">{req.category}</span> • {req.size_spec} ({req.unit})
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                    ₹{formatMoney(Number(req.default_rate))}
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                    {req.current_stock} {req.unit}
                  </td>
                  <td className="px-3 py-2.5 text-center">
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
                  <td className="px-3 py-2.5 text-center whitespace-nowrap">
                    {req.status === 'Pending' ? (
                      <button
                        type="button"
                        onClick={() => openReviewModal(req)}
                        className="text-xs font-bold bg-amber-500 hover:bg-amber-400 text-slate-950 px-3 py-1 rounded-lg cursor-pointer transition"
                      >
                        Review &amp; Approve
                      </button>
                    ) : (
                      <div className="flex items-center justify-center gap-2">
                        {req.reviewed_by && (
                          <span className="text-[11px] text-slate-400">
                            by {req.reviewed_by}
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={() => setDeletingReq(req)}
                          className="text-xs font-semibold text-rose-600 hover:text-rose-800 hover:bg-rose-50 px-2 py-0.5 rounded cursor-pointer transition"
                        >
                          Remove
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {reviewingReq && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 max-w-lg w-full p-6 space-y-4">
            <div className="flex items-start justify-between border-b border-slate-100 pb-3">
              <div>
                <h3 className="text-lg font-bold text-slate-900">Review New Product Request</h3>
                <p className="text-xs text-slate-500">
                  Requested by <strong>{reviewingReq.requested_by}</strong> on{' '}
                  {formatTimestampIST(reviewingReq.createdAt)}. Edit any field below before approving.
                </p>
              </div>
              <button
                type="button"
                onClick={closeReviewModal}
                disabled={submitting}
                aria-label="Close"
                className="text-slate-400 hover:text-slate-700 text-xl font-bold px-1 cursor-pointer"
              >
                ×
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label htmlFor="req-edit-name" className="block text-xs font-semibold text-slate-600 mb-1">
                  SKU Name *
                </label>
                <input
                  id="req-edit-name"
                  type="text"
                  maxLength={140}
                  value={editSkuName}
                  onChange={(e) => setEditSkuName(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="req-edit-cat" className="block text-xs font-semibold text-slate-600 mb-1">
                    Category *
                  </label>
                  <select
                    id="req-edit-cat"
                    value={editCategory}
                    onChange={(e) => setEditCategory(e.target.value as ProductCategory)}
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
                  <label htmlFor="req-edit-unit" className="block text-xs font-semibold text-slate-600 mb-1">
                    Unit *
                  </label>
                  <select
                    id="req-edit-unit"
                    value={editUnit}
                    onChange={(e) => setEditUnit(e.target.value as ProductUnit)}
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
                <label htmlFor="req-edit-spec" className="block text-xs font-semibold text-slate-600 mb-1">
                  Size / Spec *
                </label>
                <input
                  id="req-edit-spec"
                  type="text"
                  maxLength={100}
                  value={editSizeSpec}
                  onChange={(e) => setEditSizeSpec(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="req-edit-rate" className="block text-xs font-semibold text-slate-600 mb-1">
                    Default Sale Rate (₹) *
                  </label>
                  <input
                    id="req-edit-rate"
                    type="number"
                    min="0"
                    step="0.01"
                    value={editRateStr}
                    onChange={(e) => setEditRateStr(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono tabular-nums"
                  />
                </div>
                <div>
                  <label htmlFor="req-edit-stock" className="block text-xs font-semibold text-slate-600 mb-1">
                    Opening Stock *
                  </label>
                  <input
                    id="req-edit-stock"
                    type="number"
                    min="0"
                    step="1"
                    value={editStockStr}
                    onChange={(e) => setEditStockStr(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono tabular-nums"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="req-admin-note" className="block text-xs font-semibold text-slate-600 mb-1">
                  Admin Note (Optional — shown to Storekeeper)
                </label>
                <input
                  id="req-admin-note"
                  type="text"
                  maxLength={300}
                  value={adminNote}
                  onChange={(e) => setAdminNote(e.target.value)}
                  placeholder="e.g., Adjusted sale rate per price list / Duplicate SKU..."
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white"
                />
              </div>
            </div>

            <div className="flex flex-wrap gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={closeReviewModal}
                disabled={submitting}
                className="px-4 py-2.5 rounded-xl border border-slate-300 hover:bg-slate-100 text-slate-700 text-sm font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleReject()}
                disabled={submitting}
                className="px-4 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-500 disabled:opacity-50 text-white text-sm font-bold cursor-pointer transition"
              >
                Reject
              </button>
              <button
                type="button"
                onClick={() => void handleApprove()}
                disabled={submitting}
                className="flex-1 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-sm font-bold cursor-pointer transition"
              >
                {submitting ? 'Saving...' : 'Approve & Save to Catalog'}
              </button>
            </div>
          </div>
        </div>
      )}

      {deletingReq && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl border border-rose-200 max-w-sm w-full p-5 space-y-4">
            <div>
              <h3 className="text-base font-bold text-slate-900">Remove Request Record?</h3>
              <p className="text-xs text-slate-600 mt-1">
                This removes the {deletingReq.status.toLowerCase()} request log for{' '}
                <strong>{deletingReq.sku_name}</strong>. Products already saved to the catalog will not be affected.
              </p>
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={deletingBusy}
                onClick={() => setDeletingReq(null)}
                className="flex-1 px-3 py-2 rounded-xl border border-slate-300 hover:bg-slate-100 text-slate-700 text-sm font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deletingBusy}
                onClick={() => void handleConfirmDeleteRequest()}
                className="flex-1 px-3 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 disabled:opacity-50 text-white text-sm font-bold cursor-pointer"
              >
                {deletingBusy ? 'Removing...' : 'Remove'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
