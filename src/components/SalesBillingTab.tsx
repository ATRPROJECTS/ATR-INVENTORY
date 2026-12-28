import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { collection, doc, runTransaction, serverTimestamp } from 'firebase/firestore';
import type {
  CustomerType,
  Product,
  Quotation,
  ReturnRecord,
  SaleInvoice,
  SaleLineItem,
  UserProfile,
} from '../types';
import { CUSTOMER_TYPES, MIN_SALE_ROWS } from '../types';
import { db, extractFriendlyError, handleFirestoreError, OperationType } from '../lib/firebase';
import {
  computeNextSequentialCode,
  formatAdvanceModes,
  formatMoney,
  generateSafeDocId,
  getPaymentStatus,
  normalizePhoneWithCountryCode,
  roundMoney,
  stripDefaultCountryCode,
  todayIST,
} from '../lib/utils';
import { CustomerTypeBadge, StatusBadge } from './Badges';
import { CollectDueModal } from './CollectDueModal';
import { DeleteInvoiceModal } from './DeleteInvoiceModal';
import { WhatsAppShareModal } from './WhatsAppShareModal';

interface SaleRowState {
  key: string;
  productId: string;
  searchText: string;
  qtyStr: string;
  priceStr: string;
}

interface SalesBillingTabProps {
  products: Product[];
  sales: SaleInvoice[];
  returns: ReturnRecord[];
  profile: UserProfile;
  isAdmin: boolean;
  sourceQuotation?: Quotation | null;
  onClearSourceQuotation?: () => void;
  onOpenReturn: (saleId: string) => void;
  onNotify: (kind: 'success' | 'error', text: string) => void;
}

let rowSeed = 0;
function createEmptyRow(): SaleRowState {
  rowSeed += 1;
  return {
    key: `row-${rowSeed}`,
    productId: '',
    searchText: '',
    qtyStr: '1',
    priceStr: '0',
  };
}

function createInitialRows(): SaleRowState[] {
  return Array.from({ length: MIN_SALE_ROWS }, () => createEmptyRow());
}

