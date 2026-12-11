ALTER TABLE "PaymentAllocation" ADD COLUMN "activeSupplierOrderId" UUID;

UPDATE "PaymentAllocation" SET "activeSupplierOrderId" = "supplierOrderId";

CREATE UNIQUE INDEX "PaymentAllocation_activeSupplierOrderId_key"
  ON "PaymentAllocation"("activeSupplierOrderId");
CREATE INDEX "PaymentAllocation_supplierOrderId_idx" ON "PaymentAllocation"("supplierOrderId");

ALTER TABLE "PaymentAllocation"
  ADD CONSTRAINT "PaymentAllocation_activeSupplierOrderId_fkey"
  FOREIGN KEY ("activeSupplierOrderId") REFERENCES "SupplierOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "PaymentAllocation_active_order_check"
  CHECK ("activeSupplierOrderId" IS NOT DISTINCT FROM "supplierOrderId" OR
         ("activeSupplierOrderId" IS NULL AND "status" = 'FAILED'));

-- Existing writers still provide the historical order key only.
CREATE FUNCTION set_active_payment_allocation_order() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW."activeSupplierOrderId" := COALESCE(NEW."activeSupplierOrderId", NEW."supplierOrderId");
  RETURN NEW;
END;
$$;

CREATE TRIGGER payment_allocation_active_order_before_insert
BEFORE INSERT ON "PaymentAllocation" FOR EACH ROW EXECUTE FUNCTION set_active_payment_allocation_order();

DROP INDEX "PaymentAllocation_supplierOrderId_key";
