-- Adds the delivery notification workflow statuses. Separate migration: new enum values cannot be used in the same transaction.
ALTER TYPE "DeliveryNoteStatus" ADD VALUE IF NOT EXISTS 'DRAFT';
ALTER TYPE "DeliveryNoteStatus" ADD VALUE IF NOT EXISTS 'PREPARATION';
ALTER TYPE "DeliveryNoteStatus" ADD VALUE IF NOT EXISTS 'COUNTING_PENDING';
ALTER TYPE "DeliveryNoteStatus" ADD VALUE IF NOT EXISTS 'COUNTING';
