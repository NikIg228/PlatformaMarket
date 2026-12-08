import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { orderProposalDraftSchema, orderProposalSnapshotSchema, platformaDeliveryTrips } from "@marketplace/schemas";
import { Prisma } from "@prisma/client";
import { bookPlatformaTrips, canCancelPlatformaDelivery, platformaQuoteFingerprint, resolveTestPlatformaQuote } from "./platforma-delivery-trips";
import { assertPlatformaHandover, executePlatformaDelivery } from "./platforma-delivery-execution";

const id = "00000000-0000-4000-8000-000000000001";
const readyAt = "2026-12-04T10:00:00Z";
const now = new Date("2026-12-04T08:00:00Z");
const draft = orderProposalDraftSchema.parse({ lines: [{ lineId: id, sourceItemId: id, offerId: id, warehouseId: id, quantity: "10",
  unitPriceMinor: "1000000", giftForLineId: null, priceTerms: "", readyAt }], terms: "Synthetic", delivery: { method: "PLATFORMA", quoteId: id,
  origin: "Warehouse", destination: "Clinic", service: "Courier", additionalServices: [], parcels: [{ weightGrams: 100, lengthMm: 10, widthMm: 10, heightMm: 10 }], readyAt } });
const tariff = { provider: "YANDEX", mode: "TEST", schedule: { kind: "TWO", firstAmountMinor: "500000", secondAmountMinor: "500000",
  secondReadyAt: "2026-12-05T10:00:00Z", first: [{ lineId: id, quantity: "6" }] } };
const guaranteedUntil = new Date("2026-12-10T10:00:00Z");

function executionFixture(carrierStatus: "BOOKED" | "IN_TRANSIT" | "HANDED_OVER" = "BOOKED") {
  const agreedProposalSnapshot = orderProposalSnapshotSchema.parse({ proposal: draft, platformaTariff: tariff,
    deliveryValidUntil: guaranteedUntil.toISOString(), deliveryGuaranteeReference: "test-id",
    money: { currency: "KZT", deliveryRecipient: "PLATFORMA", goodsAmountMinor: "10000000", deliveryAmountMinor: "1000000", totalAmountMinor: "11000000" } });
  const order = { id, commerceDataset: "TEST", status: "PARTIALLY_FULFILLED", currency: "KZT", agreedProposalSnapshot };
  const carrier = { externalId: "fixture-request", status: carrierStatus, trip: { supplierOrderId: id, number: 2 } };
  const shipment = { id, method: "MARKETPLACE_LOGISTICS", deliveryTripNumber: 2, shipmentNumber: carrier.externalId,
    status: carrierStatus === "BOOKED" ? "READY" : "IN_TRANSIT" };
  const trip = { id, number: 2, quoteId: id, amountMinor: new Prisma.Decimal(500000), paidAt: now, refundedAt: null,
    paymentReference: "fixture-capture", carrierRequest: carrier };
  const db = { platformaDeliveryTrip: { findUnique: vi.fn().mockResolvedValue(trip), update: vi.fn() },
    shipment: { findFirst: vi.fn().mockResolvedValue(shipment), update: vi.fn() }, fulfillmentStep: { updateMany: vi.fn() },
    platformaTestCarrierRequest: { findUnique: vi.fn().mockResolvedValue(carrier), update: vi.fn() } };
  return { db, order, trip, shipment };
}

function fixture() {
  const quote = { id, fingerprint: platformaQuoteFingerprint(draft), totalAmountMinor: new Prisma.Decimal(1000000), guaranteedUntil,
    recipientOrgId: id, tariff };
  const db = { platformaTestDeliveryQuote: { findFirst: vi.fn().mockResolvedValue(quote) },
    organizationCapability: { findUnique: vi.fn().mockResolvedValue({ organizationId: id }) } };
  return { db, quote, order: { id, commerceDataset: "TEST" } };
}

