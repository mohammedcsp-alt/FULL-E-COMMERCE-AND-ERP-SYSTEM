# Phase Progress

| Phase | Name | Status | Evidence |
|---|---|---|---|
| 01 | Source audit and comparison | Done | MODULE_COMPARISON_MATRIX.md |
| 02 | New project creation and architecture | Done (base = SupplyNest, D-01) | Typecheck, 443 tests, build green |
| 03 | Database consolidation and migrations | Partial | Migrations applied; restore not verified |
| 04 | Shared authentication and permissions | Not started (staff MFA gap) | P04-staff-mfa |
| 05 | Unified products, pricing, customers, inventory | Partial | Barcodes done; dimensions/tags/UI missing |
| 06 | Storefront and customer-interface integration | Inherited, not re-verified in browser | Routes return 200 |
| 07 | Sales-order integration | Inherited, covered by integration tests | Existing suite |
| 08 | Picking, counting, invoicing, fulfillment | Partial | Stock counts missing; parcel labels missing |
| 09 | Purchasing and supplier management | Partial | Verify P09-purchasing-verify |
| 10 | Courier, delivery and returns | Inherited, covered by integration tests | Existing suite |
| 11 | Finance and accounting | Partial | Inherited; no general-ledger verification |
| 12 | Unified administrative UI | Inherited | Not browser-verified |
| 13 | Consolidated verification | Not started | E2E not re-run |
| 14 | Final local launch | In progress | Dev server on 3300 |

Detailed task status: `MASTER_TASK_QUEUE.json`. Resume point: `EXECUTION_STATE.json` → `nextExecutableTask`.

## CUST-GRID — Customers module (2026-12-22)
- Status: complete with three owner-decision blockers (price slider definition, staff-created credentials flow, category management screen).
- Migration `20261222120000_customer_grid`; live DB matches schema (drift check: none).
- Verification: tsc 0, eslint 0, vitest unit 23 files passed, customer-grid unit tests 17 passed, browser smoke 20/20 with 0 console errors.
- Working page: http://127.0.0.1:3300/admin/customers

## SO-PRICING — Sales Orders completion (2026-12-23)
- Status: complete for the 03-Sales-Orders requirements, with the limitations listed below.
- Migration `20261223220000_sales_order_pricing` (additive, applied to dev and test databases).
- Shipping: manual orders use the same `resolveShippingFee` service as storefront checkout. A missing rate is marked `shippingPending` and blocks issue; it is never treated as zero cost. The fee and its source (governorate, area, time) are stored as `shippingSnapshot`.
- Discounts: per-line and order-level, percent or fixed amount. Above 10% needs an approved DISCOUNT_OVERRIDE (maker-checker, same approvals service as quotations). Issue re-checks prices, discounts and shipping.
- Handover invoices: discounts are now applied (previously invoices used gross unit price × qty). Partial acceptance prorates the net amount. Legacy lines without discounts produce the same totals.
- Storefront convergence: storefront and manual orders share `insertOrderInTx`; a storefront order appears once in the sales list with one reservation set and one fulfilment job.
- Verification: tsc 0; vitest 78 files / 579 tests; next build 0; browser smoke 10/10, 0 console errors; read-only DB integrity clean.
- Working page: http://127.0.0.1:3300/admin/sales/orders
- Limitations: below-cost restriction not enforceable (no cost data); shipping rates are placeholder seed data; email deferred; shipping-cost bearer policy not documented (customer pays, as in the storefront).

## SO-IMPORT — Import Items for sales orders (2026-12-23)
- Status: complete. Button "استيراد العناصر / Import Items" sits in the Products section of the draft editor.
- Reuses `parseTable` (CSV and XLSX) from `src/modules/imports/table.ts`. New header aliases: PRODUCT_NAME, UNIT_PRICE, DISCOUNT, NOTE.
- Routes: `POST /api/v1/sales/orders/imports/preview` (multipart; the upload guard allows `/imports/` paths only) and `GET /api/v1/sales/orders/imports/template` (XLSX).
- Preview is read-only. Confirm fills the draft form; the draft save re-validates prices, discount limits and stock.
- Verification: tsc 0; vitest 79 files / 587 tests; next build 0; browser import smoke OK, 0 console errors.
- Working page: http://127.0.0.1:3300/admin/sales/orders

## DN-UPDATE — Delivery Notifications (2026-12-23)
- Status: implemented and verified locally; committed locally; NOT pushed.
- Register, create (manual or pre-filled from an eligible order), detail, edit (draft only), print, PDF and Excel export, cancel (issued), archive/restore.
- Workflow: DRAFT -> PREPARATION -> COUNTING_PENDING -> COUNTING -> ISSUED. No backward moves. Issue needs all counted quantities, a non-zero total, and a reason if any line is partial.
- Migrations: 20261223224900_delivery_note_status_values and 20261223230000_delivery_notifications (both applied).
- Verification: tsc 0; vitest 79 files / 594 tests passed; next build 0; browser smoke 10/10 OK, 0 console errors (after the login rate-limit window reset; the limit was not bypassed).
- Working page: http://127.0.0.1:3300/admin/sales/delivery-notes
- Limitations: see EXECUTION_STATE.json deliveryNotificationsVerified.limitations.

## DN-INTEGRATIONS — Delivery Notifications completion (2026-12-23)
- Related operational records shown read-only with links: fulfilment job and parcels (barcodes), courier shipment and tracking note, sales returns, invoice references.
- Full and partial coverage per order (NONE / PARTIAL / FULL) from issued notes.
- Analytics: sales analytics includes delivery operations (notes by status, orders fully and partially delivered); the analytics page shows three KPIs.
- Dark theme: dark token set and a light/dark toggle (cookie-based, server-rendered).
- Verification: tsc 0; vitest 80 files / 599 tests; next build 0; browser 16/16 on the isolated test environment (port 3310, test DB), 0 console errors.
- Blocked dependency: delivery manifests (no module in this repository). Tracked as DN-MANIFEST-LINK.
- Working page: http://127.0.0.1:3300/admin/sales/delivery-notes
