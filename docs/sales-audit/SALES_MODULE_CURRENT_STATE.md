# Sales Module — Current State Audit (read-only)

- Audit date: 2026-12-20
- Repository: `B2B-STORE`, HEAD `061dd90` (branch state as found; no commits made)
- Scope: the 12 Sales submodules in the reference screenshot (SAL-01 to SAL-12)
- Method: static inspection of source, Prisma schema, RBAC, routes, tests, and the approved specification (`B2B_Store_Claude_Execution_Plan_V3_2.docx`, V3.0 with V3.1 and V3.2 annexes), plus the project's own status documents.
- Not done in this audit: no test run (the suites write to the test database, which this assignment forbids), no browser run, no database access, no WMS access, no GitHub push, no source or schema changes.

---

## 0. Reference

The screenshot is the sidebar group **المبيعات (Sales)** with 12 entries in the order of the assignment table. Two entries show badges: **Returns = 14** and **Backorders = 39**. No counter in this codebase produces those numbers, and the admin navigation renders no badges (`src/app/admin/layout.tsx`). The screenshot also shows a **المشتريات (Purchases)** group. It is outside the 12-item scope. The schema has no supplier or purchase-order model, so that group has no backing in this project.

---

## 1. Where the functionality actually lives

The project has no Sales module and no Sales navigation group. Sales-adjacent functions are spread across four areas:

| Area | Navigation (verified in code) | Routes |
|---|---|---|
| Admin sidebar, group **Operations** | `src/app/admin/layout.tsx` lines 20–29 | `/admin/orders`, `/admin/reservations`, `/admin/inventory`, `/admin/shipping` |
| Admin sidebar, group **Customers** | same file, line 45 | `/admin/customers` (label "Customers & approvals") |
| Admin sidebar, group **Content** | same file, lines 52–53 | `/admin/reports` (label "Reports") |
| Top header, role-gated (`showFinance`, `showFulfillment`) | `src/app/layout.tsx` lines 184–185 | `/accounting/*`, `/fulfillment/*` |

Accounting and Fulfillment are **not** in the admin sidebar. They are reached from the top header only, and the project's own `ARCHITECTURE.md` (line 31) labels accounting as **temporary**.

Customer-facing: `/orders`, `/orders/[id]`, `/checkout`, `/cart`, `/bulk-order`, `/quick-order`, `/account/*`.

---

## 2. Approved-specification baseline

Searched the approved V3.0/V3.1/V3.2 specification for every Sales term (quotation, عرض سعر, delivery note, إشعار تسليم, credit note, إشعار دائن, backorder, مؤجل/بانتظار التوريد, customer payment, shipping balance, analytics). Findings:

- **Not in any approved text:** quotations, delivery notes, credit notes (as a separate document), backorders, purchasing/suppliers, Sales Analytics dashboards.
- **Explicitly excluded:** V3.0 line 1200 — no promotions, offers, or taxes in V1 unless specifically approved. V3.2 §20.2 — general ledger, payroll, taxes, profit and loss, and cost of goods are out of scope.
- **Approved and relevant (V3.2 §20.2):** invoices (one per order, unique number, printing, correction log without deleting history); customer delivery fees; courier files and agreements; collection with statuses (expected, collected, transferred, received, reconciled, with no automatic equality); returns (partial or full rejection, later return, settlement entries linked to the original event); reports by courier, customer, order, invoice, area, and period with Excel/PDF export.
- **Approved separation (V3.2, ACC-02):** the internal preparation document must stay separate from the sales invoice; no final invoice may be issued for quantities not yet confirmed; corrections are recorded as a corrective issue or settlement entry, never a silent edit.
- **Business rule in code:** checkout refuses lines with insufficient stock (`src/modules/commerce/quote.ts` line 115, `INSUFFICIENT_STOCK`). No backorder path exists, and nothing in the approved text asks for one.

---

## 3. Completion matrix

