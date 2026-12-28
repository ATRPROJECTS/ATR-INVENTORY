import { useEffect, useMemo, useState } from 'react';
import { collection, doc, runTransaction, serverTimestamp } from 'firebase/firestore';
import type { Product, ReturnLineItem, ReturnRecord, SaleInvoice, UserProfile } from '../types';
import { db, extractFriendlyError, handleFirestoreError, OperationType } from '../lib/firebase';
import {
  computeNextSequentialCode,
  formatAdvanceModes,
  formatMoney,
  generateSafeDocId,
  getPaymentStatus,
  roundMoney,
  todayIST,
} from '../lib/utils';

interface ReturnsRefundsTabProps {
  products: Product[];
  sales: SaleInvoice[];
  returns: ReturnRecord[];
  profile: UserProfile;
  selectedSaleId: string;
  onSelectSaleId: (saleId: string) => void;
  onNotify: (kind: 'success' | 'error', text: string) => void;
}

export function ReturnsRefundsTab({
  products,
  sales,
  returns,
  profile,
  selectedSaleId,
  onSelectSaleId,
  onNotify,
}: ReturnsRefundsTabProps) {
  const [returnDate, setReturnDate] = useState(todayIST());
  const [reason, setReason] = useState('');
  const [returnQtys, setReturnQtys] = useState<Record<string, string>>({});
  const [refCashStr, setRefCashStr] = useState('0');
  const [refUpiStr, setRefUpiStr] = useState('0');
  const [refBankStr, setRefBankStr] = useState('0');
  const [saving, setSaving] = useState(false);

  const effectiveSaleId = useMemo(() => {
    if (selectedSaleId && sales.some((s) => s.id === selectedSaleId)) return selectedSaleId;
    return sales[0]?.id ?? '';
  }, [selectedSaleId, sales]);

  const selectedSale = useMemo(
    () => sales.find((s) => s.id === effectiveSaleId) ?? null,
    [sales, effectiveSaleId],
  );

  useEffect(() => {
    setReturnQtys({});
    setRefCashStr('0');
    setRefUpiStr('0');
    setRefBankStr('0');
  }, [effectiveSaleId]);

  const productMap = useMemo(() => {
    const map = new Map<string, Product>();
    for (const p of products) map.set(p.id, p);
    return map;
  }, [products]);

  const priorReturnsForSale = useMemo(
    () => returns.filter((r) => r.sale_id === effectiveSaleId),
    [returns, effectiveSaleId],
  );

  const availByMode = useMemo(() => {
    if (!selectedSale) return { cash: 0, upi: 0, bank: 0 };
    const refunded = priorReturnsForSale.reduce(
      (acc, r) => ({
        cash: acc.cash + (r.refund_cash || 0),
        upi: acc.upi + (r.refund_upi || 0),
        bank: acc.bank + (r.refund_bank || 0),
      }),
      { cash: 0, upi: 0, bank: 0 },
    );
    return {
      cash: roundMoney(Math.max(0, (selectedSale.advance_cash || 0) - refunded.cash)),
      upi: roundMoney(Math.max(0, (selectedSale.advance_upi || 0) - refunded.upi)),
      bank: roundMoney(Math.max(0, (selectedSale.advance_bank || 0) - refunded.bank)),
    };
  }, [selectedSale, priorReturnsForSale]);

  const returnedQtyByProduct = useMemo(() => {
    const map = new Map<string, number>();
    for (const r of priorReturnsForSale) {
      for (const item of r.items || []) {
        map.set(item.product_id, (map.get(item.product_id) || 0) + (item.qty_returned || 0));
      }
    }
    return map;
  }, [priorReturnsForSale]);

  const { itemsTotal, refundCash, refundUpi, refundBank, refundTotal, validationErrors } = useMemo(() => {
    let valTotal = 0;
    if (selectedSale) {
      for (const item of selectedSale.items || []) {
        const maxR = Math.max(0, item.qty_sold - (returnedQtyByProduct.get(item.product_id) || 0));
        const rawQ = parseFloat(returnQtys[item.product_id] ?? '0') || 0;
        const clampedQ = Math.max(0, Math.min(maxR, rawQ));
        valTotal += clampedQ * item.unit_price;
      }
    }
    const roundedItemsTotal = roundMoney(valTotal);
    const rc = roundMoney(Math.max(0, parseFloat(refCashStr) || 0));
    const ru = roundMoney(Math.max(0, parseFloat(refUpiStr) || 0));
    const rb = roundMoney(Math.max(0, parseFloat(refBankStr) || 0));
    const refTot = roundMoney(rc + ru + rb);

    const errs: string[] = [];
    if (rc > availByMode.cash + 0.009) errs.push('Cash exceeds available');
    if (ru > availByMode.upi + 0.009) errs.push('UPI exceeds available');
    if (rb > availByMode.bank + 0.009) errs.push('Bank exceeds available');
    if (refTot > roundedItemsTotal + 0.009 && roundedItemsTotal > 0) errs.push('Refund exceeds return value');

    return {
      itemsTotal: roundedItemsTotal,
      refundCash: rc,
      refundUpi: ru,
      refundBank: rb,
      refundTotal: refTot,
      validationErrors: errs,
    };
  }, [selectedSale, returnedQtyByProduct, returnQtys, refCashStr, refUpiStr, refBankStr, availByMode]);

  function handleQtyChange(productId: string, maxQty: number, val: string) {
    const num = parseFloat(val);
    if (Number.isFinite(num) && num > maxQty) {
      setReturnQtys((prev) => ({ ...prev, [productId]: String(maxQty) }));
      return;
    }
    setReturnQtys((prev) => ({ ...prev, [productId]: val }));
  }

  async function handleConfirmReturn() {
    if (!selectedSale) {
      onNotify('error', 'Select a sales invoice first.');
      return;
    }

    const returnedItems: ReturnLineItem[] = [];
    let returnValue = 0;

    for (const item of selectedSale.items || []) {
      const maxR = Math.max(0, item.qty_sold - (returnedQtyByProduct.get(item.product_id) || 0));
      const q = Math.min(maxR, Math.max(0, parseFloat(returnQtys[item.product_id] ?? '0') || 0));
      if (q > 0) {
        const lineTotal = roundMoney(q * item.unit_price);
        returnValue = roundMoney(returnValue + lineTotal);
        returnedItems.push({
          product_id: item.product_id,
          sku_name: item.sku_name.slice(0, 140),
          qty_returned: q,
          unit_price: item.unit_price,
          line_total: lineTotal,
        });
      }
    }

    if (returnedItems.length === 0) {
      onNotify('error', 'Enter return quantity for at least one product.');
      return;
    }

    if (
      refundCash > availByMode.cash + 0.009 ||
      refundUpi > availByMode.upi + 0.009 ||
      refundBank > availByMode.bank + 0.009 ||
      refundTotal > returnValue + 0.009
    ) {
      onNotify('error', 'Invalid refund amounts. Check per-mode available balances.');
      return;
    }

    const returnNo = computeNextSequentialCode(
      'RET',
      returns.map((r) => r.return_no),
      1001,
    );
    let targetReturnId = returnNo;

    setSaving(true);
    try {
      await runTransaction(db, async (tx) => {
        const saleRef = doc(db, 'sales', selectedSale.id);
        const saleSnap = await tx.get(saleRef);
        if (!saleSnap.exists()) {
          throw new Error('Selected sales invoice no longer exists.');
        }

        const prodSnaps = await Promise.all(
          returnedItems.map((it) => tx.get(doc(db, 'products', it.product_id))),
        );

        let retRef = doc(db, 'returns', targetReturnId);
        const existingRetSnap = await tx.get(retRef);
        if (existingRetSnap.exists()) {
          targetReturnId = generateSafeDocId('RET');
          retRef = doc(db, 'returns', targetReturnId);
        }

        const now = serverTimestamp();

        returnedItems.forEach((it, idx) => {
          const snap = prodSnaps[idx];
          if (!snap.exists()) return;
          const curStock = Number(snap.data().current_stock) || 0;
          tx.update(doc(db, 'products', it.product_id), {
            current_stock: roundMoney(curStock + it.qty_returned),
            updatedAt: now,
            updatedBy: (profile.username || 'owner').trim().slice(0, 64) || 'owner',
          });
        });

        const saleData = saleSnap.data();
        const currentBalance = Number(saleData.balance_due) || 0;
        const advancePaid = Number(saleData.advance_paid) || 0;
        const netCreditToDues = Math.max(0, returnValue - refundTotal);
        const nextBalanceDue = roundMoney(Math.max(0, currentBalance - netCreditToDues));
        const nextStatus =
          nextBalanceDue <= 0.009
            ? 'Paid'
            : getPaymentStatus(nextBalanceDue + advancePaid, advancePaid);

        tx.update(saleRef, {
          balance_due: nextBalanceDue,
          payment_status: nextStatus,
          updatedAt: now,
        });

        const resolvedCreatedBy =
          (profile.displayName || profile.username || 'Owner').trim().slice(0, 80) || 'Owner';

        tx.set(retRef, {
          return_no: returnNo,
          date: returnDate || todayIST(),
          sale_id: selectedSale.id,
          invoice_no: selectedSale.invoice_no,
          customer_name: selectedSale.customer_name.slice(0, 120),
          items: returnedItems,
          return_value: returnValue,
          refund_cash: refundCash,
          refund_upi: refundUpi,
          refund_bank: refundBank,
          refund_total: refundTotal,
          reason: (reason.trim() || 'Customer return').slice(0, 300),
          created_by: resolvedCreatedBy,
          uid: profile.uid || 'owner',
          createdAt: now,
        });
      });

      onNotify('success', `Return ${returnNo} saved & ₹${formatMoney(refundTotal)} refunded.`);
      setReason('');
      setReturnQtys({});
      setRefCashStr('0');
      setRefUpiStr('0');
      setRefBankStr('0');
    } catch (err) {
      if (err instanceof Error && err.message.includes('permission-denied')) {
        try {
          handleFirestoreError(err, OperationType.WRITE, `returns/${targetReturnId}`);
        } catch (wrapped) {
          onNotify('error', extractFriendlyError(wrapped, 'Could not process return.'));
          return;
        }
      }
      onNotify('error', extractFriendlyError(err, 'Could not process return.'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-5">
        <h2 className="text-xl font-bold text-slate-900">Record Product Return &amp; Same-Mode Refund</h2>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mt-4">
          <div>
            <label htmlFor="ret-invoice-select" className="block text-xs font-semibold text-slate-600 mb-1">
              Select Invoice *
            </label>
            <select
              id="ret-invoice-select"
              value={effectiveSaleId}
              onChange={(e) => onSelectSaleId(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white"
            >
              {sales.length === 0 ? (
                <option value="">No invoices available</option>
              ) : (
                sales.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.invoice_no} — {s.customer_name} ({s.date})
                  </option>
                ))
              )}
            </select>
          </div>

          <div>
            <label htmlFor="ret-date" className="block text-xs font-semibold text-slate-600 mb-1">
              Return Date *
            </label>
            <input
              id="ret-date"
              type="date"
              value={returnDate}
              onChange={(e) => setReturnDate(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white"
            />
          </div>

          <div>
            <label htmlFor="ret-reason" className="block text-xs font-semibold text-slate-600 mb-1">
              Reason / Notes
            </label>
            <input
              id="ret-reason"
              type="text"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="e.g., Extra boxes / damaged edge"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white"
            />
          </div>
        </div>

        <div className="mt-4 grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs">
            <div className="font-bold text-slate-800">Cash</div>
            <div className="font-mono font-bold text-emerald-700 tabular-nums">
              Avail: ₹{formatMoney(availByMode.cash)}
            </div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs">
            <div className="font-bold text-slate-800">UPI</div>
            <div className="font-mono font-bold text-purple-700 tabular-nums">
              Avail: ₹{formatMoney(availByMode.upi)}
            </div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs">
            <div className="font-bold text-slate-800">Bank Transfer</div>
            <div className="font-mono font-bold text-blue-700 tabular-nums">
              Avail: ₹{formatMoney(availByMode.bank)}
            </div>
          </div>
        </div>

        <div className="mt-5 overflow-x-auto border border-slate-200 rounded-xl">
          <table className="w-full text-sm text-left min-w-[620px]">
            <thead className="bg-slate-100 text-slate-600 text-xs uppercase">
              <tr>
                <th className="px-3 py-2">Product</th>
                <th className="px-3 py-2 text-right">Sold Qty</th>
                <th className="px-3 py-2 text-right">Unit Price (₹)</th>
                <th className="px-3 py-2 w-28">Return Qty</th>
                <th className="px-3 py-2 text-right">Return Value (₹)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 bg-white">
              {!selectedSale || !selectedSale.items?.length ? (
                <tr>
                  <td colSpan={5} className="px-3 py-6 text-center text-slate-400">
                    Select an invoice with items to record a return.
                  </td>
                </tr>
              ) : (
                selectedSale.items.map((item) => {
                  const prod = productMap.get(item.product_id);
                  const maxR = Math.max(
                    0,
                    item.qty_sold - (returnedQtyByProduct.get(item.product_id) || 0),
                  );
                  const q = Math.min(maxR, Math.max(0, parseFloat(returnQtys[item.product_id] ?? '0') || 0));
                  const lineVal = roundMoney(q * item.unit_price);
                  return (
                    <tr key={item.product_id}>
                      <td className="px-3 py-2 font-medium text-slate-900">
                        {prod ? prod.sku_name : item.sku_name}
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums">{item.qty_sold}</td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums">
                        ₹{formatMoney(item.unit_price)}
                      </td>
                      <td className="px-3 py-2">
                        <input
                          type="number"
                          min="0"
                          max={maxR}
                          step="1"
                          disabled={maxR <= 0}
                          value={returnQtys[item.product_id] ?? '0'}
                          onChange={(e) => handleQtyChange(item.product_id, maxR, e.target.value)}
                          aria-label={`Return quantity for ${item.sku_name}`}
                          className="w-24 rounded-lg border border-slate-300 px-2 py-1 text-sm font-mono tabular-nums disabled:bg-slate-100"
                        />
                      </td>
                      <td className="px-3 py-2 text-right font-mono font-semibold tabular-nums">
                        {formatMoney(lineVal)}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        <div className="mt-5 grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
          <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-3">
            <p className="text-xs font-bold text-slate-800 uppercase tracking-wider">
              Refund Amount by Original Mode
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label htmlFor="ref-cash" className="block text-xs font-semibold text-slate-600 mb-1">
                  Refund Cash (₹)
                </label>
                <input
                  id="ref-cash"
                  type="number"
                  min="0"
                  step="0.01"
                  value={refCashStr}
                  onChange={(e) => setRefCashStr(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-mono tabular-nums"
                />
                <span className="text-[11px] text-slate-500 tabular-nums">
                  Avail: ₹{formatMoney(availByMode.cash)}
                </span>
              </div>
              <div>
                <label htmlFor="ref-upi" className="block text-xs font-semibold text-slate-600 mb-1">
                  Refund UPI (₹)
                </label>
                <input
                  id="ref-upi"
                  type="number"
                  min="0"
                  step="0.01"
                  value={refUpiStr}
                  onChange={(e) => setRefUpiStr(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-mono tabular-nums"
                />
                <span className="text-[11px] text-slate-500 tabular-nums">
                  Avail: ₹{formatMoney(availByMode.upi)}
                </span>
              </div>
              <div>
                <label htmlFor="ref-bank" className="block text-xs font-semibold text-slate-600 mb-1">
                  Refund Bank (₹)
                </label>
                <input
                  id="ref-bank"
                  type="number"
                  min="0"
                  step="0.01"
                  value={refBankStr}
                  onChange={(e) => setRefBankStr(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-mono tabular-nums"
                />
                <span className="text-[11px] text-slate-500 tabular-nums">
                  Avail: ₹{formatMoney(availByMode.bank)}
                </span>
              </div>
            </div>
            {validationErrors.length > 0 && (
              <p className="text-xs text-rose-600 font-semibold">{validationErrors.join(' • ')}</p>
            )}
          </div>

          <div className="bg-slate-900 text-white rounded-2xl p-5 space-y-3">
            <div className="flex justify-between items-center text-sm">
              <span className="text-slate-300">Returned Items Value</span>
              <span className="font-mono font-bold tabular-nums">₹{formatMoney(itemsTotal)}</span>
            </div>
            <div className="flex justify-between items-center text-sm">
              <span className="text-slate-300">Total Refund Issued</span>
              <span className="font-mono font-black text-xl text-amber-400 tabular-nums">
                ₹{formatMoney(refundTotal)}
              </span>
            </div>
            <button
              type="button"
              disabled={saving || !selectedSale}
              onClick={() => void handleConfirmReturn()}
              className="w-full bg-rose-600 hover:bg-rose-500 disabled:opacity-60 text-white font-bold py-2.5 rounded-xl transition cursor-pointer"
            >
              {saving ? 'Processing Return...' : 'Confirm Return, Restock & Issue Refund'}
            </button>
          </div>
        </div>
      </div>

      <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-5">
        <h3 className="text-base font-bold text-slate-900 mb-3">Returns &amp; Same-Mode Refunds Log</h3>
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left min-w-[700px]">
            <thead className="bg-slate-50 text-slate-600 text-xs uppercase border-b border-slate-200">
              <tr>
                <th className="px-3 py-2">Return ID</th>
                <th className="px-3 py-2">Date</th>
                <th className="px-3 py-2">Invoice</th>
                <th className="px-3 py-2">Customer</th>
                <th className="px-3 py-2 text-right">Return Value</th>
                <th className="px-3 py-2">Refund Modes</th>
                <th className="px-3 py-2">Reason</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {returns.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-3 py-6 text-center text-slate-400">
                    No returns yet.
                  </td>
                </tr>
              ) : (
                returns.map((r) => (
                  <tr key={r.id} className="hover:bg-slate-50">
                    <td className="px-3 py-2 font-mono font-semibold tabular-nums">{r.return_no}</td>
                    <td className="px-3 py-2 text-slate-600 tabular-nums">{r.date}</td>
                    <td className="px-3 py-2 font-mono tabular-nums">{r.invoice_no}</td>
                    <td className="px-3 py-2 font-medium text-slate-900">{r.customer_name}</td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums">
                      ₹{formatMoney(r.return_value)}
                    </td>
                    <td className="px-3 py-2 text-xs text-rose-700 font-medium">
                      {formatAdvanceModes(r.refund_cash, r.refund_upi, r.refund_bank)}
                    </td>
                    <td className="px-3 py-2 text-slate-500">{r.reason}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
