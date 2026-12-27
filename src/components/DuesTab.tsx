import { useMemo, useState } from 'react';
import type { CustomerType, SaleInvoice, UserProfile } from '../types';
import { CUSTOMER_TYPES } from '../types';
import { formatAdvanceModes, formatMoney, roundMoney } from '../lib/utils';
import { CustomerTypeBadge, StatusBadge } from './Badges';
import { CollectDueModal } from './CollectDueModal';
import { WhatsAppShareModal } from './WhatsAppShareModal';

interface DuesTabProps {
  sales: SaleInvoice[];
  profile: UserProfile;
  onOpenReturn: (saleId: string) => void;
  onNotify: (kind: 'success' | 'error', text: string) => void;
}

type DuesViewMode = 'invoices' | 'customers';
type DuesSort = 'highest' | 'oldest' | 'newest';

interface CustomerDueGroup {
  key: string;
  customerName: string;
  customerPhone: string;
  customerType: CustomerType;
  invoiceCount: number;
  totalBilled: number;
  totalPaid: number;
  totalDue: number;
  oldestDate: string;
  invoices: SaleInvoice[];
}

export function DuesTab({ sales, profile, onOpenReturn, onNotify }: DuesTabProps) {
  const [viewMode, setViewMode] = useState<DuesViewMode>('invoices');
  const [searchQuery, setSearchQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState<string>('All');
  const [statusFilter, setStatusFilter] = useState<'All' | 'Due' | 'Partial'>('All');
  const [sortBy, setSortBy] = useState<DuesSort>('highest');
  const [expandedCustomerKey, setExpandedCustomerKey] = useState<string | null>(null);

  const [duePaymentSale, setDuePaymentSale] = useState<SaleInvoice | null>(null);
  const [whatsAppSale, setWhatsAppSale] = useState<SaleInvoice | null>(null);

  const allPendingSales = useMemo(
    () => sales.filter((s) => (s.balance_due || 0) > 0.009),
    [sales],
  );

  const summary = useMemo(() => {
    const totalDue = roundMoney(allPendingSales.reduce((acc, s) => acc + (s.balance_due || 0), 0));
    const uniqueCustomers = new Set(
      allPendingSales.map((s) => s.customer_name.trim().toLowerCase()).filter(Boolean),
    ).size;

    let partialCount = 0;
    let partialDue = 0;
    let fullDueCount = 0;
    let fullDueAmount = 0;

    for (const s of allPendingSales) {
      if (s.payment_status === 'Partial') {
        partialCount += 1;
        partialDue += s.balance_due || 0;
      } else {
        fullDueCount += 1;
        fullDueAmount += s.balance_due || 0;
      }
    }

    return {
      totalDue,
      invoiceCount: allPendingSales.length,
      uniqueCustomers,
      partialCount,
      partialDue: roundMoney(partialDue),
      fullDueCount,
      fullDueAmount: roundMoney(fullDueAmount),
    };
  }, [allPendingSales]);

  const filteredInvoices = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = allPendingSales.filter((s) => {
      if (typeFilter !== 'All' && s.customer_type !== typeFilter) return false;
      if (statusFilter !== 'All' && s.payment_status !== statusFilter) return false;
      if (!q) return true;
      return (
        s.invoice_no.toLowerCase().includes(q) ||
        s.customer_name.toLowerCase().includes(q) ||
        (s.customer_phone || '').toLowerCase().includes(q)
      );
    });

    return [...list].sort((a, b) => {
      if (sortBy === 'highest') return (b.balance_due || 0) - (a.balance_due || 0);
      if (sortBy === 'oldest') return a.date.localeCompare(b.date);
      return b.date.localeCompare(a.date);
    });
  }, [allPendingSales, searchQuery, typeFilter, statusFilter, sortBy]);

  const customerGroups = useMemo<CustomerDueGroup[]>(() => {
    const map = new Map<string, CustomerDueGroup>();
    for (const s of filteredInvoices) {
      const key = s.customer_name.trim().toLowerCase() || s.id;
      const existing = map.get(key);
      if (existing) {
        existing.invoiceCount += 1;
        existing.totalBilled = roundMoney(existing.totalBilled + (s.subtotal || 0));
        existing.totalPaid = roundMoney(existing.totalPaid + (s.advance_paid || 0));
        existing.totalDue = roundMoney(existing.totalDue + (s.balance_due || 0));
        if (!existing.customerPhone && s.customer_phone) existing.customerPhone = s.customer_phone;
        if (s.date < existing.oldestDate) existing.oldestDate = s.date;
        existing.invoices.push(s);
      } else {
        map.set(key, {
          key,
          customerName: s.customer_name,
          customerPhone: s.customer_phone || '',
          customerType: s.customer_type,
          invoiceCount: 1,
          totalBilled: roundMoney(s.subtotal || 0),
          totalPaid: roundMoney(s.advance_paid || 0),
          totalDue: roundMoney(s.balance_due || 0),
          oldestDate: s.date,
          invoices: [s],
        });
      }
    }

    const groups = Array.from(map.values());
    groups.sort((a, b) => {
      if (sortBy === 'highest') return b.totalDue - a.totalDue;
      if (sortBy === 'oldest') return a.oldestDate.localeCompare(b.oldestDate);
      return b.oldestDate.localeCompare(a.oldestDate);
    });
    return groups;
  }, [filteredInvoices, sortBy]);

  const filteredTotalDue = useMemo(
    () => roundMoney(filteredInvoices.reduce((acc, s) => acc + (s.balance_due || 0), 0)),
    [filteredInvoices],
  );

  return (
    <div className="space-y-6">
      <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-5">
          <div>
            <h2 className="text-xl font-bold text-slate-900">Customer Dues &amp; Collections</h2>
            <p className="text-sm text-slate-500">
              View all pending customer balances and accept full or partial due payments by Cash, UPI, or Bank Transfer.
            </p>
          </div>

          <div className="inline-flex rounded-xl bg-slate-100 p-1 shrink-0 self-start sm:self-auto">
            <button
              type="button"
              onClick={() => setViewMode('invoices')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
                viewMode === 'invoices'
                  ? 'bg-slate-900 text-white shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              By Invoice
            </button>
            <button
              type="button"
              onClick={() => setViewMode('customers')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
                viewMode === 'customers'
                  ? 'bg-slate-900 text-white shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              By Customer
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mb-5">
          <div className="rounded-xl border border-rose-200 bg-rose-50 p-4">
            <p className="text-xs font-semibold text-rose-700 uppercase">Total Pending Dues</p>
            <p className="text-2xl font-black text-rose-800 font-mono mt-1 tabular-nums">
              ₹{formatMoney(summary.totalDue)}
            </p>
            <p className="text-xs text-rose-600 mt-1 tabular-nums">
              {summary.invoiceCount} invoice{summary.invoiceCount === 1 ? '' : 's'} pending
            </p>
          </div>

          <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
            <p className="text-xs font-semibold text-slate-600 uppercase">Customers with Dues</p>
            <p className="text-2xl font-black text-slate-900 font-mono mt-1 tabular-nums">
              {summary.uniqueCustomers}
            </p>
            <p className="text-xs text-slate-500 mt-1">Unique accounts</p>
          </div>

          <div className="rounded-xl border border-amber-200 bg-amber-50 p-4">
            <p className="text-xs font-semibold text-amber-800 uppercase">Partial Paid Bills</p>
            <p className="text-2xl font-black text-amber-900 font-mono mt-1 tabular-nums">
              ₹{formatMoney(summary.partialDue)}
            </p>
            <p className="text-xs text-amber-700 mt-1 tabular-nums">
              {summary.partialCount} bill{summary.partialCount === 1 ? '' : 's'}
            </p>
          </div>

          <div className="rounded-xl border border-sky-200 bg-sky-50 p-4">
            <p className="text-xs font-semibold text-sky-800 uppercase">Full Due (Unpaid)</p>
            <p className="text-2xl font-black text-sky-900 font-mono mt-1 tabular-nums">
              ₹{formatMoney(summary.fullDueAmount)}
            </p>
            <p className="text-xs text-sky-700 mt-1 tabular-nums">
              {summary.fullDueCount} bill{summary.fullDueCount === 1 ? '' : 's'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search customer, phone, or invoice #..."
              aria-label="Search customer dues"
              className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm bg-white w-64"
            />
            <select
              aria-label="Filter dues by customer type"
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm bg-white font-medium"
            >
              <option value="All">All Customer Types</option>
              {CUSTOMER_TYPES.map((ct) => (
                <option key={ct} value={ct}>
                  {ct}
                </option>
              ))}
            </select>
            <select
              aria-label="Filter dues by payment status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as 'All' | 'Due' | 'Partial')}
              className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm bg-white font-medium"
            >
              <option value="All">All Pending</option>
              <option value="Due">Full Due</option>
              <option value="Partial">Partial</option>
            </select>
            <select
              aria-label="Sort customer dues"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as DuesSort)}
              className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm bg-white font-medium"
            >
              <option value="highest">Highest Due First</option>
              <option value="oldest">Oldest First</option>
              <option value="newest">Newest First</option>
            </select>
          </div>

          <div className="text-xs text-slate-600 font-medium tabular-nums">
            Showing <strong className="text-slate-900">{filteredInvoices.length}</strong> bill
            {filteredInvoices.length === 1 ? '' : 's'} • Total:{' '}
            <strong className="text-rose-700 font-mono">₹{formatMoney(filteredTotalDue)}</strong>
          </div>
        </div>

        {viewMode === 'invoices' ? (
          <div className="overflow-x-auto border border-slate-200 rounded-xl">
            <table className="w-full text-sm text-left min-w-[860px]">
              <thead className="bg-slate-50 text-slate-600 text-xs uppercase border-b border-slate-200">
                <tr>
                  <th className="px-3 py-2.5">Invoice ID</th>
                  <th className="px-3 py-2.5">Date</th>
                  <th className="px-3 py-2.5">Customer</th>
                  <th className="px-3 py-2.5">Type</th>
                  <th className="px-3 py-2.5 text-right">Subtotal (₹)</th>
                  <th className="px-3 py-2.5 text-right">Paid (₹)</th>
                  <th className="px-3 py-2.5 text-right">Balance Due (₹)</th>
                  <th className="px-3 py-2.5 text-center">Status</th>
                  <th className="px-3 py-2.5 text-center">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {filteredInvoices.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="px-3 py-8 text-center text-slate-400">
                      {allPendingSales.length === 0
                        ? 'All customer bills are fully paid. No pending dues.'
                        : 'No pending dues match your current filters.'}
                    </td>
                  </tr>
                ) : (
                  filteredInvoices.map((s) => (
                    <tr key={s.id} className="hover:bg-slate-50">
                      <td className="px-3 py-2.5 font-mono font-semibold text-slate-900 tabular-nums">
                        {s.invoice_no}
                      </td>
                      <td className="px-3 py-2.5 text-slate-600 tabular-nums whitespace-nowrap">
                        {s.date}
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="font-medium text-slate-900">{s.customer_name}</div>
                        {s.customer_phone && (
                          <div className="text-[11px] font-mono text-slate-500">{s.customer_phone}</div>
                        )}
                      </td>
                      <td className="px-3 py-2.5">
                        <CustomerTypeBadge customerType={s.customer_type} />
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                        ₹{formatMoney(s.subtotal)}
                      </td>
                      <td className="px-3 py-2.5 text-right">
                        <div className="font-mono text-emerald-700 font-semibold tabular-nums">
                          ₹{formatMoney(s.advance_paid)}
                        </div>
                        <div className="text-[10px] text-slate-500">
                          {formatAdvanceModes(s.advance_cash || 0, s.advance_upi || 0, s.advance_bank || 0)}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono font-black text-rose-600 tabular-nums">
                        ₹{formatMoney(s.balance_due)}
                      </td>
                      <td className="px-3 py-2.5 text-center">
                        <StatusBadge status={s.payment_status} />
                      </td>
                      <td className="px-3 py-2.5 text-center">
                        <div className="flex items-center justify-center gap-1.5 flex-wrap">
                          <button
                            type="button"
                            onClick={() => setDuePaymentSale(s)}
                            className="text-xs font-bold text-slate-950 bg-amber-400 hover:bg-amber-300 px-2.5 py-1 rounded-md cursor-pointer transition whitespace-nowrap"
                          >
                            Accept Due
                          </button>
                          <button
                            type="button"
                            onClick={() => setWhatsAppSale(s)}
                            className="text-xs font-semibold text-emerald-700 hover:text-emerald-900 bg-emerald-50 hover:bg-emerald-100 px-2 py-1 rounded-md cursor-pointer transition whitespace-nowrap"
                            title="Send Due Reminder on WhatsApp"
                          >
                            WhatsApp
                          </button>
                          <button
                            type="button"
                            onClick={() => onOpenReturn(s.id)}
                            className="text-xs font-medium text-slate-700 hover:text-slate-900 bg-slate-100 hover:bg-slate-200 px-2 py-1 rounded-md cursor-pointer transition whitespace-nowrap"
                          >
                            Return
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="space-y-3">
            {customerGroups.length === 0 ? (
              <div className="border border-slate-200 rounded-xl px-4 py-8 text-center text-sm text-slate-400">
                {allPendingSales.length === 0
                  ? 'All customer bills are fully paid. No pending dues.'
                  : 'No customers match your current filters.'}
              </div>
            ) : (
              customerGroups.map((group) => {
                const isExpanded = expandedCustomerKey === group.key;
                return (
                  <div
                    key={group.key}
                    className="border border-slate-200 rounded-xl overflow-hidden bg-white"
                  >
                    <div className="p-4 flex flex-wrap items-center justify-between gap-3 hover:bg-slate-50">
                      <div className="min-w-[200px]">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-bold text-slate-900">{group.customerName}</span>
                          <CustomerTypeBadge customerType={group.customerType} />
                        </div>
                        <div className="text-xs text-slate-500 mt-0.5 tabular-nums">
                          {group.customerPhone ? `${group.customerPhone} • ` : ''}
                          {group.invoiceCount} pending bill{group.invoiceCount === 1 ? '' : 's'} •
                          Oldest: {group.oldestDate}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-5">
                        <div className="text-right text-xs tabular-nums">
                          <div className="text-slate-500">Total Billed</div>
                          <div className="font-mono font-semibold text-slate-800">
                            ₹{formatMoney(group.totalBilled)}
                          </div>
                        </div>
                        <div className="text-right text-xs tabular-nums">
                          <div className="text-slate-500">Paid So Far</div>
                          <div className="font-mono font-semibold text-emerald-700">
                            ₹{formatMoney(group.totalPaid)}
                          </div>
                        </div>
                        <div className="text-right tabular-nums">
                          <div className="text-[11px] font-semibold text-rose-600 uppercase">
                            Total Due
                          </div>
                          <div className="font-mono font-black text-rose-700 text-base">
                            ₹{formatMoney(group.totalDue)}
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          {group.invoices.length === 1 && (
                            <button
                              type="button"
                              onClick={() => setDuePaymentSale(group.invoices[0])}
                              className="text-xs font-bold text-slate-950 bg-amber-400 hover:bg-amber-300 px-3 py-1.5 rounded-lg cursor-pointer whitespace-nowrap"
                            >
                              Accept Due
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedCustomerKey(isExpanded ? null : group.key)
                            }
                            className="text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 px-3 py-1.5 rounded-lg cursor-pointer whitespace-nowrap"
                          >
                            {isExpanded ? 'Hide Bills' : `View Bills (${group.invoiceCount})`}
                          </button>
                        </div>
                      </div>
                    </div>

                    {isExpanded && (
                      <div className="border-t border-slate-200 bg-slate-50/70 p-3 overflow-x-auto">
                        <table className="w-full text-xs text-left min-w-[640px]">
                          <thead className="text-slate-500 uppercase border-b border-slate-200">
                            <tr>
                              <th className="px-2.5 py-1.5">Invoice ID</th>
                              <th className="px-2.5 py-1.5">Date</th>
                              <th className="px-2.5 py-1.5 text-right">Subtotal</th>
                              <th className="px-2.5 py-1.5 text-right">Paid</th>
                              <th className="px-2.5 py-1.5 text-right">Balance Due</th>
                              <th className="px-2.5 py-1.5 text-center">Status</th>
                              <th className="px-2.5 py-1.5 text-center">Action</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-200/70">
                            {group.invoices.map((inv) => (
                              <tr key={inv.id}>
                                <td className="px-2.5 py-2 font-mono font-semibold text-slate-900">
                                  {inv.invoice_no}
                                </td>
                                <td className="px-2.5 py-2 text-slate-600 tabular-nums">
                                  {inv.date}
                                </td>
                                <td className="px-2.5 py-2 text-right font-mono tabular-nums">
                                  ₹{formatMoney(inv.subtotal)}
                                </td>
                                <td className="px-2.5 py-2 text-right font-mono text-emerald-700 tabular-nums">
                                  ₹{formatMoney(inv.advance_paid)}
                                </td>
                                <td className="px-2.5 py-2 text-right font-mono font-bold text-rose-600 tabular-nums">
                                  ₹{formatMoney(inv.balance_due)}
                                </td>
                                <td className="px-2.5 py-2 text-center">
                                  <StatusBadge status={inv.payment_status} />
                                </td>
                                <td className="px-2.5 py-2 text-center">
                                  <div className="inline-flex items-center gap-1.5">
                                    <button
                                      type="button"
                                      onClick={() => setDuePaymentSale(inv)}
                                      className="font-bold text-slate-950 bg-amber-400 hover:bg-amber-300 px-2.5 py-1 rounded cursor-pointer whitespace-nowrap"
                                    >
                                      Accept Due
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setWhatsAppSale(inv)}
                                      className="font-semibold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 px-2 py-1 rounded cursor-pointer whitespace-nowrap"
                                    >
                                      WhatsApp
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => onOpenReturn(inv.id)}
                                      className="font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-100 px-2 py-1 rounded cursor-pointer whitespace-nowrap"
                                    >
                                      Return
                                    </button>
                                  </div>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        )}
      </div>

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
    </div>
  );
}
