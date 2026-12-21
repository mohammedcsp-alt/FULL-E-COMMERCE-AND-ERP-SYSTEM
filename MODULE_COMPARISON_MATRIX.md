# Module Comparison Matrix (Phase 01 audit)

Verified against code, Prisma schema, migrations and tests on 2026-12-21.

## Source projects
| Source | Location | Verified state |
|---|---|---|
| Primary ERP ("E-COMMERCE VS WAREHOUSE") | Local folder holds only `credentail.txt`. Code is on GitHub `E-COMMERCE-HATRICK` (cloned to `_audit\erp-src`). | README: "Phase 1.3 — authentication. No business features are implemented." Raw SQL migrations 0000–0004 (roles/tenant security, money domains, document numbering, infrastructure incl. outbox, authentication). 12 commits. Argon2id, TOTP MFA, device registration. |
| Secondary (SupplyNest "B2B-STORE") | `SupplyNest E-COMMERCE\B2B-STORE` (git, 47 commits, clean) | Working Next.js 15 + Prisma + PostgreSQL app. About 90 models, 157 API routes, 17 migrations. Pre-change baseline: 182 unit + 251 integration tests green, typecheck green, production build green. |

**Finding:** The directive names the ERP as the authoritative business foundation, but the ERP repository contains no business features. The only working business logic is in SupplyNest. See IMPLEMENTATION_DECISIONS D-01.

## Feature matrix
Status key: **Implemented** = present in code and covered by tests. **Partial** = present but incomplete against the directive. **Missing** = absent (verified by grep/schema).

| Directive area | Unified implementation (base: SupplyNest) | Status | Notes |
|---|---|---|---|
| Products, SKUs, brands, models, categories, qualities | `src/modules/catalog`, Sku/Brand/ProductModel/Quality/Category | Implemented | Arabic and English names and descriptions. |
| Product barcodes | `Sku.barcode` (unique), `normalizeBarcode`, API create/patch/detail, admin search | Implemented this pass | 5 integration tests. Admin UI field not yet added. |
| Product images, attributes, featured | SkuImage, SkuAttributeValue, merchandising flags | Implemented | |
| Product tags | — (no tag model) | Missing | |
| Dimensions, weight (SKU level) | — | Missing | Weight exists only on packages and purchase lines. |
| Dynamic price levels, tier prices, price history | PriceLevel, TierPrice, PriceChangeHistory | Implemented | |
| Excel and CSV import | ImportBatch/ImportError, `src/modules/imports` | Implemented | Not re-tested in this pass. |
| Storefront (home, catalog, PDP, search, filters, cart, checkout, quick order, bulk order, favorites, recent, addresses, notifications) | `src/app` storefront routes, `src/modules/commerce` | Implemented | Route-level only; no browser check in this pass. |
| Customer registration, phone OTP, approval, price-level assignment | identity module, OtpChallenge, CustomerProfile | Implemented | OTP provider `mock` in development. |
| Staff MFA (TOTP) | — (grep `totp|mfa` in src: 0 matches). ERP has TOTP. | Missing | Candidate to port from ERP. Security gap. |
| Staff password hashing | scrypt (`src/lib/passwords.ts`) | Implemented | ERP uses Argon2id. Both are acceptable; not unified. |
| RBAC and maker-checker | Role/Permission/RolePermission, ApprovalRequest | Implemented | |
| Sales quotations, invoices, delivery notes, returns, credit notes, payments, refunds | Quotation, SalesInvoice, DeliveryNote, SalesReturn, CreditNote, CustomerPayment | Implemented | |
| Backorders, approvals, sales analytics | Backorder, admin/sales/* | Implemented | |
| Inventory balances, reservations, movements, alerts | InventoryBalance/Reservation/Movement/Alert | Implemented | Single source for quantities. |
| Damaged and quarantine stock | Referenced in inventory code | Partial | Not verified end to end. |
| Stock counts and cycle counts, discrepancy workflow | — (grep: 0 matches) | Missing | Directive §11 requirement. |
| Picking, counting, packing | FulfillmentJob, PickLine, Package | Partial | Packing exists; parcel barcode and labels missing. |
| Parcel barcodes and shipping labels | — | Missing | |
| Courier companies, rates, shipments, remittances, COD, balances, reconciliation | Courier, CourierShipment, CourierRemittance, CourierFinancialEvent, accounting/* | Implemented | |
| Purchasing: suppliers, POs, goods receipt, landed cost, weighted average cost | Supplier, PurchaseOrder*, GoodsReceiptLine, SkuCostState, LandedCostAllocationMethod | Partial | Foundation V3.5. Purchase requests, RFQs, supplier credit notes/payments and multi-currency need verification. |
| Finance: ledger, allocations, adjustments, reversals | CourierFinancialEvent, PaymentAllocation, FinancialAdjustment | Partial | Accounting is partly courier-centric. No separate general ledger verified. |
| Idempotency | IdempotencyRecord, `idempotency` usage in 46 files | Implemented | |
| Transactional outbox | IntegrationOutbox | Implemented | |
| Document numbering | SupplyNest numbering (9 files) | Implemented | ERP has `document-number.ts`; not compared line by line. |
| Money (Decimal, IQD) | Decimal fields (49 in schema), `src/lib/money` | Implemented | |
| Time zone (Asia/Baghdad) | Baghdad handling in 16 files | Implemented | |
| Arabic RTL and English LTR | 28 files | Implemented | Visual review not done. |
| Audit log | AuditLog, `writeAudit` | Implemented | |
| Backup and restore | BackupRun, admin/backup, scripts | Implemented | Restore test not re-run. |
| E-commerce management (CMS, banners, merchandising) | CmsPage, CmsBanner, admin/cms, admin/merchandising | Implemented | |
| WMS integration | FEATURE_FLAG_WMS_INTEGRATION=false, `src/integrations/wms` | Partial | Disabled by flag. |

## Verification evidence (this pass)
- Typecheck: exit 0.
- Unit + integration (full `vitest run`): 57 files, 443 tests passed.
- Production build (`next build`): exit 0.
- Dev server on `127.0.0.1:3300`: `/`, `/catalog`, `/login`, `/api/health` return 200. `/admin/login` returns 307 (expected redirect).
- Lint: not runnable (pre-existing config issue).
- Playwright E2E (112 in the source project): not re-run in this pass.
