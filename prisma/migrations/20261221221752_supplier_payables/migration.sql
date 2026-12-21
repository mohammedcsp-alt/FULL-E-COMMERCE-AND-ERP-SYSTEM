-- AlterEnum
ALTER TYPE "ApprovalKind" ADD VALUE 'SUPPLIER_PAYMENT';

-- CreateTable
CREATE TABLE "supplier_invoices" (
    "id" UUID NOT NULL,
    "supplierId" UUID NOT NULL,
    "purchaseOrderId" UUID,
    "supplierInvoiceNo" VARCHAR(80) NOT NULL,
    "currency" VARCHAR(3) NOT NULL,
    "rateToIqd" DECIMAL(18,6) NOT NULL,
    "amountForeign" DECIMAL(18,4) NOT NULL,
    "amountIqd" DECIMAL(18,4) NOT NULL,
    "issuedOn" TIMESTAMPTZ(3) NOT NULL,
    "dueOn" TIMESTAMPTZ(3),
    "createdById" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "supplier_invoices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplier_payments" (
    "id" UUID NOT NULL,
    "supplierId" UUID NOT NULL,
    "currency" VARCHAR(3) NOT NULL,
    "rateToIqd" DECIMAL(18,6) NOT NULL,
    "amountForeign" DECIMAL(18,4) NOT NULL,
    "amountIqd" DECIMAL(18,4) NOT NULL,
    "paidOn" TIMESTAMPTZ(3) NOT NULL,
    "reference" VARCHAR(120),
    "idempotencyKey" VARCHAR(128) NOT NULL,
    "createdById" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "supplier_payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplier_payment_allocations" (
    "id" UUID NOT NULL,
    "paymentId" UUID NOT NULL,
    "invoiceId" UUID NOT NULL,
    "amountIqd" DECIMAL(18,4) NOT NULL,

    CONSTRAINT "supplier_payment_allocations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "supplier_invoices_supplierId_supplierInvoiceNo_key" ON "supplier_invoices"("supplierId", "supplierInvoiceNo");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_payments_idempotencyKey_key" ON "supplier_payments"("idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_payment_allocations_paymentId_invoiceId_key" ON "supplier_payment_allocations"("paymentId", "invoiceId");

-- AddForeignKey
ALTER TABLE "supplier_invoices" ADD CONSTRAINT "supplier_invoices_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "suppliers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_invoices" ADD CONSTRAINT "supplier_invoices_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "suppliers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_payment_allocations" ADD CONSTRAINT "supplier_payment_allocations_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "supplier_payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_payment_allocations" ADD CONSTRAINT "supplier_payment_allocations_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "supplier_invoices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

