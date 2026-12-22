-- CUST-GRID: customer grid fields, soft delete, customer codes, categories and contacts.
-- Additive only: no existing column is altered or dropped; existing customer rows are preserved.

-- Soft delete + customer display code on users
ALTER TABLE "users" ADD COLUMN "deletedAt" TIMESTAMPTZ(3),
ADD COLUMN "customerCode" INTEGER;

-- Customer code sequence. Existing customers are numbered in creation order starting at 10000.
CREATE SEQUENCE "customer_code_seq" START 10000;

UPDATE "users" AS u
SET "customerCode" = s.rn
FROM (
    SELECT "id", 9999 + ROW_NUMBER() OVER (ORDER BY "createdAt", "id") AS rn
    FROM "users"
    WHERE "userType" = 'CUSTOMER'
) AS s
WHERE u."id" = s."id";

SELECT setval('customer_code_seq', COALESCE((SELECT MAX("customerCode") FROM "users"), 9999), true);

CREATE UNIQUE INDEX "users_customerCode_key" ON "users"("customerCode");

-- Customer profile grid fields (all optional)
ALTER TABLE "customer_profiles" ADD COLUMN "reference" VARCHAR(80),
ADD COLUMN "companyEmail" VARCHAR(160),
ADD COLUMN "companyPhone1" VARCHAR(20),
ADD COLUMN "companyPhone2" VARCHAR(20),
ADD COLUMN "countryCode" VARCHAR(2) NOT NULL DEFAULT 'IQ',
ADD COLUMN "governorateId" UUID,
ADD COLUMN "addressLine" VARCHAR(500),
ADD COLUMN "latitude" DECIMAL(9,6),
ADD COLUMN "longitude" DECIMAL(9,6),
ADD COLUMN "notes" VARCHAR(1000),
ADD COLUMN "categoryId" UUID;

-- Customer categories (تصنيف)
CREATE TABLE "customer_categories" (
    "id" UUID NOT NULL,
    "code" VARCHAR(40) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "customer_categories_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "customer_categories_code_key" ON "customer_categories"("code");

-- Customer contacts (جهات الاتصال)
CREATE TABLE "customer_contacts" (
    "id" UUID NOT NULL,
    "customerId" UUID NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "phone" VARCHAR(20),
    "email" VARCHAR(160),
    "isPrimary" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "customer_contacts_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "customer_contacts_customerId_idx" ON "customer_contacts"("customerId");

CREATE INDEX "customer_profiles_categoryId_idx" ON "customer_profiles"("categoryId");
CREATE INDEX "customer_profiles_governorateId_idx" ON "customer_profiles"("governorateId");

ALTER TABLE "customer_profiles" ADD CONSTRAINT "customer_profiles_governorateId_fkey" FOREIGN KEY ("governorateId") REFERENCES "governorates"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "customer_profiles" ADD CONSTRAINT "customer_profiles_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "customer_categories"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "customer_contacts" ADD CONSTRAINT "customer_contacts_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
