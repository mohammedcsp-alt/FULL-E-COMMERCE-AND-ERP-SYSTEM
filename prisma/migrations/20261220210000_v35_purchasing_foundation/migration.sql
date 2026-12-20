-- V3.5: purchasing foundation (suppliers, supplier-SKU links, FX rates, purchase orders, landed-cost expenses,
-- goods receipts with inspection quantities, MWAC cost state, append-only cost history). Additive only.
-- Pre-migration backup: storage/backups/pre-v3.5-purchases.dump (gitignored).

-- CreateEnum
CREATE TYPE "SupplierStatus" AS ENUM ('ACTIVE', 'INACTIVE');

-- CreateEnum
CREATE TYPE "PurchaseOrderStatus" AS ENUM ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'PARTIALLY_RECEIVED', 'RECEIVED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "PurchaseExpenseType" AS ENUM ('FREIGHT', 'CUSTOMS', 'ACQUISITION');

-- CreateEnum
CREATE TYPE "LandedCostAllocationMethod" AS ENUM ('ITEM_VALUE', 'QUANTITY', 'WEIGHT', 'MANUAL');

-- AlterEnum
ALTER TYPE "InventoryMovementType" ADD VALUE 'PURCHASE_RECEIPT';

-- CreateTable
CREATE TABLE "suppliers" (
    "id" UUID NOT NULL,
    "supplierNumber" VARCHAR(40) NOT NULL,
    "nameAr" VARCHAR(255) NOT NULL,
    "nameEn" VARCHAR(255) NOT NULL,
    "contactName" VARCHAR(160),
    "phone" VARCHAR(40),
    "email" VARCHAR(255),
    "address" VARCHAR(500),
    "country" VARCHAR(80),
    "defaultCurrency" VARCHAR(3) NOT NULL DEFAULT 'IQD',
    "paymentTermsDays" INTEGER NOT NULL DEFAULT 0,
    "status" "SupplierStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "suppliers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplier_sku_links" (
    "id" UUID NOT NULL,
    "supplierId" UUID NOT NULL,
    "skuId" UUID NOT NULL,
    "supplierSkuCode" VARCHAR(80),
    "leadTimeDays" INTEGER NOT NULL DEFAULT 0,
    "lastUnitCost" DECIMAL(18,4),
    "lastCurrency" VARCHAR(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "supplier_sku_links_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fx_rates" (
    "id" UUID NOT NULL,
    "currency" VARCHAR(3) NOT NULL,
    "rateToIqd" DECIMAL(18,6) NOT NULL,
    "effectiveAt" TIMESTAMPTZ(3) NOT NULL,
    "recordedById" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fx_rates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "purchase_orders" (
    "id" UUID NOT NULL,
    "poNumber" VARCHAR(40) NOT NULL,
    "supplierId" UUID NOT NULL,
    "status" "PurchaseOrderStatus" NOT NULL DEFAULT 'DRAFT',
    "currency" VARCHAR(3) NOT NULL,
    "fxRateToIqd" DECIMAL(18,6) NOT NULL,
    "orderDate" TIMESTAMPTZ(3) NOT NULL,
    "expectedDate" TIMESTAMPTZ(3),
    "note" VARCHAR(500),
    "version" INTEGER NOT NULL DEFAULT 0,
    "approvedById" UUID,
    "approvedAt" TIMESTAMPTZ(3),
    "createdById" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "purchase_orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "purchase_order_lines" (
    "id" UUID NOT NULL,
    "purchaseOrderId" UUID NOT NULL,
    "lineNo" INTEGER NOT NULL,
    "skuId" UUID NOT NULL,
    "qtyOrdered" INTEGER NOT NULL,
    "qtyReceived" INTEGER NOT NULL DEFAULT 0,
    "qtyRejected" INTEGER NOT NULL DEFAULT 0,
    "qtyDamaged" INTEGER NOT NULL DEFAULT 0,
    "unitCost" DECIMAL(18,4) NOT NULL,
    "discount" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "weightKg" DECIMAL(12,3),

    CONSTRAINT "purchase_order_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "purchase_expenses" (
    "id" UUID NOT NULL,
    "purchaseOrderId" UUID NOT NULL,
    "type" "PurchaseExpenseType" NOT NULL,
    "currency" VARCHAR(3) NOT NULL,
    "amountForeign" DECIMAL(18,4) NOT NULL,
    "rateToIqd" DECIMAL(18,6) NOT NULL,
    "amountIqd" DECIMAL(18,4) NOT NULL,
    "allocation" "LandedCostAllocationMethod" NOT NULL DEFAULT 'ITEM_VALUE',
    "description" VARCHAR(255),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "purchase_expenses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "goods_receipts" (
    "id" UUID NOT NULL,
    "grNumber" VARCHAR(40) NOT NULL,
    "purchaseOrderId" UUID NOT NULL,
    "idempotencyKey" VARCHAR(128) NOT NULL,
    "receivedAt" TIMESTAMPTZ(3) NOT NULL,
    "note" VARCHAR(500),
    "createdById" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "goods_receipts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "goods_receipt_lines" (
    "id" UUID NOT NULL,
    "goodsReceiptId" UUID NOT NULL,
    "purchaseOrderLineId" UUID NOT NULL,
    "skuId" UUID NOT NULL,
    "qtyReceived" INTEGER NOT NULL,
    "qtyAccepted" INTEGER NOT NULL,
    "qtyRejected" INTEGER NOT NULL,
    "qtyDamaged" INTEGER NOT NULL,
    "unitLandedCostIqd" DECIMAL(18,4) NOT NULL,
    "unitCostIqd" DECIMAL(18,4) NOT NULL,

    CONSTRAINT "goods_receipt_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sku_cost_states" (
    "skuId" UUID NOT NULL,
    "onHandQtyForCost" INTEGER NOT NULL DEFAULT 0,
    "avgCostIqd" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "lastPurchaseCostIqd" DECIMAL(18,4),
    "lastLandedCostIqd" DECIMAL(18,4),
    "version" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "sku_cost_states_pkey" PRIMARY KEY ("skuId")
);

-- CreateTable
CREATE TABLE "purchase_cost_history" (
    "id" UUID NOT NULL,
    "skuId" UUID NOT NULL,
    "goodsReceiptLineId" UUID NOT NULL,
    "qtyAccepted" INTEGER NOT NULL,
    "unitLandedCostIqd" DECIMAL(18,4) NOT NULL,
    "previousAvgCostIqd" DECIMAL(18,4) NOT NULL,
    "newAvgCostIqd" DECIMAL(18,4) NOT NULL,
    "previousQtyForCost" INTEGER NOT NULL,
    "newQtyForCost" INTEGER NOT NULL,
    "rateToIqd" DECIMAL(18,6) NOT NULL,
    "occurredAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "purchase_cost_history_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "suppliers_supplierNumber_key" ON "suppliers"("supplierNumber");

-- CreateIndex
CREATE INDEX "supplier_sku_links_skuId_idx" ON "supplier_sku_links"("skuId");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_sku_links_supplierId_skuId_key" ON "supplier_sku_links"("supplierId", "skuId");

-- CreateIndex
CREATE INDEX "fx_rates_currency_effectiveAt_idx" ON "fx_rates"("currency", "effectiveAt");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_orders_poNumber_key" ON "purchase_orders"("poNumber");

-- CreateIndex
CREATE INDEX "purchase_orders_supplierId_status_idx" ON "purchase_orders"("supplierId", "status");

-- CreateIndex
CREATE INDEX "purchase_orders_status_idx" ON "purchase_orders"("status");

-- CreateIndex
CREATE INDEX "purchase_order_lines_skuId_idx" ON "purchase_order_lines"("skuId");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_order_lines_purchaseOrderId_lineNo_key" ON "purchase_order_lines"("purchaseOrderId", "lineNo");

-- CreateIndex
CREATE INDEX "purchase_expenses_purchaseOrderId_idx" ON "purchase_expenses"("purchaseOrderId");

-- CreateIndex
CREATE UNIQUE INDEX "goods_receipts_grNumber_key" ON "goods_receipts"("grNumber");

-- CreateIndex
CREATE UNIQUE INDEX "goods_receipts_idempotencyKey_key" ON "goods_receipts"("idempotencyKey");

-- CreateIndex
CREATE INDEX "goods_receipts_purchaseOrderId_idx" ON "goods_receipts"("purchaseOrderId");

-- CreateIndex
CREATE INDEX "goods_receipt_lines_skuId_idx" ON "goods_receipt_lines"("skuId");

-- CreateIndex
CREATE INDEX "goods_receipt_lines_purchaseOrderLineId_idx" ON "goods_receipt_lines"("purchaseOrderLineId");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_cost_history_goodsReceiptLineId_key" ON "purchase_cost_history"("goodsReceiptLineId");

-- CreateIndex
CREATE INDEX "purchase_cost_history_skuId_occurredAt_idx" ON "purchase_cost_history"("skuId", "occurredAt");

-- AddForeignKey
ALTER TABLE "supplier_sku_links" ADD CONSTRAINT "supplier_sku_links_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "suppliers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_sku_links" ADD CONSTRAINT "supplier_sku_links_skuId_fkey" FOREIGN KEY ("skuId") REFERENCES "product_skus"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fx_rates" ADD CONSTRAINT "fx_rates_recordedById_fkey" FOREIGN KEY ("recordedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "suppliers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_approvedById_fkey" FOREIGN KEY ("approvedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_order_lines" ADD CONSTRAINT "purchase_order_lines_purchaseOrderId_fkey" FOREIGN KEY ("purchaseOrderId") REFERENCES "purchase_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_order_lines" ADD CONSTRAINT "purchase_order_lines_skuId_fkey" FOREIGN KEY ("skuId") REFERENCES "product_skus"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_expenses" ADD CONSTRAINT "purchase_expenses_purchaseOrderId_fkey" FOREIGN KEY ("purchaseOrderId") REFERENCES "purchase_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "goods_receipts" ADD CONSTRAINT "goods_receipts_purchaseOrderId_fkey" FOREIGN KEY ("purchaseOrderId") REFERENCES "purchase_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "goods_receipts" ADD CONSTRAINT "goods_receipts_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "goods_receipt_lines" ADD CONSTRAINT "goods_receipt_lines_goodsReceiptId_fkey" FOREIGN KEY ("goodsReceiptId") REFERENCES "goods_receipts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "goods_receipt_lines" ADD CONSTRAINT "goods_receipt_lines_purchaseOrderLineId_fkey" FOREIGN KEY ("purchaseOrderLineId") REFERENCES "purchase_order_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "goods_receipt_lines" ADD CONSTRAINT "goods_receipt_lines_skuId_fkey" FOREIGN KEY ("skuId") REFERENCES "product_skus"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sku_cost_states" ADD CONSTRAINT "sku_cost_states_skuId_fkey" FOREIGN KEY ("skuId") REFERENCES "product_skus"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_cost_history" ADD CONSTRAINT "purchase_cost_history_skuId_fkey" FOREIGN KEY ("skuId") REFERENCES "product_skus"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Quantity and money guards (defence in depth; services also validate).
ALTER TABLE "purchase_order_lines" ADD CONSTRAINT "pol_qty_ordered_positive" CHECK ("qtyOrdered" > 0);
ALTER TABLE "purchase_order_lines" ADD CONSTRAINT "pol_qty_nonnegative" CHECK ("qtyReceived" >= 0 AND "qtyRejected" >= 0 AND "qtyDamaged" >= 0);
ALTER TABLE "purchase_order_lines" ADD CONSTRAINT "pol_no_over_receipt" CHECK ("qtyReceived" <= "qtyOrdered");
ALTER TABLE "purchase_order_lines" ADD CONSTRAINT "pol_defects_within_received" CHECK ("qtyRejected" + "qtyDamaged" <= "qtyReceived");
ALTER TABLE "purchase_order_lines" ADD CONSTRAINT "pol_unit_cost_nonnegative" CHECK ("unitCost" >= 0 AND "discount" >= 0);
ALTER TABLE "purchase_expenses" ADD CONSTRAINT "pe_amounts_valid" CHECK ("amountForeign" >= 0 AND "rateToIqd" > 0 AND "amountIqd" >= 0);
ALTER TABLE "purchase_orders" ADD CONSTRAINT "po_fx_positive" CHECK ("fxRateToIqd" > 0);
ALTER TABLE "fx_rates" ADD CONSTRAINT "fx_rate_positive" CHECK ("rateToIqd" > 0);
ALTER TABLE "goods_receipt_lines" ADD CONSTRAINT "grl_quantities_balance" CHECK ("qtyReceived" >= 0 AND "qtyAccepted" >= 0 AND "qtyRejected" >= 0 AND "qtyDamaged" >= 0 AND "qtyAccepted" + "qtyRejected" + "qtyDamaged" = "qtyReceived");
ALTER TABLE "goods_receipt_lines" ADD CONSTRAINT "grl_costs_nonnegative" CHECK ("unitLandedCostIqd" >= 0 AND "unitCostIqd" >= 0);
ALTER TABLE "sku_cost_states" ADD CONSTRAINT "scs_nonnegative" CHECK ("onHandQtyForCost" >= 0 AND "avgCostIqd" >= 0);
ALTER TABLE "purchase_cost_history" ADD CONSTRAINT "pch_monotonic_qty" CHECK ("qtyAccepted" > 0 AND "newQtyForCost" = "previousQtyForCost" + "qtyAccepted" AND "newAvgCostIqd" >= 0 AND "unitLandedCostIqd" >= 0 AND "rateToIqd" > 0);
