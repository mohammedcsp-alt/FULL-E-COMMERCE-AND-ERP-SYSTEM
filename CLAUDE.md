# CLAUDE.md — SupplyNest Unified ERP

Project guidance for future sessions. Read `EXECUTION_STATE.json` first, then continue from its `nextTask`.

## What this project is
- Third, independent project in `Clude project files\SUPPLYNEST-UNIFIED-ERP`, created as a clone of the SupplyNest B2B-STORE git history. Originals were not modified:
  - `SupplyNest E-COMMERCE\B2B-STORE` (source of the working features)
  - `_audit\erp-src` (clone of E-COMMERCE-HATRICK, the ERP/WMS skeleton, reference only)
- Stack: Next.js 15, React 19, Prisma 6, PostgreSQL 17, Vitest, Playwright.
- Remote removed on purpose (`origin` deleted). Do not push without separate authorization.

## Local run
- Database: Docker container `unified-erp-pg`, `127.0.0.1:5450`, databases `supplynest_unified_dev` and `supplynest_unified_test`, role `b2b_app`. Start with `docker start unified-erp-pg`.
- Do not touch the original containers `b2b-store-postgres` (5440) or `wms-platform-*` (5432/5433).
- App: `PORT=3300 npm run dev` (development only). Production refuses the mock OTP provider by design.
- `.env` and `.env.test` are local, gitignored, and generated. Never commit them.

## Verification commands
- `npx tsc --noEmit`
- `npx vitest run` (unit and integration; the global setup migrates and seeds the test DB only)
- `npx next build`
- `npm run lint` is broken (pre-existing: no ESLint config, interactive prompt). Do not treat as a gate until fixed.

## Rules
- One authoritative operational data model: Prisma schema in `prisma/schema.prisma`. No second product, customer, inventory, sales, invoice, or ledger engine.
- Money uses Decimal fields. Do not use floats for money.
- Inventory changes go only through `src/modules/inventory`.
- Every admin write records an audit entry via `writeAudit`.
- Migrations: generate SQL with `npx prisma migrate diff --from-url <DATABASE_URL> --to-schema-datamodel prisma/schema.prisma --script` when the shadow database cannot be created (the app role has no CREATEDB). Do not widen database privileges.
- Keep state files current: `EXECUTION_STATE.json`, `PHASE_PROGRESS.md`, `IMPLEMENTATION_DECISIONS.md`, `MASTER_TASK_QUEUE.json`.

## Key docs
- `MODULE_COMPARISON_MATRIX.md` — audit of both source projects and the chosen implementation per feature.
- `IMPLEMENTATION_DECISIONS.md` — architecture and base-selection decisions.
- `DATA_MIGRATION_PLAN.md` — migration and data-safety plan.
- `docs/history/` — inherited SupplyNest state files, kept for reference.