Status key used: the 8 statuses requested in the assignment. "Verified" means covered by an automated test that passed in a recorded run. The last recorded full runs were **2026-11-16** (vitest 241/241 across 31 files; Playwright E2E 112/112; `EXECUTION_STATE.json`, queue items R-02/R-03) and **2026-11-18** (140 integration tests passed, `docs/testing/ADMIN_MODULE_INVENTORY.md`). None of these were re-run in this audit.

| ID | Submodule | Status | Completion |
|---|---|---|---|
| SAL-01 | Customers | IMPLEMENTED UNDER ANOTHER MODULE | 100% |
| SAL-02 | Sales Analytics | PARTIALLY IMPLEMENTED | 83% |
| SAL-03 | Quotations | MISSING — OUTSIDE PREVIOUSLY APPROVED SCOPE | 8% |
| SAL-04 | Sales Orders | IMPLEMENTED UNDER ANOTHER MODULE | 100% |
| SAL-05 | Delivery Notes | MISSING | 0% |
| SAL-06 | Sales Invoices | PARTIALLY IMPLEMENTED | 75% |
| SAL-07 | Sales Returns | PARTIALLY IMPLEMENTED | 83% |
| SAL-08 | Credit Notes | MISSING — OUTSIDE PREVIOUSLY APPROVED SCOPE (correction revisions exist) | 25% |
| SAL-09 | Customer Payments | PARTIALLY IMPLEMENTED | 75% |
| SAL-10 | Delivery Records | PARTIALLY IMPLEMENTED | 83% |
| SAL-11 | Shipping Balances | IMPLEMENTED UNDER ANOTHER MODULE | 100% |
| SAL-12 | Backorders | MISSING — OUTSIDE PREVIOUSLY APPROVED SCOPE | 0% |

**Overall: 61%** (732 / 1200 points). Calculation in §4.

Note on the labels: no submodule meets "COMPLETE AND VERIFIED" in the strict sense. SAL-01, SAL-04, and SAL-11 are fully present and covered by automated tests, but they live under other module names, so they are classified "under another module."

---

## 4. Completion method

Each submodule is scored against six facets. Each facet is 1 (present), 0.5 (partial), or 0 (absent). Completion = sum ÷ 6.

- **UI** — a page the user can reach.
- **API** — an endpoint that serves the function.
- **DB** — a model or field that stores it.
- **Logic** — business rules implemented in a service.
- **Perm** — the function is permission-checked on the server.
- **Tests** — an automated test that exercises it.

This measures coverage against the reference definition of each submodule. It is not a measure of commercial completeness. Scores are shown per submodule below with the reason for every partial.

| ID | UI | API | DB | Logic | Perm | Tests | Sum | % |
|---|---|---|---|---|---|---|---|---|
| SAL-01 | 1 | 1 | 1 | 1 | 1 | 1 | 6 | 100 |
| SAL-02 | 0.5 | 1 | 1 | 0.5 | 1 | 1 | 5 | 83 |
| SAL-03 | 0 | 0 | 0 | 0.5 | 0 | 0 | 0.5 | 8 |
| SAL-04 | 1 | 1 | 1 | 1 | 1 | 1 | 6 | 100 |
| SAL-05 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| SAL-06 | 0.5 | 0.5 | 1 | 1 | 0.5 | 1 | 4.5 | 75 |
| SAL-07 | 0.5 | 1 | 1 | 1 | 0.5 | 1 | 5 | 83 |
| SAL-08 | 0 | 0 | 0 | 0.5 | 0.5 | 0.5 | 1.5 | 25 |
| SAL-09 | 0.5 | 1 | 0.5 | 0.5 | 1 | 1 | 4.5 | 75 |
| SAL-10 | 1 | 1 | 1 | 0.5 | 1 | 0.5 | 5 | 83 |
| SAL-11 | 1 | 1 | 1 | 1 | 1 | 1 | 6 | 100 |
| SAL-12 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| **Total** | | | | | | | **61.0 / 72 facet-points** | **61%** |

