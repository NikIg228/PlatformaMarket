-- CreateEnum
CREATE TYPE "CommissionFileKind" AS ENUM ('INVOICE', 'CALCULATION', 'ACT');

-- CreateTable
CREATE TABLE "CommissionPeriod" (
    "id" UUID NOT NULL,
    "supplierOrganizationId" UUID NOT NULL,
    "operatorOrganizationId" UUID NOT NULL,
    "month" CHAR(7) NOT NULL,

    CONSTRAINT "CommissionPeriod_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommissionPackageRevision" (
    "id" UUID NOT NULL,
    "periodId" UUID NOT NULL,
    "revision" INTEGER NOT NULL,
    "reason" TEXT,
    "invoiceNumber" TEXT NOT NULL,
    "commissionMinor" DECIMAL(20,0) NOT NULL,
    "facts" JSONB NOT NULL,
    "calendar" JSONB NOT NULL,
    "availableAt" TIMESTAMP(3) NOT NULL,
    "notificationId" UUID NOT NULL,

    CONSTRAINT "CommissionPackageRevision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommissionPackageFile" (
    "revisionId" UUID NOT NULL,
    "kind" "CommissionFileKind" NOT NULL,
    "fileName" TEXT NOT NULL,
    "sha256" CHAR(64) NOT NULL,
    "content" BYTEA NOT NULL,

    CONSTRAINT "CommissionPackageFile_pkey" PRIMARY KEY ("revisionId","kind")
);

-- CreateTable
CREATE TABLE "CommissionPaymentProof" (
    "id" UUID NOT NULL,
    "revisionId" UUID NOT NULL,
    "assetId" UUID NOT NULL,
    "sha256" CHAR(64) NOT NULL,
    "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CommissionPaymentProof_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommissionBankReceipt" (
    "id" UUID NOT NULL,
    "operatorOrganizationId" UUID NOT NULL,
    "periodId" UUID NOT NULL,
    "revisionId" UUID NOT NULL,
    "bankReference" TEXT NOT NULL,
    "amountMinor" DECIMAL(20,0) NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL,
    "confirmedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CommissionBankReceipt_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CommissionPeriod_operatorOrganizationId_supplierOrganizatio_idx" ON "CommissionPeriod"("operatorOrganizationId", "supplierOrganizationId", "month");

-- CreateIndex
CREATE UNIQUE INDEX "CommissionPeriod_supplierOrganizationId_month_key" ON "CommissionPeriod"("supplierOrganizationId", "month");

-- CreateIndex
CREATE UNIQUE INDEX "CommissionPackageRevision_invoiceNumber_key" ON "CommissionPackageRevision"("invoiceNumber");

-- CreateIndex
CREATE UNIQUE INDEX "CommissionPackageRevision_notificationId_key" ON "CommissionPackageRevision"("notificationId");

-- CreateIndex
CREATE UNIQUE INDEX "CommissionPackageRevision_periodId_revision_key" ON "CommissionPackageRevision"("periodId", "revision");

-- CreateIndex
CREATE UNIQUE INDEX "CommissionPaymentProof_assetId_key" ON "CommissionPaymentProof"("assetId");

-- CreateIndex
CREATE UNIQUE INDEX "CommissionPaymentProof_revisionId_sha256_key" ON "CommissionPaymentProof"("revisionId", "sha256");

-- CreateIndex
CREATE INDEX "CommissionBankReceipt_periodId_idx" ON "CommissionBankReceipt"("periodId");

-- CreateIndex
CREATE UNIQUE INDEX "CommissionBankReceipt_operatorOrganizationId_bankReference_key" ON "CommissionBankReceipt"("operatorOrganizationId", "bankReference");

-- AddForeignKey
ALTER TABLE "CommissionPeriod" ADD CONSTRAINT "CommissionPeriod_supplierOrganizationId_fkey" FOREIGN KEY ("supplierOrganizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommissionPeriod" ADD CONSTRAINT "CommissionPeriod_operatorOrganizationId_fkey" FOREIGN KEY ("operatorOrganizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommissionPackageRevision" ADD CONSTRAINT "CommissionPackageRevision_periodId_fkey" FOREIGN KEY ("periodId") REFERENCES "CommissionPeriod"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommissionPackageRevision" ADD CONSTRAINT "CommissionPackageRevision_notificationId_fkey" FOREIGN KEY ("notificationId") REFERENCES "Notification"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommissionPackageFile" ADD CONSTRAINT "CommissionPackageFile_revisionId_fkey" FOREIGN KEY ("revisionId") REFERENCES "CommissionPackageRevision"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommissionPaymentProof" ADD CONSTRAINT "CommissionPaymentProof_revisionId_fkey" FOREIGN KEY ("revisionId") REFERENCES "CommissionPackageRevision"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommissionPaymentProof" ADD CONSTRAINT "CommissionPaymentProof_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "UploadAsset"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommissionBankReceipt" ADD CONSTRAINT "CommissionBankReceipt_periodId_fkey" FOREIGN KEY ("periodId") REFERENCES "CommissionPeriod"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommissionBankReceipt" ADD CONSTRAINT "CommissionBankReceipt_revisionId_fkey" FOREIGN KEY ("revisionId") REFERENCES "CommissionPackageRevision"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "CommissionBankReceipt" ADD CONSTRAINT "CommissionBankReceipt_positive_amount" CHECK ("amountMinor" > 0);
ALTER TABLE "CommissionPackageRevision" ADD CONSTRAINT "CommissionPackageRevision_revision_positive" CHECK ("revision" > 0);
