CREATE TABLE "PickupDefectWait" (
  "supplierOrderId" UUID PRIMARY KEY REFERENCES "SupplierOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "orderItemId" UUID NOT NULL REFERENCES "SupplierOrderItem"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "quantity" DECIMAL(18,6) NOT NULL CHECK ("quantity" > 0),
  "reason" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PROPOSED',
  "originalReadyAt" TIMESTAMP(3) NOT NULL,
  "proposedReadyAt" TIMESTAMP(3) NOT NULL,
  "acceptedAt" TIMESTAMP(3),
  "stockSecuredAt" TIMESTAMP(3),
  CHECK ("proposedReadyAt" > "originalReadyAt"),
  CHECK (
    ("status" IN ('PROPOSED', 'DECLINED') AND "acceptedAt" IS NULL AND "stockSecuredAt" IS NULL) OR
    ("status" = 'AWAITING_STOCK' AND "acceptedAt" IS NOT NULL AND "stockSecuredAt" IS NULL) OR
    ("status" = 'STOCK_SECURED' AND "acceptedAt" IS NOT NULL AND "stockSecuredAt" IS NOT NULL)
  )
);

CREATE INDEX "PickupDefectWait_orderItemId_idx" ON "PickupDefectWait"("orderItemId");
