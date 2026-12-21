-- AlterTable
ALTER TABLE "packages" ADD COLUMN     "parcelBarcode" VARCHAR(32);

-- CreateIndex
CREATE UNIQUE INDEX "packages_parcelBarcode_key" ON "packages"("parcelBarcode");


-- Backfill parcel codes for packages created before this migration (deterministic from the package id).
UPDATE "packages" SET "parcelBarcode" = 'PKG-' || UPPER(SUBSTRING(MD5("id"::text) FROM 1 FOR 10)) WHERE "parcelBarcode" IS NULL;
