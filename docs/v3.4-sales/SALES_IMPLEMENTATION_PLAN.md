# B2B-STORE V3.4 — Integrated Sales Management System: implementation plan and queue

Status legend: DONE (evidence recorded) · PARTIAL · TODO · BLOCKED.
Last updated: 2026-12-20. Baseline audit: `docs/sales-audit/SALES_MODULE_CURRENT_STATE.md` (commit `dcf1303`, 61%).

## Approved decisions (not re-opened)
D-SAL-01 consolidate Sales under one group · D-SAL-02 quotations (7-day default validity, customer price tier, historical price snapshots, no reservation/posting, revalidation on conversion) · D-SAL-03 backorders (no negative stock, no reservation of absent stock, partial fulfilment with consent, allocation only when stock appears) · D-SAL-04 delivery notes independent of invoices and delivery records · D-SAL-05 credit notes independent, linked to original invoice, finalized invoices preserved · D-SAL-06 returns (request, approval, physical receipt, inspection before restock, no duplicate restock) · D-SAL-07 COD preserved, manual cash/verified bank transfer allowed, no online gateway · D-SAL-08 analytics on authoritative data · D-SAL-09 counters from real records · D-SAL-10 maker–checker for sensitive financial operations.

## Task queue

| ID | Task | Status | Evidence / remaining |
|---|---|---|---|
| V34-01 | Recover state; baseline audit | DONE | Audit committed `dcf1303`. Working tree was clean before the change. |
| V34-02 | Database backup before change | DONE | `storage/backups/pre-v3.4-20261220-1451.dump` (gitignored). |
| V34-03 | Sales navigation group, exact 12-item order, bilingual, permission-filtered | PARTIAL | `src/app/admin/layout.tsx` (`SALES_GROUP`), `src/app/globals.css`. Type check exit 0. Browser check not yet done. Items with no page are disabled (no placeholder pages). Existing links point to `/admin/customers`, `/admin/reports`, `/admin/orders`, `/accounting/shipments`, `/accounting/couriers`. |
| V34-04 | Dynamic counters (customers awaiting approval, etc.) | TODO | Needs queries and refresh design. |
| V34-05 | SAL-03 Quotations (model, numbering, statuses, conversion, PDF) | TODO | — |
| V34-06 | SAL-05 Delivery Notes | TODO | — |
| V34-07 | SAL-06 Invoice list, detail, print (A4/A5, ar/en) | TODO | `printCount` unused today. `invoice.issue` unenforced today (audit F2). |
| V34-08 | SAL-07 Returns lifecycle, physical receipt, inspection, restock | TODO | Audit F3: delivery statuses never written. Audit F1: adjustments self-approved. |
| V34-09 | SAL-08 Credit notes | TODO | Depends on V34-08 and maker–checker. |
| V34-10 | SAL-09 Payments: manual cash, bank transfer, allocation, receipts | TODO | — |
| V34-11 | SAL-10 Delivery records completion (outcomes) | TODO | Depends on V34-08. |
| V34-12 | SAL-11 Shipping balances completion | TODO | Existing pages reused. |
| V34-13 | SAL-12 Backorders | TODO | Needs allocation concurrency design. |
| V34-14 | SAL-02 Analytics (KPIs, charts, export) | TODO | No chart library today; choose one. |
| V34-15 | Maker–checker (D-SAL-10) | TODO | Server-side enforcement, separation of duties. |
| V34-16 | Automated tests (unit, integration, E2E) for all of the above | TODO | Last recorded full runs were on 2026-11-16 and are not current. |
| V34-17 | Browser and responsive verification (1920/1440/1024/768/390, ar/en) | TODO | — |
| V34-18 | Production build, local commits, final launch | TODO | — |

## Resume instructions
1. `git log --oneline -3` should show the V3.4 commits after `dcf1303`.
2. Start the dev server with `npm run dev` (port 3200) and the Postgres container `b2b-store-postgres` (127.0.0.1:5440).
3. Continue from the first TODO item in the table, in dependency order: V34-04, V34-07, V34-05, V34-06, V34-08, V34-15, V34-09, V34-10, V34-11, V34-12, V34-13, V34-14, then V34-16 to V34-18.
