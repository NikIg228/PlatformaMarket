import { expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";
import { PaymentMerchantService } from "./payment-merchant.service";
vi.mock("./adapters/payment-provider-admission", () => ({ assertPaymentProviderAdmitted: vi.fn() }));
it("returns the persisted session when concurrent requests finish with the same provider key", async () => {
  const session = { id: "session", status: "ACTIVE" };
  const prisma = {
    paymentIntent: { findUnique: vi.fn().mockResolvedValue({ id: "intent", buyerOrganizationId: "clinic", cardPayerType: "INDIVIDUAL", totalAmountMinor: "123", currency: "KZT", status: "PENDING", provider: { code: "BANK" }, sessions: [], allocations: [{}] }) },
    paymentSession: { findUnique: vi.fn().mockResolvedValue(session) },
    $transaction: vi.fn().mockRejectedValue(new Prisma.PrismaClientKnownRequestError("duplicate", { code: "P2002", clientVersion: "test" })),
  };
  const createSession = vi.fn().mockResolvedValue({ status: "SUCCEEDED", externalId: "bank-session", data: {} });
  const service = new PaymentMerchantService(prisma as never, { resolve: () => ({ adapter: { createSession }, context: {} }) } as never);
  await expect(service.createSession("intent", { idempotencyKey: "same-key" }, { actorId: "owner", organizationId: "clinic" })).resolves.toBe(session);
  expect(createSession).toHaveBeenCalledWith({}, expect.objectContaining({ payerType: "INDIVIDUAL", buyerOrganizationId: "clinic", amountMinor: "123", idempotencyKey: "same-key" }));
  expect(prisma.paymentSession.findUnique).toHaveBeenCalledWith({ where: { paymentIntentId_idempotencyKey: { paymentIntentId: "intent", idempotencyKey: "same-key" } } });
});
