# SupplyNest Unified ERP: final verification report

Date: 2026-12-22. Code verified at commit `934e16a`. Local app: `http://127.0.0.1:3300/` (storefront) and `http://127.0.0.1:3300/admin/login` (admin; redirects to `/login?portal=admin`).

## Gates (all at 934e16a)

| Gate | Command | Result |
|---|---|---|
| Type check | `npx tsc --noEmit` | exit 0 |
| Lint | `npm run lint` (`eslint . --max-warnings=0`) | exit 0, no rules disabled |
| Unit and integration | `npx vitest run` | 71 files, 519 tests passed |
| End-to-end | `npm run test:e2e` (Playwright, isolated test DB) | 139 passed, 0 failed |
| Production build | `npx next build` | exit 0 |

## Priorities

- **P1 Lint:** flat ESLint config; `npm run lint` is non-interactive and passes with zero warnings. Generated `.next-test/` is excluded.
- **P2 Purchasing:** purchase requests, RFQs, purchase returns with supplier credit notes, and reorder suggestions. Moving weighted average cost, landed cost, partial receiving, supplier balances and maker-checker are preserved. Reorder suggestions create draft requests only; no automatic purchase orders.
- **P3 Storefront and catalog:** weight, dimensions and tags are imported (CSV and Excel), projected to the storefront, and shown on the product page. Costs and stock are never projected.
- **P4 Parcel scanning:** every parcel must be scanned before handover. Repeat scans are no-ops and write nothing. Handover is refused while any parcel is unscanned. No manager override exists, so none was added.
- **P5 Stock adjustments:** every manual, import and count adjustment is a maker-checker request. Stock changes only on approval, the approver must differ from the requester, negative and reserved-protected quantities are refused, valuation stays at MWAC, and the financial impact is recorded.
- **P6 Staff MFA:** enrollment, TOTP verification with replay protection, single-use recovery codes (keyed hashes), regeneration, and session enforcement. A session without MFA verification gets no permissions and is sent to `/account/mfa`. MFA is mandatory in production and cannot be disabled while required. Outside production it is optional unless `STAFF_MFA_POLICY=required`.
- **P7 Business chain:** `tests/integration/business-scenario.test.ts` runs purchase receipt, checkout reservation, pick, check, pack, scan, handover, COD collection, net remittance (capped at the amount due), return, credit note and reporting through the real services.
- **P8 Verification:** the gates above. Playwright failures found in this pass were fixed (see below).
- **P9 Launch:** dev server on port 3300 against `supplynest_unified_dev` (container `unified-erp-pg`, port 5450). Both URLs were opened in the browser.

## Fixed during verification

- `.env.test` had no `DATABASE_URL`, so `test:e2e` migrated and seeded the dev database. Fixed by adding `DATABASE_URL` to the local, gitignored `.env.test`. The `test:e2e` script now also creates the verification accounts.
- Purchasing nav had five "Coming soon" placeholders duplicating the new pages. Replaced with links in approved order.
- Browser tests clicked forms before hydration. Added hydration waits and an explicit handover response assertion.
- Import and stale-import browser tests expected stock to change at commit. It now stays unchanged until approval (P5).
- Image test picked an unpublished SKU. Now picks a published one.
- Reports browser test filtered by name in an unfiltered, paginated list. Now filters by courier id.

## Known limits (not verified, or not built)

- **Staff MFA recovery:** if the phone and all recovery codes are lost, there is no in-app recovery path. An operator database reset is required. This is not implemented.
- **Refunds:** there is no separate refund module. Credit notes and COD adjustments are the financial reversals.
- **Manual browser review:** the app is open for manual inspection. Visual and responsive checks were covered by the Playwright suite, not by a separate review.
- **Seed behaviour:** `prisma/seed` resets seeded account passwords to the dev password on every run against its target database. Run it only against dev or test.
- **Dev data:** the first `test:e2e` run seeded the dev database before the `.env.test` fix. Passwords of the seeded accounts were reset to the dev password. The original hashes were not kept.

## Access (local development only)

- Staff accounts and phone numbers are listed in `DEV-CREDENTIALS.local.md` (gitignored).
- The shared development password is in `storage/dev-seed-secret.txt` (gitignored). It is not written here.
- Development does not enforce MFA. Production always does.
- Admin sign-in: `http://127.0.0.1:3300/admin/login`, using the Dev Manager phone number and the password in the file above.

## Not done (by owner decision or scope)

- Real-data migration from `b2b_store_dev`: deferred until the owner accepts the unified app.
- Push to GitHub and deployment: not authorized and not performed.
- Original projects and databases were not modified (`SupplyNest E-COMMERCE\B2B-STORE`, `b2b-store-postgres` on 5440, original server on 3200).
