ALTER TABLE "SupplierOrder" ADD COLUMN "transferCorrectionId" UUID;
ALTER TABLE "OrderTransferClaim" ADD COLUMN "correctedAmountMinor" DECIMAL(20,0)
  CHECK ("correctedAmountMinor" >= 0);
CREATE TABLE "TransferCorrection" (
  "id" UUID NOT NULL PRIMARY KEY,
  "supplierOrderId" UUID NOT NULL REFERENCES "SupplierOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "payload" JSONB NOT NULL,
  "signature" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "TransferCorrection_supplierOrderId_createdAt_idx" ON "TransferCorrection"("supplierOrderId", "createdAt");