Total points: 6+5+0.5+6+0+4.5+5+1.5+4.5+5+6+0 = 44 of 72 facet-points = 61.1%, or 732/1200 when each submodule is weighted at 100. Both give 61%.

---

## 5. Per-submodule detail

### SAL-01 Customers (العملاء) — IMPLEMENTED UNDER ANOTHER MODULE — 100%

- **Current status:** present under Admin → Customers, labelled "Customers & approvals" / "العملاء والموافقات". Covers registration review, approve, reject, suspend, reactivate, and price levels.
- **Page URLs:** `/admin/customers`, `/admin/customers/[id]`.
- **Source:** `src/app/admin/customers/page.tsx`, `src/app/admin/customers/[id]/page.tsx`, `src/modules/identity/*`, `src/modules/commerce/*` (price levels).
- **DB models:** `User`, `CustomerProfile`, `AccountStatusHistory`, `PriceLevel`, `CustomerPriceAssignment`, `TierPrice`.
- **API:** `/api/v1/admin/customers`, `…/[id]`, `…/[id]/approve`, `…/reject`, `…/suspend`, `…/reactivate`, `…/price-level`, `/api/v1/admin/price-levels`.
- **Available:** customer list and detail, approval workflow, price-level assignment, suspension, audit trail (`AccountStatusHistory`).
- **Missing:** no customer receivable balance, statement, or credit limit. These are not in the approved text, so they need a decision if a Sales customer view requires them.
- **Test evidence:** `tests/integration/identity-and-prices.test.ts`, `tests/integration/admin-concurrency.test.ts`; UI captures exist in `docs/ui-review/auth-manager-admin_customers__*.png`.
- **Recommended action:** navigation only. Do not rebuild. Offer a Sales group link (see §6-B).

### SAL-02 Sales Analytics (التحليلات) — PARTIALLY IMPLEMENTED — 83%

- **Current status:** tabular reports exist. No analytics view, KPI series, or charts.
- **Page URLs:** `/admin/reports` (8 types: orders, customers, products, inventory, imports, prices, reservations, shipping); `/accounting/reports` (4 views: couriers, customers, shipments, periods); `/admin` dashboard KPIs (orders today and total, pending approvals, active customers, reservations in review, rejected imports, open inventory alerts).
- **Source:** `src/modules/admin/reports.ts`, `src/modules/admin/constants.ts` (line 8), `src/modules/accounting/views.ts`, `src/app/admin/reports/page.tsx`, `src/app/accounting/reports/page.tsx`, `src/app/admin/page.tsx`.
- **DB models:** none of its own; computed from order, shipment, and adjustment tables.
- **API:** `/api/v1/admin/reports/[type]`, `…/[type]/export`; `/api/v1/accounting/reports`.
- **Available:** row-level exports (XLSX and CSV, recorded by user and checksum), period filters (Baghdad day), per-courier and per-customer totals kept separate.
- **Missing:** no charts (`package.json` has no charting library); no revenue, period-trend, or top-customer KPIs; accounting totals are deliberately not combined (approved, V3.2 §20.2).
- **Test evidence:** `tests/e2e/api-reports.spec.ts`; `tests/integration/req-http.test.ts`, `req-ops.test.ts`; accounting report UI in `tests/e2e/ui-fulfillment-accounting.spec.ts`.
- **Recommended action:** navigation reorganization for what exists. Analytics KPIs or charts need a business decision (§7, item 8) before build.

### SAL-03 Quotations (عروض الأسعار) — MISSING — OUTSIDE PREVIOUSLY APPROVED SCOPE — 8%

- **Current status:** no quotation entity, number series, screen, or endpoint.
- **Adjacent code (not a quotation):** `src/modules/commerce/quote.ts` `buildQuote` and `/api/v1/checkout/quote` — a checkout price, stock, and delivery-fee confirmation with a quote hash. It is transient and is consumed by `/api/v1/orders`. It is a reusable pricing engine, not a sales document.
- **DB / API / UI / tests:** none.
- **Recommended action:** new development, only after approval (§7, item 2). The existing `buildQuote` can be reused for pricing.

