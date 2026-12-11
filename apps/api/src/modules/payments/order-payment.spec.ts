import { describe, expect, it, vi } from "vitest";
import { OrderPaymentService } from "./order-payment.service";
import { orderPaymentBlock } from "./order-payment.rules";

function fixture() {
  const order = { id: "order", buyerOrganizationId: "clinic", buyerBranchId: null as string | null, supplierOrganizationId: "supplier", status: "CONFIRMED", paymentStatus: "UNPAID", version: 3,
    subtotalAmountMinor: "10000", currency: "KZT", proposalState: "AGREED", transferClaims: [] as unknown[], items: [] as unknown[], paymentAllocation: null as unknown, paymentAllocations: [] };
  const account = { id: "merchant", providerId: "provider", provider: { code: "BANK" } };
  const membership = { status: "ACTIVE", branchId: null as string | null };
  const prisma = { organizationMembership: { findUnique: vi.fn().mockResolvedValue(membership) },
    supplierOrder: { findFirst: vi.fn().mockImplementation(async ({ where }) => where.buyerOrganizationId === "clinic" && (!where.buyerBranchId || where.buyerBranchId === order.buyerBranchId) ? order : null),
    findFirstOrThrow: vi.fn().mockImplementation(async () => order), update: vi.fn().mockImplementation(async () => { order.paymentStatus = "PROCESSING"; order.version++; }) },
    paymentMerchantAccount: { findMany: vi.fn().mockResolvedValue([account]), findFirst: vi.fn().mockResolvedValue(account) },
    paymentIntent: { create: vi.fn().mockImplementation(async ({ data }) => ({ ...data, id: "intent", status: "PENDING", sessions: [] })) },
    paymentAllocation: { create: vi.fn() },
    paymentFee: { create: vi.fn() }, auditLog: { create: vi.fn() }, outboxEvent: { create: vi.fn() }, $queryRaw: vi.fn(),
    $transaction: vi.fn() };
  prisma.paymentAllocation.create.mockImplementation(async () => {
    order.paymentAllocation = { paymentIntent: await prisma.paymentIntent.create.mock.results.at(-1)!.value }; return { id: "allocation" };
  });
  prisma.$transaction.mockImplementation(async fn => fn(prisma));
  const access = { hasAll: vi.fn().mockResolvedValue(true) }, registry = { resolve: vi.fn() }, merchant = { createSession: vi.fn() };
  const service = new OrderPaymentService(prisma as never, access as never, registry as never, merchant as never);
  const context = { actorId: "owner", organizationId: "clinic" };
  const input = { method: "CORPORATE_CARD" as const, expectedVersion: 3, idempotencyKey: "card-request-1" };
  return { order, membership, prisma, access, registry, merchant, service, context, input };
}

