# Data Migration Plan

## Current state
- The new database `supplynest_unified_dev` is seeded with synthetic data only (33 SKUs, 12 staff, 6 customers) by `npm run db:seed`.
- Source databases were not read, copied or changed.
- The original `b2b_store_dev` (container `b2b-store-postgres`, port 5440) holds real local development data. It is not required for the unified application. Migrating it is a separate decision to be made with the owner.

## Migration rules
1. Never run destructive SQL against `b2b-store-postgres` or `wms-platform-*` containers.
2. Before any import of existing data: take a `pg_dump -Fc` of the source into `storage/backups/` (gitignored), restore into a scratch database, and compare row counts.
3. Duplicate customers (phone) and duplicate SKUs (code) must be reported before merge. Do not auto-merge financial records.
4. Historical invoices, payments, costs and ledger rows are copied unchanged. Never recalculate them.

## Migrations in this project
| Migration | Purpose | Applied to dev | Applied to test |
|---|---|---|---|
| inherited (`20261220220000_v35_supplier_sequence` and earlier) | SupplyNest schema | yes | yes (via global setup) |
| `20261221215103_sku_barcode` | `product_skus.barcode` VARCHAR(64) unique | yes | yes (via global setup) |

## Restore verification
- Existing `scripts/restore-test.ts` is inherited. Not re-run in this pass. Required before any real data import.