### SAL-04 Sales Orders (أوامر البيع) — IMPLEMENTED UNDER ANOTHER MODULE — 100%

- **Current status:** present as **Orders (الطلبات)** under Admin → Operations, and as customer order history.
- **Page URLs:** `/admin/orders`, `/admin/orders/[id]`; `/orders`, `/orders/[id]`; `/checkout`, `/cart`, `/bulk-order`, `/quick-order`.
- **Source:** `src/modules/commerce/orders.ts`, `checkout.ts`, `quote.ts`, `cart.ts`; `src/modules/admin/orders.ts`; `src/app/admin/orders/*`; `src/app/orders/*`.
- **DB models:** `Order`, `OrderItem`, `OrderEvent`, `CancellationRequest`, `MergeProposal`, `MergeProposalOrder`, `IdempotencyRecord`, `BulkOrderUpload`.
- **API:** `/api/v1/orders` (create), `…/[id]`, `…/[id]/cancel-request`, `…/[id]/reorder`, `…/merge-proposals`, `…/merge-proposals/[id]/respond`; `/api/v1/admin/orders`, `…/[id]`, `…/[id]/hold`, `…/[id]/lock-prep`, `…/[id]/cancellation`.
- **Available:** checkout with quote consent, idempotent order creation, cancellation request and approval, reorder, merge suggestions, admin hold and preparation lock, invoice list on the admin order page.
- **Missing:** edit and merge UI not exercised in a browser (`IMPLEMENTATION_STATUS.md`). No backorder or awaiting-supply order state (see SAL-12).
- **Test evidence:** `tests/integration/req-orders.test.ts`, `checkout-and-inventory.test.ts`; `tests/e2e/ui-admin-orders.spec.ts`, `ui-orders.spec.ts`; captures `docs/ui-review/auth-manager-admin_orders__*.png`.
- **Recommended action:** navigation only.

### SAL-05 Delivery Notes (إشعارات التسليم) — MISSING — 0%

- **Current status:** no delivery-note entity, number, screen, or print document for the customer or courier.
- **Adjacent (must not be relabeled as a delivery note):** the internal preparation document at `/fulfillment/jobs/[id]/print` (`src/app/fulfillment/jobs/[id]/print/page.tsx`). Its header reads "Internal preparation document — not a sales invoice", and it shows no prices. A print counter is kept on the fulfillment job (`/api/v1/fulfillment/jobs/[id]/print`). The approved V3.2 text requires this document to stay separate from invoices.
- **Also:** `Package` model with `tracking_code`; the courier tracking note is free text (`src/app/fulfillment/jobs/[id]/page.tsx` line 352).
- **Recommended action:** new development after approval (§7, item 4). The fulfillment print route is a reusable base.

### SAL-06 Sales Invoices (الفواتير) — PARTIALLY IMPLEMENTED — 75%

- **Current status:** invoices are issued and revised correctly in the backend. No dedicated invoice screen, print, or customer view.
- **Page URLs:** none dedicated. The list appears inside `/admin/orders/[id]` ("الفواتير", lines ~230–240), showing number and status only.
- **Source:** `src/modules/accounting/shipments.ts` (`nextInvoiceNumber`, `issueInvoiceRevision`, invoice created in `createShipmentForHandover`); `src/modules/accounting/service.ts` (revisions on goods adjustments, lines ~177–231); `src/modules/fulfillment/service.ts` (handover).
- **DB models:** `SalesInvoice` (table `sales_invoices`; unique invoice number; `revision` with `@@unique([orderId, revision])`; `status` ISSUED or SUPERSEDED; `lines` JSON; `printCount`). Sequence `sales_invoice_seq`.
- **API:** invoice data is returned only inside `/api/v1/admin/orders/[id]`. No invoice endpoint.
- **Available:** invoice issued at handover; each goods-changing adjustment (REJECTION_PARTIAL, REJECTION_FULL, RETURN) issues a new revision and supersedes the previous one; history is kept.
- **Missing:** invoice list, detail, and print pages; `printCount` is never incremented (grep: schema only); no customer-facing invoice; permission `invoice.issue` is defined (`src/lib/rbac.ts` lines 47, 105) but **never checked** in code.
- **Test evidence:** `tests/integration/req-accounting.test.ts` (lines ~66–94), `tests/integration/fulfillment-and-accounting.test.ts` (lines 123, 206).
- **Recommended action:** complete. Add an invoice list and detail view and a print view that does not expose internal preparation data. Enforce `invoice.issue` where revisions are created, or retire the permission. Both need approval.

