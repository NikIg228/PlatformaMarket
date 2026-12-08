CREATE TABLE "PlatformaTestDeliveryQuote" (
  "id" UUID PRIMARY KEY,
  "supplierOrderId" UUID NOT NULL REFERENCES "SupplierOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "recipientOrgId" UUID NOT NULL,
  "fingerprint" TEXT NOT NULL,
  "totalAmountMinor" DECIMAL(20,0) NOT NULL CHECK ("totalAmountMinor" >= 0),
  "tariff" JSONB NOT NULL,
  "guaranteedUntil" TIMESTAMP(3) NOT NULL
);
CREATE INDEX "PlatformaTestDeliveryQuote_supplierOrderId_idx" ON "PlatformaTestDeliveryQuote" ("supplierOrderId");

CREATE TABLE "PlatformaDeliveryTrip" (
  "id" UUID PRIMARY KEY,
  "supplierOrderId" UUID NOT NULL REFERENCES "SupplierOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "quoteId" UUID NOT NULL REFERENCES "PlatformaTestDeliveryQuote"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "number" INTEGER NOT NULL CHECK ("number" IN (1,2)),
  "amountMinor" DECIMAL(20,0) NOT NULL CHECK ("amountMinor" >= 0),
  "paymentReference" TEXT UNIQUE,
  "paidAt" TIMESTAMP(3),
  "readyAt" TIMESTAMP(3),
  CHECK (("paidAt" IS NULL) = ("paymentReference" IS NULL)),
  UNIQUE ("supplierOrderId", "number")
);

CREATE TABLE "PlatformaTestCarrierRequest" (
  "tripId" UUID PRIMARY KEY REFERENCES "PlatformaDeliveryTrip"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "externalId" TEXT NOT NULL UNIQUE,
  "provider" TEXT NOT NULL CHECK ("provider" IN ('YANDEX','CDEK','JANAPOST')),
  "request" JSONB NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
