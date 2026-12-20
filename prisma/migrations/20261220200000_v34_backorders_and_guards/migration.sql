-- V3.4: backorders (SAL-12) with quantity CHECK constraints; credit note source key (duplicate-draft guard); new approval kinds.
CREATE SEQUENCE IF NOT EXISTS "backorder_seq";

-- CreateEnum
CREATE TYPE "BackorderStatus" AS ENUM ('OPEN', 'PARTIALLY_ALLOCATED', 'ALLOCATED', 'FULFILLED', 'CANCELLED');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "ApprovalKind" ADD VALUE 'FINANCIAL_ADJUSTMENT';
ALTER TYPE "ApprovalKind" ADD VALUE 'COURIER_SETTLEMENT';
ALTER TYPE "ApprovalKind" ADD VALUE 'DISCOUNT_OVERRIDE';
ALTER TYPE "ApprovalKind" ADD VALUE 'INVOICE_VOID';

-- AlterTable
ALTER TABLE "credit_notes" ADD COLUMN     "sourceKey" VARCHAR(120);

-- CreateTable
CREATE TABLE "backorders" (
    "id" UUID NOT NULL,
    "backorderNumber" VARCHAR(40) NOT NULL,
    "orderItemId" UUID NOT NULL,
    "orderId" UUID NOT NULL,
    "skuId" UUID NOT NULL,
    "customerId" UUID NOT NULL,
    "status" "BackorderStatus" NOT NULL DEFAULT 'OPEN',
    "qtyRequested" INTEGER NOT NULL,
    "qtyAllocated" INTEGER NOT NULL DEFAULT 0,
    "qtyFulfilled" INTEGER NOT NULL DEFAULT 0,
    "qtyCancelled" INTEGER NOT NULL DEFAULT 0,
    "priority" INTEGER NOT NULL DEFAULT 0,
    "partialConsent" BOOLEAN NOT NULL DEFAULT false,
    "consentedAt" TIMESTAMPTZ(3),
    "reason" VARCHAR(500) NOT NULL,
    "cancelReason" VARCHAR(500),
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdById" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "backorders_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "backorders_backorderNumber_key" ON "backorders"("backorderNumber");

-- CreateIndex
CREATE UNIQUE INDEX "backorders_orderItemId_key" ON "backorders"("orderItemId");

-- CreateIndex
CREATE INDEX "backorders_status_priority_createdAt_idx" ON "backorders"("status", "priority", "createdAt");

-- CreateIndex
CREATE INDEX "backorders_skuId_status_idx" ON "backorders"("skuId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "credit_notes_sourceKey_key" ON "credit_notes"("sourceKey");

-- AddForeignKey
ALTER TABLE "backorders" ADD CONSTRAINT "backorders_orderItemId_fkey" FOREIGN KEY ("orderItemId") REFERENCES "order_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "backorders" ADD CONSTRAINT "backorders_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "backorders" ADD CONSTRAINT "backorders_skuId_fkey" FOREIGN KEY ("skuId") REFERENCES "product_skus"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "backorders" ADD CONSTRAINT "backorders_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "backorders" ADD CONSTRAINT "backorders_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Quantity guards: never negative, never more than requested across allocated + fulfilled + cancelled.
ALTER TABLE "backorders" ADD CONSTRAINT "backorders_qty_nonnegative" CHECK ("qtyRequested" > 0 AND "qtyAllocated" >= 0 AND "qtyFulfilled" >= 0 AND "qtyCancelled" >= 0);
ALTER TABLE "backorders" ADD CONSTRAINT "backorders_qty_within_requested" CHECK ("qtyAllocated" + "qtyFulfilled" + "qtyCancelled" <= "qtyRequested");
