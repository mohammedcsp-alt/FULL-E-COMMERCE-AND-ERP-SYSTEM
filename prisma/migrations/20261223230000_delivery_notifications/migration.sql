-- AlterTable
ALTER TABLE "delivery_notes" ADD COLUMN     "archivedAt" TIMESTAMPTZ(3),
ADD COLUMN     "assignedToId" UUID,
ADD COLUMN     "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "createdById" UUID,
ADD COLUMN     "deliveryDate" DATE,
ADD COLUMN     "invoiceId" UUID,
ADD COLUMN     "issueDate" DATE,
ADD COLUMN     "publicId" VARCHAR(26),
ADD COLUMN     "salesChannel" VARCHAR(20) NOT NULL DEFAULT 'WHOLESALE',
ADD COLUMN     "statusChangedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "warehouseCode" VARCHAR(20) NOT NULL DEFAULT 'MAIN',
ALTER COLUMN "status" SET DEFAULT 'DRAFT',
ALTER COLUMN "lines" SET DEFAULT '[]',
ALTER COLUMN "recipient" SET DEFAULT '{}',
ALTER COLUMN "note" SET DATA TYPE VARCHAR(1000),
ALTER COLUMN "issuedAt" DROP NOT NULL,
ALTER COLUMN "issuedAt" DROP DEFAULT,
ALTER COLUMN "issuedById" DROP NOT NULL;

-- CreateTable
CREATE TABLE "delivery_note_lines" (
    "id" UUID NOT NULL,
    "deliveryNoteId" UUID NOT NULL,
    "orderItemId" UUID NOT NULL,
    "skuId" UUID NOT NULL,
    "sku" VARCHAR(64) NOT NULL,
    "title" VARCHAR(255) NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "requestedQty" INTEGER NOT NULL,
    "preparedQty" INTEGER,
    "countedQty" INTEGER,
    "lineNote" VARCHAR(300),

    CONSTRAINT "delivery_note_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "delivery_note_events" (
    "id" UUID NOT NULL,
    "deliveryNoteId" UUID NOT NULL,
    "fromStatus" "DeliveryNoteStatus",
    "toStatus" "DeliveryNoteStatus" NOT NULL,
    "actorId" UUID,
    "reason" VARCHAR(500),
    "occurredAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "delivery_note_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "delivery_note_lines_orderItemId_idx" ON "delivery_note_lines"("orderItemId");

-- CreateIndex
CREATE UNIQUE INDEX "delivery_note_lines_deliveryNoteId_orderItemId_key" ON "delivery_note_lines"("deliveryNoteId", "orderItemId");

-- CreateIndex
CREATE INDEX "delivery_note_events_deliveryNoteId_occurredAt_idx" ON "delivery_note_events"("deliveryNoteId", "occurredAt");

-- CreateIndex
CREATE UNIQUE INDEX "delivery_notes_publicId_key" ON "delivery_notes"("publicId");

-- CreateIndex
CREATE INDEX "delivery_notes_status_archivedAt_idx" ON "delivery_notes"("status", "archivedAt");

-- AddForeignKey
ALTER TABLE "delivery_notes" ADD CONSTRAINT "delivery_notes_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "sales_invoices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delivery_notes" ADD CONSTRAINT "delivery_notes_assignedToId_fkey" FOREIGN KEY ("assignedToId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delivery_notes" ADD CONSTRAINT "delivery_notes_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delivery_note_lines" ADD CONSTRAINT "delivery_note_lines_deliveryNoteId_fkey" FOREIGN KEY ("deliveryNoteId") REFERENCES "delivery_notes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delivery_note_lines" ADD CONSTRAINT "delivery_note_lines_orderItemId_fkey" FOREIGN KEY ("orderItemId") REFERENCES "order_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delivery_note_events" ADD CONSTRAINT "delivery_note_events_deliveryNoteId_fkey" FOREIGN KEY ("deliveryNoteId") REFERENCES "delivery_notes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

