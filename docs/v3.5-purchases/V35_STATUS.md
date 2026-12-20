# B2B-STORE V3.5 — Purchase Management: status checkpoint

Last updated: 2026-12-20. Pre-work checkpoint tag: `pre-v3.5-purchases` (on `0f34de1`).
Pre-migration backup: `storage/backups/pre-v3.5-purchases.dump` (gitignored).

## Source of truth limits
- The detailed V3.5 master specification, acceptance criteria, mandatory test scenarios and the
  reference screenshot were **not present** in the repository. Only the 17 approved decisions and the
  module outline (PUR-01..PUR-06) were available. Requirement IDs below therefore refer to the outline.

## Completed and verified
| Item | Evidence |
|---|---|
| Schema: suppliers, supplier-SKU links, FX rates, purchase orders and lines, landed-cost expenses, goods receipts and lines, SKU cost state, append-only cost history | `prisma/schema.prisma` (+245 lines, additive); `prisma validate` ok |
| Migration `20261220210000_v35_purchasing_foundation` with CHECK guards (no over-receipt, accepted = received − rejected − damaged, non-negative quantities and costs) | applied to dev DB (`migrate status`: up to date); applied to test DB by vitest global setup |
| Prisma client regenerated | `prisma generate` |
| Costing core: FX conversion at historical rate, line value, landed-cost allocation (item value default, quantity, weight, manual), exact-sum allocation, landed unit cost, Moving Weighted Average Cost, accepted-quantity rule | `src/modules/purchasing/costing.ts`; `tests/unit/purchasing-costing.test.ts` 17/17 |
| Type check | `tsc --noEmit` exit 0 |
| Regression | `vitest run` 55 files / 430 tests passed |

## Not yet implemented (pending)
| Item | Status |
|---|---|
| Purchasing navigation group with six submodules (PUR-01..06) and Arabic/English labels | Pending |
| Supplier service and API (PUR-01): CRUD, SKU links, price history, statements, aging | Pending |
| Reordering engine (PUR-02): velocity, safety stock, backorder and incoming-PO double-count prevention, bulk conversion | Pending |
| Purchase Requests (PUR-03), RFQs and quotation comparison (PUR-04) | Pending |
| Purchase Order lifecycle with Maker–Checker via `ApprovalRequest` (PUR-05): create, approve, amend, cancel | Pending (new `ApprovalKind` value needed) |
| Goods receipt posting transaction: inventory movement `PURCHASE_RECEIPT`, `SkuCostState`, `PurchaseCostHistory`, idempotency, locking | Pending (enum value and tables exist; no service yet) |
| New SKU creation with Pending Pricing status (decision 7) | Pending |
| Excel, CSV and barcode-assisted entry (decision 8) | Pending |
| Supplier invoices, three-way matching, payments, advances, returns, credit notes, settlements, reversals (PUR-06) | Pending |
| Backorder availability notifications and authorized allocation (decision 15) | Pending |
| RBAC permission codes and server-side enforcement for purchasing | Pending |
| Playwright E2E, responsive screenshots at 1920/1440/1024/768/390, ar and en | Pending |
| Production build, launch verification, final completion matrix with percentages | Pending |

## Decisions recorded so far
- Purchase cost precision: Decimal(18,4) (sales prices and totals remain Decimal(18,0) IQD).
- Costing precision: `Prisma.Decimal` clone with 60 significant digits, half-up rounding to 4 dp.
- Allocation: largest-remainder on 0.0001 units, deterministic by line id.
- Cost history is append-only; sales profits are never recalculated (decision 17).

## Increment 2 (2026-12-20): Suppliers and navigation

### Done and verified
| Item | Evidence |
|---|---|
| Supplier numbering via `supplier_seq` (migration `20261220220000_v35_supplier_sequence`) | applied to dev DB; migrate status clean |
| Permissions `purchase.view`, `purchase.manage`, `purchase.approve`; accountant granted view | `src/lib/rbac.ts`; `rbac:sync` applied (73 permissions) |
| Supplier service: create, update with before/after audit, list with search and filter, detail, SKU linking (upsert; inactive suppliers refused; unknown SKUs refused) | `src/modules/purchasing/suppliers.ts`; `tests/integration/purchasing-suppliers.test.ts` 8/8 |
| API: `/api/v1/purchasing/suppliers` (GET, POST), `/[id]` (GET, PATCH), `/[id]/sku-links` (POST) | `src/app/api/v1/purchasing/suppliers/` |
| Pages: suppliers list, new supplier, supplier detail with linked SKUs | `src/app/admin/purchasing/suppliers/` |
| Client forms use the approved `api()` helper (static isolation test pins fetch call sites) | `src/app/admin/purchasing/_components/` |
| Purchases navigation group (six entries, order per approval; Sales preserved); live link only for Suppliers | `src/app/admin/layout.tsx` |
| Type check | `tsc --noEmit` exit 0 |
| Full Vitest suite | run 1: 55 of 56 files passed, 2 failures in checkout and featured-products tests (pass when run alone); run 2: 56 files, 438 tests passed |

### Not verified in this increment
- **Browser verification is blocked.** The local dev manager password is not in `DEV-CREDENTIALS.local.md` (that file points elsewhere for it), and the OTP route is for registration or recovery, which would change account state. Anonymous checks only: `/admin/purchasing/suppliers` and `/admin` return 200 for the login prompt. Needed: the dev manager password, or permission to create a dedicated verification account in the dev database. A Playwright script is staged outside the repo at `%LOCALAPPDATA%\Temp\pur-verify\verify.cjs`.
- Responsive screenshots at 1920, 1440, 1024, 768 and 390 px, and Arabic and English visual checks: not produced.
- The two intermittent failures are not explained yet. Suspected shared-database state between test files; not confirmed.

### Still pending (see V35_TASK_QUEUE.json)
Reordering engine and dashboard; Purchase Requests; RFQs and quotation comparison; Purchase Orders (lifecycle, Maker–Checker, amendments, new SKUs with Pending Pricing, imports, barcode entry); goods receipt posting and inspection; supplier invoices, payments, returns and credit notes; backorder notifications and allocation; cost-change notifications; supplier statements and aging; E2E tests; production build; launch verification.
