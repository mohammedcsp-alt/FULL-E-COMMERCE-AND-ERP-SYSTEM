-- AlterTable
ALTER TABLE "packages" ADD COLUMN     "scannedAt" TIMESTAMPTZ(3),
ADD COLUMN     "scannedById" UUID;

-- AddForeignKey
ALTER TABLE "packages" ADD CONSTRAINT "packages_scannedById_fkey" FOREIGN KEY ("scannedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

