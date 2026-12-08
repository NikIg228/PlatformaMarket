ALTER TYPE "CartStatus" ADD VALUE IF NOT EXISTS 'DRAFT';
ALTER TABLE "Cart" ADD COLUMN "purchaseDraftRequest" JSONB;
ALTER TABLE "SupplierOrder" ADD COLUMN "deliveryRequest" JSONB;
