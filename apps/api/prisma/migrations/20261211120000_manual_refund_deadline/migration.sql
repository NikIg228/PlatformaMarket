BEGIN;

ALTER TABLE "OrderManualReturn"
  ADD COLUMN "refundDueAt" TIMESTAMP(3),
  ADD COLUMN "refundEscalatedAt" TIMESTAMP(3);

CREATE INDEX "OrderManualReturn_refundEscalatedAt_refundDueAt_idx"
  ON "OrderManualReturn"("refundEscalatedAt", "refundDueAt");

COMMIT;
