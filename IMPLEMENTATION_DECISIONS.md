# Implementation Decisions

Decisions are numbered and not revisited without a new entry.

## D-01 — Base selection: SupplyNest is the implementation base
- **Context:** The directive treats the ERP repository as the authoritative business foundation. Verified: the ERP repo has no business features (Phase 1.3, authentication only). SupplyNest has the working business modules, a PostgreSQL schema, and passing tests.
- **Decision:** Build on SupplyNest's codebase. Use ERP code as the reference for foundations it does better (staff MFA, barcode/Argon2id reference). Port selectively; do not merge repositories.
- **Why:** Building a duplicate engine would violate the directive's own single-model rule. The ERP has nothing to duplicate yet.
- **Reversible:** Yes (history preserved in both source repos).

## D-02 — Project location and git
- The new project is a clone of SupplyNest's committed history in `Clude project files\SUPPLYNEST-UNIFIED-ERP`. `origin` removed.
- The original SupplyNest repo, its `.env`, and its database were not modified.
- The ERP was cloned to `_audit\erp-src` for read-only reference. Its local folder `E-COMMERCE VS WAREHOUSE` holds only a credentials file and was not used.

## D-03 — Isolated infrastructure
- PostgreSQL 17 in container `unified-erp-pg` on `127.0.0.1:5450`. Databases `supplynest_unified_dev` and `supplynest_unified_test`. Role `b2b_app` (no CREATEDB).
- App port 3300. Original app uses 3200 and its database uses 5440. WMS uses 5432/5433.
- Test guard (`tests/setup/testdb.ts`) and credential-sheet gate updated to the new names. The guard still refuses any other database.
- PowerShell supervisor scripts repointed to `unified-erp-pg` and `supplynest_unified_dev`.

## D-04 — Migrations without a shadow database
- The app role cannot create databases, so `prisma migrate dev` fails. Migrations are generated with `prisma migrate diff --from-url ... --script` and applied with `migrate deploy`.
- Privileges are not widened.

## D-05 — Production OTP gate kept
- `OTP_PROVIDER=mock` is refused in production by the app. Local development uses `npm run dev`. No real SMS provider credentials exist; none were invented.

## D-06 — Product barcodes
- `Sku.barcode`: nullable, unique, VARCHAR(64). Format: 4–64 chars, letters, digits, `.`, `_`, `-`, starting with a letter or digit. Empty clears it.
- Admin search matches the barcode exactly. Audit records the barcode on create and update.

## D-07 — Known pre-existing defects (not fixed in this pass)
- `npm run lint` is broken: `next lint` has no ESLint config and prompts interactively. Fix before using lint as a gate.
- Playwright E2E not re-run in this pass.
- `prisma generate` could not rename the query-engine DLL while the dev server ran. Typings were regenerated; restart the dev server after schema changes.

## D-08 — Scope honesty
- The directive lists 14 phases. Verified gaps are listed in `MODULE_COMPARISON_MATRIX.md` and `MASTER_TASK_QUEUE.json`. Nothing is marked complete without test or HTTP evidence.

## D-09 — Customers module (CUST-GRID, 01-Customers.docx)
- Customer code `users.customerCode` from `customer_code_seq` (start 10000); existing customers numbered by creation order in the migration. Staff accounts have no code.
- Soft delete via `users.deletedAt`. Only non-ACTIVE customers can be moved to the deleted view (suspend first). Archiving revokes live sessions. Authentication rejects deleted accounts (`auth-service.authenticate`).
- Creating a customer as ACTIVE also needs `customer.approve`, mirroring approval; a price level is required. Creating or importing otherwise starts REGISTERED/APPROVAL_PENDING.
- Login phone is normalized to +964 (same normalizer as sign-in) and is not editable from the form. Company phones use the general digit format.
- Country is Iraq only (`countryCode` default IQ). City is the active governorate list.
- Public identifier column shows the user UUID (assumption: "المعرّف العام" was not defined in the document).
- Price slider (شريحة السعر) is not implemented: not in the data model. Blocker for the owner.
- Staff-created accounts get an unguessable password hash; no reset or invite flow exists, so these customers cannot sign in until credentials are issued. Blocker for the owner.
- CSV import: all rows validated first (all-or-nothing); existing phones skipped; imported accounts start REGISTERED and need approval; max 500 rows.
- New permissions `customer.create` and `customer.delete`; granted to MANAGER by default (run `npm run rbac:sync` on existing databases).
- Column preferences are stored in the browser (localStorage), not in the database; no user-preference table exists.
- Date filters use Asia/Baghdad boundaries (UTC+3); end times run to the last millisecond of the minute.
- Client-side labels are plain strings from the server; functions are built in the browser (Next.js cannot pass functions to client components).
- Hydration warning seen in browser smoke runs was caused by Playwright screenshots taken during hydration (caret-color injection), not by app code; resolved by waiting for network idle before screenshots.

