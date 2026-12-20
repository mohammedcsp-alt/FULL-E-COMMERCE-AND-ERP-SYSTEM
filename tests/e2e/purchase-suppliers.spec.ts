import { test, expect, type Page, type APIRequestContext } from '@playwright/test';
import { PrismaClient } from '@prisma/client';
import fs from 'node:fs';
import path from 'node:path';

/**
 * V3.5 Purchase verification against the isolated TEST database, using TEST-ONLY accounts created by
 * scripts/create-verification-accounts.ts. Each describe block signs in with its own role's stored session.
 */
const OUT = path.resolve(__dirname, '../../docs/v3.5-purchases/verification');
const WIDTHS = [1920, 1440, 1024, 768, 390] as const;
const NAV_EN = ['Suppliers', 'Reordering', 'Purchase Requests', 'Requests for Quotation', 'Purchase Orders', 'Supplier Invoices'];
const NAV_AR = ['الموردون', 'إعادة الطلب', 'طلبات الشراء', 'طلبات عروض الأسعار', 'أوامر الشراء', 'فواتير الموردين'];

function shot(page: Page, name: string) {
  fs.mkdirSync(OUT, { recursive: true });
  return page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: true });
}

async function setLocale(page: Page, locale: 'ar' | 'en') {
  await page.context().addCookies([{ name: 'b2b_locale', value: locale, url: 'http://127.0.0.1:3210' }]);
}

async function purchasesGroupItems(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const summary = [...document.querySelectorAll('.admin-nav-group summary')].find((e) => /Purchases|المشتريات/.test(e.textContent ?? ''));
    if (!summary) return [];
    return [...(summary.parentElement?.querySelectorAll('li') ?? [])].map((li) => (li.textContent ?? '').trim());
  });
}

function prisma() {
  return new PrismaClient({ datasources: { db: { url: process.env.TEST_DATABASE_URL } } });
}

test.describe('maker (purchase.view + purchase.manage)', () => {
  test.use({ storageState: 'tests/e2e/.auth/verify-purchase-maker.json' });

  test('Purchases group lists the six submodules in approved order; Suppliers is live', async ({ page }) => {
    await setLocale(page, 'en');
    await page.goto('/admin/purchasing/suppliers');
    await expect(page.getByRole('heading', { name: 'Suppliers', exact: true })).toBeVisible();
    const items = await purchasesGroupItems(page);
    expect(items).toHaveLength(6);
    NAV_EN.forEach((label, i) => expect(items[i].startsWith(label)).toBe(true));
    const suppliersLink = page.locator('.admin-nav a[href="/admin/purchasing/suppliers"]');
    await expect(suppliersLink).toBeVisible();
    // Five submodules are not built yet: they must be disabled, never linked to a placeholder page.
    expect(await page.locator('.admin-nav span.admin-nav-disabled').count()).toBe(5);
    await shot(page, 'nav-purchases-en-1440');
  });

  test('creates a supplier, then links an existing SKU from the detail page', async ({ page }) => {
    const db = prisma();
    try {
      const sku = await db.sku.findFirst({ where: { deletedAt: null, active: true }, select: { id: true, sku: true } });
      expect(sku).not.toBeNull();
      await setLocale(page, 'en');
      await page.goto('/admin/purchasing/suppliers/new');
      const tag = Date.now().toString(36).toUpperCase();
      await page.fill('#sup-name-en', `Verify Supplier ${tag}`);
      await page.fill('#sup-name-ar', `مورد تحقق ${tag}`);
      await page.fill('#sup-contact', 'QA Contact');
      await page.selectOption('#sup-currency', 'USD');
      await page.fill('#sup-terms', '30');
      await page.locator('form:has(#sup-name-en) button[type=submit]').click();
      await page.waitForURL(/\/admin\/purchasing\/suppliers\/[0-9a-f-]{36}$/, { timeout: 60000 });
      await expect(page.getByText(`Verify Supplier ${tag}`).first()).toBeVisible();

      await page.fill('#link-sku', sku!.id);
      await page.fill('#link-code', `VF-${tag}`);
      await page.fill('#link-lead', '9');
      await page.fill('#link-cost', '12.5000');
      await page.selectOption('#link-cur', 'USD');
      await page.locator('section[aria-labelledby="sup-skus-h"] form button[type=submit]').click();
      await expect(page.locator('section[aria-labelledby="sup-skus-h"] table')).toContainText(sku!.sku, { timeout: 30000 });
      await expect(page.locator('section[aria-labelledby="sup-skus-h"] table')).toContainText('12.5000');
      await shot(page, `supplier-detail-en-1440`);
    } finally {
      await db.$disconnect();
    }
  });

  test('Arabic RTL list has no horizontal overflow at every required width', async ({ page }) => {
    await setLocale(page, 'ar');
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto('/admin/purchasing/suppliers');
      await expect(page.getByRole('heading', { name: 'الموردون' })).toBeVisible();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `overflow at ${width}px`).toBeLessThanOrEqual(1);
      const dir = await page.evaluate(() => getComputedStyle(document.body).direction);
      expect(dir, `direction at ${width}px`).toBe('rtl');
      await shot(page, `suppliers-list-ar-${width}`);
    }
  });
});

test.describe('restricted viewer (purchase.view only)', () => {
  test.use({ storageState: 'tests/e2e/.auth/verify-purchase-viewer.json' });

  test('can view the list but cannot reach the create form or create through the API', async ({ page }) => {
    await setLocale(page, 'en');
    await page.goto('/admin/purchasing/suppliers');
    await expect(page.getByRole('heading', { name: 'Suppliers', exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: 'New supplier' })).toHaveCount(0);
    await page.goto('/admin/purchasing/suppliers/new');
    await expect(page.getByText('You do not have permission to view this page.')).toBeVisible();
    await expect(page.locator('#sup-name-en')).toHaveCount(0);
    const api: APIRequestContext = page.request;
    const res = await api.post('/api/v1/purchasing/suppliers', {
      data: { nameAr: 'تجاوز', nameEn: 'Bypass attempt', defaultCurrency: 'IQD', paymentTermsDays: 0 },
      headers: { Origin: 'http://127.0.0.1:3210' },
    });
    expect(res.status()).toBe(403);
  });
});

test.describe('account without purchase permissions', () => {
  test.use({ storageState: 'tests/e2e/.auth/verify-no-purchase.json' });

  test('Purchases group is hidden and the suppliers page refuses access', async ({ page }) => {
    await setLocale(page, 'en');
    await page.goto('/admin/purchasing/suppliers');
    await expect(page.getByText('You do not have permission to view this page.')).toBeVisible();
    expect(await purchasesGroupItems(page)).toHaveLength(0);
    const res = await page.request.get('/api/v1/purchasing/suppliers');
    expect(res.status()).toBe(403);
  });
});
