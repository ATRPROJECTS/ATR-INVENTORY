import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { deleteDoc, doc, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';
import type {
  CustomerType,
  Product,
  Quotation,
  SaleInvoice,
  SaleLineItem,
  UserProfile,
} from '../types';
import { CUSTOMER_TYPES, MIN_SALE_ROWS } from '../types';
import { db, extractFriendlyError, handleFirestoreError, OperationType } from '../lib/firebase';
import {
  computeNextSequentialCode,
  formatMoney,
  formatTimestampIST,
  generateSafeDocId,
  normalizePhoneWithCountryCode,
  roundMoney,
  stripDefaultCountryCode,
  todayIST,
} from '../lib/utils';
import { CustomerTypeBadge } from './Badges';

interface QuotationRowState {
  key: string;
  productId: string;
  searchText: string;
  qtyStr: string;
  priceStr: string;
}

interface QuotationsTabProps {
  products: Product[];
  quotations: Quotation[];
  sales: SaleInvoice[];
  profile: UserProfile;
  onCreateInvoiceFromQuotation: (quotation: Quotation) => void;
  onNotify: (kind: 'success' | 'error', text: string) => void;
}

let qRowSeed = 0;
function createEmptyRow(): QuotationRowState {
  qRowSeed += 1;
  return {
    key: `qrow-${qRowSeed}`,
    productId: '',
    searchText: '',
    qtyStr: '1',
    priceStr: '0',
  };
}

function createInitialRows(): QuotationRowState[] {
  return Array.from({ length: MIN_SALE_ROWS }, () => createEmptyRow());
}

export function QuotationsTab({
  products,
  quotations,
  sales,
  profile,
  onCreateInvoiceFromQuotation,
  onNotify,
}: QuotationsTabProps) {
  const [editingQuotation, setEditingQuotation] = useState<Quotation | null>(null);
  const [quoteDate, setQuoteDate] = useState(todayIST());
  const [customerType, setCustomerType] = useState<CustomerType>('New Customer');
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [notes, setNotes] = useState('');
  const [rows, setRows] = useState<QuotationRowState[]>(createInitialRows);

  const [lineFilter, setLineFilter] = useState('');
  const [activeSuggestKey, setActiveSuggestKey] = useState<string | null>(null);
  const [highlightIndex, setHighlightIndex] = useState(0);
  const [saving, setSaving] = useState(false);

  const [listSearch, setListSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'All' | 'Open' | 'Converted'>('All');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const tableContainerRef = useRef<HTMLDivElement | null>(null);
  const editorTopRef = useRef<HTMLDivElement | null>(null);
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

  const productMap = useMemo(() => {
    const map = new Map<string, Product>();
    for (const p of products) map.set(p.id, p);
    return map;
  }, [products]);

  const nextQuotationNo = useMemo(
    () =>
      computeNextSequentialCode(
        'QTN',
        quotations.map((q) => q.quotation_no),
        1001,
      ),
    [quotations],
  );

  const uniqueCustomers = useMemo(() => {
    const seen = new Map<string, { name: string; phone: string; type: CustomerType }>();
    for (const q of quotations) {
      const key = q.customer_name.trim().toLowerCase();
      if (key && !seen.has(key)) {
        seen.set(key, {
          name: q.customer_name,
          phone: q.customer_phone,
          type: q.customer_type,
        });
      }
    }
    for (const s of sales) {
      const key = s.customer_name.trim().toLowerCase();
      if (key && !seen.has(key)) {
        seen.set(key, {
          name: s.customer_name,
          phone: s.customer_phone,
          type: s.customer_type,
        });
      }
    }
    return Array.from(seen.values());
  }, [quotations, sales]);

  function handleCustomerNameChange(nextName: string) {
    setCustomerName(nextName);
    const trimmed = nextName.trim().toLowerCase();
    if (!trimmed) return;
    const match = uniqueCustomers.find((c) => c.name.toLowerCase() === trimmed);
    if (match && !customerPhone.trim() && match.phone) {
      setCustomerPhone(stripDefaultCountryCode(match.phone));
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
  }

  function handleSearchKeyDown(e: KeyboardEvent<HTMLInputElement>, row: QuotationRowState) {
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
  }

  function handleAddRow() {
    setRows((prev) => [...prev, createEmptyRow()]);
  }

  function handleClearOrRemoveRow(rowKey: string) {
    setRows((prev) => {
      if (prev.length > MIN_SALE_ROWS) {
        return prev.filter((r) => r.key !== rowKey);
      }
      return prev.map((r) => (r.key === rowKey ? { ...createEmptyRow(), key: r.key } : r));
    });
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

  function resetEditor() {
    setEditingQuotation(null);
    setQuoteDate(todayIST());
    setCustomerType('New Customer');
    setCustomerName('');
    setCustomerPhone('');
    setNotes('');
    setLineFilter('');
    setRows(createInitialRows());
  }

  function handleStartEdit(q: Quotation) {
    setEditingQuotation(q);
    setQuoteDate(q.date || todayIST());
    setCustomerType(q.customer_type);
    setCustomerName(q.customer_name);
    setCustomerPhone(stripDefaultCountryCode(q.customer_phone || ''));
    setNotes(q.notes || '');
    setLineFilter('');

    const loadedRows: QuotationRowState[] = q.items.map((item) => {
      qRowSeed += 1;
      return {
        key: `qrow-${qRowSeed}`,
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
    editorTopRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  const { subtotal, itemCount } = useMemo(() => {
    let sub = 0;
    let count = 0;
    for (const r of rows) {
      if (!r.productId) continue;
      const qty = parseFloat(r.qtyStr) || 0;
      const price = parseFloat(r.priceStr) || 0;
      if (qty > 0) {
        sub += qty * price;
        count += 1;
      }
    }
    return {
      subtotal: roundMoney(sub),
      itemCount: count,
    };
  }, [rows]);

  async function saveQuotation(andConvertToInvoice = false) {
    const trimmedCustomer = customerName.trim();
    if (!trimmedCustomer) {
      onNotify('error', 'Enter customer name.');
      return;
    }

    const lineItems: SaleLineItem[] = [];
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
      }
    }

    if (lineItems.length === 0) {
      onNotify('error', 'Select at least one product with quantity greater than 0.');
      return;
    }
    if (lineItems.length > 50) {
      onNotify('error', 'Maximum 50 line items allowed per quotation.');
      return;
    }

    const actorName = (profile.displayName || profile.username || 'Sales').trim().slice(0, 80) || 'Sales';
    const cleanedDate = quoteDate || todayIST();
    const cleanedPhone = normalizePhoneWithCountryCode(customerPhone);
    const cleanedNotes = notes.trim().slice(0, 300);

    setSaving(true);
    try {
      const now = serverTimestamp();

      if (editingQuotation) {
        const updatePayload = {
          date: cleanedDate,
          customer_name: trimmedCustomer.slice(0, 120),
          customer_phone: cleanedPhone,
          customer_type: customerType,
          sales_person: actorName,
          items: lineItems,
          subtotal: calcSubtotal,
          notes: cleanedNotes,
          updated_by: actorName,
          updatedAt: now,
        };
        try {
          await updateDoc(doc(db, 'quotations', editingQuotation.id), updatePayload);
        } catch (err) {
          if (err instanceof Error && err.message.includes('permission-denied')) {
            handleFirestoreError(err, OperationType.UPDATE, `quotations/${editingQuotation.id}`);
          }
          throw err;
        }

        const updatedQuotation: Quotation = {
          ...editingQuotation,
          ...updatePayload,
        };
        onNotify('success', `Quotation ${editingQuotation.quotation_no} updated.`);
        resetEditor();
        if (andConvertToInvoice) {
          onCreateInvoiceFromQuotation(updatedQuotation);
        }
        return;
      }

      const quotationNo = nextQuotationNo;
      const existingIds = new Set(quotations.map((q) => q.id));
      const targetDocId = existingIds.has(quotationNo) ? generateSafeDocId('QTN') : quotationNo;

      const createPayload = {
        quotation_no: quotationNo,
        date: cleanedDate,
        customer_name: trimmedCustomer.slice(0, 120),
        customer_phone: cleanedPhone,
        customer_type: customerType,
        sales_person: actorName,
        items: lineItems,
        subtotal: calcSubtotal,
        notes: cleanedNotes,
        status: 'Open' as const,
        created_by: actorName,
        updated_by: actorName,
        uid: profile.uid,
        createdAt: now,
        updatedAt: now,
      };

      try {
        await setDoc(doc(db, 'quotations', targetDocId), createPayload);
      } catch (err) {
        if (err instanceof Error && err.message.includes('permission-denied')) {
          handleFirestoreError(err, OperationType.CREATE, `quotations/${targetDocId}`);
        }
        throw err;
      }

      const createdQuotation: Quotation = {
        id: targetDocId,
        ...createPayload,
      };

      onNotify('success', `Quotation ${quotationNo} saved.`);
      resetEditor();
      if (andConvertToInvoice) {
        onCreateInvoiceFromQuotation(createdQuotation);
      }
    } catch (err) {
      onNotify('error', extractFriendlyError(err, 'Could not save quotation.'));
    } finally {
      setSaving(false);
    }
  }

  async function handleDeleteQuotation(q: Quotation) {
    setDeletingId(q.id);
    try {
      await deleteDoc(doc(db, 'quotations', q.id));
      if (editingQuotation?.id === q.id) {
        resetEditor();
      }
      setConfirmDeleteId(null);
      onNotify('success', `Quotation ${q.quotation_no} deleted.`);
    } catch (err) {
      if (err instanceof Error && err.message.includes('permission-denied')) {
        try {
          handleFirestoreError(err, OperationType.DELETE, `quotations/${q.id}`);
        } catch (wrapped) {
          onNotify('error', extractFriendlyError(wrapped, 'Could not delete quotation.'));
          return;
        }
      }
      onNotify('error', extractFriendlyError(err, 'Could not delete quotation.'));
    } finally {
      setDeletingId(null);
    }
  }

  const filteredQuotations = useMemo(() => {
    const q = listSearch.trim().toLowerCase();
    return quotations.filter((item) => {
      if (statusFilter !== 'All' && item.status !== statusFilter) return false;
      if (!q) return true;
      return (
        item.quotation_no.toLowerCase().includes(q) ||
        item.customer_name.toLowerCase().includes(q) ||
        (item.customer_phone || '').toLowerCase().includes(q) ||
        item.items.some((it) => it.sku_name.toLowerCase().includes(q))
      );
    });
  }, [quotations, listSearch, statusFilter]);

  const filterQuery = lineFilter.trim().toLowerCase();

  return (
    <div className="space-y-6" ref={editorTopRef}>
      <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-4 border-b border-slate-100">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-xl font-bold text-slate-900">
                {editingQuotation
                  ? `Update Quotation ${editingQuotation.quotation_no}`
                  : 'New Product Quotation'}
              </h2>
              {editingQuotation && (
                <span className="text-xs font-bold bg-amber-100 text-amber-900 px-2 py-0.5 rounded-md">
                  Editing
                </span>
              )}
            </div>
            <p className="text-sm text-slate-500">
              Prepare product estimates without deducting stock. Update, delete, or convert directly into a sales invoice anytime.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {editingQuotation && (
              <button
                type="button"
                onClick={resetEditor}
                className="text-xs font-semibold bg-slate-100 hover:bg-slate-200 text-slate-700 px-3 py-1.5 rounded-lg cursor-pointer"
              >
                Cancel Edit
              </button>
            )}
            <div className="text-xs text-slate-600 font-mono font-semibold bg-slate-100 px-3 py-1.5 rounded-lg whitespace-nowrap tabular-nums">
              {editingQuotation ? editingQuotation.quotation_no : nextQuotationNo}
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4 mt-4">
          <div>
            <label htmlFor="qtn-date" className="block text-xs font-semibold text-slate-600 mb-1">
              Quotation Date
            </label>
            <input
              id="qtn-date"
              type="date"
              value={quoteDate}
              onChange={(e) => setQuoteDate(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white"
            />
          </div>

          <div>
            <label htmlFor="qtn-customer-type" className="block text-xs font-semibold text-slate-600 mb-1">
              Customer Type *
            </label>
            <select
              id="qtn-customer-type"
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
            <label htmlFor="qtn-customer" className="block text-xs font-semibold text-slate-600 mb-1">
              Customer Name *
            </label>
            <input
              id="qtn-customer"
              type="text"
              list="qtn-customers-list"
              value={customerName}
              onChange={(e) => handleCustomerNameChange(e.target.value)}
              placeholder="e.g., Rajesh Sharma"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white"
            />
            <datalist id="qtn-customers-list">
              {uniqueCustomers.map((c) => (
                <option key={c.name} value={c.name}>
                  {c.type} {c.phone ? `• ${c.phone}` : ''}
                </option>
              ))}
            </datalist>
          </div>

          <div>
            <label htmlFor="qtn-phone" className="block text-xs font-semibold text-slate-600 mb-1">
              Customer Phone
            </label>
            <div className="flex rounded-lg border border-slate-300 bg-white overflow-hidden focus-within:ring-2 focus-within:ring-amber-500">
              {!customerPhone.trim().startsWith('+') && (
                <span className="inline-flex items-center px-2.5 bg-slate-100 border-r border-slate-300 text-xs font-mono font-semibold text-slate-700 select-none shrink-0">
                  +91
                </span>
              )}
              <input
                id="qtn-phone"
                type="tel"
                value={customerPhone}
                onChange={(e) => setCustomerPhone(e.target.value)}
                placeholder="9876543210"
                className="w-full px-3 py-2 text-sm bg-white focus:outline-none font-mono tabular-nums"
              />
            </div>
          </div>

          <div>
            <label htmlFor="qtn-notes" className="block text-xs font-semibold text-slate-600 mb-1">
              Notes / Validity
            </label>
            <input
              id="qtn-notes"
              type="text"
              maxLength={300}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="e.g., Valid 7 days, transport extra"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white"
            />
          </div>
        </div>

        <div className="mt-6" ref={tableContainerRef}>
          <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
            <div className="flex flex-wrap items-center gap-2.5">
              <h3 className="text-sm font-bold text-slate-800 uppercase tracking-wider">
                Quoted Products
              </h3>
              <span className="text-[11px] font-semibold bg-slate-100 text-slate-600 px-2 py-0.5 rounded-md tabular-nums">
                {rows.length} rows
              </span>
              <input
                type="text"
                value={lineFilter}
                onChange={(e) => setLineFilter(e.target.value)}
                placeholder="Filter rows or search items..."
                aria-label="Filter quotation line rows"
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
                  <th className="px-3 py-2.5 w-2/12">Current Stock</th>
                  <th className="px-3 py-2.5 w-1/12">Qty</th>
                  <th className="px-3 py-2.5 w-2/12">Quoted Rate (₹)</th>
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
                          aria-label={`Quotation row ${idx + 1} product search`}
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
                          aria-label={`Quotation row ${idx + 1} quantity`}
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
                          aria-label={`Quotation row ${idx + 1} unit price`}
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
                          aria-label={`Clear or delete quotation row ${idx + 1}`}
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
        </div>

        <div className="mt-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4 bg-slate-900 text-white rounded-2xl p-5">
          <div className="space-y-1">
            <p className="text-xs text-slate-400 uppercase tracking-wider font-semibold">
              Quotation Summary ({itemCount} product{itemCount === 1 ? '' : 's'})
            </p>
            <div className="text-2xl font-black font-mono text-amber-400 tabular-nums">
              ₹{formatMoney(subtotal)}
            </div>
            <p className="text-xs text-slate-300">
              Stock is not deducted until an invoice is saved from this quotation.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {editingQuotation && (
              <button
                type="button"
                disabled={saving}
                onClick={resetEditor}
                className="px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold text-sm cursor-pointer"
              >
                Cancel
              </button>
            )}
            <button
              type="button"
              disabled={saving}
              onClick={() => void saveQuotation(false)}
              className="px-5 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-60 text-slate-950 font-bold text-sm transition cursor-pointer"
            >
              {saving
                ? 'Saving...'
                : editingQuotation
                  ? 'Update Quotation'
                  : 'Save Quotation'}
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => void saveQuotation(true)}
              className="px-5 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-60 text-slate-950 font-bold text-sm transition cursor-pointer"
            >
              {editingQuotation ? 'Update & Create Invoice →' : 'Save & Create Invoice →'}
            </button>
          </div>
        </div>
      </div>

      <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
          <div>
            <h3 className="text-base font-bold text-slate-900">Saved Quotations</h3>
            <p className="text-xs text-slate-500">
              Update, delete, or convert any quotation directly into a sales invoice.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={listSearch}
              onChange={(e) => setListSearch(e.target.value)}
              placeholder="Search quotation, customer, SKU..."
              aria-label="Search saved quotations"
              className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs bg-white w-56"
            />
            <select
              aria-label="Filter quotations by status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as 'All' | 'Open' | 'Converted')}
              className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs bg-white font-medium"
            >
              <option value="All">All Statuses</option>
              <option value="Open">Open</option>
              <option value="Converted">Converted</option>
            </select>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left min-w-[880px]">
            <thead className="bg-slate-50 text-slate-600 text-xs uppercase border-b border-slate-200">
              <tr>
                <th className="px-3 py-2">Quotation #</th>
                <th className="px-3 py-2">Date</th>
                <th className="px-3 py-2">Customer</th>
                <th className="px-3 py-2">Products</th>
                <th className="px-3 py-2 text-right">Estimate</th>
                <th className="px-3 py-2 text-center">Status</th>
                <th className="px-3 py-2">Last Updated</th>
                <th className="px-3 py-2 text-center">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredQuotations.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-3 py-6 text-center text-slate-400">
                    No quotations found.
                  </td>
                </tr>
              ) : (
                filteredQuotations.map((q) => {
                  const isConfirmingDelete = confirmDeleteId === q.id;
                  const isDeleting = deletingId === q.id;
                  const previewItems = q.items
                    .slice(0, 2)
                    .map((it) => `${it.sku_name} × ${it.qty_sold}`)
                    .join(', ');
                  const extraCount = q.items.length > 2 ? ` +${q.items.length - 2} more` : '';

                  return (
                    <tr key={q.id} className="hover:bg-slate-50 align-top">
                      <td className="px-3 py-2.5 font-mono font-semibold text-slate-900 tabular-nums">
                        {q.quotation_no}
                      </td>
                      <td className="px-3 py-2.5 text-slate-600 tabular-nums whitespace-nowrap">
                        {q.date}
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="font-medium text-slate-900">{q.customer_name}</div>
                        <div className="flex items-center gap-1.5 mt-0.5">
                          <CustomerTypeBadge customerType={q.customer_type} />
                          {q.customer_phone && (
                            <span className="text-[11px] text-slate-500 font-mono">{q.customer_phone}</span>
                          )}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-xs text-slate-700 max-w-xs">
                        <div className="font-medium">
                          {q.items.length} item{q.items.length === 1 ? '' : 's'}
                        </div>
                        <div className="text-[11px] text-slate-500 truncate" title={previewItems + extraCount}>
                          {previewItems}
                          {extraCount}
                        </div>
                        {q.notes && (
                          <div className="text-[11px] text-amber-700 italic mt-0.5 truncate" title={q.notes}>
                            Note: {q.notes}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono font-bold text-slate-900 tabular-nums whitespace-nowrap">
                        ₹{formatMoney(q.subtotal)}
                      </td>
                      <td className="px-3 py-2.5 text-center whitespace-nowrap">
                        {q.status === 'Converted' ? (
                          <div className="inline-flex flex-col items-center gap-0.5">
                            <span className="px-2 py-0.5 rounded-md text-xs font-bold bg-emerald-100 text-emerald-800">
                              Converted
                            </span>
                            {q.converted_invoice_no && (
                              <span className="text-[10px] font-mono text-slate-500">
                                {q.converted_invoice_no}
                              </span>
                            )}
                          </div>
                        ) : (
                          <span className="px-2 py-0.5 rounded-md text-xs font-bold bg-sky-100 text-sky-800">
                            Open
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-xs text-slate-500 whitespace-nowrap">
                        <div>{formatTimestampIST(q.updatedAt || q.createdAt)}</div>
                        <div className="text-[11px] text-slate-400">by {q.updated_by || q.sales_person}</div>
                      </td>
                      <td className="px-3 py-2.5 text-center">
                        <div className="flex items-center justify-center gap-1.5 flex-wrap">
                          <button
                            type="button"
                            onClick={() => onCreateInvoiceFromQuotation(q)}
                            className="text-xs font-bold text-emerald-900 bg-emerald-100 hover:bg-emerald-200 px-2.5 py-1 rounded-md cursor-pointer transition whitespace-nowrap"
                            title="Create sales invoice directly from this quotation"
                          >
                            Create Invoice
                          </button>
                          <button
                            type="button"
                            onClick={() => handleStartEdit(q)}
                            className="text-xs font-semibold text-amber-900 bg-amber-100 hover:bg-amber-200 px-2.5 py-1 rounded-md cursor-pointer transition whitespace-nowrap"
                          >
                            Edit
                          </button>
                          {isConfirmingDelete ? (
                            <span className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                disabled={isDeleting}
                                onClick={() => void handleDeleteQuotation(q)}
                                className="text-xs font-bold bg-rose-600 hover:bg-rose-500 text-white px-2 py-1 rounded-md cursor-pointer"
                              >
                                {isDeleting ? '...' : 'Confirm'}
                              </button>
                              <button
                                type="button"
                                disabled={isDeleting}
                                onClick={() => setConfirmDeleteId(null)}
                                className="text-xs font-medium bg-slate-100 hover:bg-slate-200 text-slate-700 px-2 py-1 rounded-md cursor-pointer"
                              >
                                Cancel
                              </button>
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(q.id)}
                              className="text-xs font-medium text-rose-600 hover:text-rose-800 hover:bg-rose-50 px-2 py-1 rounded-md cursor-pointer transition whitespace-nowrap"
                            >
                              Delete
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
