CREATE TABLE "SupplierShippingPackage" (
  "offerId" UUID PRIMARY KEY REFERENCES "SupplierOffer"("id") ON DELETE CASCADE,
  "organizationId" UUID NOT NULL REFERENCES "Organization"("id") ON DELETE RESTRICT,
  "version" INTEGER NOT NULL DEFAULT 1,
  "package" JSONB NOT NULL,
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE "CartDeliveryQuote" (
  "id" UUID PRIMARY KEY,
  "cartId" UUID NOT NULL REFERENCES "Cart"("id") ON DELETE CASCADE,
  "organizationId" UUID NOT NULL REFERENCES "Organization"("id") ON DELETE RESTRICT,
  "fingerprint" TEXT NOT NULL,
  "input" JSONB NOT NULL,
  "quote" JSONB NOT NULL,
  "expiresAt" TIMESTAMPTZ NOT NULL,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "CartDeliveryQuote_cartId_idx" ON "CartDeliveryQuote"("cartId");
