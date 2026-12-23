-- AlterTable
ALTER TABLE "quotation_items" ADD COLUMN     "discountPct" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "listUnitPrice" DECIMAL(18,0) NOT NULL DEFAULT 0,
ADD COLUMN     "note" VARCHAR(300);

-- AlterTable
ALTER TABLE "quotations" ADD COLUMN     "archivedAt" TIMESTAMPTZ(3),
ADD COLUMN     "issueDate" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "publicId" VARCHAR(40);

-- CreateTable
CREATE TABLE "quotation_notes" (
    "id" UUID NOT NULL,
    "quotationId" UUID NOT NULL,
    "authorId" UUID NOT NULL,
    "body" VARCHAR(1000) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "quotation_notes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "quotation_notes_quotationId_createdAt_idx" ON "quotation_notes"("quotationId", "createdAt");

-- Backfill existing rows (added by hand): list price = current unit price; issue date = creation time; public id generated.
UPDATE "quotation_items" SET "listUnitPrice" = "unitPrice";
UPDATE "quotations" SET "issueDate" = "createdAt";
UPDATE "quotations" SET "publicId" = upper(substr(md5(random()::text || id::text), 1, 26)) WHERE "publicId" IS NULL;

-- CreateIndex
CREATE UNIQUE INDEX "quotations_publicId_key" ON "quotations"("publicId");

-- AddForeignKey
ALTER TABLE "quotation_notes" ADD CONSTRAINT "quotation_notes_quotationId_fkey" FOREIGN KEY ("quotationId") REFERENCES "quotations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quotation_notes" ADD CONSTRAINT "quotation_notes_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

