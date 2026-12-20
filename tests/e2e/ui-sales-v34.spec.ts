import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { langOf, setLang } from './helpers';
import { MANAGER_STATE } from './admin-helpers';

/**
 * V3.4 Sales verification (V34-17). Runs as the seeded manager (full permissions) in the project's language, and checks
 * at 1920, 1440, 1024, 768 and 390 px:
 *  - the single Sales group holds the 12 submodules in the mandated order;
 *  - every Sales page renders its heading and does not overflow horizontally;
 *  - a screenshot is written to docs/v3.4-sales/visual/ for manual inspection.
 */

test.use({ storageState: MANAGER_STATE });

const VIEWPORTS = [1920, 1440, 1024, 768, 390];

const ORDER: Record<'ar' | 'en', string[]> = {
  en: ['Customers', 'Sales Analytics', 'Quotations', 'Sales Orders', 'Delivery Notes', 'Sales Invoices', 'Sales Returns', 'Credit Notes', 'Customer Payments', 'Delivery Records', 'Shipping Balances', 'Backorders'],
  ar: ['العملاء', 'التحليلات', 'عروض الأسعار', 'أوامر البيع', 'إشعارات التسليم', 'الفواتير', 'المرتجعات', 'الإشعارات الدائنة', 'مدفوعات العملاء', 'محاضر التسليم', 'أرصدة الشحن', 'طلبات بانتظار التوريد'],
};

const PAGES = [
  '/admin/customers',
  '/admin/sales/analytics',
  '/admin/sales/quotations',
  '/admin/orders',
  '/admin/sales/delivery-notes',
  '/admin/sales/invoices',
  '/admin/sales/returns',
  '/admin/sales/credit-notes',
  '/admin/sales/payments',
  '/accounting/shipments',
  '/accounting/shipping-balances',
  '/admin/sales/backorders',
];

const VISUAL_DIR = path.resolve('docs/v3.4-sales/visual');

async function salesNavLabels(page: Page): Promise<string[]> {
  const group = page.locator('details.admin-nav-group').first();
  await expect(group.locator('summary')).toBeVisible();
  // Items are links or disabled spans; each contributes its visible text (a count badge may be appended).
  return group.locator('a, .admin-nav-disabled').allInnerTexts();
}

test.describe('V3.4 Sales navigation and pages', () => {
  test('the Sales group holds the 12 submodules in the mandated order', async ({ page }, info) => {
    const lang = langOf(info.project.name);
    await setLang(page, lang);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/admin');
    const labels = await salesNavLabels(page);
    let cursor = -1;
    for (const expected of ORDER[lang]) {
      const idx = labels.findIndex((t, i) => i > cursor && t.includes(expected));
      expect(idx, `missing or out of order: ${expected}`).toBeGreaterThan(cursor);
      cursor = idx;
    }
  });

  for (const width of VIEWPORTS) {
    test(`Sales pages render without horizontal overflow at ${width}px`, async ({ page }, info) => {
      test.setTimeout(240_000);
      const lang = langOf(info.project.name);
      await setLang(page, lang);
      await page.setViewportSize({ width, height: width >= 768 ? 900 : 844 });
      fs.mkdirSync(VISUAL_DIR, { recursive: true });
      for (const route of PAGES) {
        const res = await page.goto(route);
        expect(res?.status(), `${route} status`).toBeLessThan(400);
        await expect(page.locator('h1').first(), `${route} heading`).toBeVisible();
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        expect(overflow, `${route} horizontal overflow at ${width}px`).toBeLessThanOrEqual(2);
        const name = route.replace(/^\//, '').replace(/[\/]/g, '_');
        await page.screenshot({ path: path.join(VISUAL_DIR, `${name}-${width}-${lang}.png`), fullPage: false });
      }
    });
  }
});
