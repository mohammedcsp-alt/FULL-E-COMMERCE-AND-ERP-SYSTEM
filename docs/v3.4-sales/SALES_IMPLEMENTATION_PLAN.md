# B2B-STORE V3.4 — Integrated Sales Management System: implementation plan and queue

Status legend: DONE (evidence recorded) · PARTIAL · TODO · BLOCKED.
Last updated: 2026-12-20 (delivery notes committed `6cdb2f0`). Baseline audit: `docs/sales-audit/SALES_MODULE_CURRENT_STATE.md` (commit `dcf1303`, 61%).

## Approved decisions (not re-opened)
D-SAL-01 consolidate Sales under one group · D-SAL-02 quotations (7-day default validity, customer price tier, historical price snapshots, no reservation/posting, revalidation on conversion) · D-SAL-03 backorders (no negative stock, no reservation of absent stock, partial fulfilment with consent, allocation only when stock appears) · D-SAL-04 delivery notes independent of invoices and delivery records · D-SAL-05 credit notes independent, linked to original invoice, finalized invoices preserved · D-SAL-06 returns (request, approval, physical receipt, inspection before restock, no duplicate restock) · D-SAL-07 COD preserved, manual cash/verified bank transfer allowed, no online gateway · D-SAL-08 analytics on authoritative data · D-SAL-09 counters from real records · D-SAL-10 maker–checker for sensitive financial operations.

## Task queue

| ID | Task | Status | Evidence / remaining |
|---|---|---|---|
| V34-01 | Recover state; baseline audit | DONE | Audit committed `dcf1303`. Working tree was clean before the change. |
| V34-02 | Database backup before change | DONE | `storage/backups/pre-v3.4-20261220-1451.dump` (gitignored). |
| V34-03 | Sales navigation group, exact 12-item order, bilingual, permission-filtered | PARTIAL | `src/app/admin/layout.tsx` (`SALES_GROUP`), `src/app/globals.css`. Type check exit 0. Browser check not yet done. Items with no page are disabled (no placeholder pages). Existing links point to `/admin/customers`, `/admin/reports`, `/admin/orders`, `/accounting/shipments`, `/accounting/couriers`. |
| V34-04 | Dynamic counters from real records | PARTIAL | `src/modules/sales/counters.ts`: customers awaiting approval, orders needing action, credit notes awaiting approval (computed per request). Backorder, return and payment counters pending their modules. |
| V34-05 | SAL-03 Quotations | PARTIAL | Commit `3dac060`. Model, numbering, state machine, 7-day validity, conversion with PRICE_CHANGED/STOCK_CHANGED revalidation, duplicate, print. 10 integration tests pass. Line discounts NOT implemented (see limitations). |
| V34-06 | SAL-05 Delivery Notes | DONE | Commit `6cdb2f0`. Quantities only (no prices), capped to latest ISSUED invoice minus issued notes, order row lock, cancel with reason (releases quantity), print counter + audit. Permissions `delivery_note.view/manage` (ORDER_OPERATOR, PACKER, MANAGER). 6 integration tests pass. Notes do not gate handover (optional document). |
| V34-07 | SAL-06 Invoice list, detail, print (A4/A5, ar/en) | DONE | List, detail, print (A4/A5, ar/en/bi) with printCount + audit. 6 integration tests pass. Invoice-issue permission enforcement (audit F2) still open. |
| V34-08 | SAL-07 Returns lifecycle, physical receipt, inspection, restock | DONE | Commit `e5c50b4`. REQUESTED→APPROVED (second person)→RECEIVED→CLOSED. Restock only for GOOD lines, once per line (RETURN_RESTOCK movement). DAMAGED are scrapped. Credit note draft from received quantities (link unique). 7 integration tests pass. Known: receipt is one-shot per return (no partial receipts over time); credit-note link is a conditional update after drafting, so a concurrent second draft leaves an unlinked draft (see limitations). |
| V34-09 | SAL-08 Credit notes | PARTIAL | Commit `eb45293`. Draft/submit/approve/post/reject, caps per line and per invoice, 8 integration tests pass. Missing: print view and customer statement integration. Not linked to returns yet (returns not built). |
| V34-10 | SAL-09 Payments: manual cash, bank transfer, allocation, receipts | DONE | Commit `797d89c`. Cash and bank transfer (reference required), allocation to ISSUED invoices capped at open balance, unallocated remainder as credit. Reversal is maker–checker (PAYMENT_REVERSAL): money counts until approved. 4 tests pass. Courier COD is not netted here (see limitations). |
| V34-11 | SAL-10 Delivery records completion (outcomes) | DONE | Commit `e25c566`. Courier outcome recorded once from HANDED_OVER (DELIVERED_REPORTED / PARTIALLY_REJECTED / REJECTED / RETURNED). REJECTED now blocks COD collection like RETURNED. Moves no stock or money. 3 tests pass. Goods that come back go through a Sales Return. |
| V34-12 | SAL-11 Shipping balances completion | TODO | Existing pages reused. |
| V34-13 | SAL-12 Backorders | TODO | Needs allocation concurrency design. |
| V34-14 | SAL-02 Analytics (KPIs, charts, export) | TODO | No chart library today; choose one. |
| V34-15 | Maker–checker (D-SAL-10) | PARTIAL | `approvals.ts`: atomic decide, maker cannot decide, one request per subject. Used by credit notes only. Discounts >10%, invoice cancel, balance adjustments, payment reversal not yet routed through it. |
| V34-16 | Automated tests (unit, integration, E2E) | PARTIAL | Full vitest run on 2026-12-20: 45 files, 363 tests passing. Playwright E2E not yet run for V3.4. |
| V34-17 | Browser and responsive verification (1920/1440/1024/768/390, ar/en) | TODO | — |
| V34-18 | Production build, local commits, final launch | TODO | — |

