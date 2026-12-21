-- AlterTable
ALTER TABLE "product_skus" ADD COLUMN     "barcode" VARCHAR(64);

-- CreateIndex
CREATE UNIQUE INDEX "product_skus_barcode_key" ON "product_skus"("barcode");

