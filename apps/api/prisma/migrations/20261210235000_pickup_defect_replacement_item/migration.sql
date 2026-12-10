BEGIN;

ALTER TABLE "SupplierOrderItem" ADD COLUMN "replacementForItemId" UUID;
CREATE UNIQUE INDEX "SupplierOrderItem_replacementForItemId_key" ON "SupplierOrderItem"("replacementForItemId");
ALTER TABLE "SupplierOrderItem" ADD CONSTRAINT "SupplierOrderItem_replacementForItemId_fkey"
  FOREIGN KEY ("replacementForItemId") REFERENCES "SupplierOrderItem"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

ALTER TABLE "SupplierOrderItem" DROP CONSTRAINT "SupplierOrderItem_gift_check";
ALTER TABLE "SupplierOrderItem" ADD CONSTRAINT "SupplierOrderItem_gift_check" CHECK (
  ("replacementForItemId" IS NULL AND (
    ("giftForItemId" IS NULL AND ("cartItemId" IS NOT NULL OR "sourceProposalId" IS NOT NULL)) OR
    ("giftForItemId" IS NOT NULL AND "cartItemId" IS NULL AND "unitPriceMinor" = 0 AND "totalPriceMinor" = 0)
  )) OR
  ("replacementForItemId" IS NOT NULL AND "replacementForItemId" <> "id" AND
    "giftForItemId" IS NULL AND "cartItemId" IS NULL AND "sourceProposalId" IS NULL)
);

COMMIT;