## Resume instructions
1. `git log --oneline dcf1303^..HEAD` shows the V3.4 commits.
2. Start the dev server with `npm run dev` (port 3200, B2B-STORE only) and Postgres container `b2b-store-postgres` (127.0.0.1:5440). Never touch WMS (port 3100).
3. Remaining in dependency order: V34-08 returns (uses FinancialAdjustment/inventory services and the maker–checker), V34-11 delivery record outcomes, V34-10 payments, V34-12 shipping balances, V34-13 backorders (allocation concurrency design first), V34-14 analytics (choose a chart library; document formulas in `SALES_ANALYTICS_DEFINITIONS.md`), V34-15 extend maker–checker, V34-17 Playwright and browser/responsive checks, then V34-18 build and launch.
4. Required documentation in `docs/v3.4-sales/` not yet written: APPROVED_SALES_DECISIONS, SALES_ARCHITECTURE, SALES_COMPLETION_MATRIX, SALES_WORKFLOWS, SALES_DATABASE_CHANGES, SALES_API_REFERENCE, SALES_PERMISSIONS_MATRIX, SALES_FINANCIAL_CONTROLS, SALES_ANALYTICS_DEFINITIONS, SALES_TEST_REPORT, SALES_VISUAL_REVIEW, SALES_KNOWN_LIMITATIONS, SALES_FINAL_DELIVERY_REPORT.

## Known limitations so far
- Customer payments do not net courier COD collections; operators must not record the same money twice (COD comes from courier reports).
- Customer statement is per order (no customer-level statement yet).
- Returns: one-shot receipt per return; credit-note link is set after drafting (rare duplicate draft possible under concurrent requests).
- The Prisma client is currently STALE: the `Order.receipts` relation rename was made after the last successful `prisma generate` (generate is blocked by a running B2B-STORE dev server holding the query-engine DLL). Regenerate before any new schema work.
- Quotation line discounts are not implemented.
- Delivery notes do not gate handover; they are optional dispatch documents.
- Credit notes do not yet appear in a customer statement.
