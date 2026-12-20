import { createHash } from 'node:crypto';
import { NextResponse } from 'next/server';
import type { Prisma } from '@prisma/client';
import { apiRoute, clientIp, type RouteContext } from '@/lib/api';
import { errors } from '@/lib/errors';
import { db } from '@/lib/db';
import { writeAudit } from '@/lib/audit';
import { getCurrentUser, requireUser } from '@/lib/session';
import { getCustomerStatement, statementRangeFromParams, statementToCsv } from '@/modules/sales/customer-statement';

export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Customer statement as CSV (UTF-8 with BOM, opens cleanly in Excel). Same query as the JSON view. Each export writes a
 * ReportExport row and an audit row with the SHA-256 of the delivered file. Needs payment.view or finance.view.
 */
export const GET = apiRoute<{ id: string }>(async (req, ctx: RouteContext<{ id: string }>, requestId) => {
  const actor = requireUser(await getCurrentUser());
  const { id } = await ctx.params;
  if (!UUID.test(id)) throw errors.validation('Invalid customer id');
  const sp = req.nextUrl.searchParams;
  const range = statementRangeFromParams(sp);
  const st = await getCustomerStatement(actor, id, range);
  const file = statementToCsv(st);
  const checksum = createHash('sha256').update(file).digest('hex');
  const filters = { from: sp.get('from') ?? null, to: sp.get('to') ?? null, customerId: id };
  await db.$transaction(async (tx) => {
    await tx.reportExport.create({
      data: { actorId: actor.id, reportType: 'customer_statement', format: 'csv', filters: filters as Prisma.InputJsonValue, rowCount: st.rows.length, checksum },
    });
    await writeAudit(tx, {
      actorId: actor.id,
      action: 'customer_statement.export',
      entityType: 'customer',
      entityId: id,
      after: { format: 'csv', rowCount: st.rows.length, checksum, reconciles: st.reconciles },
      ip: clientIp(req),
    });
  });
  const filename = `customer-statement-${id.slice(0, 8)}-${new Date().toISOString().slice(0, 10)}.csv`;
  return new NextResponse(new Uint8Array(file), {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Content-Length': String(file.length),
      'Cache-Control': 'private, no-store',
      'X-Report-Checksum-Sha256': checksum,
      'X-Request-Id': requestId,
    },
  });
});