### SAL-07 Sales Returns (المرتجعات) — PARTIALLY IMPLEMENTED — 83%

- **Current status:** the financial side of returns and rejections is implemented under Accounting. There is no returns document, no physical restock, and no customer-initiated return request.
- **Page URLs:** `/accounting/shipments/[id]` (adjustment form with types REJECTION_PARTIAL, REJECTION_FULL, RETURN, CUSTOMER_REFUND, DISCOUNT, COURIER_CORRECTION).
- **Source:** `src/app/accounting/shipments/[id]/AdjustmentForm.tsx`; `src/modules/accounting/service.ts` (`createAdjustment` lines ~146–190; reversal lines ~195–231); `src/modules/accounting/math.ts` (`EXPECTED_SIDE_ADJUSTMENTS`).
- **DB models:** `FinancialAdjustment` (`type`, `signedAmount`, `requestedById`, `approvedById`, `idempotencyKey`, reversal link); `CourierShipment.deliveryStatus`.
- **API:** `/api/v1/accounting/shipments/[id]/adjustments`, `/api/v1/accounting/adjustments/[id]/reverse`.
- **Available:** signed adjustments, duplicate-rejection guard, one full rejection per shipment, no negative expected COD, goods adjustments reissue the invoice, reversal with audit entry.
- **Missing:**
  - No return document.
  - Restock is manual only. `RETURN_RESTOCK` exists in the enum but nothing writes it (documented in `docs/history/v1/IMPLEMENTATION_DECISIONS.md` line 83).
  - No customer-initiated return request.
  - Delivery statuses `PARTIALLY_REJECTED`, `REJECTED`, and `RETURNED` are never written, so the guard at `src/modules/accounting/service.ts` line 128 can never trigger (see §8, F3).
  - Adjustment creation requires `finance.adjustment.approve`, and the requester and approver are set to the same user (§8, F1).
- **Test evidence:** `tests/integration/req-accounting.test.ts` lines ~142–146 (RETURN sign rule); `tests/integration/fulfillment-and-accounting.test.ts` lines ~212–213 (REJECTION_FULL conflict); E2E return spec in `ui-fulfillment-accounting.spec.ts` (queue item AC-03).
- **Recommended action:** complete. Decide restock policy and whether a return document is required (§7, items 5–6). Fix the permission split and the delivery-status writes.

### SAL-08 Credit Notes (الإشعارات الدائنة) — MISSING — OUTSIDE PREVIOUSLY APPROVED SCOPE — 25%

- **Current status:** no credit-note entity, number series, or document. Correction is done by invoice revision, which is the approved mechanism ("corrective issue", V3.2 §20.2).
- **Adjacent:** `SalesInvoice.revision` and `status = SUPERSEDED`; `FinancialAdjustment` negative types; `invoice.issue` (unenforced).
- **Test evidence:** revision behavior in `req-accounting.test.ts` and `fulfillment-and-accounting.test.ts`.
- **Recommended action:** do not build a separate credit-note document until approved (§7, item 5). If approved, the revision mechanism is the base, and a separate numbered document would reference the superseded revision.

