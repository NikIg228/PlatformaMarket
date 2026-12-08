-- AlterTable
ALTER TABLE "SupplierOrder" ADD COLUMN     "agreedProposalSnapshot" JSONB,
ADD COLUMN     "deliveryAmountMinor" DECIMAL(20,0) NOT NULL DEFAULT 0,
ADD COLUMN     "deliveryRecipient" TEXT NOT NULL DEFAULT 'NONE',
ADD COLUMN     "deliveryValidUntil" TIMESTAMP(3),
ADD COLUMN     "proposalState" TEXT NOT NULL DEFAULT 'NONE';

-- CreateTable
CREATE TABLE "OrderProposal" (
    "id" UUID NOT NULL,
    "supplierOrderId" UUID NOT NULL,
    "sequence" INTEGER NOT NULL,
    "baseVersion" INTEGER NOT NULL,
    "publishedVersion" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "reason" TEXT NOT NULL,
    "proposedById" UUID NOT NULL,
    "previousSnapshot" JSONB,
    "snapshot" JSONB NOT NULL,
    "issuedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "remindedAt" TIMESTAMP(3),
    "decidedAt" TIMESTAMP(3),
    "decidedById" UUID,

    CONSTRAINT "OrderProposal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrderChangeRequest" (
    "id" UUID NOT NULL,
    "supplierOrderId" UUID NOT NULL,
    "requestedById" UUID NOT NULL,
    "comment" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closedAt" TIMESTAMP(3),

    CONSTRAINT "OrderChangeRequest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "OrderProposal_status_expiresAt_idx" ON "OrderProposal"("status", "expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "OrderProposal_supplierOrderId_sequence_key" ON "OrderProposal"("supplierOrderId", "sequence");

-- CreateIndex
CREATE INDEX "OrderChangeRequest_supplierOrderId_createdAt_idx" ON "OrderChangeRequest"("supplierOrderId", "createdAt");

-- AddForeignKey
ALTER TABLE "OrderProposal" ADD CONSTRAINT "OrderProposal_supplierOrderId_fkey" FOREIGN KEY ("supplierOrderId") REFERENCES "SupplierOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderChangeRequest" ADD CONSTRAINT "OrderChangeRequest_supplierOrderId_fkey" FOREIGN KEY ("supplierOrderId") REFERENCES "SupplierOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE UNIQUE INDEX "OrderProposal_one_pending_per_order" ON "OrderProposal"("supplierOrderId") WHERE "status" = 'PENDING';
CREATE UNIQUE INDEX "OrderChangeRequest_one_open_per_actor" ON "OrderChangeRequest"("supplierOrderId", "requestedById") WHERE "status" = 'OPEN';

ALTER TABLE "SupplierOrder" ADD CONSTRAINT "SupplierOrder_proposal_state_check"
  CHECK ("proposalState" IN ('NONE', 'PENDING', 'REVIEW_REQUIRED', 'AGREED')),
  ADD CONSTRAINT "SupplierOrder_delivery_money_check"
  CHECK ("deliveryAmountMinor" >= 0 AND "deliveryRecipient" IN ('NONE', 'SUPPLIER', 'PLATFORMA')
    AND ("deliveryRecipient" <> 'NONE' OR "deliveryAmountMinor" = 0));
ALTER TABLE "OrderProposal" ADD CONSTRAINT "OrderProposal_lifecycle_check"
  CHECK ("sequence" > 0 AND "baseVersion" > 0 AND "publishedVersion" > "baseVersion"
    AND "expiresAt" > "issuedAt"
    AND "status" IN ('PENDING', 'ACCEPTED', 'DISCUSSED', 'SUPERSEDED', 'EXPIRED', 'CANCELLED'));
ALTER TABLE "OrderChangeRequest" ADD CONSTRAINT "OrderChangeRequest_status_check"
  CHECK ("status" IN ('OPEN', 'WITHDRAWN', 'ANSWERED', 'CANCELLED'));
