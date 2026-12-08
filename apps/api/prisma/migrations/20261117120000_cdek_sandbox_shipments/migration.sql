CREATE TABLE "CdekSandboxShipment" (
    "id" UUID NOT NULL,
    "orderId" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "actorId" UUID NOT NULL,
    "number" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "selection" JSONB NOT NULL,
    "state" TEXT NOT NULL,
    "providerId" UUID,
    "trackingNumber" TEXT,
    "providerStatus" TEXT,
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CdekSandboxShipment_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "CdekSandboxShipment_orderId_key" ON "CdekSandboxShipment"("orderId");
CREATE UNIQUE INDEX "CdekSandboxShipment_number_key" ON "CdekSandboxShipment"("number");
ALTER TABLE "CdekSandboxShipment" ADD CONSTRAINT "CdekSandboxShipment_orderId_fkey"
 FOREIGN KEY ("orderId") REFERENCES "SupplierOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
