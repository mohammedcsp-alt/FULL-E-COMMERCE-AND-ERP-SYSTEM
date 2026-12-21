-- CreateTable
CREATE TABLE "stock_adjustments" (
    "id" UUID NOT NULL,
    "skuId" UUID NOT NULL,
    "mode" VARCHAR(10) NOT NULL,
    "requestedValue" INTEGER NOT NULL,
    "qtyDelta" INTEGER NOT NULL,
    "physicalBefore" INTEGER NOT NULL,
    "physicalAfter" INTEGER NOT NULL,
    "avgCostIqd" DECIMAL(18,4) NOT NULL,
    "valueImpactIqd" DECIMAL(18,4) NOT NULL,
    "reason" VARCHAR(500) NOT NULL,
    "approvalRequestId" UUID NOT NULL,
    "makerId" UUID NOT NULL,
    "checkerId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stock_adjustments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "stock_adjustments_skuId_createdAt_idx" ON "stock_adjustments"("skuId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "stock_adjustments_approvalRequestId_skuId_key" ON "stock_adjustments"("approvalRequestId", "skuId");

-- AddForeignKey
ALTER TABLE "stock_adjustments" ADD CONSTRAINT "stock_adjustments_skuId_fkey" FOREIGN KEY ("skuId") REFERENCES "product_skus"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_adjustments" ADD CONSTRAINT "stock_adjustments_approvalRequestId_fkey" FOREIGN KEY ("approvalRequestId") REFERENCES "approval_requests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_adjustments" ADD CONSTRAINT "stock_adjustments_makerId_fkey" FOREIGN KEY ("makerId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_adjustments" ADD CONSTRAINT "stock_adjustments_checkerId_fkey" FOREIGN KEY ("checkerId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

