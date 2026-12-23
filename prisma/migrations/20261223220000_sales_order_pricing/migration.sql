-- Sales order pricing: order and line discounts, shipping pending flag and rate snapshot (additive; defaults keep historical rows unchanged).
-- AlterTable
ALTER TABLE "order_items" ADD COLUMN     "discountKind" VARCHAR(10),
ADD COLUMN     "discountValue" DECIMAL(18,0) NOT NULL DEFAULT 0,
ADD COLUMN     "lineDiscount" DECIMAL(18,0) NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "orders" ADD COLUMN     "orderDiscountAmount" DECIMAL(18,0) NOT NULL DEFAULT 0,
ADD COLUMN     "orderDiscountKind" VARCHAR(10),
ADD COLUMN     "orderDiscountValue" DECIMAL(18,0) NOT NULL DEFAULT 0,
ADD COLUMN     "shippingPending" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "shippingSnapshot" JSONB;

