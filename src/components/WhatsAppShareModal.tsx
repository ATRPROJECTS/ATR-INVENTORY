import { useEffect, useMemo, useState } from 'react';
import type { SaleInvoice } from '../types';
import {
  buildInvoiceWhatsAppMessage,
  buildWhatsAppShareUrl,
  formatWhatsAppDigits,
} from '../lib/utils';

interface WhatsAppShareModalProps {
  isOpen: boolean;
  onClose: () => void;
  sale?: SaleInvoice | null;
  onNotify: (kind: 'success' | 'error', text: string) => void;
}

const FALLBACK_APP_URL = 'https://ais-pre-boqsrjqlhp4yhz5jzj6cmm-1048005499131.asia-southeast1.run.app';

export function WhatsAppShareModal({
  isOpen,
  onClose,
  sale,
  onNotify,
}: WhatsAppShareModalProps) {
  const [phone, setPhone] = useState('');
  const [customMsg, setCustomMsg] = useState('');
  const [copiedType, setCopiedType] = useState<string | null>(null);

  const appUrl = typeof window !== 'undefined' && window.location.origin && window.location.origin !== 'null'
    ? window.location.origin
    : FALLBACK_APP_URL;

  useEffect(() => {
    if (sale) {
      setPhone(sale.customer_phone ? formatWhatsAppDigits(sale.customer_phone) : '');
      setCustomMsg(buildInvoiceWhatsAppMessage(sale));
    } else {
      setPhone('');
      setCustomMsg(
        `ATR Billings Portal\nManage tiles, pipes, fittings, stock ledgers, and billing invoices on the go.\n\nOpen App: ${appUrl}`,
      );
    }
    setCopiedType(null);
  }, [sale, appUrl, isOpen]);

  const whatsappUrl = useMemo(() => {
    return buildWhatsAppShareUrl(customMsg, phone);
  }, [customMsg, phone]);

  if (!isOpen) return null;

  async function handleCopy(text: string, label: string) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const textarea = document.createElement('textarea');
        textarea.value = text;
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand('copy');
        document.body.removeChild(textarea);
      }
      setCopiedType(label);
      onNotify('success', `${label} copied to clipboard!`);
      setTimeout(() => setCopiedType(null), 2500);
    } catch {
      onNotify('error', 'Could not copy to clipboard.');
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
      <div className="bg-white rounded-2xl shadow-2xl border border-emerald-200 max-w-lg w-full p-6 space-y-4 animate-in fade-in duration-150">
        <div className="flex items-start justify-between border-b border-slate-100 pb-3">
          <div className="flex items-center gap-2.5">
            <div className="h-9 w-9 rounded-xl bg-emerald-500 text-white flex items-center justify-center shadow-sm shrink-0">
              <svg className="w-5 h-5 fill-current" viewBox="0 0 24 24">
                <path d="M12.04 2C6.58 2 2.13 6.45 2.13 11.91c0 1.94.52 3.82 1.5 5.48L2 22l4.77-1.57A9.85 9.85 0 0012.04 22c5.46 0 9.91-4.45 9.91-9.91S17.5 2 12.04 2zm0 18.15c-1.63 0-3.23-.44-4.63-1.27l-.33-.2-3.44 1.13 1.15-3.35-.22-.35A8.09 8.09 0 013.93 11.9c0-4.47 3.64-8.11 8.11-8.11 4.47 0 8.11 3.64 8.11 8.11 0 4.48-3.64 8.15-8.11 8.15zm4.44-6.11c-.24-.12-1.44-.71-1.66-.79-.22-.09-.39-.12-.55.12-.17.24-.63.79-.77.95-.14.17-.28.19-.53.07-.24-.12-1.03-.38-1.96-1.21-.72-.64-1.21-1.44-1.35-1.68-.14-.24-.01-.37.11-.49.11-.11.24-.28.36-.42.12-.14.17-.24.25-.4.08-.17.04-.31-.02-.43-.06-.12-.55-1.33-.76-1.82-.2-.48-.41-.41-.56-.42h-.48c-.16 0-.43.06-.66.31-.22.25-.86.84-.86 2.05s.88 2.37 1 2.54c.12.16 1.73 2.64 4.19 3.7.59.25 1.04.4 1.4.52.59.19 1.13.16 1.56.1.47-.07 1.44-.59 1.64-1.16.2-.57.2-1.06.14-1.16-.06-.1-.22-.16-.47-.28z" />
              </svg>
            </div>
            <div>
              <h3 className="text-base font-bold text-slate-900">
                {sale ? `Share Invoice ${sale.invoice_no}` : 'Share Application on WhatsApp'}
              </h3>
              <p className="text-xs text-slate-500">
                {sale
                  ? `Send receipt directly to ${sale.customer_name}`
                  : 'Open directly in WhatsApp or copy the share link'}
              </p>
            </div>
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

        {/* Phone number input (optional) */}
        <div>
          <label htmlFor="wa-phone" className="block text-xs font-semibold text-slate-700 mb-1">
            WhatsApp Phone Number <span className="font-normal text-slate-500">(Defaults to +91 for 10-digit numbers)</span>
          </label>
          <input
            id="wa-phone"
            type="text"
            placeholder="e.g. 9876543210 or 919876543210 (leave blank to pick in WhatsApp)"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white font-mono tabular-nums focus:ring-2 focus:ring-emerald-500 focus:outline-none"
          />
        </div>

        {/* Message preview & editor */}
        <div>
          <div className="flex items-center justify-between mb-1">
            <label htmlFor="wa-message" className="text-xs font-semibold text-slate-700">
              Message Preview
            </label>
            <span className="text-[11px] text-slate-400">Editable before sending</span>
          </div>
          <textarea
            id="wa-message"
            rows={5}
            value={customMsg}
            onChange={(e) => setCustomMsg(e.target.value)}
            className="w-full rounded-lg border border-slate-300 p-2.5 text-xs font-mono bg-slate-50 text-slate-800 focus:ring-2 focus:ring-emerald-500 focus:outline-none"
          />
        </div>

        {/* WhatsApp Link Box */}
        <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-3 space-y-2">
          <div className="flex items-center justify-between text-xs">
            <span className="font-bold text-emerald-900">Direct WhatsApp Link:</span>
            <button
              type="button"
              onClick={() => handleCopy(whatsappUrl, 'WhatsApp Link')}
              className="text-emerald-700 hover:text-emerald-900 font-semibold underline text-[11px] cursor-pointer"
            >
              {copiedType === 'WhatsApp Link' ? '✓ Copied!' : 'Copy Link'}
            </button>
          </div>
          <div className="rounded-lg bg-white border border-emerald-200 px-2.5 py-1.5 text-xs font-mono text-slate-600 truncate select-all">
            {whatsappUrl}
          </div>
        </div>

        {/* Action Buttons */}
        <div className="space-y-2 pt-1">
          <a
            href={whatsappUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="w-full bg-emerald-600 hover:bg-emerald-500 text-white font-bold py-2.5 px-4 rounded-xl text-sm flex items-center justify-center gap-2 shadow-sm transition cursor-pointer"
          >
            <svg className="w-4 h-4 fill-current" viewBox="0 0 24 24">
              <path d="M12.04 2C6.58 2 2.13 6.45 2.13 11.91c0 1.94.52 3.82 1.5 5.48L2 22l4.77-1.57A9.85 9.85 0 0012.04 22c5.46 0 9.91-4.45 9.91-9.91S17.5 2 12.04 2zm0 18.15c-1.63 0-3.23-.44-4.63-1.27l-.33-.2-3.44 1.13 1.15-3.35-.22-.35A8.09 8.09 0 013.93 11.9c0-4.47 3.64-8.11 8.11-8.11 4.47 0 8.11 3.64 8.11 8.11 0 4.48-3.64 8.15-8.11 8.15zm4.44-6.11c-.24-.12-1.44-.71-1.66-.79-.22-.09-.39-.12-.55.12-.17.24-.63.79-.77.95-.14.17-.28.19-.53.07-.24-.12-1.03-.38-1.96-1.21-.72-.64-1.21-1.44-1.35-1.68-.14-.24-.01-.37.11-.49.11-.11.24-.28.36-.42.12-.14.17-.24.25-.4.08-.17.04-.31-.02-.43-.06-.12-.55-1.33-.76-1.82-.2-.48-.41-.41-.56-.42h-.48c-.16 0-.43.06-.66.31-.22.25-.86.84-.86 2.05s.88 2.37 1 2.54c.12.16 1.73 2.64 4.19 3.7.59.25 1.04.4 1.4.52.59.19 1.13.16 1.56.1.47-.07 1.44-.59 1.64-1.16.2-.57.2-1.06.14-1.16-.06-.1-.22-.16-.47-.28z" />
            </svg>
            <span>Open in WhatsApp</span>
          </a>

          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => handleCopy(customMsg, 'Message Text')}
              className="flex-1 py-2 rounded-xl border border-slate-300 hover:bg-slate-50 text-slate-700 text-xs font-semibold cursor-pointer"
            >
              {copiedType === 'Message Text' ? '✓ Message Copied' : 'Copy Message Text'}
            </button>
            <button
              type="button"
              onClick={() => handleCopy(appUrl, 'App Link')}
              className="flex-1 py-2 rounded-xl border border-slate-300 hover:bg-slate-50 text-slate-700 text-xs font-semibold cursor-pointer"
            >
              {copiedType === 'App Link' ? '✓ App Link Copied' : 'Copy App Link'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
