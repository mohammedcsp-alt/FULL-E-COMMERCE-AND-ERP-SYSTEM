# Sales financial controls (V3.4)

Scope: how a customer's money is counted, how it reconciles with courier COD, the balance formula used by the customer
statement and the shipping balances, and what is deliberately blocked. Source of truth is the code; the modules named
below are the only places these rules are implemented.

## 1. Two channels, one money count

A customer's money on one order arrives through exactly one of two channels, and each order's money is counted once:

| Channel | Recorded by | Source row | Counts against the customer when |
|---|---|---|---|
| Customer payment (cash at the office, or bank transfer with its reference) | Sales, `recordPayment` (`src/modules/sales/payments.ts`) | `CustomerPayment` + `PaymentAllocation` | status RECORDED or REVERSAL_PENDING |
| Courier COD (the courier collected it from the customer) | Accounting, `recordCollection` (`src/modules/accounting/service.ts`) | `CourierShipment.codCollected`, `CourierFinancialEvent` (COD_COLLECTED) | the courier confirmed the collection |

Both channels reduce the customer's receivable. The COD channel also creates a separate receivable from the courier (the
courier owes the merchant the collected amount, less the courier's fee for NET_DEDUCTION). That courier receivable is
tracked only in accounting (courier due, transfers, merchant outstanding) and is never netted against the customer
balance.

### Guard rules (ISSUE A)

1. **A customer payment is refused once COD is collected on the order.** `recordPayment` returns CONFLICT when the order's
   shipment has `codCollected` set (`payments.ts`, inside the order-locked transaction).
2. **COD collection is refused while customer payments are active on the order.** `recordCollection` returns CONFLICT when
   the order has any payment in RECORDED or REVERSAL_PENDING (`service.ts`). Operators reverse the payment through the
   maker–checker flow first, then record the courier collection.
3. **Both guards take the same order row lock** (`SELECT … FROM orders … FOR UPDATE`), so a payment and a collection on one
   order cannot both pass under concurrency.
4. **Replays are idempotent.** `recordCollection` with an idempotency key that already posted returns `replayed: true` and
   writes nothing. A different key on an already-confirmed collection is refused.

Why a payment is allowed on a handed-over order that is not yet collected: the existing behaviour (and its tests) allows it.
The guard only blocks the case where the same money is already counted by the other channel. A payment on a handed-over,
uncollected order is later caught by guard 2 if the courier collects it.

## 2. The customer balance formula

Per order, `openBalancesOfOrder` (`payments.ts`):

```
open     = grandTotal(current ISSUED invoice)
           − Σ POSTED credit notes on the order (all revisions)
           − Σ allocations of RECORDED / REVERSAL_PENDING payments on the order (all revisions)
           − codCollected on the order's shipment
unapplied = Σ amount of RECORDED / REVERSAL_PENDING payments on the order − their allocations
balance   = open − unapplied
```

Per customer, the statement (`src/modules/sales/customer-statement.ts`) reports the same quantity, and checks it
against a second, independent computation from the source tables:

```
authoritative = Σ current ISSUED invoice grand totals (all orders of the customer)
              − Σ POSTED credit notes (customer)
              − Σ codCollected (customer's shipments)
              − Σ amount of RECORDED / REVERSAL_PENDING payments (customer)
```

`reconciles = (ledger total over all time) == authoritative`. A non-zero difference means the ledger and the source
tables disagree and must be investigated, not hidden.

Sign: positive = the customer owes; negative = the merchant owes the customer (overpayment, unapplied credit, or a
collection larger than the invoice).

### Why unapplied remainders reduce the customer balance

A payment with an unapplied remainder is customer credit on that order. The statement subtracts the full payment amount
(allocated or not), so the balance equals "what the customer paid minus what they owe". The payment-cap check in
`recordPayment` still uses the invoice-level `open` (without the unapplied credit), so an advance can later be allocated.

### Why credit notes and allocations are counted per order

`openBalancesOfOrder` previously counted credit notes and allocations only on the current invoice revision. A goods
revision (rejection or return adjustment) creates a new ISSUED revision and marks the old one SUPERSEDED; any credit
note or allocation made against the old revision was then silently dropped from the balance. Counting per order keeps
posted money posted. A later revision does not cancel it.

## 3. Ledger rules (customer statement)

