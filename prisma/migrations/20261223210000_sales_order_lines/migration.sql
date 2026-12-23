CREATE SEQUENCE IF NOT EXISTS "sales_order_number_seq" START 1;

-- AlterTable
ALTER TABLE "order_items" ADD COLUMN     "note" VARCHAR(300);

