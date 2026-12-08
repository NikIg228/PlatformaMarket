ALTER TABLE "SupplierOrderItem" ADD COLUMN "sourceProposalId" UUID;
ALTER TABLE "SupplierOrderItem" ADD CONSTRAINT "SupplierOrderItem_sourceProposalId_fkey"
  FOREIGN KEY ("sourceProposalId") REFERENCES "OrderProposal"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "SupplierOrderItem" DROP CONSTRAINT "SupplierOrderItem_gift_check";
ALTER TABLE "SupplierOrderItem" ADD CONSTRAINT "SupplierOrderItem_gift_check" CHECK (
  ("giftForItemId" IS NULL AND ("cartItemId" IS NOT NULL OR "sourceProposalId" IS NOT NULL)) OR
  ("giftForItemId" IS NOT NULL AND "cartItemId" IS NULL AND "unitPriceMinor" = 0 AND "totalPriceMinor" = 0)
);