| Row type | Effect on balance | Date | Source |
|---|---|---|---|
| INVOICE | debit = change in grand total from the previous revision (first revision: full total) | `issuedAt` | `SalesInvoice` |
| CREDIT_NOTE | credit | `postedAt` | `CreditNote` with status POSTED only |
| COD_COLLECTION | credit | `codCollectedAt` | `CourierShipment.codCollected` |
| PAYMENT | credit | `receivedAt` | `CustomerPayment` (RECORDED, REVERSAL_PENDING, REVERSED) |
| PAYMENT_REVERSAL | debit | `reversedAt` | `CustomerPayment` status REVERSED (approved reversal) |
| PAYMENT_ALLOCATION | none (sub-line) | `receivedAt` | `PaymentAllocation`, plus an "unapplied remainder" sub-line |
| RETURN_NOTE | none (reference only) | `receivedAt` or `requestedAt` | `SalesReturn`. Money moves only through a credit note |

Not counted: DRAFT and PENDING_APPROVAL credit notes, REJECTED credit notes, SUPERSEDED invoice revisions (only their
change is shown), and any payment REVERSED only as a request (it stays until approved).

## 4. Courier settlement (accounting, unchanged rules)

Two approved settlement modes, snapshotted per shipment at handover (`SettlementMode` in `prisma/schema.prisma`, pure
arithmetic in `src/modules/accounting/math.ts`):

- **NET_DEDUCTION**: courier due = collected − fee deducted from COD (+ due-side corrections). No separate fee payable.
- **GROSS_REMITTANCE**: courier due = collected (+ due-side corrections). The fee is payable separately through a fee
  payment record (`courierFeePayments`), and fees payable separately are shown apart from COD.

Merchant outstanding (courier owes the merchant) = courier due − transfers allocated to the shipment. Fees outstanding =
GROSS fees payable − fee payments. The "net position" is kept as the sum of those two separate obligations, with the sign
explained; the obligations are never merged into a single COD figure.

Rejected and returned shipments: no COD can be collected (`recordCollection` refuses them). Under NET nothing is deducted.
Under GROSS the agreed fee for the shipment is still payable separately (shown as "rejected/returned fees"). The
agreement `returnFee` field is stored but is not deducted in any approved path, so it is shown as informational only and
is not netted anywhere.

## 5. Shipping balances (read-only view)

`src/modules/accounting/shipping-balances.ts` (page `/accounting/shipping-balances`, `finance.view`). All-time balances;
the date range filters only the settlement history. Totals are sums of the courier rows, and the checks compare them
with independent sums over shipments and allocations:

- collected COD total = Σ shipment collected COD;
- transfers allocated to shipments = Σ allocations from remittances;
- courier due − allocated transfers = merchant outstanding (per courier);
- no shipment allocated above its courier due; no transfer allocated above its gross amount; no courier overpaid fees.

This view moves no money. Money-moving actions (collection, adjustments, transfers, allocations, fee payments) remain on
their existing pages, with their existing permissions.

## 6. Permissions

| Action | Permission |
|---|---|
| Customer statement (page, JSON, CSV, print) | `payment.view` **or** `finance.view` (either is enough) |
| Shipping balances (page) | `finance.view` |
| Record a customer payment | `payment.record` |
| Request a payment reversal | `payment.record`; approval by a second person (`approval.decide`) |
| Record courier COD | `finance.remittance.record` |

Exports (CSV) write a `ReportExport` row (type `customer_statement`, SHA-256 of the file) and an audit row.

## 7. Known limits and blocked items

- **Rejection plus credit note on the same goods.** A goods revision (REJECTION_PARTIAL / RETURN adjustment) reduces the
  invoice, and a posted credit note for the same goods also reduces it. Nothing links the two, so the same goods can be
  credited twice. The balance formula honours both, so the customer balance is then too low. This needs a policy decision
  (one mechanism per goods line) and is not changed here.
- **Expected-side CUSTOMER_REFUND and DISCOUNT adjustments** change the shipment's expected COD but do not revise the
  invoice. If COD is collected at the adjusted amount, the customer balance shows the difference. The statement does not
  net these; they appear in shipping-balance variances.
- **Return fee** (`CourierAgreement.returnFee`) is not charged anywhere (see section 4).
- **Pre-existing data.** Orders that already have both a payment and a collection (before this guard existed) are shown
  with a warning on the statement and are not auto-corrected. Correcting them is a manual, audited reversal.
- **Single-currency.** Everything is IQD integers.
