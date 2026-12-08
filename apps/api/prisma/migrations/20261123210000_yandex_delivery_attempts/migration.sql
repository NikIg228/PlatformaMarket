CREATE TABLE "YandexDeliveryAttempt" (
  "id" UUID NOT NULL PRIMARY KEY,
  "orderId" UUID NOT NULL REFERENCES "SupplierOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "warehouseId" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "requestId" UUID NOT NULL,
  "requestHash" TEXT NOT NULL,
  "conditionsHash" TEXT NOT NULL,
  "request" JSONB NOT NULL,
  "state" TEXT NOT NULL DEFAULT 'PREPARED',
  "operation" TEXT,
  "observation" JSONB,
  "version" INTEGER NOT NULL DEFAULT 0,
  "leaseUntil" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "YandexDeliveryAttempt_state_check" CHECK ("state" IN ('PREPARED','PENDING','SYNCED','UNKNOWN')),
  CONSTRAINT "YandexDeliveryAttempt_operation_check" CHECK ("operation" IS NULL OR "operation" IN ('CREATE','INFO','ACCEPT','CANCEL'))
);
CREATE UNIQUE INDEX "YandexDeliveryAttempt_requestId_key" ON "YandexDeliveryAttempt"("requestId");
CREATE UNIQUE INDEX "YandexDeliveryAttempt_orderId_warehouseId_key" ON "YandexDeliveryAttempt"("orderId","warehouseId");
CREATE INDEX "YandexDeliveryAttempt_organizationId_state_leaseUntil_idx" ON "YandexDeliveryAttempt"("organizationId","state","leaseUntil");
