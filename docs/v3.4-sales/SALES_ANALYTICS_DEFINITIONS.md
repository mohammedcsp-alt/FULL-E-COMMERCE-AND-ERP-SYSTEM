# Sales Analytics — Definitions (V3.4, V34-14, SAL-12 family, D-SAL-08)

Status: implemented in `src/modules/sales/analytics.ts`. Served by `GET /api/v1/sales/analytics` (JSON), `GET /api/v1/sales/analytics/export` (CSV) and the page `/admin/sales/analytics`.

Decision D-SAL-08: analytics are computed on authoritative data only. Nothing is cached or stored; every figure is recomputed from the records below on each request.

## 1. Source records

| Record (Prisma model) | Used for | Counted when |
|---|---|---|
| `SalesInvoice` (`sales_invoices`) | gross sales, units, orders, daily, customer and employee tables | `status = ISSUED` only. `SUPERSEDED` revisions are excluded. |
| `SalesInvoice.lines` (JSON: `sku`, `title`, `unitPrice`, `qty`, `lineTotal`) | goods lines, unit prices used to value returns | every line of a counted invoice |
| `CreditNote` (`credit_notes`) | credit notes, net sales | `status = POSTED` and its invoice is `ISSUED`. `DRAFT`, `PENDING_APPROVAL` and `REJECTED` never count. |
| `CreditNote.lines` (JSON: `sku`, `qty`, `amount`) | product attribution of credits, product scope | in-scope lines when a product filter is set |
| `SalesReturn` + `SalesReturnLine` | returned units and returned value | `status = CLOSED` and its invoice is `ISSUED`; `receivedQty` is the quantity |
| `CourierShipment` (`deliveryStatus`) | delivery-based recognition, courier balances | `DELIVERED_REPORTED` for recognition |
| `Quotation` (+ `QuotationItem`) | quotation conversion | all statuses, by `createdAt` |
| `Backorder` | backorder counts and quantities | all statuses, by `createdAt` |
| `CustomerPayment` + `PaymentAllocation` | customer open balance only (via `openBalancesOfOrder`) | allocations from `RECORDED` or `REVERSAL_PENDING` payments reduce the balance; they are never revenue |
| Courier statements (`courierStatement`, accounting service) | courier balances | shipments with `handedOverAt` in range |
| `Sku`, `Category`, `Brand`, `User` | names and product scope | labels only |

Date inputs (`from`, `to`) are Asia/Baghdad calendar days (UTC+3, no DST), inclusive. `from` must not be after `to`. Malformed IDs or dates are rejected with `VALIDATION_ERROR`.

## 2. Filters

- `from`, `to`: date basis per KPI (section 3).
- `customerId`: matches `order.customerId` on invoices and returns, `customerId` on credit notes, backorders and quotations.
- `categoryId`, `brandId`, `skuId`: select a set of SKUs from `Sku`. Invoice and credit-note lines are matched by SKU **code** (`lines[].sku`). Returns and backorders match `skuId`. Quotations match by `QuotationItem.skuId`.
- When a product filter is set, only in-scope lines count and customer delivery fees are not shown (they are not product revenue).

## 3. KPIs

Money values are integer IQD strings. Units and counts are integers. Ratios are numbers rounded to 4 decimal places, or `null`.

