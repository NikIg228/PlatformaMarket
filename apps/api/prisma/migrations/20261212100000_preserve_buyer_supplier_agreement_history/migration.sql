BEGIN;

CREATE UNIQUE INDEX "BuyerSupplierAgreement_live_parties_status_key"
ON "BuyerSupplierAgreement"("supplierOrganizationId", "buyerOrganizationId", "status")
WHERE "status" IN ('DRAFT', 'AWAITING_SIGNATURE', 'ACTIVE', 'NON_RENEWING');

DROP INDEX "BuyerSupplierAgreement_parties_status_key";

COMMIT;
