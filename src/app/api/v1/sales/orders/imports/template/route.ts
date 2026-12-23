import { NextResponse } from 'next/server';
import { apiRoute } from '@/lib/api';
import { getCurrentUser, requirePermission } from '@/lib/session';
import { PERMISSIONS } from '@/lib/rbac';
import { salesOrderImportTemplate } from '@/modules/sales/sales-order-import';

export const dynamic = 'force-dynamic';

/** Downloadable Excel template: SKU, PRODUCT_NAME, QTY, UNIT_PRICE, DISCOUNT, NOTE. */
export const GET = apiRoute(async () => {
  requirePermission(await getCurrentUser(), PERMISSIONS.ORDER_EDIT_ADMIN);
  const body = await salesOrderImportTemplate();
  return new NextResponse(new Uint8Array(body), {
    headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': 'attachment; filename="sales-order-lines-template.xlsx"',
      'Cache-Control': 'private, no-store',
    },
  });
});
