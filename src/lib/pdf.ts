import 'server-only';
import { chromium, type Browser } from 'playwright-core';

/**
 * Server-side HTML to PDF through headless Chromium (playwright-core, no bundled download at runtime).
 * One browser is cached per server process; each render uses its own page and is closed afterwards.
 */

const g = globalThis as unknown as { __snPdfBrowser?: Promise<Browser> };

function browser(): Promise<Browser> {
  if (!g.__snPdfBrowser) {
    g.__snPdfBrowser = chromium
      .launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] })
      .catch((e) => {
        g.__snPdfBrowser = undefined;
        throw e;
      });
  }
  return g.__snPdfBrowser;
}

export async function htmlToPdf(html: string): Promise<Buffer> {
  const b = await browser();
  const page = await b.newPage();
  try {
    await page.setContent(html, { waitUntil: 'load' });
    const bytes = await page.pdf({
      format: 'A4',
      printBackground: true,
      margin: { top: '0', right: '0', bottom: '0', left: '0' },
      preferCSSPageSize: true,
    });
    return Buffer.from(bytes);
  } finally {
    await page.close();
  }
}
