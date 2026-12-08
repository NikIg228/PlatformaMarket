ALTER TABLE "SupplierOrder"
  ADD COLUMN "manualInvoiceDueAt" TIMESTAMP(3),
  ADD COLUMN "manualReviewUntil" TIMESTAMP(3),
  ADD COLUMN "manualReserveReleasedAt" TIMESTAMP(3),
  ADD COLUMN "manualInvoiceCalendar" JSONB;

CREATE INDEX "SupplierOrder_manualInvoiceDueAt_manualReserveReleasedAt_idx"
  ON "SupplierOrder" ("manualInvoiceDueAt", "manualReserveReleasedAt");

ALTER TABLE "OrderTransferClaim" ADD COLUMN "bankReference" TEXT;
CREATE UNIQUE INDEX "OrderTransferClaim_supplierOrderId_bankReference_key"
  ON "OrderTransferClaim" ("supplierOrderId", "bankReference");
