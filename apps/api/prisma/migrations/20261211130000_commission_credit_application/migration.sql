CREATE TABLE "CommissionCreditApplication" (
    "id" UUID NOT NULL,
    "sourcePackageId" UUID NOT NULL,
    "targetPackageId" UUID NOT NULL,
    "amountMinor" DECIMAL(20, 0) NOT NULL,
    "appliedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CommissionCreditApplication_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "CommissionCreditApplication_positive_amount" CHECK ("amountMinor" > 0),
    CONSTRAINT "CommissionCreditApplication_distinct_packages" CHECK ("sourcePackageId" <> "targetPackageId"),
    CONSTRAINT "CommissionCreditApplication_sourcePackageId_fkey" FOREIGN KEY ("sourcePackageId") REFERENCES "CommissionPackageRevision"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "CommissionCreditApplication_targetPackageId_fkey" FOREIGN KEY ("targetPackageId") REFERENCES "CommissionPackageRevision"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX "CommissionCreditApplication_sourcePackageId_idx" ON "CommissionCreditApplication"("sourcePackageId");
CREATE INDEX "CommissionCreditApplication_targetPackageId_idx" ON "CommissionCreditApplication"("targetPackageId");
