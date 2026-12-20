# V3.4 Sales — approved decisions (register)

Status: approved by the project owner for implementation. These decisions are not re-opened by the implementation.
Source: the V3.4 directive and the Sales audit baseline (`docs/sales-audit/SALES_MODULE_CURRENT_STATE.md`, commit `dcf1303`).

| ID | Decision | Where it is implemented |
|---|---|---|
| D-SAL-01 | Sales is one collapsible navigation group, with the 12 submodules in the mandated order. | `src/app/admin/layout.tsx` (`SALES_GROUP`) |
| D-SAL-02 | Quotations: 7-day default validity, customer price tier, historical price snapshots, no stock reservation and no posting; prices are revalidated at conversion. | `src/modules/sales/quotations.ts`, `docs/v3.4-sales/SALES_WORKFLOWS.md` |
| D-SAL-03 | Backorders: no negative stock, no reservation of unavailable stock, partial fulfilment only with customer consent, allocation only when stock appears. | `src/modules/sales/backorders.ts` |
| D-SAL-04 | Delivery notes are independent of invoices and delivery records. They carry quantities and recipient only, never prices. | `src/modules/sales/delivery-notes.ts` |
| D-SAL-05 | Credit notes are independent documents linked to the original invoice. Finalized invoices are preserved (never edited). | `src/modules/sales/credit-notes.ts` |
| D-SAL-06 | Returns: request, approval by a second person, physical receipt, inspection before restock, no duplicate restock. | `src/modules/sales/returns.ts` |
| D-SAL-07 | Cash on delivery is preserved. Manual cash and verified bank transfer are allowed. No online payment gateway. | `src/modules/sales/payments.ts`, `docs/v3.4-sales/SALES_FINANCIAL_CONTROLS.md` |
| D-SAL-08 | Analytics are computed from authoritative records only. | `src/modules/sales/analytics.ts`, `docs/v3.4-sales/SALES_ANALYTICS_DEFINITIONS.md` |
| D-SAL-09 | Navigation counters come from real records, computed per request. | `src/modules/sales/counters.ts` |
| D-SAL-10 | Maker–checker for sensitive financial operations: the maker never decides, approval and effect are one transaction. | `src/modules/sales/approvals.ts`, `docs/v3.4-sales/SALES_MAKER_CHECKER.md` |

## Standing constraints (from the directive)
- No access to, testing of, or changes to the WMS (port 3100). B2B-STORE runs on port 3200 with its own PostgreSQL database.
- No push to GitHub and no deployment. Local commits only.
- Existing accounts, products, inventory, orders and financial records are preserved. Migrations are additive. Backups are taken before schema changes.
- No destructive database resets. No secrets, credentials or customer data are committed.
- Arabic RTL and English LTR are both supported. Responsive verification at 1920, 1440, 1024, 768 and 390 px.
