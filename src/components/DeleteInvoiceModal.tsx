import { useMemo, useState } from 'react';
import { doc, runTransaction, serverTimestamp } from 'firebase/firestore';
import type { Product, ReturnRecord, SaleInvoice, UserProfile } from '../types';
import { db, extractFriendlyError, handleFirestoreError, OperationType } from '../lib/firebase';
import { formatMoney, roundMoney } from '../lib/utils';
import { CustomerTypeBadge, StatusBadge } from './Badges';

interface DeleteInvoiceModalProps {
  sale: SaleInvoice | null;
  products: Product[];
  returns: ReturnRecord[];
  profile: UserProfile;
  onClose: () => void;
  onNotify: (kind: 'success' | 'error', text: string) => void;
}

export function DeleteInvoiceModal({
  sale,
  products,
  returns,
  profile,
  onClose,
  onNotify,
}: DeleteInvoiceModalProps) {
  const [restock, setRestock] = useState(true);
  const [deleting, setDeleting] = useState(false);

  const productMap = useMemo(() => {
    const map = new Map<string, Product>();
    for (const p of products) map.set(p.id, p);
    return map;
  }, [products]);

  const associatedReturns = useMemo(() => {
    if (!sale) return [];
    return returns.filter((r) => r.sale_id === sale.id || r.invoice_no === sale.invoice_no);
  }, [sale, returns]);

  const restockPlan = useMemo(() => {
    if (!sale) return [];
    const returnedByProd = new Map<string, number>();
    for (const ret of associatedReturns) {
      for (const item of ret.items) {
        returnedByProd.set(
          item.product_id,
          (returnedByProd.get(item.product_id) || 0) + item.qty_returned,
        );
      }
    }

    return sale.items.map((item) => {
      const alreadyReturned = returnedByProd.get(item.product_id) || 0;
      const netToRestore = Math.max(0, roundMoney(item.qty_sold - alreadyReturned));
      const currentProd = productMap.get(item.product_id);
      const currentStock = currentProd?.current_stock ?? 0;
      return {
        productId: item.product_id,
        skuName: item.sku_name,
        unit: item.unit,
        qtySold: item.qty_sold,
        alreadyReturned,
        netToRestore,
        currentStock,
        projectedStock: roundMoney(currentStock + netToRestore),
      };
    });
  }, [sale, associatedReturns, productMap]);

  if (!sale) return null;

  const isAdminUser = profile.roleId === 'admin';

  async function handleDeleteConfirm() {
    if (!sale || !isAdminUser) {
      onNotify('error', 'Only Admin is allowed to delete sales invoices.');
      return;
    }

    setDeleting(true);

    try {
      await runTransaction(db, async (tx) => {
        const now = serverTimestamp();
        const updatedBy = (profile.username || 'owner').trim() || 'owner';

        if (restock) {
          const uniqueProductIds = Array.from(new Set(restockPlan.map((p) => p.productId)));
          const productSnaps = await Promise.all(
            uniqueProductIds.map((pid) => tx.get(doc(db, 'products', pid))),
          );

          const snapMap = new Map<string, number>();
          productSnaps.forEach((snap, idx) => {
            if (snap.exists()) {
              snapMap.set(uniqueProductIds[idx], Number(snap.data().current_stock) || 0);
            }
          });

          const aggregateRestore = new Map<string, number>();
          for (const plan of restockPlan) {
            if (plan.netToRestore > 0) {
              aggregateRestore.set(
                plan.productId,
                (aggregateRestore.get(plan.productId) || 0) + plan.netToRestore,
              );
            }
          }

          for (const [pid, restoreQty] of aggregateRestore.entries()) {
            const current = snapMap.get(pid);
            if (current !== undefined) {
              tx.update(doc(db, 'products', pid), {
                current_stock: roundMoney(current + restoreQty),
                updatedAt: now,
                updatedBy,
              });
            }
          }
        }

        for (const ret of associatedReturns) {
          tx.delete(doc(db, 'returns', ret.id));
        }

        tx.delete(doc(db, 'sales', sale.id));
      });

      onNotify(
        'success',
        `Invoice ${sale.invoice_no} deleted successfully${restock ? ' and items restocked' : ''}.`,
      );
      onClose();
    } catch (err) {
      if (err instanceof Error && err.message.includes('permission-denied')) {
        try {
          handleFirestoreError(err, OperationType.DELETE, `sales/${sale.id}`);
        } catch (wrapped) {
          onNotify('error', extractFriendlyError(wrapped, 'Failed to delete invoice.'));
          return;
        }
      }
      onNotify('error', extractFriendlyError(err, 'Failed to delete invoice.'));
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
      <div className="bg-white rounded-2xl shadow-2xl border border-rose-200 max-w-lg w-full p-6 space-y-5 animate-in fade-in duration-150">
        <div className="flex items-start justify-between border-b border-slate-100 pb-4">
          <div>
            <div className="flex items-center gap-2">
              <span className="font-mono text-xs font-bold bg-rose-100 text-rose-800 px-2 py-0.5 rounded tabular-nums">
                {sale.invoice_no}
              </span>
              <StatusBadge status={sale.payment_status} />
              <CustomerTypeBadge customerType={sale.customer_type} />
            </div>
            <h3 className="text-lg font-bold text-slate-900 mt-1">Delete Sales Invoice</h3>
            <p className="text-xs text-rose-600 font-medium">
              This action permanently deletes this invoice record from the database.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-slate-700 text-xl font-bold p-1 cursor-pointer"
            aria-label="Close"
          >
            ×
          </button>
        </div>

        <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 space-y-1.5 text-xs">
          <div className="flex justify-between">
            <span className="text-slate-600">Customer:</span>
            <span className="font-semibold text-slate-900">
              {sale.customer_name} {sale.customer_phone ? `(${sale.customer_phone})` : ''}
            </span>
          </div>
          <div className="flex justify-between">
            <span className="text-slate-600">Date:</span>
            <span className="font-medium text-slate-800">{sale.date}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-slate-600">Subtotal:</span>
            <span className="font-mono font-bold text-slate-900">₹{formatMoney(sale.subtotal)}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-slate-600">Paid:</span>
            <span className="font-mono font-semibold text-emerald-700">₹{formatMoney(sale.advance_paid)}</span>
          </div>
          {sale.balance_due > 0 && (
            <div className="flex justify-between">
              <span className="text-slate-600">Balance Due:</span>
              <span className="font-mono font-bold text-rose-700">₹{formatMoney(sale.balance_due)}</span>
            </div>
          )}
        </div>

        <div className="border border-slate-200 rounded-xl p-3.5 space-y-3 bg-amber-50/40">
          <label className="flex items-start gap-2.5 cursor-pointer">
            <input
              type="checkbox"
              checked={restock}
              onChange={(e) => setRestock(e.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-slate-300 text-amber-600 focus:ring-amber-500"
            />
            <div>
              <span className="text-xs font-bold text-slate-900">
                Restock items back into inventory catalog
              </span>
              <p className="text-[11px] text-slate-600">
                Recommended. Adds back sold items (minus any already returned) to catalog current stock.
              </p>
            </div>
          </label>

          {restock && restockPlan.length > 0 && (
            <div className="mt-2 max-h-36 overflow-y-auto rounded-lg border border-slate-200 bg-white p-2">
              <table className="w-full text-[11px]">
                <thead>
                  <tr className="border-b border-slate-100 text-slate-500 text-left">
                    <th className="pb-1 font-semibold">Item</th>
                    <th className="pb-1 text-right font-semibold">Sold</th>
                    <th className="pb-1 text-right font-semibold">Restoring</th>
                    <th className="pb-1 text-right font-semibold">New Stock</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-50">
                  {restockPlan.map((item, idx) => (
                    <tr key={`${item.productId}-${idx}`} className="text-slate-700">
                      <td className="py-1 font-medium">{item.skuName}</td>
                      <td className="py-1 text-right tabular-nums">{item.qtySold} {item.unit}</td>
                      <td className="py-1 text-right font-bold text-emerald-700 tabular-nums">
                        +{item.netToRestore}
                      </td>
                      <td className="py-1 text-right font-mono tabular-nums text-slate-900">
                        {item.projectedStock}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {associatedReturns.length > 0 && (
          <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800">
            <strong>Notice:</strong> This invoice has {associatedReturns.length} linked return record(s).
            Deleting the invoice will also clean up those linked returns.
          </div>
        )}

        {!isAdminUser && (
          <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800 font-medium">
            Sales staff are not permitted to delete sales invoices. Contact an Admin if an invoice must be removed.
          </div>
        )}

        <div className="flex gap-2 pt-2">
          <button
            type="button"
            onClick={onClose}
            disabled={deleting}
            className="flex-1 px-4 py-2.5 rounded-xl border border-slate-300 hover:bg-slate-100 text-slate-700 text-sm font-semibold cursor-pointer"
          >
            Cancel
          </button>
          {isAdminUser && (
            <button
              type="button"
              onClick={handleDeleteConfirm}
              disabled={deleting}
              className="flex-1 bg-rose-600 hover:bg-rose-500 disabled:opacity-50 text-white font-bold py-2.5 rounded-xl text-sm transition shadow-sm cursor-pointer"
            >
              {deleting ? 'Deleting...' : 'Delete Invoice'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
