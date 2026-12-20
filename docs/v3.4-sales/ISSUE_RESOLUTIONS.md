# V3.4 issue resolutions: payments vs COD, customer statement, shipping balances

Rules are in `SALES_FINANCIAL_CONTROLS.md`. This file records what was wrong, why, and what changed.

## ISSUE A: customer payments do not reconcile with courier COD

**Symptom.** An order paid in full by the courier (COD collected) still showed an open balance on the customer side. If a
cash or bank payment was also recorded for the same order, the same money was counted twice.

**Root causes (three, all verified by reading the code paths):**

1. `openBalancesOfOrder` (`src/modules/sales/payments.ts`) subtracted only POSTED credit notes and active payment
   allocations. It never read `CourierShipment.codCollected`, so courier-collected COD never settled the invoice.
2. `recordPayment` had no check against the courier channel, so a CASH or BANK_TRANSFER payment could be recorded on an
   order whose COD had already been collected.
3. `recordCollection` (`src/modules/accounting/service.ts`) did not look at customer payments, and it did not take the
   order row lock that `recordPayment` takes. The two could interleave on one order.

**Decision (rule chosen).** Both channels are valid, but the same money is counted once per order. The first channel to
confirm an order's money wins; the second is refused with CONFLICT. Rationale: the approved design (D-SAL-07) keeps COD and
manual payments as distinct channels, and the plan says operators must not record the same money twice. A guard enforces
that instead of relying on discipline. Courier receivables stay in accounting and are not netted against the customer.

**Fix.**
- `openBalancesOfOrder` now subtracts `codCollected` and counts credit notes and allocations per order, not per
  revision. It also returns `unapplied` and `balance`. (`payments.ts`, function starts at line 35.)
- `recordPayment` refuses when the shipment has `codCollected` set (`payments.ts`, line 79).
- `recordCollection` locks the order row first, then the shipment, and refuses while RECORDED or REVERSAL_PENDING payments
  exist on the order (`service.ts`, lines 119–137). Replay by idempotency key is unchanged.

**Defect found in the same area (second cause of wrong balances).** Credit notes and allocations were matched to the
current invoice revision only. A payment allocated to revision 1, followed by a goods revision (revision 2), was dropped
from the balance. Fixed by counting per order.

**Tests.** `tests/integration/sales-v34-reconciliation.test.ts`: guard both ways, replay, statement reconciliation across
invoice, partial payment, pending and approved reversal, and a posted credit note. Not run (lead runs tests).

## ISSUE B: consolidated customer account statement

**Missing before.** The statement was per order only (`SALES_IMPLEMENTATION_PLAN.md` limitation). Credit notes did not appear
in any customer view.

**Built.**
- `src/modules/sales/customer-statement.ts`: `getCustomerStatement` (opening balance, ledger rows with running balance,
  closing balance, authoritative balance and reconciliation check, warnings) and `statementToCsv` (UTF-8 BOM, formula
  injection protected).
- JSON: `src/app/api/v1/sales/customers/[id]/statement/route.ts`.
- CSV: `src/app/api/v1/sales/customers/[id]/statement/export/route.ts` (writes `ReportExport` and audit rows).
- Admin page with date filter, summary, reconciliation badge and invoice links:
  `src/app/admin/sales/customers/[id]/statement/page.tsx`.
- Print page: `src/app/(print)/admin/sales/customers/[id]/statement/print/page.tsx`.
- Reaching it: the customer detail page (`/admin/customers/[id]`) has a "Customer statement" link in its top bar.
- Permission: `payment.view` OR `finance.view`.

**Tests.** `tests/integration/sales-v34-statement.test.ts`: opening balance and window arithmetic, running balance,
CSV BOM and columns, date parsing (Baghdad days, invalid, inverted), permission and not-found.

## V34-12: shipping balances

**Missing before.** Per-courier figures existed on `/accounting/couriers/[id]` (one courier at a time) and in reports, but
there was no cross-courier balance view, no settlement history, and no reconciliation checks.

**Built.**
- `src/modules/accounting/shipping-balances.ts`: `getShippingBalances` (read-only). Per courier: shipments, rejected and
  returned counts, customer fees, expected COD, collected COD, COD awaiting confirmation, COD not collectable, courier due,
  transfers and allocations, unallocated transfers, merchant outstanding, fees deducted from COD, fees payable separately,
  rejected/returned fees, fee payments, fees outstanding, net position. Settlement history and seven reconciliation checks.
- Page: `src/app/accounting/shipping-balances/page.tsx` (`finance.view`). Linked from the accounting menu
  (`src/app/accounting/AccountingNav.tsx`).

**Decision.** Balances are all-time. The date range only filters the history, because a transfer received in one period
can settle a shipment from another.

**Not done (by design).** No new money-moving action was added. Return fee is not charged (it is not in any approved
path). Maker–checker for adjustments and reversals is handled by V34-15, not here.

**Tests.** `tests/integration/sales-v34-reconciliation.test.ts` (totals equal shipment and courier sums; unallocated
transfer as outstanding). Not run.

## Changed existing files (for review)

| File | Change |
|---|---|
| `src/modules/sales/payments.ts` | `openBalancesOfOrder` (per-order counting, COD, unapplied); COD guard in `recordPayment`; `orderBalance` returns `codCollected`, `unapplied`, `balance` |
| `src/modules/accounting/service.ts` | `recordCollection`: order lock, payment guard |
| `src/app/admin/customers/[id]/page.tsx` | one link to the statement in the top bar |
| `src/app/accounting/AccountingNav.tsx` | one nav item for Shipping balances |
| `src/modules/sales/analytics.ts` (untracked, another agent in progress) | `openBalanceOfCustomer` sums `balance` (open − unapplied credit) instead of `open`, so analytics matches the statement. One line, line 120 |

Other agents are editing `service.ts`, `approvals.ts`, `payments.ts` and `analytics.ts` in the same working tree; those edits are
theirs and were not reverted.

## Not verified

- No test run (the lead runs vitest). `npx tsc --noEmit` exits 0 for the whole project, tests included.
- No browser check of the new pages. No Playwright test added.
- Behaviour on production-sized data (the statement loads all of one customer's rows; shipping balances caps at 50,000
  shipments and says so).
