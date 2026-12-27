import type { PaymentStatus, SaleInvoice } from '../types';
import { INTERNAL_EMAIL_DOMAIN } from '../types';

export function roundMoney(val: number): number {
  return Math.round((Number.isFinite(val) ? val : 0) * 100) / 100;
}

export function formatMoney(val: number): string {
  const safe = Number.isFinite(val) ? val : 0;
  return safe.toFixed(2);
}

export function normalizeUsername(raw: string): string {
  return raw.trim().toLowerCase().replace(/[^a-z0-9._-]/g, '');
}

export function usernameToEmail(username: string): string {
  return `${normalizeUsername(username)}@${INTERNAL_EMAIL_DOMAIN}`;
}

export function todayIST(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

export function formatTimestampIST(ts: unknown): string {
  if (!ts) return '—';
  let date: Date | null = null;
  if (ts instanceof Date) {
    date = ts;
  } else if (typeof ts === 'object' && ts !== null && 'toDate' in ts && typeof (ts as { toDate: () => Date }).toDate === 'function') {
    date = (ts as { toDate: () => Date }).toDate();
  } else if (typeof ts === 'object' && ts !== null && 'seconds' in ts && typeof (ts as { seconds: number }).seconds === 'number') {
    date = new Date((ts as { seconds: number }).seconds * 1000);
  } else if (typeof ts === 'string' || typeof ts === 'number') {
    const parsed = new Date(ts);
    if (!Number.isNaN(parsed.getTime())) date = parsed;
  }
  if (!date || Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(date);
}

export function getPaymentStatus(subtotal: number, advancePaid: number): PaymentStatus {
  const sub = roundMoney(subtotal);
  const adv = roundMoney(advancePaid);
  if (sub <= 0 || adv >= sub - 0.009) return 'Paid';
  if (adv > 0.009) return 'Partial';
  return 'Due';
}

export function formatAdvanceModes(cash: number, upi: number, bank: number): string {
  const parts: string[] = [];
  if (cash > 0) parts.push(`Cash ₹${roundMoney(cash)}`);
  if (upi > 0) parts.push(`UPI ₹${roundMoney(upi)}`);
  if (bank > 0) parts.push(`Bank ₹${roundMoney(bank)}`);
  return parts.length > 0 ? parts.join(' • ') : 'None';
}

export function computeNextSequentialCode(prefix: string, existingCodes: string[], startAt = 1001): string {
  let maxNum = startAt - 1;
  const regex = new RegExp(`^${prefix}-(\\d+)$`, 'i');
  for (const code of existingCodes) {
    const m = code.trim().match(regex);
    if (m) {
      const n = parseInt(m[1], 10);
      if (Number.isFinite(n) && n > maxNum) maxNum = n;
    }
  }
  return `${prefix}-${maxNum + 1}`;
}

export function generateSafeDocId(prefix: string): string {
  const ts = Date.now().toString(36).toUpperCase();
  const rand = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `${prefix}-${ts}-${rand}`;
}

export function downloadFile(content: string, filename: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function escapeCsvCell(value: string | number): string {
  const str = String(value ?? '');
  if (str.includes(',') || str.includes('"') || str.includes('\n')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function buildDailyReportCSV(sales: SaleInvoice[]): string {
  const header = [
    'Invoice ID',
    'Date',
    'Customer Name',
    'Customer Type',
    'Phone',
    'Sales Person',
    'Subtotal',
    'Cash',
    'UPI',
    'Bank Transfer',
    'Total Advance',
    'Balance Due',
    'Status',
  ];
  const rows = sales.map((s) =>
    [
      s.invoice_no,
      s.date,
      s.customer_name,
      s.customer_type,
      s.customer_phone || '',
      s.sales_person,
      roundMoney(s.subtotal),
      roundMoney(s.advance_cash || 0),
      roundMoney(s.advance_upi || 0),
      roundMoney(s.advance_bank || 0),
      roundMoney(s.advance_paid),
      roundMoney(s.balance_due),
      s.payment_status,
    ]
      .map(escapeCsvCell)
      .join(','),
  );
  return [header.map(escapeCsvCell).join(','), ...rows].join('\n');
}

export const DEFAULT_COUNTRY_CODE = '+91';

export function normalizePhoneWithCountryCode(raw: string): string {
  const trimmed = (raw || '').trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('+')) {
    const digits = trimmed.replace(/\D/g, '');
    if (!digits) return '';
    return trimmed.replace(/\s+/g, ' ').slice(0, 30);
  }
  const digits = trimmed.replace(/\D/g, '');
  if (!digits) return '';
  if (digits.length === 12 && digits.startsWith('91')) {
    return `${DEFAULT_COUNTRY_CODE} ${digits.slice(2)}`.slice(0, 30);
  }
  if (digits.length === 11 && digits.startsWith('0')) {
    return `${DEFAULT_COUNTRY_CODE} ${digits.slice(1)}`.slice(0, 30);
  }
  return `${DEFAULT_COUNTRY_CODE} ${trimmed}`.slice(0, 30);
}

export function stripDefaultCountryCode(raw: string): string {
  const trimmed = (raw || '').trim();
  if (!trimmed) return '';
  if (trimmed.startsWith(DEFAULT_COUNTRY_CODE)) {
    return trimmed.slice(DEFAULT_COUNTRY_CODE.length).trim();
  }
  const compact = trimmed.replace(/[\s-]/g, '');
  if (/^91\d{10}$/.test(compact)) {
    return compact.slice(2);
  }
  return trimmed;
}

export function formatWhatsAppDigits(raw: string): string {
  const trimmed = (raw || '').trim();
  if (!trimmed) return '';
  const digits = trimmed.replace(/\D/g, '');
  if (!digits) return '';
  if (trimmed.startsWith('+')) {
    return digits;
  }
  if (digits.length === 10) {
    return `91${digits}`;
  }
  if (digits.length === 11 && digits.startsWith('0')) {
    return `91${digits.slice(1)}`;
  }
  return digits;
}

export function buildWhatsAppShareUrl(text: string, phone?: string): string {
  const cleanPhone = phone ? formatWhatsAppDigits(phone) : '';
  const encodedText = encodeURIComponent(text);
  if (cleanPhone) {
    return `https://api.whatsapp.com/send?phone=${cleanPhone}&text=${encodedText}`;
  }
  return `https://api.whatsapp.com/send?text=${encodedText}`;
}

export function buildInvoiceWhatsAppMessage(sale: SaleInvoice): string {
  const itemsText = sale.items
    .map(
      (it) =>
        `• ${it.size_spec} - ${it.qty_sold} ${it.unit} @ ₹${formatMoney(it.unit_price)} = ₹${formatMoney(it.line_total)}`,
    )
    .join('\n');

  const modes = formatAdvanceModes(
    sale.advance_cash || 0,
    sale.advance_upi || 0,
    sale.advance_bank || 0,
  );

  return `🧾 *INVOICE: ${sale.invoice_no}*\n` +
    `📅 Date: ${sale.date}\n` +
    `👤 Customer: ${sale.customer_name}\n` +
    (sale.customer_phone ? `📞 Phone: ${sale.customer_phone}\n` : '') +
    `--------------------------------\n` +
    `*ITEMS:*\n${itemsText}\n` +
    `--------------------------------\n` +
    `*Subtotal:* ₹${formatMoney(sale.subtotal)}\n` +
    `*Paid:* ₹${formatMoney(sale.advance_paid)} (${modes})\n` +
    `*Balance Due:* ₹${formatMoney(sale.balance_due)}\n` +
    `*Payment Status:* ${sale.payment_status}\n` +
    `--------------------------------\n` +
    `🙏 Thank you for your business!`;
}
