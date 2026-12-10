BEGIN;

ALTER TABLE "PickupDefectWait"
  ADD COLUMN "replacementRevision" INTEGER,
  ADD COLUMN "replacementDeadlineAt" TIMESTAMP(3),
  ADD COLUMN "replacementPublishedById" UUID;

ALTER TABLE "PickupDefectWait" DROP CONSTRAINT "PickupDefectWait_check";
ALTER TABLE "PickupDefectWait" DROP CONSTRAINT "PickupDefectWait_check1";
ALTER TABLE "PickupDefectWait" ADD CONSTRAINT "PickupDefectWait_ready_at_check" CHECK (
  "proposedReadyAt" > "originalReadyAt" OR ("replacement" IS NOT NULL AND "proposedReadyAt" = "originalReadyAt")
);
ALTER TABLE "PickupDefectWait" ADD CONSTRAINT "PickupDefectWait_replacement_deadline_check" CHECK (
  ("replacementRevision" IS NULL AND "replacementDeadlineAt" IS NULL AND "replacementPublishedById" IS NULL AND "status" <> 'EXPIRED') OR
  ("replacement" IS NOT NULL AND "replacementRevision" IS NOT NULL AND "replacementRevision" > 0 AND
    "replacementDeadlineAt" IS NOT NULL AND "replacementPublishedById" IS NOT NULL AND "status" <> 'AWAITING_STOCK')
);
ALTER TABLE "PickupDefectWait" ADD CONSTRAINT "PickupDefectWait_status_check" CHECK (
  ("status" IN ('PROPOSED', 'DECLINED', 'EXPIRED') AND "acceptedAt" IS NULL AND "stockSecuredAt" IS NULL) OR
  ("status" = 'AWAITING_STOCK' AND "acceptedAt" IS NOT NULL AND "stockSecuredAt" IS NULL) OR
  ("status" = 'STOCK_SECURED' AND "acceptedAt" IS NOT NULL AND "stockSecuredAt" IS NOT NULL)
);

CREATE INDEX "PickupDefectWait_replacement_deadline_idx" ON "PickupDefectWait"("status", "replacementDeadlineAt", "supplierOrderId");

COMMIT;
