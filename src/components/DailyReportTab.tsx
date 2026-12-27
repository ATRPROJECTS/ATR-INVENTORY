import { useMemo, useState } from 'react';
import type { ReturnRecord, SaleInvoice, UserProfile } from '../types';
import { CUSTOMER_TYPES } from '../types';
import { buildDailyReportCSV, downloadFile, formatMoney, todayIST } from '../lib/utils';
import { CustomerTypeBadge, StatusBadge } from './Badges';
import { CollectDueModal } from './CollectDueModal';
import { WhatsAppShareModal } from './WhatsAppShareModal';

interface DailyReportTabProps {
  sales: SaleInvoice[];
  returns: ReturnRecord[];
  profile?: UserProfile;
  onNotify?: (kind: 'success' | 'error', text: string) => void;
}

export function DailyReportTab({ sales, returns, profile, onNotify }: DailyReportTabProps) {
  const [date, setDate] = useState(todayIST());
  const [typeFilter, setTypeFilter] = useState('All');
  const [duePaymentSale, setDuePaymentSale] = useState<SaleInvoice | null>(null);
  const [whatsAppSale, setWhatsAppSale] = useState<SaleInvoice | null>(null);

  const metrics = useMemo(() => {
    const allDay = sales.filter((s) => s.date === date);
    const daySales = allDay.filter((s) => typeFilter === 'All' || s.customer_type === typeFilter);
    const dayRet = returns.filter((r) => r.date === date);

    const totalSales = daySales.reduce((acc, s) => acc + (s.subtotal || 0), 0);
    const grossAdv = daySales.reduce((acc, s) => acc + (s.advance_paid || 0), 0);
    const totalRef = dayRet.reduce((acc, r) => acc + (r.refund_total || 0), 0);

    const netCash =
      daySales.reduce((acc, s) => acc + (s.advance_cash || 0), 0) -
      dayRet.reduce((acc, r) => acc + (r.refund_cash || 0), 0);
    const netUpi =
      daySales.reduce((acc, s) => acc + (s.advance_upi || 0), 0) -
      dayRet.reduce((acc, r) => acc + (r.refund_upi || 0), 0);
    const netBank =
      daySales.reduce((acc, s) => acc + (s.advance_bank || 0), 0) -
      dayRet.reduce((acc, r) => acc + (r.refund_bank || 0), 0);

    const sumByType = (t: string) =>
      allDay.filter((s) => s.customer_type === t).reduce((acc, s) => acc + (s.subtotal || 0), 0);

    const dues = daySales.filter((s) => s.balance_due > 0);
    const totalDues = daySales.reduce((acc, s) => acc + (s.balance_due || 0), 0);

    return {
      daySales,
      totalSales,
      netAdvance: Math.max(0, grossAdv - totalRef),
      totalRef,
      totalDues,
      dues,
      netCash,
      netUpi,
      netBank,
      newSales: sumByType('New Customer'),
      existingSales: sumByType('Existing Customer'),
      wholesaleSales: sumByType('Wholesale'),
    };
  }, [sales, returns, date, typeFilter]);

  function handleExportCSV() {
    const csv = buildDailyReportCSV(metrics.daySales);
    downloadFile(csv, `daily-report-${date}.csv`, 'text/csv');
  }

  return (
    <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-5">
        <div>
          <h2 className="text-xl font-bold text-slate-900">Daily Sales, Modes &amp; Dues Report</h2>
          <p className="text-xs text-slate-500">
            Filter by date and customer type; channel totals reflect net advance minus refunds.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            type="date"
            aria-label="Report date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm bg-white"
          />
          <select
            aria-label="Filter report by customer type"
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value)}
            className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm bg-white"
          >
            <option value="All">All Types</option>
            {CUSTOMER_TYPES.map((ct) => (
              <option key={ct} value={ct}>
                {ct}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={handleExportCSV}
            className="bg-slate-900 hover:bg-slate-800 text-white text-sm font-semibold px-3.5 py-1.5 rounded-lg cursor-pointer whitespace-nowrap"
          >
            Export CSV
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mb-4">
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
          <p className="text-xs font-semibold text-slate-500 uppercase">Total Sales</p>
          <p className="text-2xl font-black text-slate-900 font-mono mt-1 tabular-nums">
            ₹{formatMoney(metrics.totalSales)}
          </p>
          <p className="text-xs text-slate-500 mt-1 tabular-nums">{metrics.daySales.length} invoices</p>
        </div>

        <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4">
          <p className="text-xs font-semibold text-emerald-700 uppercase">Net Advance Collected</p>
          <p className="text-2xl font-black text-emerald-800 font-mono mt-1 tabular-nums">
            ₹{formatMoney(metrics.netAdvance)}
          </p>
          <p className="text-xs text-emerald-700 mt-1 tabular-nums">
            Refunded: ₹{formatMoney(metrics.totalRef)}
          </p>
        </div>

        <div className="rounded-xl border border-rose-200 bg-rose-50 p-4">
          <p className="text-xs font-semibold text-rose-700 uppercase">Total Dues Pending</p>
          <p className="text-2xl font-black text-rose-800 font-mono mt-1 tabular-nums">
            ₹{formatMoney(metrics.totalDues)}
          </p>
          <p className="text-xs text-rose-600 mt-1 tabular-nums">
            {metrics.dues.length} bills with balance due
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-4">
        <div className="rounded-xl border border-emerald-200 bg-white px-4 py-3 flex justify-between items-center">
          <span className="text-xs font-bold text-slate-700">Net Cash</span>
          <span className="text-sm font-mono font-black text-emerald-700 tabular-nums">
            ₹{formatMoney(metrics.netCash)}
          </span>
        </div>
        <div className="rounded-xl border border-purple-200 bg-white px-4 py-3 flex justify-between items-center">
          <span className="text-xs font-bold text-slate-700">Net UPI</span>
          <span className="text-sm font-mono font-black text-purple-700 tabular-nums">
            ₹{formatMoney(metrics.netUpi)}
          </span>
        </div>
        <div className="rounded-xl border border-blue-200 bg-white px-4 py-3 flex justify-between items-center">
          <span className="text-xs font-bold text-slate-700">Net Bank Transfer</span>
          <span className="text-sm font-mono font-black text-blue-700 tabular-nums">
            ₹{formatMoney(metrics.netBank)}
          </span>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-6">
        <div className="rounded-xl border border-sky-200 bg-sky-50/70 px-4 py-3 flex justify-between items-center">
          <span className="text-xs font-bold text-sky-900">New Customer</span>
          <span className="text-sm font-mono font-black text-sky-950 tabular-nums">
            ₹{formatMoney(metrics.newSales)}
          </span>
        </div>
        <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 px-4 py-3 flex justify-between items-center">
          <span className="text-xs font-bold text-indigo-900">Existing Customer</span>
          <span className="text-sm font-mono font-black text-indigo-950 tabular-nums">
            ₹{formatMoney(metrics.existingSales)}
          </span>
        </div>
        <div className="rounded-xl border border-amber-200 bg-amber-50/70 px-4 py-3 flex justify-between items-center">
          <span className="text-xs font-bold text-amber-900">Wholesale</span>
          <span className="text-sm font-mono font-black text-amber-950 tabular-nums">
            ₹{formatMoney(metrics.wholesaleSales)}
          </span>
        </div>
      </div>

      <h3 className="text-sm font-bold text-slate-800 uppercase tracking-wider mb-2">
        Bills with Balance Due (&gt; ₹0)
      </h3>
      <div className="overflow-x-auto border border-slate-200 rounded-xl">
        <table className="w-full text-sm text-left min-w-[660px]">
          <thead className="bg-slate-50 text-slate-600 text-xs uppercase border-b border-slate-200">
            <tr>
              <th className="px-3 py-2">Invoice ID</th>
              <th className="px-3 py-2">Customer</th>
              <th className="px-3 py-2">Type</th>
              <th className="px-3 py-2">Phone</th>
              <th className="px-3 py-2 text-right">Subtotal (₹)</th>
              <th className="px-3 py-2 text-right">Advance (₹)</th>
              <th className="px-3 py-2 text-right">Balance Due (₹)</th>
              <th className="px-3 py-2 text-center">Status</th>
              <th className="px-3 py-2 text-center">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {metrics.dues.length === 0 ? (
              <tr>
                <td colSpan={9} className="px-3 py-6 text-center text-slate-400">
                  No pending dues for {date}.
                </td>
              </tr>
            ) : (
              metrics.dues.map((s) => (
                <tr key={s.id} className="hover:bg-slate-50">
                  <td className="px-3 py-2 font-mono font-semibold tabular-nums">{s.invoice_no}</td>
                  <td className="px-3 py-2 font-medium text-slate-900">{s.customer_name}</td>
                  <td className="px-3 py-2">
                    <CustomerTypeBadge customerType={s.customer_type} />
                  </td>
                  <td className="px-3 py-2 text-slate-600 tabular-nums">{s.customer_phone || '—'}</td>
                  <td className="px-3 py-2 text-right font-mono tabular-nums">
                    ₹{formatMoney(s.subtotal)}
                  </td>
                  <td className="px-3 py-2 text-right font-mono text-emerald-700 tabular-nums">
                    ₹{formatMoney(s.advance_paid)}
                  </td>
                  <td className="px-3 py-2 text-right font-mono font-bold text-rose-600 tabular-nums">
                    ₹{formatMoney(s.balance_due)}
                  </td>
                  <td className="px-3 py-2 text-center">
                    <StatusBadge status={s.payment_status} />
                  </td>
                  <td className="px-3 py-2 text-center">
                    {profile && onNotify ? (
                      <div className="flex items-center justify-center gap-1.5 flex-wrap">
                        <button
                          type="button"
                          onClick={() => setDuePaymentSale(s)}
                          className="text-xs font-bold text-amber-900 bg-amber-100 hover:bg-amber-200 px-2.5 py-1 rounded cursor-pointer transition whitespace-nowrap"
                          title="Collect Due / Partial Payment"
                        >
                          Collect Due
                        </button>
                        <button
                          type="button"
                          onClick={() => setWhatsAppSale(s)}
                          className="text-xs font-semibold text-emerald-700 hover:text-emerald-900 bg-emerald-50 hover:bg-emerald-100 px-2 py-1 rounded cursor-pointer transition whitespace-nowrap"
                          title="Send Due Reminder on WhatsApp"
                        >
                          WhatsApp
                        </button>
                      </div>
                    ) : (
                      <span className="text-xs text-slate-400 font-mono">—</span>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {profile && onNotify && (
        <>
          <CollectDueModal
            sale={duePaymentSale}
            profile={profile}
            onClose={() => setDuePaymentSale(null)}
            onNotify={onNotify}
          />
          <WhatsAppShareModal
            isOpen={!!whatsAppSale}
            sale={whatsAppSale}
            onClose={() => setWhatsAppSale(null)}
            onNotify={onNotify}
          />
        </>
      )}
    </div>
  );
}