describe("Platforma carrier test admission", () => {
  beforeEach(() => {
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("PAYMENT_PROVIDER_MODE", "mock");
    vi.stubEnv("PLATFORMA_TEST_CARRIER", "true");
    vi.stubEnv("DATABASE_URL", "postgresql://fixture@127.0.0.1:5432/dentmarket_audit_20260914?schema=public");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("binds the guaranteed price to the order and preserves goods and delivery totals separately", async () => {
    const { db, order } = fixture();
    expect(await resolveTestPlatformaQuote(db as never, order, draft, now)).toMatchObject({ tariff });
    expect(db.platformaTestDeliveryQuote.findFirst).toHaveBeenCalledWith({ where: { id, supplierOrderId: id } });
    const parsed = orderProposalSnapshotSchema.parse({ proposal: draft, platformaTariff: tariff, deliveryValidUntil: guaranteedUntil.toISOString(),
      deliveryGuaranteeReference: "test-id", money: { currency: "KZT", deliveryRecipient: "PLATFORMA", goodsAmountMinor: "10000000", deliveryAmountMinor: "1000000", totalAmountMinor: "11000000" } });
    expect(platformaDeliveryTrips(parsed)).toMatchObject([{ goodsAmountMinor: "6000000", deliveryAmountMinor: "500000" },
      { goodsAmountMinor: "4000000", deliveryAmountMinor: "500000" }]);
  });
  it("refuses an expired or changed quote", async () => {
    const { db, order, quote } = fixture();
    db.platformaTestDeliveryQuote.findFirst.mockResolvedValueOnce({ ...quote, guaranteedUntil: now });
    await expect(resolveTestPlatformaQuote(db as never, order, draft, now)).rejects.toThrow(/Гарантия/);
    db.platformaTestDeliveryQuote.findFirst.mockResolvedValueOnce({ ...quote, fingerprint: "changed" });
    await expect(resolveTestPlatformaQuote(db as never, order, draft, now)).rejects.toThrow(/Гарантия/);
  });
  it.each(["production", "development"])("refuses fixture quotes in %s", async environment => {
    const { db, order } = fixture();
    vi.stubEnv("NODE_ENV", environment);
    await expect(resolveTestPlatformaQuote(db as never, order, draft, now)).rejects.toThrow(/недоступна/);
    expect(db.platformaTestDeliveryQuote.findFirst).not.toHaveBeenCalled();
  });
  it("refuses a local working database even in test mode", async () => {
    const { db, order } = fixture();
    vi.stubEnv("GITHUB_ACTIONS", undefined);
    vi.stubEnv("RUNNER_ENVIRONMENT", undefined);
    vi.stubEnv("DATABASE_URL", "postgresql://fixture@127.0.0.1:5432/marketplace?schema=public");
    await expect(resolveTestPlatformaQuote(db as never, order, draft, now)).rejects.toThrow(/недоступна/);
    expect(db.platformaTestDeliveryQuote.findFirst).not.toHaveBeenCalled();
  });

  it("refunds only the selected paid delivery before handoff", async () => {
    const { db, order } = executionFixture();
    await expect(executePlatformaDelivery(db as never, order as never,
      { action: "CANCEL_PLATFORMA_DELIVERY", tripNumber: 2, expectedVersion: 1, idempotencyKey: id }, now))
      .resolves.toMatchObject({ tripNumber: 2, refundAmountMinor: "500000", carrierStatus: "CANCELLED" });
    expect(db.platformaDeliveryTrip.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { supplierOrderId_number: { supplierOrderId: id, number: 2 } } }));
    expect(db.platformaDeliveryTrip.update).toHaveBeenCalledOnce();
    expect(db.shipment.update).toHaveBeenCalledWith({ where: { id }, data: { status: "CANCELLED", version: { increment: 1 } } });
    expect(db.fulfillmentStep.updateMany).toHaveBeenCalledWith({ where: { shipmentId: id, type: "DELIVERY" }, data: { status: "CANCELLED" } });
  });

  it("refuses cancellation in transit and duplicate refunds", async () => {
    const { db, order, trip } = executionFixture("IN_TRANSIT");
    const command = { action: "CANCEL_PLATFORMA_DELIVERY", tripNumber: 2, expectedVersion: 1, idempotencyKey: id } as const;
    await expect(executePlatformaDelivery(db as never, order as never, command, now)).rejects.toThrow(/до передачи/);
    db.platformaDeliveryTrip.findUnique.mockResolvedValueOnce({ ...trip, refundedAt: now });
    await expect(executePlatformaDelivery(db as never, order as never, command, now)).rejects.toThrow(/до передачи/);
    expect(db.platformaDeliveryTrip.update).not.toHaveBeenCalled();
  });

  it.each([null, "BOOKED"])("holds refunds and handoff while the booking response is unknown (%s)", async status => {
    const { db, order, trip } = executionFixture();
    db.platformaDeliveryTrip.findUnique.mockResolvedValue({ ...trip, bookingIssue: "RESPONSE_UNKNOWN", carrierRequest: status ? trip.carrierRequest : null });
    await expect(executePlatformaDelivery(db as never, order as never,
      { action: "CANCEL_PLATFORMA_DELIVERY", tripNumber: 2, expectedVersion: 1, idempotencyKey: id }, now)).rejects.toThrow(/сверьте заявку/);
    await expect(executePlatformaDelivery(db as never, order as never,
      { action: "UPDATE_PLATFORMA_TEST_CARRIER", tripNumber: 2, status: "IN_TRANSIT", expectedVersion: 1, idempotencyKey: id }, now)).rejects.toThrow(/сверьте заявку/);
    expect(db.platformaDeliveryTrip.update).not.toHaveBeenCalled();
    expect(db.shipment.findFirst).not.toHaveBeenCalled();
  });

  it("refunds only the paid delivery after a definitive rejection without a carrier request", async () => {
    const { db, order, trip } = executionFixture();
    db.platformaDeliveryTrip.findUnique.mockResolvedValue({ ...trip, carrierRequest: null, bookingIssue: "REJECTED" });
    await expect(executePlatformaDelivery(db as never, order as never,
      { action: "CANCEL_PLATFORMA_DELIVERY", tripNumber: 2, expectedVersion: 1, idempotencyKey: id }, now))
      .resolves.toMatchObject({ tripNumber: 2, refundAmountMinor: "500000", carrierStatus: null });
    expect(db.shipment.update).not.toHaveBeenCalled();
    expect(db.platformaTestCarrierRequest.update).not.toHaveBeenCalled();
  });

  it("allows cancellation after a definitive negative lookup on an expired quote", async () => {
    const { order, trip } = executionFixture();
    const lookup = vi.fn().mockResolvedValue(null);
    const update = vi.fn();
    const create = vi.fn();
    const db = {
      supplierOrder: { findUniqueOrThrow: vi.fn().mockResolvedValue({ ...order, items: [], paymentStatus: "PAID" }) },
      orderManualReturn: { count: vi.fn().mockResolvedValue(0) },
      platformaDeliveryTrip: { findMany: vi.fn().mockResolvedValue([trip]), update },
      platformaTestDeliveryQuote: { findFirst: vi.fn().mockResolvedValue({ bookingFaults: null }) },
      platformaTestCarrierRequest: { findUnique: lookup, create },
    };
    await expect(bookPlatformaTrips(db as never, id, guaranteedUntil, 2)).resolves.toEqual({ tripNumber: 2, bookingIssue: "NOT_BOOKED" });
    expect(lookup).toHaveBeenCalledWith({ where: { externalId: `TEST-YANDEX-${id}` } });
    expect(update).toHaveBeenCalledWith({ where: { id }, data: { bookingIssue: "NOT_BOOKED" } });
    expect(create).not.toHaveBeenCalled();
    expect(canCancelPlatformaDelivery({ ...trip, carrierRequest: null, bookingIssue: "NOT_BOOKED" })).toBe(true);
  });

  it("separates test carrier handover, buyer receipt, and late carrier updates", async () => {
    const { db, order, shipment } = executionFixture("IN_TRANSIT");
    await expect(assertPlatformaHandover(db as never, order as never, shipment as never)).rejects.toThrow(/вручения/);
    await expect(executePlatformaDelivery(db as never, order as never,
      { action: "UPDATE_PLATFORMA_TEST_CARRIER", tripNumber: 2, status: "HANDED_OVER", expectedVersion: 1, idempotencyKey: id }, now))
      .resolves.toMatchObject({ carrierStatus: "HANDED_OVER" });
    expect(db.shipment.update).not.toHaveBeenCalled();
    const handedOver = executionFixture("HANDED_OVER");
    await expect(assertPlatformaHandover(handedOver.db as never, handedOver.order as never, handedOver.shipment as never)).resolves.toBeUndefined();
    await expect(executePlatformaDelivery(handedOver.db as never, handedOver.order as never,
      { action: "UPDATE_PLATFORMA_TEST_CARRIER", tripNumber: 2, status: "IN_TRANSIT", expectedVersion: 1, idempotencyKey: id }, now))
      .rejects.toThrow(/вне очереди/);
  });
});
