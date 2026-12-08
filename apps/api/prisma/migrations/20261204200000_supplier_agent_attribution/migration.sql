CREATE TYPE "AgentInvitationSource" AS ENUM ('MANUAL', 'LINK');

ALTER TABLE "RegistrationIntent"
  ADD COLUMN "agentCode" VARCHAR(16),
  ADD COLUMN "agentCodeSource" "AgentInvitationSource",
  ADD CONSTRAINT "RegistrationIntent_agent_code_check" CHECK (
    ("agentCode" IS NULL AND "agentCodeSource" IS NULL) OR
    ("agentCode" IS NOT NULL AND "agentCodeSource" IS NOT NULL AND
     "capability" = 'SUPPLIER' AND "agentCode" ~ '^[0-9A-F]{16}$')
  );

CREATE TABLE "SupplierAgentProfile" (
  "userId" UUID NOT NULL,
  "code" VARCHAR(16) NOT NULL,
  "status" "RecordStatus" NOT NULL DEFAULT 'ACTIVE',
  "activatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "SupplierAgentProfile_pkey" PRIMARY KEY ("userId"),
  CONSTRAINT "SupplierAgentProfile_code_check" CHECK ("code" ~ '^[0-9A-F]{16}$'),
  CONSTRAINT "SupplierAgentProfile_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "SupplierAgentProfile_code_key" ON "SupplierAgentProfile"("code");

CREATE TABLE "SupplierAgentAttribution" (
  "supplierOrganizationId" UUID NOT NULL,
  "agentUserId" UUID NOT NULL,
  "registrationId" UUID NOT NULL,
  "source" "AgentInvitationSource" NOT NULL,
  "attributedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "firstReceivedAt" TIMESTAMP(3),
  CONSTRAINT "SupplierAgentAttribution_pkey" PRIMARY KEY ("supplierOrganizationId"),
  CONSTRAINT "SupplierAgentAttribution_first_receipt_check" CHECK ("firstReceivedAt" IS NULL OR "firstReceivedAt" >= "attributedAt"),
  CONSTRAINT "SupplierAgentAttribution_supplierOrganizationId_fkey" FOREIGN KEY ("supplierOrganizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "SupplierAgentAttribution_agentUserId_fkey" FOREIGN KEY ("agentUserId") REFERENCES "SupplierAgentProfile"("userId") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "SupplierAgentAttribution_registrationId_fkey" FOREIGN KEY ("registrationId") REFERENCES "RegistrationIntent"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "SupplierAgentAttribution_registrationId_key" ON "SupplierAgentAttribution"("registrationId");
CREATE INDEX "SupplierAgentAttribution_agentUserId_attributedAt_idx" ON "SupplierAgentAttribution"("agentUserId", "attributedAt");
