import type { CustomerType, PaymentStatus } from '../types';

export function StatusBadge({ status }: { status: PaymentStatus }) {
  const styles: Record<PaymentStatus, string> = {
    Paid: 'bg-emerald-100 text-emerald-800',
    Partial: 'bg-amber-100 text-amber-800',
    Due: 'bg-rose-100 text-rose-800',
  };
  return (
    <span className={`px-2 py-0.5 rounded-md text-xs font-bold whitespace-nowrap ${styles[status] || 'bg-slate-100 text-slate-700'}`}>
      {status}
    </span>
  );
}

export function CustomerTypeBadge({ customerType }: { customerType: CustomerType }) {
  const styles: Record<CustomerType, string> = {
    'New Customer': 'bg-sky-100 text-sky-800',
    'Existing Customer': 'bg-indigo-100 text-indigo-800',
    Wholesale: 'bg-amber-100 text-amber-900',
  };
  return (
    <span className={`px-2 py-0.5 rounded-md text-xs font-bold whitespace-nowrap ${styles[customerType] || 'bg-slate-100 text-slate-700'}`}>
      {customerType || 'Existing Customer'}
    </span>
  );
}
