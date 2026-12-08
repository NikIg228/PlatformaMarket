ALTER TABLE "SupplierOrderItem" ADD COLUMN "paidPartQuantity" DECIMAL(18,6) NOT NULL DEFAULT 0;
ALTER TABLE "SupplierOrderItem" ADD CONSTRAINT "SupplierOrderItem_paid_part_quantity_check"
  CHECK ("paidPartQuantity" >= 0 AND "paidPartQuantity" <= "acceptedQuantity");

CREATE TABLE "OrderPaidPart" (
  "id" UUID NOT NULL,
  "supplierOrderId" UUID NOT NULL,
  "invoiceDocumentId" UUID NOT NULL,
  "orderVersion" INTEGER NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "amountMinor" DECIMAL(20,0) NOT NULL,
  "deliveryAmountMinor" DECIMAL(20,0) NOT NULL,
  "itemsSnapshot" JSONB NOT NULL,
  "allocations" JSONB,
  "proposedById" UUID NOT NULL,
  "decidedById" UUID,
  "decidedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "OrderPaidPart_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "OrderPaidPart_supplierOrderId_fkey" FOREIGN KEY ("supplierOrderId") REFERENCES "SupplierOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "OrderPaidPart_supplierOrderId_createdAt_idx" ON "OrderPaidPart" ("supplierOrderId", "createdAt");
CREATE UNIQUE INDEX "OrderPaidPart_pending_order_key" ON "OrderPaidPart" ("supplierOrderId") WHERE "status" = 'PENDING';
