import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

/**
 * Architecture guard for the stock-adjustment policy. Fails if a new code path can change physical stock without an
 * approval: the only callers of adjustPhysical are the approved apply functions, no API route calls it, and the product
 * import never writes physical stock directly.
 */
function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}

const SRC = join(process.cwd(), 'src');
const files = walk(SRC).map((p) => ({ path: relative(process.cwd(), p).replace(/\\/g, '/'), text: readFileSync(p, 'utf8') }));

describe('stock entry points are approval-gated', () => {
  it('adjustPhysical is called only from approved apply paths', () => {
    const allowed = new Set(['src/modules/inventory/inventory.ts', 'src/modules/inventory/counts.ts', 'src/modules/inventory/stock-adjust.ts']);
    const callers = files.filter((f) => /adjustPhysical\(/.test(f.text)).map((f) => f.path);
    expect(callers.filter((c) => !allowed.has(c))).toEqual([]);
  });

  it('no API route can change physical stock directly', () => {
    const routes = files.filter((f) => f.path.startsWith('src/app/api/'));
    for (const r of routes) {
      expect(r.text, r.path).not.toMatch(/adjustPhysical/);
      expect(r.text, r.path).not.toMatch(/inventoryBalance\.(update|upsert|create)/);
    }
  });

  it('the product import never writes physical stock (stock changes become approval requests)', () => {
    const imp = files.find((f) => f.path === 'src/modules/imports/products-import.ts')!;
    expect(imp.text).not.toMatch(/physicalOnHand:/);
    expect(imp.text).not.toMatch(/inventoryMovement\.create/);
    expect(imp.text).toMatch(/createStockAdjustRequestInTx/);
  });

  it('the manual adjust route only creates a request', () => {
    const route = files.find((f) => f.path === 'src/app/api/v1/admin/skus/[id]/inventory/adjust/route.ts')!;
    expect(route.text).toMatch(/requestStockAdjustment/);
    expect(route.text).not.toMatch(/adjustPhysical|allocateBackorders/);
  });
});
