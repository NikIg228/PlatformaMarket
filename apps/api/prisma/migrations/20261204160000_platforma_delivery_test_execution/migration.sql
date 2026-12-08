CREATE TYPE "PlatformaTestCarrierStatus" AS ENUM ('BOOKED', 'IN_TRANSIT', 'HANDED_OVER', 'CANCELLED');

ALTER TABLE "PlatformaTestCarrierRequest"
  ADD COLUMN "status" "PlatformaTestCarrierStatus" NOT NULL DEFAULT 'BOOKED';

ALTER TABLE "PlatformaDeliveryTrip"
  ADD COLUMN "refundReference" TEXT UNIQUE,
  ADD COLUMN "refundedAt" TIMESTAMP(3),
  ADD CONSTRAINT "PlatformaDeliveryTrip_refund_check"
    CHECK (("refundedAt" IS NULL) = ("refundReference" IS NULL) AND
      ("refundedAt" IS NULL OR ("paidAt" IS NOT NULL AND "refundedAt" >= "paidAt")));
