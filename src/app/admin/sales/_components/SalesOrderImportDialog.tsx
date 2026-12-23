'use client';

import { useState } from 'react';
import { api } from '@/lib/client-api';

/** Import Items: upload a CSV or Excel file, review the preview, then confirm. Confirming only fills the draft form. Nothing is saved here. */

type Status = 'OK' | 'STOCK_SHORT' | 'INVALID' | 'UNMATCHED' | 'AMBIGUOUS' | 'DUPLICATE' | 'OVER_LIMIT';
const BLOCKING: ReadonlySet<Status> = new Set<Status>(['INVALID', 'UNMATCHED', 'AMBIGUOUS', 'DUPLICATE', 'OVER_LIMIT']);

type Product = { skuId: string; sku: string; nameEn: string; nameAr: string; unitPrice: string; available: number };
type Discount = { kind: 'PERCENT' | 'AMOUNT'; value: number } | null;
type PreviewRow = {
  rowNumber: number;
  status: Status;
  message: string;
  requested: { sku: string; name: string; qty: string; unitPrice: string; discount: string; note: string };
  product: Product | null;
  candidates: Product[];
  qty: number | null;
  discount: Discount;
  lineTotal: string | null;
  overridePrice: string | null;
  unitDiscount: number | null;
};
type EditRow = PreviewRow & { key: string; removed: boolean };
export type ImportedLine = { skuId: string; sku: string; title: string; qty: number; unitPrice: string; note: string | null; available: number; discount: Discount };
type Found = { id: string; sku: string; nameAr: string; nameEn: string; unitPrice: string | null; available: number | null };

const fmt = (v: number) => new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(v);

/** Re-runs the checks the client can do after an edit: stock, duplicates, and per-unit discounts. The server re-validates on save. */
function revalidate(rows: EditRow[], existing: Set<string>): EditRow[] {
  const seen = new Set(existing);
  return rows.map((r) => {
    if (r.removed || !r.product) return r;
    const qty = r.qty ?? 0;
    const tier = Number(r.product.unitPrice || 0);
    const discount: Discount = r.unitDiscount !== null ? { kind: 'AMOUNT', value: r.unitDiscount * qty } : r.discount;
    const base = tier * qty;
    const lineDiscount = discount ? (discount.kind === 'AMOUNT' ? Math.min(base, discount.value) : Math.round((base * discount.value) / 100)) : 0;
    const lineTotal = String(base - lineDiscount);
    if (r.status === 'OVER_LIMIT' || r.status === 'INVALID') return { ...r, discount, lineTotal };
    if (seen.has(r.product.skuId)) return { ...r, discount, lineTotal, status: 'DUPLICATE', message: `${r.product.sku} appears more than once. Remove one of the rows.` };
    seen.add(r.product.skuId);
    if (qty > r.product.available) return { ...r, discount, lineTotal, status: 'STOCK_SHORT', message: `Only ${r.product.available} available. The order can be saved, but cannot be issued until stock is available.` };
    return { ...r, discount, lineTotal, status: 'OK', message: '' };
  });
}

