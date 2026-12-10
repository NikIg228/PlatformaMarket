ALTER TABLE "OrderManualReturn"
  DROP CONSTRAINT "OrderManualReturn_kind_check",
  ADD CONSTRAINT "OrderManualReturn_kind_check"
    CHECK ("kind" IN ('CANCELLATION', 'PARTIAL_CANCELLATION', 'GOODS', 'OVERPAYMENT', 'UNALLOCATED_TRANSFER'));
