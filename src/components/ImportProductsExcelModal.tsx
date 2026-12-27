import { useMemo, useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import { doc, serverTimestamp, writeBatch } from 'firebase/firestore';
import { Download, FileSpreadsheet, Upload } from 'lucide-react';
import type { Product, ProductCategory, ProductUnit, UserProfile } from '../types';
import { db, extractFriendlyError, handleFirestoreError, OperationType } from '../lib/firebase';
import { formatMoney, generateSafeDocId, roundMoney } from '../lib/utils';

interface ImportProductsExcelModalProps {
  isOpen: boolean;
  onClose: () => void;
  existingProducts: Product[];
  profile: UserProfile;
  onNotify: (kind: 'success' | 'error', text: string) => void;
}

type ImportMode = 'upsert' | 'skip-existing' | 'insert-all';

interface ParsedProductRow {
  rowNum: number;
  sku_name: string;
  category: ProductCategory | null;
  size_spec: string;
  unit: ProductUnit | null;
  default_rate: number;
  current_stock: number;
  error: string | null;
  matchedExistingId?: string;
}

function normalizeHeader(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function pickCell(row: Record<string, unknown>, aliases: string[]): string {
  const entries = Object.entries(row);
  for (const alias of aliases) {
    for (const [key, val] of entries) {
      if (normalizeHeader(key) === alias) {
        return String(val ?? '').trim();
      }
    }
  }
  return '';
}

function normalizeCategory(raw: string): ProductCategory | null {
  const clean = raw.trim().toLowerCase();
  if (!clean) return null;
  if (clean === 'tile' || clean === 'tiles') return 'Tiles';
  if (clean === 'pipe' || clean === 'pipes') return 'Pipes';
  if (clean === 'fitting' || clean === 'fittings') return 'Fittings';
  return null;
}

function normalizeUnit(raw: string, fallbackCategory: ProductCategory | null): ProductUnit | null {
  const clean = raw.trim().toLowerCase();
  if (!clean) {
    if (fallbackCategory === 'Tiles') return 'Box';
    if (fallbackCategory === 'Pipes') return 'Length';
    if (fallbackCategory === 'Fittings') return 'Pc';
    return null;
  }
  if (clean === 'box' || clean === 'boxes' || clean === 'bx') return 'Box';
  if (clean === 'length' || clean === 'lengths' || clean === 'len' || clean === 'mtr' || clean === 'meter' || clean === 'pipe') {
    return 'Length';
  }
  if (clean === 'pc' || clean === 'pcs' || clean === 'piece' || clean === 'pieces' || clean === 'nos' || clean === 'no' || clean === 'unit') {
    return 'Pc';
  }
  return null;
}

export function ImportProductsExcelModal({
  isOpen,
  onClose,
  existingProducts,
  profile,
  onNotify,
}: ImportProductsExcelModalProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [fileName, setFileName] = useState<string>('');
  const [parsedRows, setParsedRows] = useState<ParsedProductRow[]>([]);
  const [importMode, setImportMode] = useState<ImportMode>('upsert');
  const [importing, setImporting] = useState(false);

  const existingByKey = useMemo(() => {
    const map = new Map<string, Product>();
    for (const p of existingProducts) {
      const key = `${p.sku_name.trim().toLowerCase()}||${p.size_spec.trim().toLowerCase()}`;
      map.set(key, p);
    }
    return map;
  }, [existingProducts]);

  const summary = useMemo(() => {
    let validNew = 0;
    let validUpdates = 0;
    let skippedExisting = 0;
    let invalid = 0;

    const annotated = parsedRows.map((r) => {
      if (r.error || !r.category || !r.unit) {
        invalid += 1;
        return { ...r, action: 'invalid' as const };
      }

      const key = `${r.sku_name.toLowerCase()}||${r.size_spec.toLowerCase()}`;
      const match = existingByKey.get(key);

      if (match) {
        if (importMode === 'upsert') {
          validUpdates += 1;
          return { ...r, matchedExistingId: match.id, action: 'update' as const };
        }
        if (importMode === 'skip-existing') {
          skippedExisting += 1;
          return { ...r, matchedExistingId: match.id, action: 'skip' as const };
        }
      }

      validNew += 1;
      return { ...r, action: 'create' as const };
    });

    return {
      rows: annotated,
      total: parsedRows.length,
      validNew,
      validUpdates,
      skippedExisting,
      invalid,
      readyToWrite: validNew + validUpdates,
    };
  }, [parsedRows, existingByKey, importMode]);

  if (!isOpen) return null;

  function handleDownloadTemplate() {
    const sampleRows = [
      {
        'SKU Name': 'Kajaria Statuario GVT',
        Category: 'Tiles',
        'Size / Spec': '600x1200mm Glossy',
        Unit: 'Box',
        'Default Rate': 1250,
        'Current Stock': 100,
      },
      {
        'SKU Name': 'Astral CPVC Pro Pipe',
        Category: 'Pipes',
        'Size / Spec': '1 inch SDR-11 (3m)',
        Unit: 'Length',
        'Default Rate': 410,
        'Current Stock': 150,
      },
      {
        'SKU Name': 'CPVC 90° Elbow',
        Category: 'Fittings',
        'Size / Spec': '1 inch SDR-11',
        Unit: 'Pc',
        'Default Rate': 38,
        'Current Stock': 400,
      },
    ];
    const ws = XLSX.utils.json_to_sheet(sampleRows);
    ws['!cols'] = [
      { wch: 28 },
      { wch: 14 },
      { wch: 24 },
      { wch: 10 },
      { wch: 14 },
      { wch: 14 },
    ];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Products');
    XLSX.writeFile(wb, 'atr-billings-products-template.xlsx');
    onNotify('success', 'Downloaded sample Excel template.');
  }

  async function handleFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;

    setFileName(file.name);
    try {
      const buf = await file.arrayBuffer();
      const wb = XLSX.read(buf, { type: 'array' });
      const firstSheetName = wb.SheetNames[0];
      if (!firstSheetName) {
        onNotify('error', 'The selected Excel file has no worksheets.');
        setParsedRows([]);
        return;
      }

      const sheet = wb.Sheets[firstSheetName];
      const rawJson = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, {
        defval: '',
      });

      if (rawJson.length === 0) {
        onNotify('error', 'No data rows found in the spreadsheet.');
        setParsedRows([]);
        return;
      }

      const parsed: ParsedProductRow[] = rawJson.map((raw, idx) => {
        const rowNum = idx + 2; // 1-indexed header + row
        const skuRaw = pickCell(raw, [
          'skuname',
          'sku',
          'productname',
          'itemname',
          'name',
          'product',
          'title',
          'description',
        ]);
        const catRaw = pickCell(raw, ['category', 'cat', 'type', 'group']);
        const specRaw = pickCell(raw, [
          'sizespec',
          'size',
          'spec',
          'specification',
          'dimensions',
          'dimension',
          'variant',
        ]);
        const unitRaw = pickCell(raw, ['unit', 'uom', 'measure']);
        const rateRaw = pickCell(raw, [
          'defaultrate',
          'rate',
          'price',
          'unitprice',
          'salerate',
          'sellingprice',
          'mrp',
        ]);
        const stockRaw = pickCell(raw, [
          'currentstock',
          'stock',
          'qty',
          'quantity',
          'openingstock',
          'balance',
          'available',
        ]);

        const skuName = skuRaw.slice(0, 140);
        const sizeSpec = (specRaw || 'Standard').slice(0, 100);
        const category = normalizeCategory(catRaw);
        const unit = normalizeUnit(unitRaw, category);

        const cleanRateStr = rateRaw.replace(/[₹,\s]/g, '');
        const cleanStockStr = stockRaw.replace(/[,\s]/g, '');

        const rateVal = cleanRateStr === '' ? 0 : Number(cleanRateStr);
        const stockVal = cleanStockStr === '' ? 0 : Number(cleanStockStr);

        let error: string | null = null;
        if (!skuName) {
          error = 'Missing SKU Name';
        } else if (!category) {
          error = `Invalid Category "${catRaw || '(empty)'}" (use Tiles, Pipes, or Fittings)`;
        } else if (!unit) {
          error = `Invalid Unit "${unitRaw || '(empty)'}" (use Box, Length, or Pc)`;
        } else if (!Number.isFinite(rateVal) || rateVal < 0 || rateVal > 10000000) {
          error = `Invalid Rate "${rateRaw}"`;
        } else if (!Number.isFinite(stockVal) || stockVal < -1000000 || stockVal > 10000000) {
          error = `Invalid Stock "${stockRaw}"`;
        }

        return {
          rowNum,
          sku_name: skuName,
          category,
          size_spec: sizeSpec,
          unit,
          default_rate: Number.isFinite(rateVal) ? roundMoney(Math.max(0, rateVal)) : 0,
          current_stock: Number.isFinite(stockVal) ? roundMoney(stockVal) : 0,
          error,
        };
      });

      setParsedRows(parsed);
    } catch (err) {
      onNotify('error', extractFriendlyError(err, 'Could not read Excel file.'));
      setParsedRows([]);
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  }

  async function handleImportConfirm() {
    const writable = summary.rows.filter(
      (r) => r.action === 'create' || r.action === 'update',
    );
    if (writable.length === 0) {
      onNotify('error', 'No valid products to import.');
      return;
    }

    setImporting(true);
    const updatedBy = (profile.username || 'owner').trim().slice(0, 64) || 'owner';

    try {
      const now = serverTimestamp();

      for (let i = 0; i < writable.length; i += 450) {
        const chunk = writable.slice(i, i + 450);
        const batch = writeBatch(db);

        for (const row of chunk) {
          if (!row.category || !row.unit) continue;
          const docId =
            row.action === 'update' && row.matchedExistingId
              ? row.matchedExistingId
              : generateSafeDocId('P');

          batch.set(doc(db, 'products', docId), {
            sku_name: row.sku_name,
            category: row.category,
            size_spec: row.size_spec,
            unit: row.unit,
            default_rate: row.default_rate,
            current_stock: row.current_stock,
            updatedAt: now,
            updatedBy,
          });
        }

        await batch.commit();
      }

      onNotify(
        'success',
        `Imported ${writable.length} product(s) (${summary.validNew} added, ${summary.validUpdates} updated).`,
      );
      setParsedRows([]);
      setFileName('');
      onClose();
    } catch (err) {
      if (err instanceof Error && err.message.includes('permission-denied')) {
        try {
          handleFirestoreError(err, OperationType.WRITE, 'products');
        } catch (wrapped) {
          onNotify('error', extractFriendlyError(wrapped, 'Failed to import products.'));
          return;
        }
      }
      onNotify('error', extractFriendlyError(err, 'Failed to import products.'));
    } finally {
      setImporting(false);
    }
  }

  function handleCloseModal() {
    if (importing) return;
    setParsedRows([]);
    setFileName('');
    onClose();
  }

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
      <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 max-w-3xl w-full p-6 space-y-4 my-auto">
        <div className="flex items-start justify-between border-b border-slate-100 pb-3">
          <div className="flex items-center gap-2.5">
            <div className="h-9 w-9 rounded-xl bg-emerald-600 text-white flex items-center justify-center shrink-0">
              <FileSpreadsheet className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-lg font-bold text-slate-900">Import Products via Excel</h3>
              <p className="text-xs text-slate-500">
                Upload an .xlsx, .xls, or .csv spreadsheet to bulk-add or update catalog SKUs.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleCloseModal}
            disabled={importing}
            className="text-slate-400 hover:text-slate-700 text-xl font-bold px-1 cursor-pointer"
            aria-label="Close"
          >
            ×
          </button>
        </div>

        {/* Step 1: Upload & Template Download */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-slate-50 border border-slate-200 rounded-xl p-4">
          <div className="space-y-1">
            <p className="text-xs font-bold text-slate-800">
              Expected Columns: <span className="font-mono font-normal text-slate-600">SKU Name, Category, Size / Spec, Unit, Default Rate, Current Stock</span>
            </p>
            <p className="text-[11px] text-slate-500">
              Categories: <strong>Tiles</strong>, <strong>Pipes</strong>, <strong>Fittings</strong> • Units: <strong>Box</strong>, <strong>Length</strong>, <strong>Pc</strong>
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleDownloadTemplate}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 text-xs font-semibold cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              Sample Excel
            </button>
            <label className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold cursor-pointer">
              <Upload className="w-3.5 h-3.5" />
              {fileName ? 'Change File' : 'Choose Excel File'}
              <input
                ref={fileInputRef}
                type="file"
                accept=".xlsx,.xls,.csv"
                onChange={(e) => void handleFileSelect(e)}
                className="hidden"
              />
            </label>
          </div>
        </div>

        {/* Step 2: Import Mode & Summary */}
        {parsedRows.length > 0 && (
          <>
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="text-xs text-slate-600">
                File: <strong className="text-slate-900">{fileName}</strong>
              </div>
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                <span className="text-slate-500 font-medium mr-1">If product matches existing:</span>
                <button
                  type="button"
                  onClick={() => setImportMode('upsert')}
                  className={`px-2.5 py-1 rounded-lg font-semibold cursor-pointer border ${
                    importMode === 'upsert'
                      ? 'bg-amber-500 text-slate-950 border-amber-500'
                      : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                  }`}
                >
                  Update Existing
                </button>
                <button
                  type="button"
                  onClick={() => setImportMode('skip-existing')}
                  className={`px-2.5 py-1 rounded-lg font-semibold cursor-pointer border ${
                    importMode === 'skip-existing'
                      ? 'bg-amber-500 text-slate-950 border-amber-500'
                      : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                  }`}
                >
                  Skip Existing
                </button>
                <button
                  type="button"
                  onClick={() => setImportMode('insert-all')}
                  className={`px-2.5 py-1 rounded-lg font-semibold cursor-pointer border ${
                    importMode === 'insert-all'
                      ? 'bg-amber-500 text-slate-950 border-amber-500'
                      : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                  }`}
                >
                  Add All as New
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
              <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2">
                <span className="text-slate-500 block">Total Rows</span>
                <span className="text-base font-black text-slate-900 tabular-nums">{summary.total}</span>
              </div>
              <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2">
                <span className="text-emerald-700 block">New Products</span>
                <span className="text-base font-black text-emerald-800 tabular-nums">{summary.validNew}</span>
              </div>
              <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2">
                <span className="text-amber-700 block">Updates</span>
                <span className="text-base font-black text-amber-900 tabular-nums">{summary.validUpdates}</span>
              </div>
              <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2">
                <span className="text-rose-700 block">Invalid / Skipped</span>
                <span className="text-base font-black text-rose-800 tabular-nums">
                  {summary.invalid + summary.skippedExisting}
                </span>
              </div>
            </div>

            {/* Preview Table */}
            <div className="max-h-64 overflow-y-auto border border-slate-200 rounded-xl">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 text-slate-600 uppercase border-b border-slate-200 sticky top-0">
                  <tr>
                    <th className="px-2.5 py-2">Row</th>
                    <th className="px-2.5 py-2">SKU Name</th>
                    <th className="px-2.5 py-2">Category</th>
                    <th className="px-2.5 py-2">Size / Spec</th>
                    <th className="px-2.5 py-2">Unit</th>
                    <th className="px-2.5 py-2 text-right">Rate</th>
                    <th className="px-2.5 py-2 text-right">Stock</th>
                    <th className="px-2.5 py-2 text-center">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {summary.rows.slice(0, 100).map((r) => (
                    <tr key={r.rowNum} className={r.action === 'invalid' ? 'bg-rose-50/60' : 'hover:bg-slate-50'}>
                      <td className="px-2.5 py-1.5 font-mono text-slate-500">{r.rowNum}</td>
                      <td className="px-2.5 py-1.5 font-semibold text-slate-900">{r.sku_name || '—'}</td>
                      <td className="px-2.5 py-1.5">{r.category || '—'}</td>
                      <td className="px-2.5 py-1.5 text-slate-600">{r.size_spec}</td>
                      <td className="px-2.5 py-1.5">{r.unit || '—'}</td>
                      <td className="px-2.5 py-1.5 text-right font-mono tabular-nums">
                        ₹{formatMoney(r.default_rate)}
                      </td>
                      <td className="px-2.5 py-1.5 text-right font-mono tabular-nums">
                        {r.current_stock}
                      </td>
                      <td className="px-2.5 py-1.5 text-center">
                        {r.action === 'invalid' ? (
                          <span className="inline-block px-2 py-0.5 rounded bg-rose-100 text-rose-800 font-semibold" title={r.error || ''}>
                            {r.error}
                          </span>
                        ) : r.action === 'update' ? (
                          <span className="inline-block px-2 py-0.5 rounded bg-amber-100 text-amber-900 font-semibold">
                            Update
                          </span>
                        ) : r.action === 'skip' ? (
                          <span className="inline-block px-2 py-0.5 rounded bg-slate-100 text-slate-600 font-semibold">
                            Skip
                          </span>
                        ) : (
                          <span className="inline-block px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 font-semibold">
                            New
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {summary.rows.length > 100 && (
                <div className="p-2 text-center text-[11px] text-slate-500 bg-slate-50 border-t border-slate-200">
                  Showing first 100 of {summary.rows.length} rows.
                </div>
              )}
            </div>
          </>
        )}

        <div className="flex gap-2 pt-1">
          <button
            type="button"
            onClick={handleCloseModal}
            disabled={importing}
            className="flex-1 px-4 py-2.5 rounded-xl border border-slate-300 hover:bg-slate-100 text-slate-700 text-sm font-semibold cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void handleImportConfirm()}
            disabled={importing || summary.readyToWrite === 0}
            className="flex-1 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-bold py-2.5 rounded-xl text-sm transition cursor-pointer"
          >
            {importing
              ? 'Importing...'
              : `Import ${summary.readyToWrite} Product${summary.readyToWrite === 1 ? '' : 's'}`}
          </button>
        </div>
      </div>
    </div>
  );
}