## Consolidation (2026-12-23)
- One authoritative project folder: `Clude project files\SUPPLYNEST-UNIFIED-ERP`. The former `FULL E-COMMERCE AND ERP SYSTEM` folder held only `UPDATE_REQUIREMENTS/01-Customers.docx` and the main project spec (.docx); both were copied here with matching SHA-256 hashes and backed up outside the project in `Clude project files\_consolidation_backup_2026-12-23`.
- Requirements documents live in `UPDATE_REQUIREMENTS/` and are git-ignored because the GitHub repository is public.
- `origin` = `https://github.com/mohammedcsp-alt/FULL-E-COMMERCE-AND-ERP-SYSTEM.git`, branch `main`. Local and remote histories were identical before this commit (no merge or reconciliation needed); no force push.
- Startup scripts and the default port were retargeted from the original B2B-STORE resources (port 3200, container `b2b-store-postgres`, scheduled task `B2B-STORE-Supervisor`) to this project (port 3300, container `unified-erp-pg`, task `UnifiedERP-Supervisor`). The original B2B-STORE app and task must never be stopped or replaced from this folder.

## D-10 — Sales-order pricing and shipping (SO-PRICING, 03-Sales-Orders.docx)
- One discount engine: `src/modules/sales/order-pricing.ts` (pure arithmetic: percent and fixed amount, half-up whole IQD, effective percentage) plus the existing `discounts.ts` limit and `approvals.ts` maker-checker. No separate approval path.
- Approval subject: ApprovalRequest kind `DISCOUNT_OVERRIDE` with `subjectType='order'`. Requested with an idempotency key per order and percentage, so repeat requests return the same request. Only drafts can request overrides.
- Order discount above the limit is refused at create (save first, then request). Update and issue re-check against the stored discounts.
- Order-level discount is allocated to lines pro-rata to net line totals (last line takes the rounding remainder) so each line carries its share for invoicing.
- Shipping: no approved cost-bearer policy exists in the repository. Manual orders follow the storefront rule (customer pays the fee, added to totalCod). A missing rate is `shippingPending`, never zero. Owner must confirm the bearer policy and supply real rates.
- Below-cost restriction: not enforced. The data model has no cost price, and the analytics definitions already record gross profit as null. Enforcing it needs a cost source (owner decision).
- Handover invoices: `issueInvoiceRevision` receives net, prorated line totals. Optional fields on the handover line type keep older callers and their totals unchanged.
- Permissions: create, update, discount request and cancellation use `ORDER_EDIT_ADMIN`; approval decisions use `APPROVAL_DECIDE`; the maker cannot decide their own request.

## D-11 — Import Items for sales-order lines (SO-IMPORT)
- Import is read-only. The server parses and validates the file and returns a preview. Confirm only fills the draft form, and the existing draft save (`createSalesOrderDraft` / `updateSalesOrderDraft`) is the single write path. This keeps the no-reservation and no-product-creation rules without a second write path.
- Matching: SKU first (exact, then case-insensitive). PRODUCT_NAME is used only when no SKU is given, and only when exactly one published, active product matches exactly. Ambiguous or unmatched rows block confirm until the user picks a product through the existing lookup.
- Price rules: the customer's tier price is authoritative. A lower file unit price becomes a line discount (AMOUNT, per-unit × qty) so the discount limit and override approval apply. A higher price is refused. Master prices are never changed.
- Upload guard: multipart is accepted only on allow-listed path segments (`/imports/`), so the import routes live under `/imports/`. The guard was not loosened.
- Route rename note: the first routes were created under `/import/`, which the upload guard rejects. They were moved to `/imports/` and stale generated types were removed.

## D-12 — Delivery Notifications (DN-UPDATE)
- Invoice-gating superseded: the requirements document says invoices issue at handover and must not gate the delivery note. The invoice is a reference only (`invoiceId`, set on issue).
- Stock neutrality: creating, updating, staging, printing or exporting a note never moves stock. Stock moves only at handover in the existing flow. Remaining quantity is derived from open and issued notes (no stored counter), and a prepared quantity is bounded by the active reservation.
- Auto-creation: "automatic" means pre-fill from an eligible order on request, not a background job. A background job would risk duplicate documents.
- Warehouse: no warehouse table exists, so the single branch `MAIN` is used. Multi-warehouse is a future decision.
- Customer-facing status is not changed by notes. Picking, packing and the fulfilment job stay the source of truth; the note shows fulfilment status read-only.
- Reports and analytics: not integrated in this update (limitation).

## D-13 — Delivery Notifications integrations (DN-INTEGRATIONS)
- Read-only integration: related records are read from their owning tables (FulfillmentJob, Package, PickLine, CourierShipment, SalesReturn, SalesInvoice). A note never writes to them and never creates a second workflow.
- Coverage: delivered quantity counts ISSUED notes only. Returns do not reduce delivered quantity (they are separate documents). Legacy JSON notes are mapped by SKU snapshot.
- Permissions: fulfilment data needs fulfillment.view; courier data needs fulfillment.view or finance.view; returns need return.view; invoices need finance.view. Quantities need delivery-note view only.
- Manifests: not implemented. No manifest entity exists; nothing is faked. Tracked as blocked task DN-MANIFEST-LINK.
- Dark theme: the design tokens had no dark set. A dark token set and a toggle were added globally. The theme is a cookie read by the root layout, so the server renders it. A client-side bootstrap script was rejected because it caused a React 19 hydration mismatch.
- Verification environment: browser checks run against an isolated server on port 3310 using the test database. The login rate limit was not weakened; the session was saved once and reused.
