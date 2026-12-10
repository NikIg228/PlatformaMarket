BEGIN;

ALTER TABLE "PickupDefectWait" DROP CONSTRAINT "PickupDefectWait_status_check";
ALTER TABLE "PickupDefectWait" ADD CONSTRAINT "PickupDefectWait_status_check" CHECK (
  ("status" IN ('PROPOSED', 'DECLINED', 'EXPIRED') AND "acceptedAt" IS NULL AND "stockSecuredAt" IS NULL) OR
  ("status" = 'AWAITING_STOCK' AND "acceptedAt" IS NOT NULL AND "stockSecuredAt" IS NULL) OR
  ("status" = 'STOCK_SECURED' AND "acceptedAt" IS NOT NULL AND "stockSecuredAt" IS NOT NULL) OR
  ("status" = 'SUPERSEDED_BY_REDUCTION' AND "replacementRevision" IS NOT NULL AND "acceptedAt" IS NULL AND "stockSecuredAt" IS NULL)
);

COMMIT;
