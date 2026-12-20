-- V3.4: delivery notes (dispatch documents, quantities only).
-- CreateEnum
CREATE TYPE "DeliveryNoteStatus" AS ENUM ('ISSUED', 'CANCELLED');

-- CreateTable
CREATE TABLE "delivery_notes" (
    "id" UUID NOT NULL,
    "deliveryNoteNumber" VARCHAR(40) NOT NULL,
    "orderId" UUID NOT NULL,
    "status" "DeliveryNoteStatus" NOT NULL DEFAULT 'ISSUED',
    "lines" JSONB NOT NULL,
    "recipient" JSONB NOT NULL,
    "courierName" VARCHAR(120),
    "note" VARCHAR(500),
    "printCount" INTEGER NOT NULL DEFAULT 0,
    "issuedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "issuedById" UUID NOT NULL,
    "cancelledAt" TIMESTAMPTZ(3),
    "cancelReason" VARCHAR(500),

    CONSTRAINT "delivery_notes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "delivery_notes_deliveryNoteNumber_key" ON "delivery_notes"("deliveryNoteNumber");

-- CreateIndex
CREATE INDEX "delivery_notes_orderId_status_idx" ON "delivery_notes"("orderId", "status");

-- AddForeignKey
ALTER TABLE "delivery_notes" ADD CONSTRAINT "delivery_notes_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delivery_notes" ADD CONSTRAINT "delivery_notes_issuedById_fkey" FOREIGN KEY ("issuedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

