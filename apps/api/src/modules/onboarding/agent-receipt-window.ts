import type { Prisma } from "@prisma/client";
import { returnLineSchema } from "@marketplace/schemas";
import { z } from "zod";

const windowMs = 90 * 24 * 60 * 60 * 1000;
export const recordedAgentReceiptSchema = z.object({
  receiptQuantities: z.array(returnLineSchema.pick({ orderItemId: true, quantity: true })),
  receiptOccurredAt: z.iso.datetime().optional(),
});

export function describeAgentWindow(first: Date | null, now: Date) {
  if (!first) return { status: "WAITING_RECEIPT" as const, windowStartsAt: null, windowEndsAt: null };
  const end = new Date(+first + windowMs);
  return { status: +now < +end ? "WINDOW_ACTIVE" as const : "WINDOW_ENDED" as const,
    windowStartsAt: first.toISOString(), windowEndsAt: end.toISOString() };
}

export async function lockAgentReceiptWindow(tx: Prisma.TransactionClient, supplierId: string) {
  const [window] = await tx.$queryRaw<{ attributedAt: Date; firstReceivedAt: Date | null }[]>`
    SELECT "attributedAt", "firstReceivedAt" FROM "SupplierAgentAttribution"
    WHERE "supplierOrganizationId" = ${supplierId}::uuid FOR UPDATE
  `;
  return window;
}

export async function recordAgentFirstReceipt(tx: Prisma.TransactionClient, supplierId: string, orderId: string, buyer: { actorId: string; organizationId: string }, at: Date) {
  if (!await lockAgentReceiptWindow(tx, supplierId)) return;
  const result = await tx.supplierAgentAttribution.updateMany({ where: {
    supplierOrganizationId: supplierId, attributedAt: { lte: at },
    OR: [{ firstReceivedAt: null }, { firstReceivedAt: { gt: at } }],
  }, data: { firstReceivedAt: at } });
  if (!result.count) return;
  await tx.auditLog.create({ data: { ...buyer,
    action: "agent.supplier.first_receipt", entityType: "SupplierAgentAttribution", entityId: supplierId,
    after: { orderId, receivedAt: at.toISOString() },
  } });
}
