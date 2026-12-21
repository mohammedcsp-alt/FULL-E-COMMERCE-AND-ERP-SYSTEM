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
