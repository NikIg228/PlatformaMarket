import { describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";
import { ConflictException } from "@nestjs/common";
import { CommerceService } from "./commerce.service";
import { defaultSupplierCalendar } from "@marketplace/schemas";
import { supplierResponseDeadline } from "./supplier-calendar-rules";
vi.mock("../../platform/config/environment", () => ({ environment: () => ({ DEPLOYMENT_PROFILE: "pilot" }) }));

const decimal = (value: string) => new Prisma.Decimal(value);
const context = { actorId: "actor", organizationId: "buyer" };
const terms = {
  saleUnitId: null, saleUnitName: null, packagingId: null, packagingName: null, baseUnitsPerSaleUnit: "1",
  packagingUnitId: null, packagingQuantity: null, includesVat: true, vatRate: "12",
};

function fixture() {
  const snapshot = {
    resolvedAt: new Date().toISOString(), offerVersion: 1, source: "BASE", ruleId: "price",
    unitPriceMinor: "9007199254740993", quantity: "1", totalPriceMinor: "9007199254740993",
    currency: "KZT", minimumOrderQuantity: "1", orderIncrement: "1",
    availableQuantity: "10", fulfillmentStatus: "AVAILABLE", commercialTerms: terms,
  };
  const cart = {
    id: "cart", buyerOrganizationId: "buyer", version: 3, status: "ACTIVE", currency: "KZT", checkout: null,
    items: [{ id: "line", offerId: "offer", offer:{supplierOrganizationId:'supplier'}, quantity: decimal("1"),
      unitPriceMinor: decimal(snapshot.unitPriceMinor), totalPriceMinor: decimal(snapshot.totalPriceMinor),
      currency: "KZT", pricingSnapshot: snapshot }],
  };
  const offer = {
    id: "offer", version: 1, supplierOrganizationId: "supplier", productVariantId: "variant",
    saleUnitId: null, packagingId: null, packaging: null, baseUnitsPerSaleUnit: decimal("1"),
    minimumOrderQuantity: decimal("1"), orderIncrement: decimal("1"), confirmationMode: "MANUAL",
    publication: { allowedBuyerIds: [] }, contractPrices: [], priceTiers: [],
    prices: [{ id: "price", amountMinor: decimal(snapshot.unitPriceMinor), currency: "KZT",
      validFrom: new Date(0), validTo: null, includesVat: true, vatRate: decimal("12") }],
    inventoryBalances: [{ id: "balance", version: 1, warehouseId: "warehouse",
      quantityAvailable: decimal("10"), freshnessStatus: "FRESH", lots: [], _count: { lots: 0 } }],
  };
  const tx = {
    supplierProfile: { findUnique: vi.fn().mockResolvedValue({ status: "ACTIVE", workingCalendar: null, workingCalendarVersion: 0 }) },
    supplierOffer: { findFirst: vi.fn().mockResolvedValue(offer) },
    cart: { updateMany: vi.fn().mockResolvedValue({ count: 1 }), update: vi.fn() },
    cartItem: { update: vi.fn() },
    checkout: { create: vi.fn(async (_input: { data: { totalAmountMinor: Prisma.Decimal } }) => ({ id: "checkout" })), update: vi.fn() },
    buyerSupplierAgreement: { findFirst: vi.fn().mockResolvedValue(null) },
    supplierOrder: { create: vi.fn().mockResolvedValue({ id: "order" }), update: vi.fn(), findMany: vi.fn().mockResolvedValue([{ id: "order", subtotalAmountMinor: decimal("9007199254740993"), buyer: { commerceDataset: "TEST" }, supplier: { commerceDataset: "TEST" } }]) },
    commerceMetricEvent: { create: vi.fn() },
    supplierOrderItem: { create: vi.fn(async (_input: { data: { unitPriceMinor: string } }) => ({ id: "order-item" })), },
    auditLog: { create: vi.fn() }, outboxEvent: { create: vi.fn() },
  };
  const prisma = {
    supplierOffer: { findFirst: vi.fn(() => { throw new Error("Price read outside checkout transaction"); }) },
    $transaction: vi.fn(async (run: (client: typeof tx) => unknown, _options?: unknown) => run(tx)),
    checkout: { findUnique: vi.fn().mockResolvedValue(null) },
  };
  const inventory = { reserveForOrder: vi.fn().mockResolvedValue({ id: "reservation" }) };
  const service = new CommerceService(prisma as never, inventory as never,
    { ensure: vi.fn() } as never, {} as never, { assertOfferAllowed: vi.fn() } as never,
    { assertActive: vi.fn() } as never);
  vi.spyOn(service as unknown as { requireCart: () => Promise<typeof cart> }, "requireCart").mockResolvedValue(cart);
  vi.spyOn(service, "getCheckout").mockResolvedValue({ id: "checkout" } as never);
  const run = () => service.checkout("cart", { expectedVersion: 3, idempotencyKey: "same-key" }, context);
  return { service, prisma, tx, inventory, cart, offer, run };
}

describe("checkout accepted commercial snapshot", () => {
  it("requires delivery for a purchase draft and persists it without charging an unknown delivery amount", async () => {
    const { service, cart, tx, inventory } = fixture(); cart.status = 'DRAFT';
    await expect(service.checkout('cart', {expectedVersion:3,idempotencyKey:'purchase-1'}, context)).rejects.toThrow('Укажите способ доставки');
    expect(inventory.reserveForOrder).not.toHaveBeenCalled();
    await service.checkout('cart', {expectedVersion:3,idempotencyKey:'purchase-1',deliveryRequest:{method:'SUPPLIER',address:'Test address 1'}}, context);
    expect(tx.supplierOrder.create).toHaveBeenCalledWith({data:expect.objectContaining({deliveryRequest:{method:'SUPPLIER',address:'Test address 1'}})});
    expect(tx.cart.updateMany).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({status:'DRAFT'})}));
    const start = tx.supplierOrder.create.mock.calls[0]![0].data.responseStartedAt;
    expect(tx.outboxEvent.create).toHaveBeenCalledWith({data:{aggregateType:'SupplierOrder',aggregateId:'order',eventType:'SupplierOrderCreated',availableAt:start,payload:{supplierOrganizationId:'supplier',supplierOrderId:'order',notificationAt:start.toISOString()}}});
  });
  it("reads terms once inside the serializable write transaction and keeps exact money", async () => {
    const { run, prisma, tx } = fixture();
    await run();
    expect(prisma.supplierOffer.findFirst).not.toHaveBeenCalled();
    expect(tx.supplierOffer.findFirst).toHaveBeenCalledTimes(1);
    expect(prisma.$transaction.mock.calls[0]?.[1]).toEqual({ isolationLevel: "Serializable" });
    expect(tx.supplierOrderItem.create.mock.calls[0]?.[0].data.unitPriceMinor).toBe("9007199254740993");
    expect(tx.checkout.create.mock.calls[0]?.[0].data.totalAmountMinor.toString()).toBe("9007199254740993");
    expect(tx.commerceMetricEvent.create).toHaveBeenCalledWith({ data: { supplierOrderId: "order", sourceKey: "created:order", kind: "CREATED", goodsAmountMinor: "9007199254740993", commissionAmountMinor: "900719925474099" } });
  });

  it("captures the supplier calendar and deadline in the same order transaction", async () => {
    const { run, tx } = fixture();
    await run();
    const data = tx.supplierOrder.create.mock.calls[0]![0].data;
    expect(data.responseCalendar).toEqual({ source: "DEFAULT", version: 0, calendar: defaultSupplierCalendar() });
    expect(data.responseDeadlineAt).toEqual(supplierResponseDeadline(data.responseStartedAt, data.responseCalendar.calendar));
    expect(tx.supplierProfile.findUnique).toHaveBeenCalledTimes(1);
  });

  it.each(["price", "vat", "packaging", "legacy"])("requires consent for changed %s before creating orders or reserves", async (change) => {
    const { run, tx, inventory, cart, offer } = fixture();
    if (change === "price") offer.prices[0].amountMinor = decimal("9007199254740994");
    if (change === "vat") offer.prices[0].vatRate = decimal("16");
    if (change === "packaging") offer.baseUnitsPerSaleUnit = decimal("10");
    if (change === "legacy") delete (cart.items[0].pricingSnapshot as { commercialTerms?: unknown }).commercialTerms;
    await expect(run()).rejects.toMatchObject({ response: {
      code: "CART_REVALIDATION_REQUIRED", validation: { requiresAcceptance: true, canCheckout: false },
    } });
    expect(tx.checkout.create).not.toHaveBeenCalled();
    expect(tx.supplierOrderItem.create).not.toHaveBeenCalled();
    expect(inventory.reserveForOrder).not.toHaveBeenCalled();
  });

  it("does not treat JSONB property order as changed commercial terms", async () => {
    const { run, cart } = fixture();
    cart.items[0].pricingSnapshot.commercialTerms = Object.fromEntries(Object.entries(terms).reverse()) as typeof terms;
    await expect(run()).resolves.toEqual({ id: "checkout" });
  });

  it("replays the same key without another price resolution or reserve", async () => {
    const { run, cart, inventory, tx } = fixture();
    await run();
    Object.assign(cart, { checkout: { id: "checkout", idempotencyKey: "same-key" } });
    await run();
    expect(inventory.reserveForOrder).toHaveBeenCalledTimes(1);
    expect(tx.supplierOffer.findFirst).toHaveBeenCalledTimes(1);
    expect(tx.commerceMetricEvent.create).toHaveBeenCalledTimes(1);
  });

  const serializationConflict = () => new Prisma.PrismaClientKnownRequestError("Synthetic serialization rollback", {
    code: "P2034", clientVersion: "test",
  });

  it("retries a rolled-back checkout before reserving stock or publishing effects", async () => {
    const { run, prisma, tx, inventory } = fixture();
    prisma.$transaction.mockRejectedValueOnce(serializationConflict());
    await expect(run()).resolves.toEqual({ id: "checkout" });
    expect(prisma.$transaction).toHaveBeenCalledTimes(3);
    expect(tx.checkout.create).toHaveBeenCalledTimes(1);
    expect(inventory.reserveForOrder).toHaveBeenCalledTimes(1);
    expect(tx.commerceMetricEvent.create).toHaveBeenCalledTimes(1);
  });

  it.each(["same-key", "another-key"])("resolves the winning cart after rollback with %s", async idempotencyKey => {
    const { run, prisma, tx, inventory } = fixture();
    prisma.$transaction.mockRejectedValueOnce(serializationConflict());
    prisma.checkout.findUnique.mockResolvedValueOnce({ id: "checkout", idempotencyKey });
    if (idempotencyKey === "same-key") await expect(run()).resolves.toEqual({ id: "checkout" });
    else await expect(run()).rejects.toMatchObject({ status: 409 });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(tx.checkout.create).not.toHaveBeenCalled();
    expect(inventory.reserveForOrder).not.toHaveBeenCalled();
  });

  it("returns a conflict after exhausting serializable attempts without reserving stock", async () => {
    const { run, prisma, tx, inventory } = fixture();
    prisma.$transaction.mockRejectedValue(serializationConflict());
    await expect(run()).rejects.toMatchObject({ status: 409 });
    expect(prisma.$transaction).toHaveBeenCalledTimes(5);
    expect(tx.checkout.create).not.toHaveBeenCalled();
    expect(inventory.reserveForOrder).not.toHaveBeenCalled();
  });

  it("lets a transient offer-read failure reach the checkout retry without reporting false unavailability", async () => {
    const { run, tx, inventory } = fixture();
    tx.supplierOffer.findFirst.mockRejectedValueOnce(serializationConflict());
    await expect(run()).resolves.toEqual({ id: "checkout" });
    expect(tx.supplierOffer.findFirst).toHaveBeenCalledTimes(2);
    expect(tx.checkout.create).toHaveBeenCalledTimes(1);
    expect(inventory.reserveForOrder).toHaveBeenCalledTimes(1);
  });

  it("retries repricing after a transient database failure and writes one audit record", async () => {
    const { service, tx } = fixture();
    tx.supplierOffer.findFirst.mockRejectedValueOnce(serializationConflict());
    await service.reprice("cart", context, 3);
    expect(tx.cartItem.update).toHaveBeenCalledTimes(1);
    expect(tx.auditLog.create).toHaveBeenCalledTimes(1);
  });

  it("preserves a business conflict and does not retry it as a database conflict", async () => {
    const { run, prisma, inventory } = fixture();
    prisma.$transaction.mockRejectedValueOnce(new ConflictException("Offer requires compliance review before checkout"));
    await expect(run()).rejects.toMatchObject({ status: 409, message: "Offer requires compliance review before checkout" });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(inventory.reserveForOrder).not.toHaveBeenCalled();
  });

  it("does not accept a price newer than the displayed snapshot", async () => {
    const { service, cart, tx, offer } = fixture();
    const shown = { ...cart.items[0].pricingSnapshot, fulfillmentStatus: "AVAILABLE" as const,
      unitPriceMinor: "9007199254740994", totalPriceMinor: "9007199254740994" };
    offer.prices[0].amountMinor = decimal("9007199254740995");
    await expect(service.reprice("cart", context, 3, [{ cartItemId: "line", snapshot: shown }]))
      .rejects.toMatchObject({ response: { code: "CART_REVALIDATION_REQUIRED" } });
    expect(tx.cartItem.update).not.toHaveBeenCalled();
  });

  it("requires a displayed snapshot to accept changed terms, then writes the server value", async () => {
    const { service, cart, tx, offer } = fixture();
    offer.prices[0].amountMinor = decimal("9007199254740994");
    await expect(service.reprice("cart", context, 3)).rejects.toMatchObject({ response: { code: "CART_REVALIDATION_REQUIRED" } });
    const shown = { ...cart.items[0].pricingSnapshot, fulfillmentStatus: "AVAILABLE" as const,
      unitPriceMinor: "9007199254740994", totalPriceMinor: "9007199254740994" };
    await service.reprice("cart", context, 3, [{ cartItemId: "line", snapshot: shown }]);
    expect(tx.cartItem.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ unitPriceMinor: "9007199254740994" }),
    }));
  });
});
