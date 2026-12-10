BEGIN;

DROP INDEX "OrderManualReturn_one_open";

CREATE UNIQUE INDEX "OrderManualReturn_one_open" ON "OrderManualReturn"("supplierOrderId")
  WHERE "status" NOT IN ('REJECTED', 'REFUND_RECEIVED', 'WITHDRAWN');

COMMIT;
