ALTER TABLE "SupplierOrder" ADD COLUMN "buyerBranchId" UUID;
ALTER TABLE "SupplierOrder" ADD CONSTRAINT "SupplierOrder_delivery_amount_finite"
  CHECK ("deliveryAmountMinor" < 'Infinity'::numeric);