export function SalesBillingTab({
  products,
  sales,
  returns,
  profile,
  isAdmin,
  sourceQuotation,
  onClearSourceQuotation,
  onOpenReturn,
  onNotify,
}: SalesBillingTabProps) {
  const [saleDate, setSaleDate] = useState(todayIST());
  const [customerType, setCustomerType] = useState<CustomerType>('New Customer');
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [rows, setRows] = useState<SaleRowState[]>(createInitialRows);
  const [lineFilter, setLineFilter] = useState('');
  const [activeSuggestKey, setActiveSuggestKey] = useState<string | null>(null);
  const [highlightIndex, setHighlightIndex] = useState(0);

  const [advCashStr, setAdvCashStr] = useState('0');
  const [advUpiStr, setAdvUpiStr] = useState('0');
  const [advBankStr, setAdvBankStr] = useState('0');

  const [duePaymentSale, setDuePaymentSale] = useState<SaleInvoice | null>(null);
  const [deletingSale, setDeletingSale] = useState<SaleInvoice | null>(null);
  const [whatsAppSale, setWhatsAppSale] = useState<SaleInvoice | null>(null);

  const [recentTypeFilter, setRecentTypeFilter] = useState<string>('All');
  const [pendingNegativeConfirm, setPendingNegativeConfirm] = useState<string[] | null>(null);
  const [saving, setSaving] = useState(false);

  const tableContainerRef = useRef<HTMLDivElement | null>(null);
  const qtyInputRefs = useRef<Record<string, HTMLInputElement | null>>({});

  useEffect(() => {
    function handleDocClick(e: MouseEvent) {
      if (tableContainerRef.current && !tableContainerRef.current.contains(e.target as Node)) {
        setActiveSuggestKey(null);
      }
    }
    document.addEventListener('mousedown', handleDocClick);
    return () => document.removeEventListener('mousedown', handleDocClick);
  }, []);

  useEffect(() => {
    if (!sourceQuotation) return;
    setSaleDate(todayIST());
    setCustomerType(sourceQuotation.customer_type);
    setCustomerName(sourceQuotation.customer_name);
    setCustomerPhone(stripDefaultCountryCode(sourceQuotation.customer_phone || ''));
    setAdvCashStr('0');
    setAdvUpiStr('0');
    setAdvBankStr('0');
    setLineFilter('');
    setPendingNegativeConfirm(null);

    const loadedRows: SaleRowState[] = sourceQuotation.items.map((item) => {
      rowSeed += 1;
      return {
        key: `row-${rowSeed}`,
        productId: item.product_id,
        searchText: `${item.sku_name} (${item.size_spec})`,
        qtyStr: String(item.qty_sold),
        priceStr: String(item.unit_price),
      };
    });
    while (loadedRows.length < MIN_SALE_ROWS) {
      loadedRows.push(createEmptyRow());
    }
    setRows(loadedRows);
  }, [sourceQuotation]);

  const productMap = useMemo(() => {
    const map = new Map<string, Product>();
    for (const p of products) map.set(p.id, p);
    return map;
  }, [products]);

  const nextInvoiceNo = useMemo(
    () =>
      computeNextSequentialCode(
        'INV',
        sales.map((s) => s.invoice_no),
        1001,
      ),
    [sales],
  );

  const uniqueCustomers = useMemo(() => {
    const seen = new Map<string, SaleInvoice>();
    for (const s of sales) {
      const key = s.customer_name.trim().toLowerCase();
      if (key && !seen.has(key)) seen.set(key, s);
    }
    return Array.from(seen.values());
  }, [sales]);

  function handleCustomerNameChange(nextName: string) {
    setCustomerName(nextName);
    const trimmed = nextName.trim().toLowerCase();
    if (!trimmed) return;
    const match = uniqueCustomers.find((c) => c.customer_name.toLowerCase() === trimmed);
    if (match && !customerPhone.trim() && match.customer_phone) {
      setCustomerPhone(stripDefaultCountryCode(match.customer_phone));
    }
  }

  function getProductSuggestions(searchText: string): Product[] {
    const q = searchText.trim().toLowerCase();
    return products
      .filter(
        (p) =>
          !q ||
          p.sku_name.toLowerCase().includes(q) ||
          p.category.toLowerCase().includes(q) ||
          p.size_spec.toLowerCase().includes(q),
      )
      .slice(0, 8);
  }

  function handleSelectProduct(rowKey: string, product: Product) {
    setRows((prev) =>
      prev.map((r) =>
        r.key === rowKey
          ? {
              ...r,
              productId: product.id,
              searchText: `${product.sku_name} (${product.size_spec})`,
              priceStr: String(product.default_rate),
            }
          : r,
      ),
    );
    setActiveSuggestKey(null);
    setHighlightIndex(0);
    setPendingNegativeConfirm(null);
  }

  function handleSearchInput(rowKey: string, val: string) {
    setRows((prev) =>
      prev.map((r) => {
        if (r.key !== rowKey) return r;
        const currentProd = r.productId ? productMap.get(r.productId) : undefined;
        const expectedText = currentProd ? `${currentProd.sku_name} (${currentProd.size_spec})` : '';
        return {
          ...r,
          searchText: val,
          productId: val === expectedText ? r.productId : '',
        };
      }),
    );
    setActiveSuggestKey(rowKey);
    setHighlightIndex(0);
    setPendingNegativeConfirm(null);
  }

  function handleSearchKeyDown(e: KeyboardEvent<HTMLInputElement>, row: SaleRowState) {
    const list = getProductSuggestions(row.searchText);

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (activeSuggestKey !== row.key) {
        setActiveSuggestKey(row.key);
        setHighlightIndex(0);
      } else if (list.length > 0) {
        setHighlightIndex((prev) => (prev + 1) % list.length);
      }
      return;
    }

    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (activeSuggestKey !== row.key) {
        setActiveSuggestKey(row.key);
        setHighlightIndex(Math.max(0, list.length - 1));
      } else if (list.length > 0) {
        setHighlightIndex((prev) => (prev - 1 + list.length) % list.length);
      }
      return;
    }

    if (e.key === 'Escape') {
      setActiveSuggestKey(null);
      return;
    }

    if (e.key === 'Enter') {
      e.preventDefault();
      if (list.length > 0) {
        const idx = activeSuggestKey === row.key ? Math.min(highlightIndex, list.length - 1) : 0;
        const chosen = list[Math.max(0, idx)];
        if (chosen) {
          handleSelectProduct(row.key, chosen);
          requestAnimationFrame(() => {
            const qtyEl = qtyInputRefs.current[row.key];
            if (qtyEl) {
              qtyEl.focus();
              qtyEl.select();
            }
          });
        }
      }
    }
  }

  function handleRowField(rowKey: string, field: 'qtyStr' | 'priceStr', val: string) {
    setRows((prev) => prev.map((r) => (r.key === rowKey ? { ...r, [field]: val } : r)));
    setPendingNegativeConfirm(null);
  }

  function handleAddRow() {
    setRows((prev) => [...prev, createEmptyRow()]);
  }

  function handleClearOrRemoveRow(rowKey: string) {
    setRows((prev) => {
      if (prev.length > MIN_SALE_ROWS) {
        return prev.filter((r) => r.key !== rowKey);
      }
      return prev.map((r) =>
        r.key === rowKey
          ? { ...createEmptyRow(), key: r.key }
          : r,
      );
    });
    setPendingNegativeConfirm(null);
  }

  function applyBulkDiscount(pct: number) {
    const factor = (100 - pct) / 100;
    let updatedCount = 0;
    setRows((prev) =>
      prev.map((r) => {
        const prod = productMap.get(r.productId);
        if (!prod) return r;
        updatedCount += 1;
        return { ...r, priceStr: (prod.default_rate * factor).toFixed(2) };
      }),
    );
    if (updatedCount > 0) {
      onNotify('success', `Applied ${pct}% discount to ${updatedCount} item(s).`);
    } else {
      onNotify('error', 'Select at least one product first to apply discount.');
    }
  }

  const { subtotal, stockWarnings, advCash, advUpi, advBank, advanceTotal, balanceDue, paymentStatus } =
    useMemo(() => {
      let sub = 0;
      const qtyByProduct = new Map<string, number>();

      for (const r of rows) {
        if (!r.productId) continue;
        const qty = parseFloat(r.qtyStr) || 0;
        const price = parseFloat(r.priceStr) || 0;
        if (qty > 0) {
          sub += qty * price;
          qtyByProduct.set(r.productId, (qtyByProduct.get(r.productId) || 0) + qty);
        }
      }

      const warnings: string[] = [];
      for (const [pid, totalQty] of qtyByProduct.entries()) {
        const prod = productMap.get(pid);
        if (prod && prod.current_stock - totalQty < 0) {
          warnings.push(`${prod.sku_name}: exceeds stock (${prod.current_stock} ${prod.unit} avail).`);
        }
      }

      const roundedSub = roundMoney(sub);
      const c = roundMoney(Math.max(0, parseFloat(advCashStr) || 0));
      const u = roundMoney(Math.max(0, parseFloat(advUpiStr) || 0));
      const b = roundMoney(Math.max(0, parseFloat(advBankStr) || 0));
      const adv = roundMoney(c + u + b);
      const bal = roundMoney(Math.max(0, roundedSub - adv));
      const status = getPaymentStatus(roundedSub, adv);

      return {
        subtotal: roundedSub,
        stockWarnings: warnings,
        advCash: c,
        advUpi: u,
        advBank: b,
        advanceTotal: adv,
        balanceDue: bal,
        paymentStatus: status,
      };
    }, [rows, productMap, advCashStr, advUpiStr, advBankStr]);

  const advanceExceedsSubtotal = advanceTotal > subtotal + 0.009 && subtotal > 0;

  function handleSetFullPay(mode: 'cash' | 'upi' | 'bank') {
    const s = String(subtotal);
    if (mode === 'cash') {
      setAdvCashStr(s);
      setAdvUpiStr('0');
      setAdvBankStr('0');
    } else if (mode === 'upi') {
      setAdvCashStr('0');
      setAdvUpiStr(s);
      setAdvBankStr('0');
    } else {
      setAdvCashStr('0');
      setAdvUpiStr('0');
      setAdvBankStr(s);
    }
  }

  function handleSetPartialPercent(pct: number) {
    const val = String(roundMoney((subtotal * pct) / 100));
    setAdvCashStr(val);
    setAdvUpiStr('0');
    setAdvBankStr('0');
  }

  function handleSetZeroAdvance() {
    setAdvCashStr('0');
    setAdvUpiStr('0');
    setAdvBankStr('0');
  }

  async function executeSaveInvoice(skipNegativeConfirm = false) {
    const trimmedCustomer = customerName.trim();
    if (!trimmedCustomer) {
      onNotify('error', 'Enter customer name.');
      return;
    }

    const lineItems: SaleLineItem[] = [];
    const qtyByProduct = new Map<string, number>();
    let calcSubtotal = 0;

    for (const r of rows) {
      if (!r.productId) continue;
      const qty = parseFloat(r.qtyStr) || 0;
      const price = roundMoney(Math.max(0, parseFloat(r.priceStr) || 0));
      const prod = productMap.get(r.productId);
      if (prod && qty > 0) {
        const lineTotal = roundMoney(qty * price);
        calcSubtotal = roundMoney(calcSubtotal + lineTotal);
        lineItems.push({
          product_id: prod.id,
          sku_name: prod.sku_name.slice(0, 140),
          size_spec: prod.size_spec.slice(0, 100),
          unit: prod.unit,
          qty_sold: qty,
          unit_price: price,
          line_total: lineTotal,
        });
        qtyByProduct.set(prod.id, (qtyByProduct.get(prod.id) || 0) + qty);
      }
    }

    if (lineItems.length === 0) {
      onNotify('error', 'Select at least one product with quantity greater than 0.');
      return;
    }

    if (advanceTotal > calcSubtotal + 0.009) {
      onNotify('error', 'Advance paid cannot exceed subtotal.');
      return;
    }

    const negList: string[] = [];
    for (const [pid, qty] of qtyByProduct.entries()) {
      const prod = productMap.get(pid);
      if (prod && prod.current_stock - qty < 0) {
        negList.push(prod.sku_name);
      }
    }

    if (negList.length > 0 && !skipNegativeConfirm) {
      setPendingNegativeConfirm(negList);
      return;
    }

    setPendingNegativeConfirm(null);
    setSaving(true);

    const invoiceNo = nextInvoiceNo;
    let targetDocId = invoiceNo;

    try {
      await runTransaction(db, async (tx) => {
        const prodEntries = Array.from(qtyByProduct.entries());
        const prodSnaps = await Promise.all(
          prodEntries.map(([pid]) => tx.get(doc(db, 'products', pid))),
        );

        let saleRef = doc(db, 'sales', targetDocId);
        const existingSaleSnap = await tx.get(saleRef);
        if (existingSaleSnap.exists()) {
          targetDocId = generateSafeDocId('INV');
          saleRef = doc(db, 'sales', targetDocId);
        }

        const quotationRef = sourceQuotation ? doc(db, 'quotations', sourceQuotation.id) : null;
        const quotationSnap = quotationRef ? await tx.get(quotationRef) : null;

        const now = serverTimestamp();

        prodEntries.forEach(([pid, qty], idx) => {
          const snap = prodSnaps[idx];
          if (!snap.exists()) {
            throw new Error(`Product ${pid} no longer exists in catalog.`);
          }
          const currentStock = Number(snap.data().current_stock) || 0;
          const nextStock = roundMoney(currentStock - qty);
          tx.update(doc(db, 'products', pid), {
            current_stock: nextStock,
            updatedAt: now,
            updatedBy: (profile.username || 'owner').trim().slice(0, 64) || 'owner',
          });
        });

        const resolvedSalesPerson =
          (profile.displayName || profile.username || 'Owner').trim().slice(0, 80) || 'Owner';

        tx.set(saleRef, {
          invoice_no: invoiceNo,
          date: saleDate || todayIST(),
          customer_name: trimmedCustomer.slice(0, 120),
          customer_phone: normalizePhoneWithCountryCode(customerPhone),
          customer_type: customerType,
          sales_person: resolvedSalesPerson,
          items: lineItems,
          subtotal: calcSubtotal,
          advance_cash: advCash,
          advance_upi: advUpi,
          advance_bank: advBank,
          advance_paid: advanceTotal,
          balance_due: roundMoney(Math.max(0, calcSubtotal - advanceTotal)),
          payment_status: getPaymentStatus(calcSubtotal, advanceTotal),
          uid: profile.uid,
          createdAt: now,
          updatedAt: now,
        });

        if (quotationRef && quotationSnap?.exists()) {
          tx.update(quotationRef, {
            status: 'Converted',
            converted_sale_id: targetDocId,
            converted_invoice_no: invoiceNo,
            updated_by: resolvedSalesPerson,
            updatedAt: now,
          });
        }
      });

      onNotify(
        'success',
        sourceQuotation
          ? `Invoice ${invoiceNo} created from Quotation ${sourceQuotation.quotation_no} and stock deducted.`
          : `Invoice ${invoiceNo} saved and stock deducted.`,
      );
      onClearSourceQuotation?.();
      setCustomerName('');
      setCustomerPhone('');
      setAdvCashStr('0');
      setAdvUpiStr('0');
      setAdvBankStr('0');
      setLineFilter('');
      setRows(createInitialRows());
    } catch (err) {
      if (err instanceof Error && err.message.includes('permission-denied')) {
        try {
          handleFirestoreError(err, OperationType.WRITE, `sales/${targetDocId}`);
        } catch (wrapped) {
          onNotify('error', extractFriendlyError(wrapped, 'Could not save invoice.'));
          return;
        }
      }
      onNotify('error', extractFriendlyError(err, 'Could not save invoice.'));
    } finally {
      setSaving(false);
    }
  }

  const filteredRecentSales = useMemo(() => {
    const list =
      recentTypeFilter === 'All'
        ? sales
        : sales.filter((s) => s.customer_type === recentTypeFilter);
    return list.slice(0, 25);
  }, [sales, recentTypeFilter]);

  const filterQuery = lineFilter.trim().toLowerCase();

  return (
    <div className="space-y-6">
      <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-4 border-b border-slate-100">
          <div>
            <h2 className="text-xl font-bold text-slate-900">New Sales Invoice</h2>
            <p className="text-sm text-slate-500">
              Select customer type, search items across at least 10 rows, and record advance by Cash, UPI, or Bank Transfer.
            </p>
          </div>
          <div className="text-xs text-slate-600 font-mono font-semibold bg-slate-100 px-3 py-1.5 rounded-lg whitespace-nowrap shrink-0 tabular-nums">
            {nextInvoiceNo}
          </div>
        </div>

        {sourceQuotation && (
          <div className="mt-4 p-3 rounded-xl border border-emerald-300 bg-emerald-50 flex flex-wrap items-center justify-between gap-2 text-xs text-emerald-950">
            <div>
              <strong>Converting Quotation {sourceQuotation.quotation_no}</strong> —{' '}
              {sourceQuotation.customer_name} ({sourceQuotation.items.length} item
              {sourceQuotation.items.length === 1 ? '' : 's'}). Review payment breakdown and click{' '}
              <strong>Save Invoice &amp; Deduct Stock</strong>.
            </div>
            <button
              type="button"
              onClick={() => {
                onClearSourceQuotation?.();
                setCustomerName('');
                setCustomerPhone('');
                setRows(createInitialRows());
              }}
              className="px-2.5 py-1 rounded-lg bg-white border border-emerald-300 hover:bg-emerald-100 font-semibold text-emerald-900 cursor-pointer"
            >
              Clear Quotation
            </button>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4 mt-4">
          <div>
            <label htmlFor="sale-date" className="block text-xs font-semibold text-slate-600 mb-1">
              Invoice Date
            </label>
            <input
              id="sale-date"
              type="date"
              value={saleDate}
              onChange={(e) => setSaleDate(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white"
            />
          </div>

          <div>
            <label htmlFor="sale-customer-type" className="block text-xs font-semibold text-slate-600 mb-1">
              Customer Type *
            </label>
            <select
              id="sale-customer-type"
              value={customerType}
              onChange={(e) => setCustomerType(e.target.value as CustomerType)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white font-medium"
            >
              {CUSTOMER_TYPES.map((ct) => (
                <option key={ct} value={ct}>
                  {ct}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="sale-customer" className="block text-xs font-semibold text-slate-600 mb-1">
              Customer Name *
            </label>
            <input
              id="sale-customer"
              type="text"
              list="existing-customers-list"
              value={customerName}
              onChange={(e) => handleCustomerNameChange(e.target.value)}
              placeholder="e.g., Rajesh Sharma"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white"
            />
            <datalist id="existing-customers-list">
              {uniqueCustomers.map((c) => (
                <option key={c.id} value={c.customer_name}>
                  {c.customer_type} {c.customer_phone ? `• ${c.customer_phone}` : ''}
                </option>
              ))}
            </datalist>
          </div>

          <div>
            <label htmlFor="sale-phone" className="block text-xs font-semibold text-slate-600 mb-1">
              Customer Phone
            </label>
            <div className="flex rounded-lg border border-slate-300 bg-white overflow-hidden focus-within:ring-2 focus-within:ring-amber-500">
              {!customerPhone.trim().startsWith('+') && (
                <span className="inline-flex items-center px-2.5 bg-slate-100 border-r border-slate-300 text-xs font-mono font-semibold text-slate-700 select-none shrink-0">
                  +91
                </span>
              )}
              <input
                id="sale-phone"
                type="tel"
                value={customerPhone}
                onChange={(e) => setCustomerPhone(e.target.value)}
                placeholder="9876543210"
                className="w-full px-3 py-2 text-sm bg-white focus:outline-none font-mono tabular-nums"
              />
            </div>
          </div>

          <div>
            <label htmlFor="sale-person" className="block text-xs font-semibold text-slate-600 mb-1">
              Sales Person
            </label>
            <input
              id="sale-person"
              type="text"
              readOnly
              value={(profile.displayName || profile.username || 'Owner').trim() || 'Owner'}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-slate-100 text-slate-700"
            />
          </div>
        </div>

        {customerType === 'Wholesale' && (
          <div className="mt-3 p-3 rounded-xl border bg-amber-50 border-amber-300 text-amber-950 text-xs font-medium">
            Wholesale mode: Edit unit prices directly or use -5% / -10% Rate buttons.
          </div>
        )}
        {customerType === 'New Customer' && (
          <div className="mt-3 p-3 rounded-xl border bg-sky-50 border-sky-200 text-sky-900 text-xs font-medium">
            New Customer: Capture phone and confirm advance mode.
          </div>
        )}

        <div className="mt-6" ref={tableContainerRef}>
          <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
            <div className="flex flex-wrap items-center gap-2.5">
              <h3 className="text-sm font-bold text-slate-800 uppercase tracking-wider">Line Items</h3>
              <span className="text-[11px] font-semibold bg-slate-100 text-slate-600 px-2 py-0.5 rounded-md tabular-nums">
                {rows.length} rows
              </span>
              <input
                type="text"
                value={lineFilter}
                onChange={(e) => setLineFilter(e.target.value)}
                placeholder="Filter rows or search items..."
                aria-label="Filter line item rows"
                className="rounded-lg border border-slate-300 px-2.5 py-1 text-xs w-56 bg-white"
              />
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => applyBulkDiscount(5)}
                className="text-xs font-semibold bg-slate-100 hover:bg-slate-200 text-slate-700 px-2.5 py-1.5 rounded-lg cursor-pointer whitespace-nowrap"
              >
                -5% Rate
              </button>
              <button
                type="button"
                onClick={() => applyBulkDiscount(10)}
                className="text-xs font-semibold bg-slate-100 hover:bg-slate-200 text-slate-700 px-2.5 py-1.5 rounded-lg cursor-pointer whitespace-nowrap"
              >
                -10% Rate
              </button>
              <button
                type="button"
                onClick={handleAddRow}
                className="text-xs font-semibold bg-slate-900 text-white px-3 py-1.5 rounded-lg hover:bg-slate-800 cursor-pointer whitespace-nowrap"
              >
                + Add Item Row
              </button>
            </div>
          </div>

          <div className="overflow-x-auto border border-slate-200 rounded-xl">
            <table className="w-full text-sm text-left min-w-[740px]">
              <thead className="bg-slate-100 text-slate-600 text-xs uppercase">
                <tr>
                  <th className="px-2.5 py-2.5 w-8 text-center">#</th>
                  <th className="px-3 py-2.5 w-5/12">Search &amp; Select Product</th>
                  <th className="px-3 py-2.5 w-2/12">Stock / Unit</th>
                  <th className="px-3 py-2.5 w-1/12">Qty</th>
                  <th className="px-3 py-2.5 w-2/12">Unit Price (₹)</th>
                  <th className="px-3 py-2.5 w-1/12 text-right">Total (₹)</th>
                  <th className="px-3 py-2.5 w-1/12 text-center">Clear/Del</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {rows.map((row, idx) => {
                  const selectedProduct = row.productId ? productMap.get(row.productId) : undefined;
                  const stockText = selectedProduct
                    ? `${selectedProduct.current_stock} ${selectedProduct.unit}`
                    : '—';
                  const matchesFilter =
                    !filterQuery ||
                    row.searchText.toLowerCase().includes(filterQuery) ||
                    stockText.toLowerCase().includes(filterQuery);

                  const rowQty = parseFloat(row.qtyStr) || 0;
                  const rowPrice = parseFloat(row.priceStr) || 0;
                  const lineTotal = roundMoney(rowQty * rowPrice);

                  const suggestions =
                    activeSuggestKey === row.key ? getProductSuggestions(row.searchText) : [];
                  const safeHighlightIdx =
                    suggestions.length > 0 ? Math.min(highlightIndex, suggestions.length - 1) : 0;

                  return (
                    <tr key={row.key} className={matchesFilter ? '' : 'hidden'}>
                      <td className="px-2.5 py-2 text-center text-xs font-mono text-slate-400 tabular-nums">
                        {idx + 1}
                      </td>
                      <td className="px-3 py-2 relative">
                        <input
                          type="text"
                          value={row.searchText}
                          onFocus={() => {
                            setActiveSuggestKey(row.key);
                            setHighlightIndex(0);
                          }}
                          onChange={(e) => handleSearchInput(row.key, e.target.value)}
                          onKeyDown={(e) => handleSearchKeyDown(e, row)}
                          placeholder="Search SKU, category, or size..."
                          aria-label={`Row ${idx + 1} product search`}
                          className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm bg-white"
                        />
                        {activeSuggestKey === row.key && (
                          <div className="suggestions-box absolute left-3 right-3 top-11 z-40 bg-white border border-slate-300 rounded-xl shadow-lg divide-y divide-slate-100 overflow-hidden">
                            {suggestions.length > 0 ? (
                              <>
                                {suggestions.map((p, sIdx) => (
                                  <button
                                    key={p.id}
                                    type="button"
                                    onMouseDown={(e) => e.preventDefault()}
                                    onMouseEnter={() => setHighlightIndex(sIdx)}
                                    onClick={() => handleSelectProduct(row.key, p)}
                                    className={`w-full text-left p-2.5 cursor-pointer flex justify-between items-center gap-2 transition-colors ${
                                      sIdx === safeHighlightIdx
                                        ? 'bg-amber-100 border-l-4 border-l-amber-500'
                                        : 'hover:bg-amber-50'
                                    }`}
                                  >
                                    <div>
                                      <div className="font-semibold text-slate-800 text-xs">{p.sku_name}</div>
                                      <div className="text-[11px] text-slate-500">
                                        {p.category} • {p.size_spec}
                                      </div>
                                    </div>
                                    <div className="text-right shrink-0 tabular-nums">
                                      <div className="text-xs font-mono font-bold text-slate-900">
                                        ₹{p.default_rate}
                                      </div>
                                      <div
                                        className={`text-[11px] ${
                                          p.current_stock <= 20
                                            ? 'text-rose-600 font-bold'
                                            : 'text-emerald-700'
                                        }`}
                                      >
                                        {p.current_stock} {p.unit}
                                      </div>
                                    </div>
                                  </button>
                                ))}
                                <div className="px-2.5 py-1 bg-slate-50 text-[10px] text-slate-500 flex justify-between">
                                  <span>Press Enter to select</span>
                                  <span>↑↓ to navigate</span>
                                </div>
                              </>
                            ) : (
                              <div className="p-2.5 text-xs text-slate-500">No matches</div>
                            )}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2 text-xs tabular-nums">
                        {selectedProduct ? (
                          <span
                            className={
                              selectedProduct.current_stock <= 20
                                ? 'text-rose-600 font-bold'
                                : 'text-slate-700'
                            }
                          >
                            {selectedProduct.current_stock} {selectedProduct.unit}
                          </span>
                        ) : (
                          <span className="text-slate-500">—</span>
                        )}
                      </td>
                      <td className="px-3 py-2">
                        <input
                          ref={(el) => {
                            qtyInputRefs.current[row.key] = el;
                          }}
                          type="number"
                          min="1"
                          step="1"
                          value={row.qtyStr}
                          onChange={(e) => handleRowField(row.key, 'qtyStr', e.target.value)}
                          aria-label={`Row ${idx + 1} quantity`}
                          className="w-20 rounded-lg border border-slate-300 px-2 py-1.5 text-sm font-mono tabular-nums"
                        />
                      </td>
                      <td className="px-3 py-2">
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          value={row.priceStr}
                          onChange={(e) => handleRowField(row.key, 'priceStr', e.target.value)}
                          aria-label={`Row ${idx + 1} unit price`}
                          className="w-28 rounded-lg border border-slate-300 px-2 py-1.5 text-sm font-mono tabular-nums"
                        />
                      </td>
                      <td className="px-3 py-2 text-right font-mono font-semibold text-slate-800 tabular-nums">
                        {formatMoney(lineTotal)}
                      </td>
                      <td className="px-3 py-2 text-center">
                        <button
                          type="button"
                          onClick={() => handleClearOrRemoveRow(row.key)}
                          title="Clear or delete row"
                          aria-label={`Clear or delete row ${idx + 1}`}
                          className="text-rose-500 hover:text-rose-700 font-bold text-base px-2 cursor-pointer"
                        >
                          ×
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {stockWarnings.length > 0 && (
            <div className="mt-3 p-3 rounded-xl bg-amber-50 border border-amber-300 text-amber-900 text-xs font-medium">
              <strong>⚠ Stock Warning:</strong> {stockWarnings.join(' | ')}
            </div>
          )}
        </div>

        <div className="mt-6 grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
          <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-bold text-slate-800 uppercase tracking-wider">
                Advance Payment Breakdown
              </p>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => handleSetFullPay('cash')}
                  className="text-[11px] bg-slate-200 hover:bg-slate-300 text-slate-800 px-2 py-0.5 rounded font-medium cursor-pointer"
                >
                  100% Cash
                </button>
                <button
                  type="button"
                  onClick={() => handleSetFullPay('upi')}
                  className="text-[11px] bg-slate-200 hover:bg-slate-300 text-slate-800 px-2 py-0.5 rounded font-medium cursor-pointer"
                >
                  100% UPI
                </button>
                <button
                  type="button"
                  onClick={() => handleSetPartialPercent(50)}
                  className="text-[11px] bg-amber-100 hover:bg-amber-200 text-amber-900 px-2 py-0.5 rounded font-medium cursor-pointer"
                >
                  50% Partial
                </button>
                <button
                  type="button"
                  onClick={handleSetZeroAdvance}
                  className="text-[11px] bg-rose-100 hover:bg-rose-200 text-rose-800 px-2 py-0.5 rounded font-medium cursor-pointer"
                >
                  Full Due
                </button>
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label htmlFor="adv-cash" className="block text-xs font-semibold text-slate-600 mb-1">
                  Cash (₹)
                </label>
                <input
                  id="adv-cash"
                  type="number"
                  min="0"
                  step="0.01"
                  value={advCashStr}
                  onChange={(e) => setAdvCashStr(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-mono tabular-nums"
                />
              </div>
              <div>
                <label htmlFor="adv-upi" className="block text-xs font-semibold text-slate-600 mb-1">
                  UPI (₹)
                </label>
                <input
                  id="adv-upi"
                  type="number"
                  min="0"
                  step="0.01"
                  value={advUpiStr}
                  onChange={(e) => setAdvUpiStr(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-mono tabular-nums"
                />
              </div>
              <div>
                <label htmlFor="adv-bank" className="block text-xs font-semibold text-slate-600 mb-1">
                  Bank Transfer (₹)
                </label>
                <input
                  id="adv-bank"
                  type="number"
                  min="0"
                  step="0.01"
                  value={advBankStr}
                  onChange={(e) => setAdvBankStr(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-mono tabular-nums"
                />
              </div>
            </div>
          </div>

          <div className="bg-slate-900 text-white rounded-2xl p-5 space-y-3">
            <div className="flex justify-between items-center text-sm">
              <span className="text-slate-300">Subtotal</span>
              <span className="text-lg font-bold font-mono tabular-nums">₹{formatMoney(subtotal)}</span>
            </div>
            <div className="flex justify-between items-center text-sm">
              <span className="text-slate-300">Total Advance Paid</span>
              <span className="text-base font-bold font-mono text-emerald-400 tabular-nums">
                ₹{formatMoney(advanceTotal)}
              </span>
            </div>
            {advanceExceedsSubtotal && (
              <p className="text-xs text-rose-400 text-right font-medium">
                Total advance cannot exceed subtotal.
              </p>
            )}
            <div className="border-t border-slate-700 pt-3 flex justify-between items-center">
              <div>
                <span className="text-sm text-slate-300 block">Balance Due</span>
                <span
                  className={`inline-block mt-1 px-2 py-0.5 rounded text-xs font-bold ${
                    paymentStatus === 'Paid'
                      ? 'bg-emerald-500 text-slate-950'
                      : paymentStatus === 'Partial'
                        ? 'bg-amber-400 text-slate-950'
                        : 'bg-rose-500 text-white'
                  }`}
                >
                  {paymentStatus}
                </span>
              </div>
              <span className="text-2xl font-black font-mono text-amber-400 tabular-nums">
                ₹{formatMoney(balanceDue)}
              </span>
            </div>

            {pendingNegativeConfirm ? (
              <div className="p-3 rounded-xl bg-amber-950/70 border border-amber-500/50 space-y-2.5 text-xs">
                <p className="text-amber-200 font-medium">
                  Stock will go below 0 for: <strong>{pendingNegativeConfirm.join(', ')}</strong>. Save anyway?
                </p>
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void executeSaveInvoice(true)}
                    className="flex-1 bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold py-2 rounded-lg cursor-pointer"
                  >
                    {saving ? 'Saving...' : 'Confirm & Save'}
                  </button>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => setPendingNegativeConfirm(null)}
                    className="px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 font-medium cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                disabled={saving}
                onClick={() => void executeSaveInvoice(false)}
                className="w-full mt-2 bg-amber-500 hover:bg-amber-400 disabled:opacity-60 text-slate-950 font-bold py-2.5 rounded-xl transition shadow-sm cursor-pointer"
              >
                {saving ? 'Saving Invoice...' : 'Save Invoice & Deduct Stock'}
              </button>
            )}
          </div>
        </div>
      </div>

      <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-3">
          <h3 className="text-base font-bold text-slate-900">Recent Sales Invoices</h3>
          <select
            aria-label="Filter recent invoices by customer type"
            value={recentTypeFilter}
            onChange={(e) => setRecentTypeFilter(e.target.value)}
            className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs bg-white font-medium"
          >
            <option value="All">All Customer Types</option>
            {CUSTOMER_TYPES.map((ct) => (
              <option key={ct} value={ct}>
                {ct}
              </option>
            ))}
          </select>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left min-w-[780px]">
            <thead className="bg-slate-50 text-slate-600 text-xs uppercase border-b border-slate-200">
              <tr>
                <th className="px-3 py-2">Invoice ID</th>
                <th className="px-3 py-2">Date</th>
                <th className="px-3 py-2">Customer</th>
                <th className="px-3 py-2">Type</th>
                <th className="px-3 py-2 text-right">Subtotal</th>
                <th className="px-3 py-2">Advance Modes</th>
                <th className="px-3 py-2 text-right">Balance</th>
                <th className="px-3 py-2 text-center">Status</th>
                <th className="px-3 py-2 text-center">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredRecentSales.length === 0 ? (
                <tr>
                  <td colSpan={9} className="px-3 py-6 text-center text-slate-400">
                    No invoices recorded yet.
                  </td>
                </tr>
              ) : (
                filteredRecentSales.map((s) => (
                  <tr key={s.id} className="hover:bg-slate-50">
                    <td className="px-3 py-2 font-mono font-semibold tabular-nums">{s.invoice_no}</td>
                    <td className="px-3 py-2 text-slate-600 tabular-nums">{s.date}</td>
                    <td className="px-3 py-2 font-medium text-slate-900">{s.customer_name}</td>
                    <td className="px-3 py-2">
                      <CustomerTypeBadge customerType={s.customer_type} />
                    </td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums">
                      ₹{formatMoney(s.subtotal)}
                    </td>
                    <td className="px-3 py-2 text-xs text-slate-600">
                      {formatAdvanceModes(s.advance_cash || 0, s.advance_upi || 0, s.advance_bank || 0)}
                    </td>
                    <td
                      className={`px-3 py-2 text-right font-mono tabular-nums ${
                        s.balance_due > 0 ? 'text-rose-600 font-bold' : 'text-slate-500'
                      }`}
                    >
                      ₹{formatMoney(s.balance_due)}
                    </td>
                    <td className="px-3 py-2 text-center">
                      <StatusBadge status={s.payment_status} />
                    </td>
                    <td className="px-3 py-2 text-center">
                      <div className="flex items-center justify-center gap-1.5 flex-wrap">
                        {s.balance_due > 0 && (
                          <button
                            type="button"
                            onClick={() => setDuePaymentSale(s)}
                            className="text-xs font-bold text-amber-900 bg-amber-100 hover:bg-amber-200 px-2 py-0.5 rounded cursor-pointer transition whitespace-nowrap"
                            title="Collect Due / Partial Payment"
                          >
                            Pay Due
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => onOpenReturn(s.id)}
                          className="text-xs font-medium text-slate-700 hover:text-slate-900 bg-slate-100 hover:bg-slate-200 px-2 py-0.5 rounded cursor-pointer transition whitespace-nowrap"
                        >
                          Return
                        </button>
                        <button
                          type="button"
                          onClick={() => setWhatsAppSale(s)}
                          className="text-xs font-semibold text-emerald-700 hover:text-emerald-900 bg-emerald-50 hover:bg-emerald-100 px-2 py-0.5 rounded cursor-pointer transition whitespace-nowrap"
                          title="Share Invoice on WhatsApp"
                        >
                          WhatsApp
                        </button>
                        {isAdmin && (
                          <button
                            type="button"
                            onClick={() => setDeletingSale(s)}
                            className="text-xs font-medium text-rose-600 hover:text-rose-800 hover:bg-rose-50 px-1.5 py-0.5 rounded cursor-pointer transition whitespace-nowrap"
                            title="Delete Invoice (Admin Only)"
                          >
                            Delete
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      <CollectDueModal
        sale={duePaymentSale}
        profile={profile}
        onClose={() => setDuePaymentSale(null)}
        onNotify={onNotify}
      />

      <DeleteInvoiceModal
        sale={deletingSale}
        products={products}
        returns={returns}
        profile={profile}
        onClose={() => setDeletingSale(null)}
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
