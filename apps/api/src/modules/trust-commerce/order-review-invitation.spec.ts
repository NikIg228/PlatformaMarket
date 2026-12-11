import { Prisma } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import { inviteOrderReviewer } from "./order-review-invitation";

const order = { id: "order", buyerOrganizationId: "clinic", items: [{ id: "line", acceptedQuantity: new Prisma.Decimal(10) }] };
const at = new Date("2026-12-12T06:00:00Z");
const shipment = (quantity: number, status: string) => ({ status, items: [{ supplierOrderItemId: "line", deliveredQuantity: new Prisma.Decimal(quantity) }] });

function fixture(shipments: ReturnType<typeof shipment>[], review: { id: string } | null = null) {
  return {
    shipment: { findMany: vi.fn().mockResolvedValue(shipments) },
    organizationMembership: { findFirst: vi.fn().mockResolvedValue({ id: "membership" }) },
    verifiedReview: { findUnique: vi.fn().mockResolvedValue(review) },
    notification: { createMany: vi.fn().mockResolvedValue({ count: 1 }) },
  };
}

describe("order review invitation", () => {
  it("waits for physical receipt and excludes cancelled shipments", async () => {
    const tx = fixture([shipment(8, "DELIVERED"), shipment(2, "CANCELLED"), shipment(0, "DELIVERED")]);
    await inviteOrderReviewer(tx as never, order, "receiver", at);
    expect(tx.verifiedReview.findUnique).not.toHaveBeenCalled();
    expect(tx.notification.createMany).not.toHaveBeenCalled();
  });

  it("uses a single order key and only the final receiver in the clinic inbox", async () => {
    const tx = fixture([shipment(8, "DELIVERED"), shipment(2, "PARTIALLY_DELIVERED")]);
    await inviteOrderReviewer(tx as never, order, "receiver", at);
    expect(tx.notification.createMany).toHaveBeenCalledWith({ skipDuplicates: true, data: expect.objectContaining({
      idempotencyKey: "order-review-invitation:order", aggregateId: "order", channel: "IN_APP",
      recipientOrganizationId: "clinic", recipientUserId: "receiver", scheduledAt: at,
    }) });
  });

  it("does not prompt for a supplier review that already exists", async () => {
    const tx = fixture([shipment(10, "DELIVERED")], { id: "existing" });
    await inviteOrderReviewer(tx as never, order, "receiver", at);
    expect(tx.notification.createMany).not.toHaveBeenCalled();
  });

  it("does not send the invitation without an active membership with both permissions", async () => {
    const tx = fixture([shipment(10, "DELIVERED")]);
    tx.organizationMembership.findFirst.mockResolvedValue(null);
    await inviteOrderReviewer(tx as never, order, "receiver", at);
    expect(tx.organizationMembership.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({
      organizationId: "clinic", userId: "receiver", status: "ACTIVE",
    }) }));
    expect(tx.notification.createMany).not.toHaveBeenCalled();
  });
});
