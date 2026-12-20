# Sales maker–checker (V3.4, D-SAL-10)

Status: implemented (V34-15). Integration tests: `tests/integration/sales-v34-maker-checker.test.ts` (not run in this change; the lead runs the suite).

## Rules that hold for every kind

1. The **maker** creates the request. The **checker** decides it. Both must be different users.
2. The checker needs `approval.decide` (`POST /api/v1/sales/approvals/[id]/decide`, `GET /api/v1/sales/approvals`, `GET /api/v1/sales/approvals/[id]`). The MANAGER (Owner) role holds every permission, so the Owner can decide, but never their own request.
3. The maker can never decide. This is checked on the server, inside a transaction that locks the request row (`decideApproval` in `src/modules/sales/approvals.ts`). The UI hides the buttons for the maker, but that is not the control.
4. A request is decided once. A second decision returns `CONFLICT`.
5. The approval and its effect run in one database transaction. If the effect throws, the request stays `PENDING` and nothing is written.
6. Each effect re-checks the checker's own permission for the operation it performs.
7. Creating the same request twice with the same idempotency key returns the existing request (`replayed: true`).

## Sensitive operations

| Operation | When it needs approval | Approval kind | Maker permission | Checker permission | Effect on approval | Audit actions |
|---|---|---|---|---|---|---|
| Post a credit note | Always (no threshold) | `CREDIT_NOTE_POST` | `credit_note.manage` | `approval.decide` | Posts the note (`postCreditNoteInTx`) | `credit_note.posted`, `approval.requested`, `approval.approved` / `approval.rejected` |
| Reverse a customer payment | Always | `PAYMENT_REVERSAL` | `payment.record` | `approval.decide` | Marks the payment REVERSED. The money counts until approval | `customer_payment.reversed`, approval audit |
| Financial adjustment (rejection, return, refund, discount, courier correction) | Always. No row is written before approval | `FINANCIAL_ADJUSTMENT` (`op: CREATE`) | `finance.adjustment.create` | `approval.decide` **and** `finance.adjustment.approve` | Creates the `FinancialAdjustment` row with `requestedById` = maker and `approvedById` = checker. Goods-type adjustments also issue an invoice revision | `finance.adjustment`, approval audit |
| Reverse a financial adjustment | Always | `FINANCIAL_ADJUSTMENT` (`op: REVERSE`) | `finance.adjustment.create` | `approval.decide` **and** `finance.adjustment.approve` | Creates the opposite row linked by `reversesId` (same maker/checker rule) | `finance.adjustment.reverse`, approval audit |
| Pay a courier fee (money out) | Always. The docs define no threshold for this step | `COURIER_SETTLEMENT` | `finance.fee_payment.record` | `approval.decide` **and** `finance.fee_payment.record` | Writes the courier fee payment row | `finance.fee_payment.record`, approval audit |
| Discount above 10% on a quotation | Any discount above **10%** (`DISCOUNT_LIMIT_PERCENT`). Source: `SALES_IMPLEMENTATION_PLAN.md` (V34-15 "Discounts >10%") and the note in `quotations.ts` | `DISCOUNT_OVERRIDE` | `quotation.manage` | `approval.decide` | Records the override (audit only). Does not change prices (see limitations) | `quotation.discount_override.approved`, approval audit |
| Cancel (void) an invoice | **Disabled.** Invoices are never cancelled or edited (D-SAL-05); corrections go through credit notes | `INVOICE_VOID` | none (no request creator) | `approval.decide` | Approval is refused with `VALIDATION_ERROR`. Rejection is allowed | approval audit |

Approval audit actions: `approval.requested` (maker, at creation), `approval.approved` or `approval.rejected` (checker, with the decision reason).

## Notes and limits

- **Financial adjustments (audit F1).** Before this change, `createAdjustment` and `reverseAdjustment` wrote the row with `requestedById` and `approvedById` both set to the same user, so one person could record a financial change alone. Now the proposer writes nothing. The row is written only by a different user with `finance.adjustment.approve`. The check is repeated inside the apply transaction (`assertSeparateApprover`). Covered by tests in `sales-v34-maker-checker.test.ts` and updated assertions in `fulfillment-and-accounting.test.ts` and `req-accounting.test.ts`.
- The schema has no pending state for `FinancialAdjustment`, so no row exists until approval. A pending request is visible only as an `ApprovalRequest`.
- **Courier fee payments.** The docs set no amount threshold for courier settlement. This implementation applies approval to every fee payment. If the business later wants a threshold, change `recordFeePayment` in `src/modules/accounting/service.ts`.
- **Courier COD allocation** (`allocateRemittance`) and `voidAllocation` are not routed through maker–checker. They are reconciliation steps, and a wrong allocation is removed with an audited void.
- **Discounts.** Quotations have no line-discount field yet (`SALES_KNOWN_LIMITATIONS`). What exists: `requestDiscountOverride`, the guard `assertDiscountAllowed` (any future discount write must call it; a discount above 10% without an approved override for the same quotation is refused), and the effect. A rejected override with the same percentage cannot be re-requested with the same key (the key is `discount-override:<quotation>:<percent>`).
- **Invoice void.** Refused by design. The `INVOICE_VOID` kind exists in the schema only so that stray requests can be rejected.
- A pending request is shown on `/admin/sales/approvals` to holders of `approval.decide`. The maker sees a note instead of the buttons.

## Files

- `src/modules/sales/approvals.ts`: the decision engine, effect table, list and detail queries.
- `src/modules/sales/discounts.ts`: discount limit, request, guard and effect.
- `src/modules/accounting/service.ts`: adjustment, reversal and fee payment request and apply functions.
- `src/app/api/v1/sales/approvals/route.ts`, `.../[id]/route.ts`, `.../[id]/decide/route.ts`: API.
- `src/app/api/v1/sales/quotations/[id]/discount-override/route.ts`: API for a discount override request.
- `src/app/admin/sales/approvals/page.tsx` and `src/app/admin/sales/_components/ApprovalDecisionForm.tsx`: queue and decision controls.
