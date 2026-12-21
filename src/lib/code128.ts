/**
 * Code 128 subset B encoder (ASCII 32–126) rendered as inline SVG for parcel labels.
 * Pattern table: element widths (bar, space, bar, space, bar, space) per symbol value 0–106.
 * Verified against an independent encoder in tests/unit/code128.test.ts.
 */
const PATTERNS = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
  '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
  '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
  '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
  '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
  '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
  '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
  '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
  '114131', '311141', '411131', '211412', '211214', '211232', '2331112',
];
const START_B = 104;
const STOP = 106;

/** Symbol values for subset B text, with start, checksum and stop. Throws on characters outside 32–126. */
export function code128Values(text: string): number[] {
  if (text.length === 0) throw new Error('Barcode text cannot be empty');
  const values: number[] = [];
  for (const ch of text) {
    const code = ch.charCodeAt(0);
    if (code < 32 || code > 126) throw new Error(`Character not encodable in Code 128 B: ${ch}`);
    values.push(code - 32);
  }
  let sum = START_B;
  values.forEach((v, i) => {
    sum += v * (i + 1);
  });
  return [START_B, ...values, sum % 103, STOP];
}

/** Bar/space widths, starting with a bar. The stop symbol carries a final bar. */
export function code128Widths(text: string): number[] {
  const widths: number[] = [];
  for (const value of code128Values(text)) {
    const pattern = PATTERNS[value];
    if (!pattern) throw new Error('Unknown Code 128 symbol');
    for (const ch of pattern) widths.push(Number(ch));
  }
  return widths;
}

/** Inline SVG with a quiet zone and optional human-readable text. Module width is 2 units. */
export function code128Svg(text: string, options: { height?: number; module?: number; showText?: boolean } = {}): string {
  const moduleWidth = options.module ?? 2;
  const height = options.height ?? 80;
  const quiet = 10 * moduleWidth;
  const widths = code128Widths(text);
  const total = widths.reduce((a, b) => a + b, 0) * moduleWidth + quiet * 2;
  const textHeight = options.showText === false ? 0 : 18;
  let x = quiet;
  const bars: string[] = [];
  widths.forEach((w, i) => {
    if (i % 2 === 0) bars.push(`<rect x="${x}" y="0" width="${w * moduleWidth}" height="${height}" />`);
    x += w * moduleWidth;
  });
  const label = options.showText === false ? '' : `<text x="${total / 2}" y="${height + 14}" text-anchor="middle" font-family="monospace" font-size="14">${escapeXml(text)}</text>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${height + textHeight}" width="${total}" height="${height + textHeight}" role="img" aria-label="${escapeXml(text)}"><g fill="#000">${bars.join('')}</g>${label}</svg>`;
}

function escapeXml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}
