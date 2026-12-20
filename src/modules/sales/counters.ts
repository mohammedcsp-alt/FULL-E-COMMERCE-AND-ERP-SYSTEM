import 'server-only';
import { db } from '@/lib/db';
import { PERMISSIONS } from '@/lib/rbac';

/**
 * Sales navigation counters (V3.4 D-SAL-09). Every number is a live count of authoritative rows; nothing is hardcoded.
 * Each counter is computed only when the viewer holds the permission for its area, so counts never disclose data
 * the viewer cannot open. Definitions are documented in docs/v3.4-sales/SALES_ANALYTICS_DEFINITIONS.md.
 *
 * Counters are computed per request (the admin layout is dynamic), so they reflect the database on every navigation.
 */
export type SalesCounterKey = 'customersAwaitingApproval' | 'salesOrdersRequiringAction' | 'creditNotesAwaitingApproval' | 'backordersOpen';

export async function getSalesCounters(permissions: ReadonlySet<string>): Promise<Partial<Record<SalesCounterKey, number>>> {
  const out: Partial<Record<SalesCounterKey, number>> = {};
  const jobs: Array<Promise<void>> = [];
  if (permissions.has(PERMISSIONS.CUSTOMER_VIEW)) {
    jobs.push(
      db.user.count({ where: { userType: 'CUSTOMER', status: 'APPROVAL_PENDING' } }).then((n) => {
        out.customersAwaitingApproval = n;
      }),
    );
  }
  if (permissions.has(PERMISSIONS.ORDER_VIEW)) {
    // Orders needing a decision: held by administration, or with a cancellation request awaiting a decision.
    jobs.push(
      db.order.count({ where: { status: { in: ['ON_HOLD_LOCAL', 'CANCELLATION_REQUESTED'] } } }).then((n) => {
        out.salesOrdersRequiringAction = n;
      }),
    );
  }
  if (permissions.has(PERMISSIONS.APPROVAL_DECIDE)) {
    // Credit notes waiting for a checker (maker–checker queue).
    jobs.push(
      db.approvalRequest.count({ where: { status: 'PENDING', kind: 'CREDIT_NOTE_POST' } }).then((n) => {
        out.creditNotesAwaitingApproval = n;
      }),
    );
  }
  if (permissions.has(PERMISSIONS.BACKORDER_VIEW)) {
    // Open backorders (OPEN or PARTIALLY_ALLOCATED), the same set as backorders.OPEN_FOR_ALLOCATION.
    jobs.push(
      db.backorder.count({ where: { status: { in: ['OPEN', 'PARTIALLY_ALLOCATED'] } } }).then((n) => {
        out.backordersOpen = n;
      }),
    );
  }
  await Promise.all(jobs);
  return out;
}
