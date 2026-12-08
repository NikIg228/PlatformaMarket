CREATE TABLE "AgentReconciliationDraft" (
  "agentUserId" UUID NOT NULL REFERENCES "SupplierAgentProfile"("userId") ON DELETE RESTRICT ON UPDATE CASCADE,
  "month" CHAR(7) NOT NULL CHECK ("month" ~ '^20[0-9]{2}-(0[1-9]|1[0-2])$'),
  "savedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "rows" JSONB NOT NULL CHECK (jsonb_typeof("rows") = 'array'),
  PRIMARY KEY ("agentUserId", "month")
);

CREATE FUNCTION market_reject_agent_reconciliation_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Saved agent reconciliation drafts are immutable';
END;
$$;
CREATE TRIGGER "AgentReconciliationDraft_immutable" BEFORE UPDATE ON "AgentReconciliationDraft"
  FOR EACH ROW EXECUTE FUNCTION market_reject_agent_reconciliation_update();
