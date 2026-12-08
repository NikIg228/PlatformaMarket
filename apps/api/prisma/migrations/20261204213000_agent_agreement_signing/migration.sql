ALTER TABLE "SupplierAgentProfile" ADD COLUMN "agreementSignerFingerprint" VARCHAR(64);
CREATE UNIQUE INDEX "SupplierAgentProfile_agreementSignerFingerprint_key" ON "SupplierAgentProfile"("agreementSignerFingerprint");

CREATE TABLE "AgentAgreementVersion" (
  "version" INTEGER PRIMARY KEY CHECK ("version" > 0),
  "title" TEXT NOT NULL CHECK (char_length(btrim("title")) BETWEEN 1 AND 160),
  "effectiveFrom" TIMESTAMP(3) NOT NULL,
  "pdf" BYTEA NOT NULL CHECK (octet_length("pdf") BETWEEN 10 AND 90000 AND substring("pdf" FROM 1 FOR 5) = convert_to('%PDF-', 'UTF8')),
  "pdfSha256" VARCHAR(64) NOT NULL CHECK ("pdfSha256" = encode(sha256("pdf"), 'hex'))
);
CREATE INDEX "AgentAgreementVersion_effectiveFrom_version_idx" ON "AgentAgreementVersion"("effectiveFrom", "version");

CREATE TABLE "AgentAgreementAcceptance" (
  "id" UUID PRIMARY KEY,
  "agentUserId" UUID NOT NULL REFERENCES "SupplierAgentProfile"("userId") ON DELETE RESTRICT ON UPDATE CASCADE,
  "version" INTEGER NOT NULL REFERENCES "AgentAgreementVersion"("version") ON DELETE RESTRICT ON UPDATE CASCADE,
  "authSessionId" UUID NOT NULL,
  "original" BYTEA NOT NULL CHECK (octet_length("original") BETWEEN 10 AND 98304),
  "originalSha256" VARCHAR(64) NOT NULL CHECK ("originalSha256" = encode(sha256("original"), 'hex')),
  "createdAt" TIMESTAMP(3) NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL CHECK ("expiresAt" > "createdAt"),
  "signedAt" TIMESTAMP(3),
  "cmsSha256" VARCHAR(64),
  "cmsEncrypted" TEXT,
  "verificationEncrypted" TEXT,
  CONSTRAINT "AgentAgreementAcceptance_complete_evidence_check" CHECK (
    ("signedAt" IS NULL AND "cmsSha256" IS NULL AND "cmsEncrypted" IS NULL AND "verificationEncrypted" IS NULL)
    OR ("signedAt" IS NOT NULL AND "cmsSha256" IS NOT NULL AND "cmsSha256" ~ '^[a-f0-9]{64}$' AND "cmsEncrypted" IS NOT NULL AND "verificationEncrypted" IS NOT NULL)
  )
);
CREATE UNIQUE INDEX "AgentAgreementAcceptance_agentUserId_version_key" ON "AgentAgreementAcceptance"("agentUserId", "version");
CREATE INDEX "AgentAgreementAcceptance_version_idx" ON "AgentAgreementAcceptance"("version");

CREATE FUNCTION market_reject_agent_agreement_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Agent agreement evidence is immutable';
END;
$$;
CREATE TRIGGER "AgentAgreementVersion_immutable" BEFORE UPDATE ON "AgentAgreementVersion"
  FOR EACH ROW EXECUTE FUNCTION market_reject_agent_agreement_update();
CREATE TRIGGER "AgentAgreementAcceptance_signed_immutable" BEFORE UPDATE ON "AgentAgreementAcceptance"
  FOR EACH ROW WHEN (OLD."signedAt" IS NOT NULL) EXECUTE FUNCTION market_reject_agent_agreement_update();
