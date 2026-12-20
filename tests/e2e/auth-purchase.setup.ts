import { test as setup, expect } from '@playwright/test';
import { devPassword } from '../../prisma/seed/dev-secret';

/**
 * Signs in the four TEST-ONLY verification accounts (scripts/create-verification-accounts.ts) once each through the real
 * admin login form and stores their sessions under tests/e2e/.auth/ (gitignored). Test database only.
 */
const ACCOUNTS = [
  { role: 'verify-purchase-maker', phone: '+9647700009101' },
  { role: 'verify-purchase-checker', phone: '+9647700009102' },
  { role: 'verify-purchase-viewer', phone: '+9647700009103' },
  { role: 'verify-no-purchase', phone: '+9647700009104' },
] as const;

for (const acc of ACCOUNTS) {
  setup(`sign in ${acc.role}`, async ({ page }) => {
    await page.goto('/login?portal=admin&next=%2Fadmin');
    const panel = page.locator('#admin-login');
    await panel.getByLabel(/رقم هاتف|رقم الهاتف|phone number/i).fill(acc.phone);
    await panel.getByLabel(/كلمة المرور|Password/).fill(devPassword());
    const loginResponse = page.waitForResponse((r) => r.url().includes('/api/v1/auth/login'));
    await panel.locator('button[type="submit"]').click();
    const res = await loginResponse;
    expect(res.status()).toBe(200);
    await page.waitForURL((u) => u.pathname.startsWith('/admin'), { timeout: 30000 });
    await page.context().storageState({ path: `tests/e2e/.auth/${acc.role}.json` });
  });
}
