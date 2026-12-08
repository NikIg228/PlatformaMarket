CREATE TABLE "AgentReconciliationDispute" (
  "agentUserId" UUID NOT NULL,
  "month" CHAR(7) NOT NULL,
  "rowId" UUID NOT NULL,
  "reason" VARCHAR(1000) NOT NULL CHECK (char_length(btrim("reason")) >= 3),
  "openedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("agentUserId", "month", "rowId"),
  CONSTRAINT "AgentReconciliationDispute_draft_fkey"
    FOREIGN KEY ("agentUserId", "month") REFERENCES "AgentReconciliationDraft"("agentUserId", "month")
    ON DELETE RESTRICT ON UPDATE CASCADE
);
