CREATE TABLE "SupplierDeliverySettings" (
  "supplierOrganizationId" UUID PRIMARY KEY REFERENCES "SupplierProfile"("organizationId") ON DELETE CASCADE,
  "version" INTEGER NOT NULL DEFAULT 1,
  "policy" JSONB NOT NULL,
  "updatedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
