import { readFile } from "node:fs/promises";

export async function verifyOrderInvoiceUpgrade(prisma, assert) {
  const schema = `invoice_upgrade_${process.pid}`;
  const migration = await readFile(new URL("../../apps/api/prisma/migrations/20261015090000_order_invoice_preparation/migration.sql", import.meta.url), "utf8");
  const invoiceWindow = await readFile(new URL("../../apps/api/prisma/migrations/20261203220000_manual_invoice_reservation/migration.sql", import.meta.url), "utf8");
  const paidParts = await readFile(new URL("../../apps/api/prisma/migrations/20261203230000_order_paid_parts/migration.sql", import.meta.url), "utf8");
  const unallocatedRefund = await readFile(new URL("../../apps/api/prisma/migrations/20261203231000_unallocated_transfer_refund/migration.sql", import.meta.url), "utf8");
  const deliveryTrip = await readFile(new URL("../../apps/api/prisma/migrations/20261204110000_supplier_delivery_trip/migration.sql", import.meta.url), "utf8");
  const platformaTrips = await readFile(new URL("../../apps/api/prisma/migrations/20261204140000_platforma_delivery_test_trips/migration.sql", import.meta.url), "utf8");
  const platformaExecution = await readFile(new URL("../../apps/api/prisma/migrations/20261204160000_platforma_delivery_test_execution/migration.sql", import.meta.url), "utf8");
  const platformaRecovery = await readFile(new URL("../../apps/api/prisma/migrations/20261204180000_platforma_test_booking_recovery/migration.sql", import.meta.url), "utf8");
  const definition = migration.match(/CREATE FUNCTION[\s\S]*?\$\$ LANGUAGE plpgsql;/)?.[0];
  assert(Boolean(definition), "Expected invoice immutability function");
  const statements = migration.replace(definition, "__FUNCTION__;").split(";").map(value => value.trim()).filter(Boolean).map(value => value === "__FUNCTION__" ? definition : value);
  const id = "10000000-0000-4000-8000-000000000001", rollback = new Error("ROLLBACK_INVOICE_UPGRADE");
  try {
    await prisma.$transaction(async tx => {
      await tx.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
      await tx.$executeRawUnsafe(`SET LOCAL search_path TO "${schema}"`);
      await tx.$executeRawUnsafe('CREATE TABLE "Document" ("id" UUID PRIMARY KEY, "source" TEXT, "checksumSha256" TEXT)');
      await tx.$executeRawUnsafe('CREATE TABLE "SupplierOrder" ("id" UUID PRIMARY KEY, "subtotalAmountMinor" NUMERIC(20,0), "manualInvoiceDocumentId" UUID)');
      await tx.$executeRawUnsafe('CREATE TABLE "OrderTransferClaim" ("id" UUID PRIMARY KEY, "supplierOrderId" UUID)');
      await tx.$executeRawUnsafe('CREATE TABLE "SupplierOrderItem" ("id" UUID PRIMARY KEY, "acceptedQuantity" NUMERIC(18,6))');
      await tx.$executeRawUnsafe(`CREATE TABLE "OrderManualReturn" ("kind" TEXT CONSTRAINT "OrderManualReturn_kind_check" CHECK ("kind" IN ('CANCELLATION','GOODS','OVERPAYMENT')))`);
      await tx.$executeRawUnsafe('CREATE TABLE "Shipment" ("supplierOrderId" UUID, "status" TEXT)');
      await tx.$executeRawUnsafe(`INSERT INTO "Document" VALUES ('${id}', 'UPLOADED', 'legacy-checksum')`);
      await tx.$executeRawUnsafe(`INSERT INTO "SupplierOrder" VALUES ('${id}', 9007199254740993, '${id}')`);
      await tx.$executeRawUnsafe(`INSERT INTO "OrderTransferClaim" VALUES ('${id}', '${id}')`);
      await tx.$executeRawUnsafe(`INSERT INTO "SupplierOrderItem" VALUES ('${id}', 1.250001)`);
      await tx.$executeRawUnsafe(`INSERT INTO "OrderManualReturn" VALUES ('GOODS')`);
      await tx.$executeRawUnsafe(`INSERT INTO "Shipment" VALUES ('${id}', 'DELIVERED')`);
      for (const statement of statements) await tx.$executeRawUnsafe(statement);
      for (const statement of invoiceWindow.split(";").map(value => value.trim()).filter(Boolean)) await tx.$executeRawUnsafe(statement);
      for (const statement of paidParts.split(";").map(value => value.trim()).filter(Boolean)) await tx.$executeRawUnsafe(statement);
      for (const statement of unallocatedRefund.split(";").map(value => value.trim()).filter(Boolean)) await tx.$executeRawUnsafe(statement);
      for (const statement of deliveryTrip.split(";").map(value => value.trim()).filter(Boolean)) await tx.$executeRawUnsafe(statement);
      const [legacyShipment] = await tx.$queryRawUnsafe('SELECT "deliveryTripNumber", "status" FROM "Shipment"');
      assert(legacyShipment.status === "DELIVERED" && legacyShipment.deliveryTripNumber === null, "Delivery migration reassigned a historical shipment");
      await tx.$executeRawUnsafe(`INSERT INTO "Shipment" VALUES ('${id}', 'CANCELLED', 1), ('${id}', 'DRAFT', 1), ('${id}', 'DRAFT', 2)`);
      await tx.$executeRawUnsafe('SAVEPOINT unique_trip');
      let duplicateTrip = false;
      try { await tx.$executeRawUnsafe(`INSERT INTO "Shipment" VALUES ('${id}', 'DRAFT', 1)`); } catch { duplicateTrip = true; }
      await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT unique_trip');
      assert(duplicateTrip, "The same active delivery trip could be recorded twice");
      for (const statement of platformaTrips.split(";").map(value => value.trim()).filter(Boolean)) await tx.$executeRawUnsafe(statement);
      const [separate] = await tx.$queryRawUnsafe('SELECT COUNT(*)::int AS count FROM "PlatformaDeliveryTrip"');
      assert(separate.count === 0, "Platforma migration invented delivery payments for historical orders");
      await tx.$executeRawUnsafe(`INSERT INTO "PlatformaTestDeliveryQuote" VALUES ('${id}', '${id}', '${id}', 'fixture', 500000, '{}', NOW())`);
      await tx.$executeRawUnsafe(`INSERT INTO "PlatformaDeliveryTrip" ("id", "supplierOrderId", "quoteId", "number", "amountMinor", "paymentReference", "paidAt") VALUES ('${id}', '${id}', '${id}', 2, 500000, 'historic-capture', NOW())`);
      await tx.$executeRawUnsafe(`INSERT INTO "PlatformaTestCarrierRequest" ("tripId", "externalId", "provider", "request") VALUES ('${id}', 'historic-booking', 'YANDEX', '{}')`);
      for (const statement of platformaExecution.split(";").map(value => value.trim()).filter(Boolean)) await tx.$executeRawUnsafe(statement);
      const [priorDelivery] = await tx.$queryRawUnsafe('SELECT "paymentReference", "refundReference", "refundedAt", request."status"::text AS "status" FROM "PlatformaDeliveryTrip" trip JOIN "PlatformaTestCarrierRequest" request ON trip."id" = request."tripId"');
      assert(priorDelivery.paymentReference === "historic-capture" && priorDelivery.refundReference === null && priorDelivery.refundedAt === null && priorDelivery.status === "BOOKED",
        "Platforma upgrade changed an existing payment or invented a handover/refund");
      for (const statement of platformaRecovery.split(";").map(value => value.trim()).filter(Boolean)) await tx.$executeRawUnsafe(statement);
      const [existingBooking] = await tx.$queryRawUnsafe('SELECT trip."bookingIssue", quote."bookingFaults", trip."paymentReference", request."externalId" FROM "PlatformaDeliveryTrip" trip JOIN "PlatformaTestDeliveryQuote" quote ON quote."id" = trip."quoteId" JOIN "PlatformaTestCarrierRequest" request ON request."tripId" = trip."id"');
      assert(existingBooking.bookingIssue === null && existingBooking.bookingFaults === null && existingBooking.paymentReference === "historic-capture" && existingBooking.externalId === "historic-booking",
        "Platforma recovery upgrade changed a paid booking or scheduled a synthetic fault for it");
      await tx.$executeRawUnsafe(`INSERT INTO "OrderManualReturn" VALUES ('UNALLOCATED_TRANSFER')`);
      const [refundKinds] = await tx.$queryRawUnsafe('SELECT array_agg("kind" ORDER BY "kind") AS kinds FROM "OrderManualReturn"');
      assert(refundKinds.kinds.join(",") === "GOODS,UNALLOCATED_TRANSFER", "Refund migration changed a historical refund or rejected unallocated cash");
      const [line] = await tx.$queryRawUnsafe('SELECT "acceptedQuantity"::text AS accepted, "paidPartQuantity"::text AS paid FROM "SupplierOrderItem"');
      const [parts] = await tx.$queryRawUnsafe('SELECT COUNT(*)::int AS count FROM "OrderPaidPart"');
      assert(line.accepted === "1.250001" && line.paid === "0.000000" && parts.count === 0, "Paid-part upgrade changed an existing agreed quantity or invented an allocation");
      const [document] = await tx.$queryRawUnsafe('SELECT * FROM "Document"');
      const [order] = await tx.$queryRawUnsafe('SELECT "subtotalAmountMinor"::text AS amount FROM "SupplierOrder"');
      assert(document.source === "UPLOADED" && document.checksumSha256 === "legacy-checksum" && order.amount === "9007199254740993", "Invoice migration changed legacy data");
      const [legacy] = await tx.$queryRawUnsafe('SELECT "manualInvoiceDocumentId", "manualInvoiceDueAt", "manualReviewUntil", "manualReserveReleasedAt" FROM "SupplierOrder"');
      assert(legacy.manualInvoiceDocumentId === id && legacy.manualInvoiceDueAt === null && legacy.manualReviewUntil === null && legacy.manualReserveReleasedAt === null, "Existing issued invoice inherited the new reservation policy");
      const [empty] = await tx.$queryRawUnsafe('SELECT COUNT(*)::int AS count FROM "OrderInvoicePreparation"');
      assert(empty.count === 0, "Migration invented invoice confirmations");
      await tx.$executeRawUnsafe(`INSERT INTO "OrderInvoicePreparation" ("documentId", "supplierOrderId", "idempotencyKey", "requestHash", "actorId", "number", "version") VALUES ('${id}', '${id}', 'key', 'hash', '${id}', 'PM-INV-TEST', 1)`);
      await tx.$executeRawUnsafe(`UPDATE "OrderInvoicePreparation" SET "confirmedAt" = NOW(), "confirmedById" = '${id}', "confirmedByName" = 'Fixture'`);
      await tx.$executeRawUnsafe('SAVEPOINT immutable_check');
      let rejected = false;
      try { await tx.$executeRawUnsafe('UPDATE "OrderInvoicePreparation" SET "confirmedAt" = NULL, "confirmedById" = NULL, "confirmedByName" = NULL'); } catch { rejected = true; }
      await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT immutable_check');
      assert(rejected, "Invoice confirmation could be erased");
      throw rollback;
    }, { timeout: 15000 });
  } catch (error) { if (error !== rollback) throw error; }
  const remaining = await prisma.$queryRaw`SELECT schema_name FROM information_schema.schemata WHERE schema_name = ${schema}`;
  assert(remaining.length === 0, "Invoice upgrade fixture leaked");
  console.log("Invoice additive upgrade PASS: uploaded documents/exact amounts preserved, no invented confirmations, immutable confirmation and schema rollback");
}
