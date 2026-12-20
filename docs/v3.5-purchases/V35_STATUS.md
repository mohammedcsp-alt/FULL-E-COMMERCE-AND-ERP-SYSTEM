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