### SAL-09 Customer Payments (مدفوعات العملاء) — PARTIALLY IMPLEMENTED — 75%

- **Current status:** the only customer payment is cash on delivery (COD), recorded by the courier and confirmed by accounting per shipment. There is no customer-level payment ledger, receipt, or allocation against invoices, and no online payment (`FINAL_COMPLETION_AUDIT.md` STORE-005: COD only; payment gateway listed as not implemented).
- **Page URLs:** `/accounting/shipments/[id]` (collection form, `CollectionForm.tsx`); `/accounting/shipments` (badge "awaiting confirmation"); `/accounting/remittances` (transfers received and allocation).
- **Source:** `src/modules/accounting/service.ts` (collection, lines ~118–140, idempotent); `src/app/accounting/remittances/*`.
- **DB models:** `CourierShipment` (COD expected and collected fields); `CourierFinancialEvent` (idempotency key); `CourierRemittance`; `RemittanceAllocation`.
- **API:** `/api/v1/accounting/shipments/[id]/collection` (requires `finance.remittance.record`); `/api/v1/accounting/remittances`, `…/[id]/allocations`.
- **Missing:** customer-level payment history and receipts; application of a customer payment to a specific invoice; any online payment (not in the approved text).
- **Test evidence:** `tests/integration/fulfillment-and-accounting.test.ts`; `ui-fulfillment-accounting.spec.ts` (collection and transfer specs, queue AC-03).
- **Recommended action:** complete only if the Sales view needs per-customer payment records. Requires a decision (§7, item 7).

### SAL-10 Delivery Records (محاضر التسليم) — PARTIALLY IMPLEMENTED — 83%

- **Current status:** handover records exist (parcels handed to the courier with the fee snapshot). The delivery outcome (delivered, partly rejected, rejected, returned) is not recorded anywhere in the code.
- **Page URLs:** `/accounting/shipments`, `/accounting/shipments/[id]`; `/fulfillment/jobs/[id]` (handover message: "Handed over to courier… This does not confirm delivery").
- **Source:** `src/modules/accounting/shipments.ts` (`createShipmentForHandover`, lines ~47–90); `src/modules/fulfillment/service.ts` (handover, `requirePerm FULFILLMENT_HANDOVER` line 248); `src/app/accounting/shipments/*`.
- **DB models:** `CourierShipment` (`handedOverAt`, `deliveryStatus`); `FulfillmentJob`; `FulfillmentEvent`; `Package`; `PickLine`.
- **API:** `/api/v1/accounting/shipments`, `…/[id]`; `/api/v1/fulfillment/jobs/[id]/handover`.
- **Missing:** `deliveryStatus` is written only as `HANDED_OVER` (`src/modules/accounting/shipments.ts` line 88). `DELIVERED_REPORTED`, `PARTIALLY_REJECTED`, `REJECTED`, and `RETURNED` exist in the enum and in the WMS contract (`src/integrations/wms/contracts.ts` line 93) but are never written. No delivery confirmation or proof of delivery.
- **Test evidence:** `tests/integration/fulfillment-and-accounting.test.ts`, `tests/integration/req-queue.test.ts`. No test exercises a delivery outcome.
- **Recommended action:** complete. Define who records the outcome (the courier file, or manual entry by accounting) and wire the statuses. Requires a decision.

### SAL-11 Shipping Balances (أرصدة الشحن) — IMPLEMENTED UNDER ANOTHER MODULE — 100%

