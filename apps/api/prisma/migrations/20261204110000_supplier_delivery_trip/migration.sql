ALTER TABLE "Shipment" ADD COLUMN "deliveryTripNumber" INTEGER;
ALTER TABLE "Shipment" ADD CONSTRAINT "Shipment_delivery_trip_number_check"
  CHECK ("deliveryTripNumber" IN (1, 2));
CREATE UNIQUE INDEX "Shipment_active_delivery_trip_key"
  ON "Shipment" ("supplierOrderId", "deliveryTripNumber")
  WHERE "deliveryTripNumber" IS NOT NULL AND "status" <> 'CANCELLED';
