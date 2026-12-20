# B2B-STORE V3.5 — Purchase Management: working specification

Status: working copy of the approved scope as supplied in the directives of 2026-12-20. The full detailed master
specification (acceptance criteria, mandatory test scenarios) was not supplied in the repository; items that depend on
it are marked in `V35_STATUS.md`. Reference screenshot: `reference/purchases-nav-reference.png`.

## Navigation (mandatory)
One collapsible group, **Purchases — المشتريات**, placed after Sales, with exactly six submodules in this order:
1. Suppliers — الموردون (PUR-01)
2. Reordering — إعادة الطلب (PUR-02)
3. Purchase Requests — طلبات الشراء (PUR-03)
4. Requests for Quotation — طلبات عروض الأسعار (PUR-04)
5. Purchase Orders — أوامر الشراء (PUR-05), with Goods Receipt and Quality Inspection inside
6. Supplier Invoices — فواتير الموردين (PUR-06), with Supplier Payments, Credit Notes and settlements inside

## Approved business decisions (final; not to be re-asked)
1. Implement the six submodules in the approved order.
2. Moving Weighted Average Cost; keep historical purchase prices.
3. Multiple purchasing currencies with recorded exchange rates to IQD.
4. Eligible freight, customs and acquisition expenses included in Landed Cost.
5. Sellable inventory increases only after physical receipt and quality inspection.
6. Partial receipts across multiple shipments.
7. New SKUs are created with Pending Pricing status.
8. Excel, CSV, manual and barcode-assisted entry.
9. Intelligent reordering from sales, inventory, shortages, Backorders and incoming purchase quantities.
10. Direct Purchase Orders allowed without a Purchase Request or RFQ.
11. Full, partial, advance and deferred supplier payments.
12. Supplier returns, supplier credit notes, refunds and financial settlements.
13. Maker–Checker for Purchase Orders and sensitive financial operations.
14. Selling prices never change automatically on cost change; generate cost-change notifications instead.
15. Backorder integration: availability notifications and authorized stock allocation.
16. Landed-cost allocation by item value (default), quantity, weight or manual.
17. Historical transaction costs and recognized profits are preserved; no automatic recalculation.

## Non-negotiable constraints
- Use the existing PostgreSQL database, product catalogue, inventory, accounting and audit infrastructure. No parallel systems.
- Reuse existing SKUs; new SKUs go through the product workflow with Pending Pricing.
- Permissions are enforced server-side; hidden buttons are not authorization.
- Maker may not approve their own sensitive transaction.
- Backward-compatible additive migrations; no destructive resets; backup before substantial migrations.
- WMS on port 3100 is out of scope and must not be accessed. No GitHub push, no deployment.
- Local Git commits only. Arabic RTL and English LTR. Responsive at 1920, 1440, 1024, 768 and 390 px.

## Financial policy used in implementation (from the approved decisions only)
- Cost precision: Decimal(18,4) for purchase costs. Sales money stays Decimal(18,0) IQD.
- Inventory costing: MWAC over accepted quantities only; zero stock resets the average to the incoming landed cost.
- Allocation: largest-remainder on 0.0001 units, so allocations sum exactly to the expense total.