- **Current status:** courier balances are implemented under Accounting → Couriers. This covers the courier's amount due, the merchant's outstanding position, and per-courier statements.
- **Page URLs:** `/accounting/couriers`, `/accounting/couriers/[id]` ("Courier fees and amount due"; "Balance and position"); `/accounting/reconciliation` (four separate lists); `/accounting` dashboard.
- **Source:** `src/modules/accounting/math.ts`, `views.ts`; `src/app/accounting/couriers/*`, `reconciliation/page.tsx`.
- **DB models:** `Courier`, `CourierAgreement`, `CourierRemittance`, `RemittanceAllocation`, `CourierFeePayment`, `CourierShipment`.
- **API:** `/api/v1/accounting/couriers`, `…/[id]/statement`, `…/[id]/fee-payments`; `/api/v1/accounting/reconciliation`; `/api/v1/accounting/customers/[id]/delivery-fees`.
- **Available:** NET and GROSS settlement, effective-dated agreements snapshotted at handover, fee payments, reconciliation of unallocated transfers and collection variances.
- **Missing:** nothing required by the approved §20.2 scope. The module is labelled temporary by the project.
- **Test evidence:** `tests/unit/settlement-math.test.ts`; `tests/integration/fulfillment-and-accounting.test.ts`, `req-accounting.test.ts`; UI captures in `docs/ui-review/auth-manager-accounting_*.png`.
- **Recommended action:** navigation only.

### SAL-12 Backorders (طلبات بانتظار التوريد) — MISSING — OUTSIDE PREVIOUSLY APPROVED SCOPE — 0%

- **Current status:** no backorder concept. Checkout refuses a line when stock is insufficient (`INSUFFICIENT_STOCK`, `src/modules/commerce/quote.ts` line 115). `OrderStatus` has no awaiting-supply state (`SUBMITTED`, `ON_HOLD_LOCAL`, `CANCELLATION_REQUESTED`, `CANCELLED`).
- **Adjacent:** `InventoryReservation`; `AlertType.SHORTAGE` exists but nothing writes it; fulfillment shortage handling releases the unshipped remainder (`src/modules/fulfillment/service.ts` line 263). This is a short shipment, not a backorder.
- **Missing:** no supplier, purchase-order, or expected-receipt model. Accepting orders beyond stock would change a core business rule.
- **Recommended action:** do not build until a business decision (§7, item 3).

---

## 6. Final recommendations

**A. Existing functionality that requires no changes**
- SAL-01 Customers — `/admin/customers`
- SAL-04 Sales Orders — `/admin/orders`, `/orders`
- SAL-11 Shipping Balances — `/accounting/couriers/[id]`, `/accounting/reconciliation`

**B. Existing functionality that only needs navigation reorganization**
- SAL-01, SAL-04, SAL-11 (above) can be listed under a Sales group as links to their current pages. No page or logic changes.
- SAL-02 — link `/admin/reports` and `/accounting/reports` under Sales. No new analytics.
- SAL-06 and SAL-07 — link `/accounting/shipments` and the admin order invoice list. Only navigation changes until the complete-or-improve work in C.
- SAL-09 and SAL-10 — link `/accounting/shipments` and `/accounting/remittances`.

Accounting and Fulfillment are currently reachable only from the header. Adding a Sales group is an admin-shell change (the AD-01 shell is in `src/app/admin/layout.tsx`); it does not change any business rule.

**C. Existing functionality that requires completion or improvement**
- SAL-06 Sales Invoices: invoice list and detail page; print view (keep preparation data out); enforce or retire `invoice.issue`; wire `printCount`.
- SAL-07 Sales Returns: decide restock policy; wire the delivery outcome statuses; split propose and approve (§8, F1).
- SAL-10 Delivery Records: wire the delivery outcome statuses (`DELIVERED_REPORTED`, `PARTIALLY_REJECTED`, `REJECTED`, `RETURNED`).
- SAL-09 Customer Payments: per-customer payment view, if approved.
- SAL-02 Sales Analytics: KPIs or charts, if approved.
- SAL-08 Credit Notes: decide whether invoice revisions are sufficient.

**D. Completely missing functionality requiring new development (all need approval first)**
- SAL-03 Quotations — none in the approved text.
- SAL-05 Delivery Notes — none in the approved text.
- SAL-12 Backorders — conflicts with the current stock-refusal rule.
- SAL-08 Credit Notes as a separate document — only if approved.

---

