-- CreateEnum
CREATE TYPE "OrderSource" AS ENUM ('STOREFRONT', 'MANUAL', 'QUOTATION');

-- AlterEnum
ALTER TYPE "OrderStatus" ADD VALUE 'DRAFT';

-- AlterTable
ALTER TABLE "orders" ADD COLUMN     "archivedAt" TIMESTAMPTZ(3),
ADD COLUMN     "branchCode" VARCHAR(20) NOT NULL DEFAULT 'MAIN',
ADD COLUMN     "createdById" UUID,
ADD COLUMN     "deliveryDate" DATE,
ADD COLUMN     "generalNote" VARCHAR(1000),
ADD COLUMN     "issueDate" DATE,
ADD COLUMN     "issuedAt" TIMESTAMPTZ(3),
ADD COLUMN     "publicId" VARCHAR(40),
ADD COLUMN     "salesChannel" VARCHAR(20) NOT NULL DEFAULT 'WHOLESALE',
ADD COLUMN     "shippingRequested" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "source" "OrderSource" NOT NULL DEFAULT 'STOREFRONT';

-- CreateTable
CREATE TABLE "order_notes" (
    "id" UUID NOT NULL,
    "orderId" UUID NOT NULL,
    "authorId" UUID NOT NULL,
    "body" VARCHAR(1000) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "order_notes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "order_notes_orderId_createdAt_idx" ON "order_notes"("orderId", "createdAt");

-- Backfill for existing orders (additive): public id, issue date and issued time.
UPDATE "orders" SET "publicId" = upper(substr(md5(random()::text || "id"::text), 1, 26)) WHERE "publicId" IS NULL;
UPDATE "orders" SET "issueDate" = ("submittedAt" AT TIME ZONE 'Asia/Baghdad')::date WHERE "issueDate" IS NULL;
UPDATE "orders" SET "issuedAt" = "submittedAt" WHERE "issuedAt" IS NULL;

-- CreateIndex
CREATE UNIQUE INDEX "orders_publicId_key" ON "orders"("publicId");

-- CreateIndex
CREATE INDEX "orders_archivedAt_idx" ON "orders"("archivedAt");

-- AddForeignKey
ALTER TABLE "order_notes" ADD CONSTRAINT "order_notes_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_notes" ADD CONSTRAINT "order_notes_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

