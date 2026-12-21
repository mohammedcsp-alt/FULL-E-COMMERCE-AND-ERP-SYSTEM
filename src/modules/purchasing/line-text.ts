import { errors } from '@/lib/errors';

/**
 * Parsers for the one-line-per-row text areas used by the purchasing admin forms. Each line is validated and the
 * first failing line is reported with its number. Unknown SKUs and business rules are checked by the services.
 */
function rows(text: string): string[][] {
  const out: string[][] = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    out.push(trimmed.split(/[,\t ]+/));
  }
  if (out.length === 0) throw errors.validation('Enter at least one line');
  return out;
}

const wholeNumber = (v: string | undefined, label: string, lineNo: number) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0) throw errors.validation(`Line ${lineNo}: ${label} must be a whole number`);
  return n;
};

/** "SKU,QTY" */
export function parseRfqLinesText(text: string): Array<{ skuCode: string; qty: number }> {
  return rows(text).map((p, i) => {
    if (p.length !== 2) throw errors.validation(`Line ${i + 1}: use "SKU,QUANTITY"`);
    return { skuCode: p[0]!, qty: wholeNumber(p[1], 'quantity', i + 1) };
  });
}

/** "SKU,QTY" for purchase requests (same shape as RFQ lines) */
export const parsePrLinesText = parseRfqLinesText;

/** "LINE,UNIT_PRICE[,LEAD_DAYS]" */
export function parseRfqQuotesText(text: string): Array<{ lineNo: number; unitPrice: string; leadTimeDays: number }> {
  return rows(text).map((p, i) => {
    if (p.length < 2 || p.length > 3) throw errors.validation(`Line ${i + 1}: use "LINE,UNIT_PRICE[,LEAD_DAYS]"`);
    if (!/^\d+(\.\d{1,4})?$/.test(p[1]!)) throw errors.validation(`Line ${i + 1}: enter a non-negative price`);
    return { lineNo: wholeNumber(p[0], 'line', i + 1), unitPrice: p[1]!, leadTimeDays: p[2] === undefined ? 0 : wholeNumber(p[2], 'lead days', i + 1) };
  });
}

/** "PO_LINE,QTY" */
export function parseReturnLinesText(text: string): Array<{ poLineNo: number; qty: number }> {
  return rows(text).map((p, i) => {
    if (p.length !== 2) throw errors.validation(`Line ${i + 1}: use "PO_LINE,QUANTITY"`);
    return { poLineNo: wholeNumber(p[0], 'PO line', i + 1), qty: wholeNumber(p[1], 'quantity', i + 1) };
  });
}

/** Comma or newline separated supplier IDs */
export function parseIdList(text: string): string[] {
  const ids = text.split(/[,\s]+/).map((s) => s.trim()).filter(Boolean);
  if (ids.length === 0) throw errors.validation('Enter at least one supplier ID');
  return ids;
}
