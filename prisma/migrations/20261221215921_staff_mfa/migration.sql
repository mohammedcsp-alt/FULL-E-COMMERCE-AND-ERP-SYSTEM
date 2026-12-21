-- AlterTable
ALTER TABLE "users" ADD COLUMN     "mfaEnabledAt" TIMESTAMPTZ(3),
ADD COLUMN     "mfaKeyVersion" INTEGER,
ADD COLUMN     "mfaLastStep" INTEGER,
ADD COLUMN     "mfaSecretCiphertext" BYTEA;

