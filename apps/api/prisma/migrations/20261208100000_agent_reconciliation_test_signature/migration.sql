CREATE TABLE "AgentReconciliationTestSignature" (
  "agentUserId" UUID NOT NULL,
  "month" CHAR(7) NOT NULL,
  "verifiedAt" TIMESTAMP(3) NOT NULL,
  "original" BYTEA NOT NULL,
  "originalSha256" VARCHAR(64) NOT NULL,
  "cmsSha256" VARCHAR(64) NOT NULL,
  "cmsEncrypted" TEXT NOT NULL,
  "policySha256" VARCHAR(64) NOT NULL,
  CONSTRAINT "AgentReconciliationTestSignature_pkey" PRIMARY KEY ("agentUserId", "month"),
  CONSTRAINT "AgentReconciliationTestSignature_draft_fkey" FOREIGN KEY ("agentUserId", "month")
    REFERENCES "AgentReconciliationDraft"("agentUserId", "month") ON DELETE RESTRICT ON UPDATE CASCADE
);
