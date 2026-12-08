CREATE TABLE "AgentReceiptCorrection" (
  "id" UUID PRIMARY KEY,
  "receiptEventId" UUID NOT NULL,
  "discrepancyId" UUID NOT NULL,
  "confirmedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "originalReceiptAt" TIMESTAMP(3) NOT NULL,
  "quantity" DECIMAL(18,6),
  "goodsAmountMinor" DECIMAL(20,0) NOT NULL,
  "includedInReconciliation" BOOLEAN NOT NULL,
  CONSTRAINT "AgentReceiptCorrection_receipt_fkey" FOREIGN KEY ("receiptEventId") REFERENCES "OrderWorkflowEvent"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "AgentReceiptCorrection_discrepancy_fkey" FOREIGN KEY ("discrepancyId") REFERENCES "OrderDiscrepancy"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "AgentReceiptCorrection_receiptEventId_key" ON "AgentReceiptCorrection"("receiptEventId");
CREATE UNIQUE INDEX "AgentReceiptCorrection_discrepancyId_key" ON "AgentReceiptCorrection"("discrepancyId");
CREATE INDEX "AgentReceiptCorrection_confirmedAt_idx" ON "AgentReceiptCorrection"("confirmedAt");

CREATE FUNCTION market_reject_agent_receipt_correction_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Confirmed agent receipt corrections are immutable';
END;
$$;
CREATE TRIGGER "AgentReceiptCorrection_immutable" BEFORE UPDATE ON "AgentReceiptCorrection"
  FOR EACH ROW EXECUTE FUNCTION market_reject_agent_receipt_correction_update();
