'use client';

import { useMemo, useState } from 'react';

export type ReadLine = {
  id: string;
  sku: string;
  barcode: string | null;
  title: string;
  qty: number;
  listUnitPrice: string;
  discountPct: number;
  unitPrice: string;
  lineTotal: string;
  note: string | null;
  available: number | null;
};

/** Read-only product lines with search by name, SKU or barcode (screen 6 of the Quotations requirements). */
export function QuotationLines({ locale, lines, total }: { locale: 'ar' | 'en'; lines: ReadLine[]; total: string }) {
  const L = (ar: string, en: string) => (locale === 'ar' ? ar : en);
  const [by, setBy] = useState<'name' | 'sku' | 'barcode'>('name');
  const [term, setTerm] = useState('');
  const shown = useMemo(() => {
    const t = term.trim().toLowerCase();
    if (!t) return lines;
    return lines.filter((l) => (by === 'name' ? l.title : by === 'sku' ? l.sku : l.barcode ?? '').toLowerCase().includes(t));
  }, [lines, by, term]);
  const money = (v: string) => Number(v).toLocaleString('en-US');

  return (
    <section aria-label={L('المنتجات', 'Products')}>
      <div className="qt-lines-search">
        <div className="qt-tabs" role="tablist">
          {(['name', 'sku', 'barcode'] as const).map((k) => (
            <button key={k} type="button" role="tab" aria-selected={by === k} className={`qt-chip${by === k ? ' is-on' : ''}`} onClick={() => setBy(k)}>
              {k === 'name' ? L('الاسم', 'Name') : k === 'sku' ? L('رمز المنتج', 'SKU') : L('الباركود', 'Barcode')}
            </button>
          ))}
        </div>
        <input type="search" value={term} onChange={(e) => setTerm(e.target.value)} placeholder={L('ابحث…', 'Search…')} aria-label={L('بحث في المنتجات', 'Search products')} />
      </div>
      <div className="qt-tablewrap">
        <table className="qt-table qt-lines">
          <thead>
            <tr>
              <th>#</th>
              <th>{L('المنتج', 'Product')}</th>
              <th className="num">{L('الكمية', 'Qty')}</th>
              <th className="num">{L('السعر', 'Price')}</th>
              <th className="num">{L('الخصم %', 'Discount %')}</th>
              <th className="num">{L('السعر بعد الخصم', 'Price after discount')}</th>
              <th className="num">{L('إجمالي السطر', 'Line total')}</th>
              <th>{L('ملاحظة', 'Note')}</th>
            </tr>
          </thead>
          <tbody>
            {shown.length === 0 && <tr><td colSpan={8} className="muted">{L('لا توجد منتجات مطابقة.', 'No matching products.')}</td></tr>}
            {shown.map((l, i) => (
              <tr key={l.id}>
                <td className="num">{i + 1}</td>
                <td>
                  <div>{l.title}</div>
                  <div className="qt-sub code">{l.sku}{l.barcode ? ` · ${l.barcode}` : ''}</div>
                  {l.available !== null && <div className={`qt-sub${l.available < l.qty ? ' qt-warn' : ''}`}>{L('المتوفر', 'Available')}: {l.available}</div>}
                </td>
                <td className="num">{l.qty}</td>
                <td className="num">{money(l.listUnitPrice)}</td>
                <td className="num">{l.discountPct}</td>
                <td className="num">{money(l.unitPrice)}</td>
                <td className="num">{money(l.lineTotal)}</td>
                <td>{l.note ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="qt-total"><span /><strong className="num code">{L('الإجمالي الكلي', 'Grand total')}: {money(total)} IQD</strong></div>
    </section>
  );
}