export function SalesOrderImportDialog({ locale, customerId, salesChannel, existingSkuIds, onConfirm, onClose }: {
  locale: 'ar' | 'en';
  customerId: string;
  salesChannel: string;
  existingSkuIds: string[];
  onConfirm: (lines: ImportedLine[]) => void;
  onClose: () => void;
}) {
  const L = (ar: string, en: string) => (locale === 'ar' ? ar : en);
  const [file, setFile] = useState<File | null>(null);
  const [rows, setRows] = useState<EditRow[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resolving, setResolving] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Found[]>([]);
  const ready = Boolean(customerId && salesChannel);

  const STATUS_LABEL: Record<Status, string> = {
    OK: L('جاهز', 'Ready'),
    STOCK_SHORT: L('مخزون غير كافٍ', 'Insufficient stock'),
    INVALID: L('غير صالح', 'Invalid'),
    UNMATCHED: L('غير مطابق', 'Not matched'),
    AMBIGUOUS: L('مطابقة متعددة', 'Ambiguous'),
    DUPLICATE: L('مكرر', 'Duplicate'),
    OVER_LIMIT: L('خصم يتجاوز الحد', 'Discount over limit'),
  };

  async function upload() {
    if (!file) return setError(L('اختر ملفاً.', 'Choose a file.'));
    setError(null);
    setBusy(true);
    try {
      const form = new FormData();
      form.append('file', file);
      form.append('customerId', customerId);
      form.append('existingSkuIds', JSON.stringify(existingSkuIds));
      const res = await api<{ rows: PreviewRow[] }>('/api/v1/sales/orders/imports/preview', { method: 'POST', form });
      if (!res.ok) return setError(res.message);
      const editRows: EditRow[] = res.data.rows.map((r, i) => ({ ...r, key: `${r.rowNumber}-${i}`, removed: false }));
      setRows(revalidate(editRows, new Set(existingSkuIds)));
    } finally {
      setBusy(false);
    }
  }

  function update(key: string, patch: (r: EditRow) => EditRow) {
    setRows((cur) => (cur ? revalidate(cur.map((r) => (r.key === key ? patch(r) : r)), new Set(existingSkuIds)) : cur));
  }

  async function search() {
    if (query.trim().length < 2) return setResults([]);
    const res = await api<Found[]>(`/api/v1/sales/orders/lookup?customerId=${customerId}&q=${encodeURIComponent(query.trim())}&mode=all&stock=all`);
    setResults(res.ok ? res.data : []);
  }

  /** Chooses a product for an unmatched or ambiguous row. A file unit price is re-tested against this product's price. */
  function pick(key: string, f: Found | Product) {
    const price = Number(f.unitPrice ?? 0);
    const available = f.available ?? 0;
    const skuId = 'id' in f ? f.id : f.skuId;
    const product: Product = { skuId, sku: f.sku, nameEn: f.nameEn, nameAr: f.nameAr, unitPrice: String(price), available };
    update(key, (r) => {
      if (r.overridePrice !== null && Number(r.overridePrice) > price) {
        return { ...r, product, status: 'INVALID', message: L('سعر الملف أعلى من سعر هذا المنتج للعميل. لا يمكن رفع الأسعار.', "The file price is above this product's customer price. Prices cannot be raised.") };
      }
      const unitDiscount = r.overridePrice !== null ? price - Number(r.overridePrice) : null;
      return { ...r, product, candidates: [], unitDiscount, status: 'OK', message: '' };
    });
    setResolving(null);
    setResults([]);
    setQuery('');
  }

  const active = rows?.filter((r) => !r.removed) ?? [];
  const blockingCount = active.filter((r) => BLOCKING.has(r.status)).length;
  const readyLines = active.filter((r) => !BLOCKING.has(r.status) && r.product);

  function confirm() {
    onConfirm(
      readyLines.map((r) => ({
        skuId: r.product!.skuId,
        sku: r.product!.sku,
        title: locale === 'ar' ? r.product!.nameAr : r.product!.nameEn || r.product!.nameAr,
        qty: r.qty ?? 1,
        unitPrice: r.product!.unitPrice,
        note: r.requested.note.trim() || null,
        available: r.product!.available,
        discount: r.discount,
      })),
    );
  }

  return (
    <div className="qt-modal-backdrop" role="presentation">
      <div className="qt-modal" role="dialog" aria-modal="true" aria-label={L('استيراد العناصر', 'Import Items')} dir={locale === 'ar' ? 'rtl' : 'ltr'} style={{ maxWidth: 1100 }}>
        <div className="qt-modal-head">
          <strong>{L('استيراد العناصر', 'Import Items')}</strong>
        </div>

        <div className="qt-modal-body" style={{ display: 'grid', gap: 12 }}>
          {!ready && <div className="qt-info">{L('اختر العميل وقناة البيع أولاً.', 'Choose the customer and sales channel first.')}</div>}

          <div className="qt-filter-actions" style={{ alignItems: 'center', flexWrap: 'wrap' }}>
            <a className="btn" href="/api/v1/sales/orders/imports/template" download>{L('تنزيل القالب (Excel)', 'Download Template (Excel)')}</a>
            <input type="file" accept=".csv,.xlsx" aria-label={L('ملف الاستيراد', 'Import file')} disabled={!ready || busy}
              onChange={(e) => { setFile(e.target.files?.[0] ?? null); setRows(null); }} />
            <button type="button" className="btn btn-primary" disabled={!ready || !file || busy} onClick={() => void upload()}>
              {busy ? L('جارٍ التحقق…', 'Validating…') : L('رفع الملف والتحقق', 'Upload File')}
            </button>
          </div>
          <p className="qt-sub">{L('الأعمدة: SKU أو PRODUCT_NAME، و QTY مطلوبان. اختيارية: UNIT_PRICE، DISCOUNT (مثل 5% أو 500)، NOTE.', 'Columns: SKU or PRODUCT_NAME, and QTY are required. Optional: UNIT_PRICE, DISCOUNT (e.g. 5% or 500), NOTE.')}</p>

          {error && <div role="alert" className="qt-banner qt-danger">{error}</div>}

          {rows && (
            <>
              <div className="qt-counters">
                <span>{L('الصفوف', 'Rows')}: {active.length}</span>
                <span>{L('جاهزة', 'Ready')}: {readyLines.length}</span>
                <span className={blockingCount ? 'qt-warn' : ''}>{L('تحتاج إجراء', 'Needs action')}: {blockingCount}</span>
              </div>
              <div className="qt-table-wrap" style={{ maxHeight: '52vh', overflow: 'auto' }}>
                <table className="qt-table">
                  <thead>
                    <tr>
                      <th>{L('الحالة', 'Status')}</th><th>#</th><th>{L('المنتج', 'Product')}</th><th>SKU</th>
                      <th className="num">{L('الكمية', 'Qty')}</th><th className="num">{L('المتوفر', 'Available')}</th>
                      <th className="num">{L('السعر', 'Unit price')}</th><th className="num">{L('الخصم', 'Discount')}</th>
                      <th className="num">{L('إجمالي السطر', 'Line total')}</th><th>{L('ملاحظة التحقق', 'Validation')}</th><th />
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.key} style={r.removed ? { opacity: 0.4, textDecoration: 'line-through' } : undefined}>
                        <td>{r.removed ? '—' : <span className={BLOCKING.has(r.status) ? 'qt-warn' : r.status === 'STOCK_SHORT' ? 'qt-warn' : ''}>{STATUS_LABEL[r.status]}</span>}</td>
                        <td>{r.rowNumber}</td>
                        <td>
                          {r.product ? <>{locale === 'ar' ? r.product.nameAr : r.product.nameEn || r.product.nameAr}</> : <span className="qt-sub">{r.requested.name || r.requested.sku}</span>}
                          {!r.removed && (r.status === 'UNMATCHED' || r.status === 'AMBIGUOUS') && (
                            <div style={{ marginTop: 6 }}>
                              {resolving === r.key ? (
                                <div style={{ display: 'grid', gap: 6 }}>
                                  <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={L('ابحث بالاسم أو SKU', 'Search by name or SKU')} aria-label={L('بحث عن المنتج', 'Search product')} />
                                  <button type="button" className="btn" onClick={() => void search()}>{L('بحث', 'Search')}</button>
                                  {r.candidates.map((c) => (
                                    <button key={c.skuId} type="button" className="btn" onClick={() => pick(r.key, c)}>{c.sku} · {locale === 'ar' ? c.nameAr : c.nameEn}</button>
                                  ))}
                                  {results.map((f) => (
                                    <button key={f.id} type="button" className="btn" disabled={!f.unitPrice} onClick={() => pick(r.key, f)}>{f.sku} · {locale === 'ar' ? f.nameAr : f.nameEn}</button>
                                  ))}
                                </div>
                              ) : (
                                <button type="button" className="btn" onClick={() => { setResolving(r.key); setResults([]); }}>{L('اختيار المنتج', 'Choose product')}</button>
                              )}
                            </div>
                          )}
                        </td>
                        <td dir="ltr">{r.product?.sku ?? r.requested.sku}</td>
                        <td className="num">
                          {r.removed ? '' : (
                            <input type="number" min={1} value={r.qty ?? ''} aria-label={L('الكمية', 'Qty')} style={{ width: 80 }}
                              onChange={(e) => update(r.key, (x) => ({ ...x, qty: Math.max(1, Math.floor(Number(e.target.value) || 1)) }))} />
                          )}
                        </td>
                        <td className="num">{r.product ? r.product.available : '—'}</td>
                        <td className="num">{r.product ? fmt(Number(r.product.unitPrice || 0)) : '—'}</td>
                        <td className="num">{r.discount ? (r.discount.kind === 'PERCENT' ? `${r.discount.value}%` : fmt(r.discount.value)) : '—'}</td>
                        <td className="num">{r.lineTotal !== null ? fmt(Number(r.lineTotal)) : '—'}</td>
                        <td className="qt-sub" style={{ minWidth: 220, whiteSpace: 'normal' }}>{r.message}</td>
                        <td>
                          <button type="button" className="btn" aria-label={L('إزالة الصف', 'Remove row')} onClick={() => update(r.key, (x) => ({ ...x, removed: !x.removed }))}>
                            {r.removed ? L('استرجاع', 'Restore') : L('إزالة', 'Remove')}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>

        <div className="qt-modal-foot">
          <button type="button" className="btn" onClick={onClose}>{L('إلغاء', 'Cancel')}</button>
          <button type="button" className="btn btn-primary" disabled={!rows || blockingCount > 0 || readyLines.length === 0} onClick={() => { confirm(); onClose(); }}>
            {L('تأكيد الاستيراد', 'Confirm Import')}
          </button>
        </div>
      </div>
    </div>
  );
}