| KPI | Exact formula | Date basis | Inclusion / exclusion | Permission |
|---|---|---|---|---|
| `grossSales` | Σ `lineTotal` of in-scope lines of counted invoices | `SalesInvoice.issuedAt` | ISSUED only. Goods only; delivery fees are excluded. | REPORT_VIEW |
| `discounts` | constant `"0"` | n/a | No discount is stored on invoices or lines. Not invented. | REPORT_VIEW |
| `creditNotes` | Σ `CreditNote.amount` (no product filter) or Σ in-scope `CreditNote.lines[].amount` (product filter) | `CreditNote.postedAt` | POSTED only, invoice ISSUED. Draft and pending notes excluded. | REPORT_VIEW |
| `netSales` | `grossSales − creditNotes` | mixed (see limitations) | Each credit note reduces net sales once, through its POSTED record only. Returns are not subtracted again. | REPORT_VIEW |
| `orderCount` | count of distinct `orderId` among counted invoices that have at least one in-scope line | `issuedAt` | Superseded revisions excluded | REPORT_VIEW |
| `averageOrderValue` | `netSales ÷ orderCount`; `null` when `orderCount = 0` | as above | divide-by-zero guarded | REPORT_VIEW |
| `unitsSold` | Σ `qty` of in-scope lines of counted invoices | `issuedAt` | ISSUED only | REPORT_VIEW |
| `returnedUnits` | Σ `SalesReturnLine.receivedQty` | `SalesReturn.receivedAt` | status CLOSED; invoice ISSUED | REPORT_VIEW |
| `returnValue` | Σ `receivedQty × unitPrice`, where `unitPrice` is the invoiced unit price of the same SKU on the return's invoice | `receivedAt` | Informational. The credit note carries this value; it is not subtracted again. A line with no matching invoice line counts as 0 and is noted. | REPORT_VIEW |
| `returnRate` | `returnedUnits ÷ unitsSold`, rounded to 4 dp; `null` when `unitsSold = 0` | both as above | divide-by-zero guarded | REPORT_VIEW |
| `customerDeliveryFees` | Σ `SalesInvoice.customerDeliveryFee` of counted invoices | `issuedAt` | Not revenue. Shown separately. `0` under a product filter. | REPORT_VIEW |
| `recognizedRevenue` | (Σ goods of counted invoices whose order's shipment is `DELIVERED_REPORTED`) − (Σ POSTED credit notes on those orders) | sales by `issuedAt`; credits by `postedAt` | Conservative rule, section 4 | REPORT_VIEW |
| `quotationConversion` | `CONVERTED ÷ (SENT + ACCEPTED + REJECTED + EXPIRED + CONVERTED)` over quotations created in range; `null` when the denominator is 0 | `Quotation.createdAt` | DRAFT, CANCELLED are not in the denominator. A SENT quotation that is still open counts as not converted. | REPORT_VIEW |
| `customerOpenBalanceListed` | Σ `openBalance` of the customers listed in the customer table | not date-filtered (as of now) | `openBalance` per customer = Σ over their orders that have an ISSUED invoice of `openBalancesOfOrder(order).open` = invoice total − POSTED credits − allocations from RECORDED/REVERSAL_PENDING payments | REPORT_VIEW |
| `quotations.counts` | count per status | `createdAt` | all statuses | REPORT_VIEW |
| `backorders.counts` | count per status | `createdAt` | all statuses | REPORT_VIEW |
| `backorders.requestedUnits`, `fulfilledUnits`, `cancelledUnits` | Σ of the matching `Backorder` quantities | `createdAt` | all statuses | REPORT_VIEW |
| `backorders.openUnits` | `max(0, requested − fulfilled − cancelled)` | `createdAt` | derived | REPORT_VIEW |
| `courierBalances[]` | per courier: `courierStatement` totals (`codExpected`, `codCollected`, `customerDeliveryFees`, `courierFeesDeductedFromCod`, `courierFeesPayableSeparately`, `courierFeePayments`, `courierFeesOutstanding`, `courierDue`, `transfersReceived`, `merchantOutstanding`, `netPosition`) | `handedOverAt` | Reused from accounting, not recomputed. Omitted (`null`) when a customer or product filter is set. Capped at 50 couriers. | REPORT_VIEW |
| `daily[]` | per Baghdad day: `grossSales` (by `issuedAt`), `creditNotes` (by `postedAt`), `netSales` | as stated | same rules as the KPIs | REPORT_VIEW |
| `products[]` | per SKU: units, gross, credits, net, returned units and value; category and brand labels | as above | top 100 by net sales; `productCount` gives the total | REPORT_VIEW |
| `categories[]`, `brands[]` | roll-up of `products` by `categoryId` or `brandId` (null = none) | as above | not truncated | REPORT_VIEW |
| `customers[]` | per customer: orders, gross, credits, net, returns, `openBalance` | as above | top 100 by net sales | REPORT_VIEW (names visible to REPORT_VIEW holders only; no phone numbers) |
| `employees[]` | per invoice issuer (`SalesInvoice.issuedById`; `System` when null): invoices, orders, gross | `issuedAt` | Credit notes are not attributed to an employee | REPORT_VIEW |
| `cost` (object) | `costOfGoods = null`, `grossProfit = null`, `grossMargin = null`, `reason` | n/a | Present only with `analytics.cost.view`. The `costOfGoods`, `grossProfit` and `grossMargin` fields on product, category, brand and customer rows are present only under the same permission. | ANALYTICS_COST_VIEW |

Permission rules: `report.view` is required for every figure (enforced in `buildSalesAnalytics`, the API routes and the page). Without `analytics.cost.view`, cost keys are **omitted**, not nulled. The CSV export follows the same rules.

## 4. Cost, gross profit and margin

**Cost decision.** The schema has no cost or purchase-price field on `Sku`, `OrderItem`, `SalesInvoice` or its lines, so a cost cannot be read from authoritative data. Cost is therefore never invented. `costOfGoods`, `grossProfit` and `grossMargin` are `null`, with the reason "Cost not recorded". The formulas are wired and will produce values once a cost source exists.

**Recognition rule.** No approved document in `docs/` defines profit recognition. The grep for "profit", "recogni" and "delivery" found only the out-of-scope note (general ledger and profit and loss excluded, V3.2 §20.2) and the courier outcome statuses. The conservative rule is therefore used:

> Revenue and profit are recognized only for goods whose courier outcome is `DELIVERED_REPORTED`. Orders still in handover (`HANDED_OVER`), `PARTIALLY_REJECTED`, `REJECTED`, `RETURNED`, and orders with no shipment are not in `recognizedRevenue`.

Gross profit (when cost exists) = `recognizedRevenue − costOfGoods of the delivered goods`, with the same delivered-only filter applied to cost.

`grossSales` and `netSales` remain **operational** figures on invoice dates (as specified in the V3.4 plan). Only `recognizedRevenue` and the profit fields use the delivery-based rule.

## 5. Known limitations

1. **No cost data.** Gross profit and margin are `null` by design (section 4).
2. **No discounts stored.** `discounts` is always `"0"`.
3. **Delivery timestamp not stored.** `recognizedRevenue` is dated by invoice `issuedAt` (and credit `postedAt`), not by the delivery date. `CourierShipment` stores only `handedOverAt`.
4. **Mixed date bases.** Sales use `issuedAt`, credits use `postedAt`, returns use `receivedAt`. A credit posted in this period against an invoice from an earlier period reduces this period's net sales. This is intentional (it matches when the adjustment is recorded), but it means `netSales` is not a pure cohort figure.
5. **Customer open balance is not date-filtered.** It is the current balance. Only the listed customers (top 100) are summed.
6. **Whole result set in memory.** Invoices, credit notes and returns in the range are loaded without pagination. Use a narrower date range for large periods.
7. **Courier balances are not filterable** by customer or product, so they are omitted for those filters.
8. **Superseded revisions.** Returns, credit notes and invoices attached to superseded revisions are excluded from all figures.
9. **Product matching** uses the SKU code stored on invoice and credit-note lines. A SKU code change would break matching.
10. **Quotation conversion** is a count over the creation period, not a cohort of the same quotations converted later.
11. **Employee attribution** is the invoice issuer only. Credit notes are not attributed to the maker.
12. **Personal data.** Customer and employee names appear only to `report.view` holders. Phone numbers are not shown.