describe("clinic-only payment", () => {
  it("blocks all payment methods until delivery terms are agreed", async () => {
    const t = fixture(); t.order.proposalState = "NONE";
    expect((await t.service.options("order", t.context)).selectable).toBe(false);
    await expect(t.service.start("order", t.input, t.context)).rejects.toThrow("доставки");
    expect(t.prisma.paymentIntent.create).not.toHaveBeenCalled();
  });
  it.each(["options", "start"] as const)("denies another branch before %s exposes or starts payment", async operation => {
    const t = fixture(); t.membership.branchId = "branch-a"; t.order.buyerBranchId = "branch-b";
    await expect(operation === "options" ? t.service.options("order", t.context) : t.service.start("order", t.input, t.context)).rejects.toMatchObject({ status: 404 });
    expect(t.prisma.supplierOrder.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ buyerBranchId: "branch-a" }) }));
    expect(t.prisma.paymentIntent.create).not.toHaveBeenCalled();
    expect(t.merchant.createSession).not.toHaveBeenCalled();
  });
  it("allows its own branch and prevents replay after a branch reassignment", async () => {
    const t = fixture(); t.membership.branchId = "branch-a"; t.order.buyerBranchId = "branch-a";
    expect((await t.service.options("order", t.context)).selectable).toBe(true);
    await t.service.start("order", t.input, t.context);
    t.membership.branchId = "branch-b";
    await expect(t.service.start("order", t.input, t.context)).rejects.toMatchObject({ status: 404 });
    expect(t.prisma.paymentIntent.create).toHaveBeenCalledTimes(1);
    expect(t.merchant.createSession).toHaveBeenCalledTimes(1);
  });
  it.each(["AWAITING_CONFIRMATION", "PARTIALLY_CONFIRMED", "CANCELLED", "DELIVERED"])("blocks payment before agreement or after closing: %s", status => {
    const { order } = fixture(); order.status = status; expect(orderPaymentBlock(order as never)).toBeTruthy();
  });
  it.each(["PROCESSING", "PAID", "REFUNDED"])("blocks new payment when %s", paymentStatus => {
    const { order } = fixture(); order.paymentStatus = paymentStatus; expect(orderPaymentBlock(order as never)).toBeTruthy();
  });
  it("blocks pending proposals, expired stock and reported bank transfers", () => {
    const { order } = fixture(); order.proposalState = "PENDING"; expect(orderPaymentBlock(order as never)).toBeTruthy();
    order.proposalState = "NONE"; order.items = [{ reservation: { status: "ACTIVE", expiresAt: new Date(0) } }]; expect(orderPaymentBlock(order as never)).toBeTruthy();
    order.items = []; order.transferClaims = [{}]; expect(orderPaymentBlock(order as never)).toBeTruthy();
  });
  it("denies a missing permission before reading orders", async () => {
    const t = fixture(); t.access.hasAll.mockResolvedValue(false);
    await expect(t.service.options("order", t.context)).rejects.toMatchObject({ status: 403 });
    expect(t.prisma.supplierOrder.findFirst).not.toHaveBeenCalled();
  });
  it("does not expose another clinic's order", async () => {
    const t = fixture(); await expect(t.service.start("order", t.input, { ...t.context, organizationId: "other" })).rejects.toMatchObject({ status: 404 });
    expect(t.prisma.$transaction).not.toHaveBeenCalled();
  });
  it("reports all three methods and explains unavailable acquiring", async () => {
    const t = fixture(); t.registry.resolve.mockImplementation(() => { throw Error("not connected"); });
    const value = await t.service.options("order", t.context);
    expect(value.methods.map(m => [m.method, m.available])).toEqual([["CORPORATE_CARD", false], ["BANK_TRANSFER", true], ["PERSONAL_CARD", false]]);
    await expect(t.service.start("order", t.input, t.context)).rejects.toMatchObject({ status: 409 });
  });
  it.each(["CORPORATE_CARD", "PERSONAL_CARD"] as const)("fixes the clinic and amount for %s, reuses its intent on retry", async method => {
    const t = fixture(); const input = { ...t.input, method };
    await t.service.start("order", input, t.context); await t.service.start("order", input, t.context);
    expect(t.prisma.paymentIntent.create).toHaveBeenCalledTimes(1);
    expect(t.prisma.paymentIntent.create).toHaveBeenCalledWith({ data: expect.objectContaining({ buyerOrganizationId: "clinic", totalAmountMinor: "10000", cardPayerType: method === "PERSONAL_CARD" ? "INDIVIDUAL" : "ORGANIZATION" }) });
    expect(t.merchant.createSession).toHaveBeenLastCalledWith("intent", { idempotencyKey: "order-session:intent" }, t.context);
    expect(t.prisma.auditLog.create).toHaveBeenCalledTimes(1); expect(t.prisma.outboxEvent.create).toHaveBeenCalledTimes(1);
  });
  it("rejects stale versions inside the order lock", async () => {
    const t = fixture(); await expect(t.service.start("order", { ...t.input, expectedVersion: 2 }, t.context)).rejects.toMatchObject({ status: 409 });
    expect(t.prisma.$queryRaw).toHaveBeenCalled(); expect(t.prisma.paymentIntent.create).not.toHaveBeenCalled();
  });
  it("rejects a payer change after payment starts", async () => {
    const t = fixture(); await t.service.start("order", t.input, t.context);
    await expect(t.service.start("order", { ...t.input, method: "PERSONAL_CARD" }, t.context)).rejects.toMatchObject({ status: 409 });
    expect(t.prisma.paymentIntent.create).toHaveBeenCalledTimes(1);
  });
  it("keeps the intent after a provider timeout and resumes the same payment", async () => {
    const t = fixture(); t.merchant.createSession.mockRejectedValueOnce(Error("timeout"));
    await expect(t.service.start("order", t.input, t.context)).rejects.toThrow("timeout");
    await t.service.start("order", t.input, t.context);
    expect(t.prisma.paymentIntent.create).toHaveBeenCalledTimes(1);
    expect(t.merchant.createSession.mock.calls.map(call => call[1])).toEqual([{ idempotencyKey: "order-session:intent" }, { idempotencyKey: "order-session:intent" }]);
  });
});
