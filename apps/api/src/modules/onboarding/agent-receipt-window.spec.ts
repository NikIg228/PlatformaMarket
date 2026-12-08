import { describe, expect, it, vi } from "vitest";
import { describeAgentWindow, recordAgentFirstReceipt } from "./agent-receipt-window";
import type { Prisma } from "@prisma/client";

describe("agent receipt window", () => {
  it("keeps independent UTC durations and expires at the exact 90-day boundary", () => {
    const first = new Date("2026-12-04T12:13:14Z");
    const second = new Date("2026-12-07T12:13:14Z");
    const end = new Date("2027-03-04T12:13:14Z");
    expect(describeAgentWindow(null, end).status).toBe("WAITING_RECEIPT");
    expect(describeAgentWindow(first, new Date(+end - 1))).toMatchObject({ status: "WINDOW_ACTIVE", windowEndsAt: end.toISOString() });
    expect(describeAgentWindow(first, end).status).toBe("WINDOW_ENDED");
    expect(describeAgentWindow(second, end)).toMatchObject({ status: "WINDOW_ACTIVE", windowEndsAt: "2027-03-07T12:13:14.000Z" });
  });

  it("audits only the first or an earlier concurrent receipt in the supplier's attribution", async () => {
    const updateMany = vi.fn().mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });
    const create = vi.fn();
    const tx = { $queryRaw: vi.fn().mockResolvedValue([{}]), supplierAgentAttribution: { updateMany }, auditLog: { create } } as unknown as Prisma.TransactionClient;
    const first = new Date("2026-12-04T12:13:14Z");
    const buyer = { actorId: "buyer-user", organizationId: "buyer" };
    await recordAgentFirstReceipt(tx, "supplier", "order", buyer, first);
    await recordAgentFirstReceipt(tx, "supplier", "order", buyer, new Date(+first + 1000));
    expect(updateMany).toHaveBeenNthCalledWith(1, { where: { supplierOrganizationId: "supplier", attributedAt: { lte: first },
      OR: [{ firstReceivedAt: null }, { firstReceivedAt: { gt: first } }] }, data: { firstReceivedAt: first } });
    expect(create).toHaveBeenCalledTimes(1);
  });
});
