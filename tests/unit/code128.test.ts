import { describe, expect, it } from 'vitest';
import { code128Svg, code128Values, code128Widths } from '@/lib/code128';

/** Reference module pattern produced by an independent Code 128 encoder (jsbarcode 3, subset B). */
const REFERENCE_PKG = '110100100001110111011010110001110110100010001001101110010100011000100111001101000101100011001110010100010001101100101110010110001000110010011101000110100011011100100111100100101100011101011';

describe('Code 128 subset B', () => {
  it('encodes a parcel code to the reference bar pattern', () => {
    const widths = code128Widths('PKG-A1B2C3D4E5');
    const bits = widths.map((w, i) => (i % 2 === 0 ? '1' : '0').repeat(w)).join('');
    expect(bits).toBe(REFERENCE_PKG);
  });

  it('adds start B, a modulo-103 checksum and the stop symbol', () => {
    const values = code128Values('AB');
    expect(values[0]).toBe(104);
    expect(values[values.length - 1]).toBe(106);
    expect(values[values.length - 2]).toBe((104 + 33 * 1 + 34 * 2) % 103);
  });

  it('rejects characters it cannot encode and renders an accessible SVG', () => {
    expect(() => code128Values('ابج')).toThrow();
    expect(() => code128Values('')).toThrow();
    const svg = code128Svg('PKG-1<&>');
    expect(svg.startsWith('<svg')).toBe(true);
    expect(svg).toContain('aria-label="PKG-1&lt;&amp;&gt;"');
  });
});
