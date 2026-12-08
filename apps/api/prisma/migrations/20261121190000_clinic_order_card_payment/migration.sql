-- Per-order card payments use PaymentAllocation.supplierOrderId for ownership
-- and uniqueness. Existing checkout payments retain their unique checkout ID.
ALTER TABLE "PaymentIntent" ALTER COLUMN "checkoutId" DROP NOT NULL;
ALTER TABLE "PaymentIntent" ADD COLUMN "cardPayerType" VARCHAR(24) NOT NULL DEFAULT 'ORGANIZATION';
ALTER TABLE "PaymentIntent" ADD CONSTRAINT "PaymentIntent_cardPayerType_check"
  CHECK ("cardPayerType" IN ('ORGANIZATION', 'INDIVIDUAL'));