## 7. Business decisions needed before implementation

1. **Scope of the Sales section.** Is a Sales group a navigation regrouping of the existing modules (recommended, and enough for 7 of 12), or a new section with its own pages? Accounting is labelled temporary, so its permanence affects the answer.
2. **Quotations (SAL-03).** Required? If yes: price-level pricing, validity period, conversion to order, and whether a quotation reserves stock. The approved text has none of this.
3. **Backorders (SAL-12).** Should orders be accepted beyond available stock? This changes the stock-refusal rule. It also needs a source of replenishment: there is no supplier or purchase-order model, and the screenshot's Purchases group is not in this project.
4. **Delivery notes (SAL-05).** Required as a distinct document? To whom (customer or courier), and how it relates to the internal preparation document that ACC-02 keeps separate from invoices.
5. **Credit notes (SAL-08).** Separate numbered document, or keep invoice revisions as the correction mechanism?
6. **Returns (SAL-07).** Automatic restock on return, or keep manual? Is a customer-initiated return request needed?
7. **Customer payments (SAL-09).** COD only is the current state. Is an online payment gateway in scope? It is not in the approved text.
8. **Sales analytics (SAL-02).** Which KPIs and periods? No chart library exists.
9. **The badges 14 (Returns) and 39 (Backorders).** What should they count? Nothing in this codebase produces them.
10. **Adjustment approval (F1).** Should a financial adjustment need a second person? The current code allows one user to propose and approve.

---

## 8. Other findings (not part of the 12, surfaced during the audit)

- **F1 — Adjustments can be self-approved.** `createAdjustment` (`src/modules/accounting/service.ts` ~line 170) sets `requestedById` and `approvedById` to the same actor. The route requires `finance.adjustment.approve`. The separate `finance.adjustment.create` permission (`src/lib/rbac.ts` line 102) is defined but never checked (grep: only in `tester-role.ts`).
- **F2 — `invoice.issue` is never enforced.** Defined in `rbac.ts` (lines 47, 105); no route or service checks it.
- **F3 — Dead delivery statuses.** `DELIVERED_REPORTED`, `PARTIALLY_REJECTED`, `REJECTED`, `RETURNED` are never written. The guard `deliveryStatus === 'RETURNED'` (`service.ts` line 128) and the adjustments UI check (`shipments/[id]/page.tsx` line 37) therefore never trigger.
- **F4 — Unused enum and field.** `InventoryMovementType.RETURN_RESTOCK` and `AlertType.SHORTAGE` are never written. `SalesInvoice.printCount` is never incremented.
- **F5 — `CLAUDE.md` is absent in `B2B-STORE`.** The assignment asks for it. A `CLAUDE.md` exists only in other project folders under `Clude project files`, not in this project. The status files named in the assignment (`MASTER_TASK_QUEUE.json`, `EXECUTION_STATE.json`, `IMPLEMENTATION_DECISIONS.md`, `PHASE_PROGRESS.md`) do exist and were read.
- **F6 — Plaintext credentials on disk.** `cre.txt` in the `SupplyNest E-COMMERCE` folder (outside this repository) contains a username and password in plain text. It is not committed here (not in the repo). Recommend deleting it and rotating the credential.
- **F7 — Accounting and Fulfillment are absent from the admin sidebar.** Reachable only via the role-gated header (`src/app/layout.tsx` lines 184–185).

---

## 9. Evidence limits

- No test was executed in this audit. The pass/fail evidence above is from the recorded runs of 2026-11-16 and 2026-11-18.
- Browser behavior was not checked here. The UI captures in `docs/ui-review/` were taken on 2026-11-16 and show layout, not function.
- `FINAL_COMPLETION_AUDIT.md` (2026-11-13) recorded accounting browser tests as NOT EXECUTED at that time; the later 2026-11-16 E2E run (112/112) includes accounting specs. This audit relied on the later run.
- The screenshot's counts (14, 39) could not be traced to any data source.
