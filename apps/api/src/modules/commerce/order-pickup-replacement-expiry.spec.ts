import { describe, expect, it, vi } from "vitest";
import type { PickupDefectWait, Prisma, SupplierOrder } from "@prisma/client";
import { expirePickupReplacement, pickupReplacementExpiredEvent } from "./order-pickup-replacement-expiry";

const id = (number: number) => `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
const deadline = new Date("2026-12-11T07:00:00.000Z");
function fixture(overrides: Partial<PickupDefectWait> = {}, paymentStatus: SupplierOrder["paymentStatus"] = "PAID") {
  const order = { id: id(1), orderNumber: "SO-TEST", buyerOrganizationId: id(2), supplierOrganizationId: id(3), paymentStatus };
  const proposal = { supplierOrderId: order.id, orderItemId: id(4), status: "PROPOSED", reason: "Test damaged unit",
    quantity: { toString: () => "1" }, originalReadyAt: deadline, proposedReadyAt: new Date(+deadline + 1000), acceptedAt: null, stockSecuredAt: null,
    replacementDeadlineAt: deadline, replacementRevision: 1, replacementPublishedById: id(5),
    replacement: { offerId: id(6), productVariantId: id(7), offerVersion: 1, originalName: "Original", name: "Replacement", sku: null,
      unit: "шт.", baseUnitsPerSaleUnit: "1", unitPriceMinor: "150000", orderTotalMinor: "450000", currency: "KZT" }, ...overrides };
  const tx = {
    pickupDefectWait: { update: vi.fn(async () => { proposal.status = "EXPIRED"; }) }, supplierOrder: { update: vi.fn() },
    supportTicket: { create: vi.fn(async () => ({ id: id(8) })) }, supportLink: { create: vi.fn() }, notification: { createMany: vi.fn() },
    organizationCapability: { findMany: vi.fn(async () => [{ organizationId: id(9) }]) }, outboxEvent: { create: vi.fn() }, auditLog: { create: vi.fn() },
  };
  return { tx, run: (now: Date) => expirePickupReplacement(tx as unknown as Prisma.TransactionClient, order, proposal as PickupDefectWait, now) };
}

describe("paid pickup replacement expiry", () => {
  it("opens one linked case at the deadline and preserves the order lifecycle on replay", async () => {
    const { tx, run } = fixture();
    await run(new Date(+deadline - 1));
    expect(tx.supportTicket.create).not.toHaveBeenCalled();
    await run(deadline);
    await run(new Date(+deadline + 1));
    expect(tx.supplierOrder.update).toHaveBeenCalledExactlyOnceWith({ where: { id: id(1) }, data: { version: { increment: 1 } } });
    expect(tx.supportTicket.create).toHaveBeenCalledTimes(1);
    expect(tx.supportTicket.create).toHaveBeenCalledWith({ data: expect.objectContaining({ number: `PICKUP-REPLACEMENT-${id(1)}-1`, requesterId: id(5) }) });
    expect(tx.supportLink.create).toHaveBeenCalledWith({ data: expect.objectContaining({ ticketId: id(8), entityId: id(1) }) });
    expect(tx.outboxEvent.create).toHaveBeenCalledWith({ data: expect.objectContaining({ payload: expect.objectContaining({ support0OrganizationId: id(9) }) }) });
    expect(tx.notification.createMany).toHaveBeenCalledWith({ data: [id(2), id(3)].map(recipientOrganizationId =>
      expect.objectContaining({ recipientOrganizationId, channel: "IN_APP", eventType: pickupReplacementExpiredEvent })) });
    expect(tx.auditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({ after: expect.objectContaining({ revision: 1, originalOrderItemId: id(4) }) }) });
  });

  it.each([{}, { status: "DECLINED" }, { status: "STOCK_SECURED" }, { replacementDeadlineAt: null }])("ignores resolved, legacy or unpaid orders: %j", async overrides => {
    const { tx, run } = fixture(overrides, Object.keys(overrides).length ? "PAID" : "UNPAID");
    await run(new Date(+deadline + 1));
    expect(tx.supplierOrder.update).not.toHaveBeenCalled();
    expect(tx.supportTicket.create).not.toHaveBeenCalled();
  });
});
