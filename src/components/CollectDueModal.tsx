import { useEffect, useState } from 'react';
import { doc, serverTimestamp, updateDoc } from 'firebase/firestore';
import type { PaymentStatus, SaleInvoice, UserProfile } from '../types';
import { db, extractFriendlyError, handleFirestoreError, OperationType } from '../lib/firebase';
import { formatAdvanceModes, formatMoney, getPaymentStatus, roundMoney } from '../lib/utils';
import { CustomerTypeBadge, StatusBadge } from './Badges';

interface CollectDueModalProps {
  sale: SaleInvoice | null;
  profile: UserProfile;
  onClose: () => void;
  onNotify: (kind: 'success' | 'error', text: string) => void;
}

export function CollectDueModal({
  sale,
  profile,
  onClose,
  onNotify,
}: CollectDueModalProps) {
  const [addCashStr, setAddCashStr] = useState('0');
  const [addUpiStr, setAddUpiStr] = useState('0');
  const [addBankStr, setAddBankStr] = useState('0');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    setAddCashStr('0');
    setAddUpiStr('0');
    setAddBankStr('0');
  }, [sale?.id]);

  if (!sale) return null;

  const currentPaid = sale.advance_paid || 0;
  const currentDue = sale.balance_due || 0;
  const subtotal = sale.subtotal || 0;

  const addCash = Math.max(0, parseFloat(addCashStr) || 0);
  const addUpi = Math.max(0, parseFloat(addUpiStr) || 0);
  const addBank = Math.max(0, parseFloat(addBankStr) || 0);
  const addTotal = roundMoney(addCash + addUpi + addBank);

  const newPaid = roundMoney(currentPaid + addTotal);
  const newBalance = roundMoney(Math.max(0, currentDue - addTotal));
  const newStatus: PaymentStatus =
    newBalance <= 0.009 ? 'Paid' : getPaymentStatus(subtotal, newPaid);

  const isExceeding = addTotal > currentDue + 0.01;
  const isZero = addTotal <= 0;

  function handleSetFullDue(mode: 'cash' | 'upi' | 'bank') {
    const dueFormatted = String(currentDue);
    if (mode === 'cash') {
      setAddCashStr(dueFormatted);
      setAddUpiStr('0');
      setAddBankStr('0');
    } else if (mode === 'upi') {
      setAddCashStr('0');
      setAddUpiStr(dueFormatted);
      setAddBankStr('0');
    } else {
      setAddCashStr('0');
      setAddUpiStr('0');
      setAddBankStr(dueFormatted);
    }
  }

  function handleClear() {
    setAddCashStr('0');
    setAddUpiStr('0');
    setAddBankStr('0');
  }

  async function handleCollectPayment(e: React.FormEvent) {
    e.preventDefault();
    if (!sale) return;

    if (isZero) {
      onNotify('error', 'Enter a payment amount greater than ₹0.');
      return;
    }

    if (isExceeding) {
      onNotify('error', `Payment cannot exceed current balance due of ₹${formatMoney(currentDue)}.`);
      return;
    }

    setSubmitting(true);
    const saleRef = doc(db, 'sales', sale.id);

    try {
      const updatedCash = roundMoney((sale.advance_cash || 0) + addCash);
      const updatedUpi = roundMoney((sale.advance_upi || 0) + addUpi);
      const updatedBank = roundMoney((sale.advance_bank || 0) + addBank);

      await updateDoc(saleRef, {
        advance_cash: updatedCash,
        advance_upi: updatedUpi,
        advance_bank: updatedBank,
        advance_paid: newPaid,
        balance_due: newBalance,
        payment_status: newStatus,
        updatedAt: serverTimestamp(),
      });

      onNotify(
        'success',
        `Collected ₹${formatMoney(addTotal)} for invoice ${sale.invoice_no}. Remaining due: ₹${formatMoney(newBalance)}.`,
      );
      onClose();
    } catch (err) {
      if (err instanceof Error && err.message.includes('permission-denied')) {
        try {
          handleFirestoreError(err, OperationType.UPDATE, `sales/${sale.id}`);
        } catch (wrapped) {
          onNotify('error', extractFriendlyError(wrapped, 'Failed to update payment.'));
          return;
        }
      }
      onNotify('error', extractFriendlyError(err, 'Failed to update payment.'));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
      <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 max-w-lg w-full p-6 space-y-5 animate-in fade-in duration-150">
        <div className="flex items-start justify-between border-b border-slate-100 pb-4">
          <div>
            <div className="flex items-center gap-2">
              <span className="font-mono text-xs font-bold bg-amber-100 text-amber-900 px-2 py-0.5 rounded tabular-nums">
                {sale.invoice_no}
              </span>
              <StatusBadge status={sale.payment_status} />
              <CustomerTypeBadge customerType={sale.customer_type} />
            </div>
            <h3 className="text-lg font-bold text-slate-900 mt-1">Accept Due Payment</h3>
            <p className="text-xs text-slate-500">
              Customer: <strong className="text-slate-800">{sale.customer_name}</strong>
              {sale.customer_phone ? ` (${sale.customer_phone})` : ''} • Date: {sale.date}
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

        {/* Existing Bill Summary */}
        <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 space-y-2 text-xs">
          <div className="flex justify-between items-center">
            <span className="text-slate-600">Bill Subtotal:</span>
            <span className="font-mono font-bold text-slate-900 text-sm tabular-nums">
              ₹{formatMoney(subtotal)}
            </span>
          </div>
          <div className="flex justify-between items-center">
            <span className="text-slate-600">Already Paid:</span>
            <span className="font-mono font-bold text-emerald-700 text-sm tabular-nums">
              ₹{formatMoney(currentPaid)}{' '}
              <span className="text-[11px] font-normal text-slate-500">
                ({formatAdvanceModes(sale.advance_cash || 0, sale.advance_upi || 0, sale.advance_bank || 0)})
              </span>
            </span>
          </div>
          <div className="flex justify-between items-center border-t border-slate-200 pt-2">
            <span className="font-bold text-rose-700">Current Balance Due:</span>
            <span className="font-mono font-black text-rose-700 text-base tabular-nums">
              ₹{formatMoney(currentDue)}
            </span>
          </div>
        </div>

        {/* Payment Entry Form */}
        <form onSubmit={handleCollectPayment} className="space-y-4">
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="text-xs font-bold text-slate-700 uppercase tracking-wider">
                Payment Installment Mode(s)
              </label>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => handleSetFullDue('cash')}
                  className="text-[11px] bg-slate-100 hover:bg-slate-200 text-slate-700 px-2 py-0.5 rounded font-medium cursor-pointer"
                >
                  Full in Cash
                </button>
                <button
                  type="button"
                  onClick={() => handleSetFullDue('upi')}
                  className="text-[11px] bg-slate-100 hover:bg-slate-200 text-slate-700 px-2 py-0.5 rounded font-medium cursor-pointer"
                >
                  Full in UPI
                </button>
                <button
                  type="button"
                  onClick={() => handleSetFullDue('bank')}
                  className="text-[11px] bg-slate-100 hover:bg-slate-200 text-slate-700 px-2 py-0.5 rounded font-medium cursor-pointer"
                >
                  Full in Bank
                </button>
                <button
                  type="button"
                  onClick={handleClear}
                  className="text-[11px] text-slate-400 hover:text-slate-600 px-1 py-0.5 cursor-pointer"
                >
                  Reset
                </button>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2.5">
              <div>
                <label htmlFor="add-cash" className="block text-[11px] font-semibold text-slate-600 mb-1">
                  Cash (₹)
                </label>
                <input
                  id="add-cash"
                  type="number"
                  min="0"
                  step="0.01"
                  max={currentDue}
                  value={addCashStr}
                  onChange={(e) => setAddCashStr(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-mono tabular-nums focus:ring-2 focus:ring-amber-500 focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="add-upi" className="block text-[11px] font-semibold text-slate-600 mb-1">
                  UPI (₹)
                </label>
                <input
                  id="add-upi"
                  type="number"
                  min="0"
                  step="0.01"
                  max={currentDue}
                  value={addUpiStr}
                  onChange={(e) => setAddUpiStr(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-mono tabular-nums focus:ring-2 focus:ring-amber-500 focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="add-bank" className="block text-[11px] font-semibold text-slate-600 mb-1">
                  Bank (₹)
                </label>
                <input
                  id="add-bank"
                  type="number"
                  min="0"
                  step="0.01"
                  max={currentDue}
                  value={addBankStr}
                  onChange={(e) => setAddBankStr(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-mono tabular-nums focus:ring-2 focus:ring-amber-500 focus:outline-none"
                />
              </div>
            </div>
          </div>

          {/* Real-time Calculation Card */}
          <div className="rounded-xl bg-slate-900 text-white p-4 space-y-2 text-xs">
            <div className="flex justify-between items-center">
              <span className="text-slate-300">Amount Being Paid Now:</span>
              <span className="font-mono font-bold text-amber-400 text-sm tabular-nums">
                ₹{formatMoney(addTotal)}
              </span>
            </div>
            <div className="flex justify-between items-center">
              <span className="text-slate-300">New Total Paid:</span>
              <span className="font-mono font-bold text-emerald-400 text-sm tabular-nums">
                ₹{formatMoney(newPaid)}
              </span>
            </div>
            <div className="border-t border-slate-700 pt-2 flex justify-between items-center">
              <div>
                <span className="text-slate-300 block">Remaining Due After Payment:</span>
                <span className="text-[11px] text-slate-400 font-medium">
                  Next Status: <span className="text-white font-bold">{newStatus}</span>
                </span>
              </div>
              <span className={`font-mono font-black text-lg tabular-nums ${newBalance === 0 ? 'text-emerald-400' : 'text-amber-400'}`}>
                ₹{formatMoney(newBalance)}
              </span>
            </div>
          </div>

          {isExceeding && (
            <p className="text-xs text-rose-600 font-semibold text-center">
              ⚠ Total payment ₹{formatMoney(addTotal)} exceeds current balance due of ₹{formatMoney(currentDue)}.
            </p>
          )}

          <div className="flex gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="flex-1 px-4 py-2.5 rounded-xl border border-slate-300 hover:bg-slate-100 text-slate-700 text-sm font-semibold cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting || isZero || isExceeding}
              className="flex-1 bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 font-bold py-2.5 rounded-xl text-sm transition shadow-sm cursor-pointer"
            >
              {submitting ? 'Updating...' : `Accept Payment (₹${formatMoney(addTotal)})`}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
