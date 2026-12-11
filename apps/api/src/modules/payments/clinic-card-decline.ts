import { Prisma, type PaymentTransaction } from "@prisma/client";

// Called under the payment intent lock after a confirmed authorization decline.
export async function releaseDeclinedClinicPayment(tx: Prisma.TransactionClient, transaction: PaymentTransaction) {
  const intent = await tx.paymentIntent.findUniqueOrThrow({ where: { id: transaction.paymentIntentId }, include: {
    authorization: true, allocations: true, captures: { select: { id: true }, take: 1 },
  } });
  const [allocation] = intent.allocations;
  if (intent.checkoutId || !["PENDING", "PROCESSING"].includes(intent.status) || intent.captures.length ||
    intent.allocations.length !== 1 || !allocation?.activeSupplierOrderId || !["PENDING", "AUTHORIZED"].includes(allocation.status) ||
    !intent.totalAmountMinor.eq(transaction.amountMinor) || !allocation.grossAmountMinor.eq(intent.totalAmountMinor) || intent.currency !== transaction.currency) return false;
  const authorization = intent.authorization;
  if (authorization && (authorization.paymentTransactionId !== transaction.id || authorization.status !== "PENDING" || authorization.capturedAmountMinor.gt(0))) return false;
  const otherFinancialOperations = await tx.paymentTransaction.count({ where: { paymentIntentId: intent.id, id: { not: transaction.id },
    type: { in: ["AUTHORIZATION", "CAPTURE"] }, status: { in: ["PENDING", "PROCESSING", "SUCCEEDED"] } } });
  const otherInFlightOperations = await tx.paymentAttempt.count({ where: { paymentIntentId: intent.id, OR: [
    { status: "SUCCEEDED" },
    { status: "PROCESSING", idempotencyKey: { not: `payment-operation:AUTHORIZATION:${intent.id}` } },
  ] } });
  if (otherFinancialOperations || otherInFlightOperations) return false;

  const orderId = allocation.activeSupplierOrderId;
  await tx.$queryRaw(Prisma.sql`SELECT id FROM "SupplierOrder" WHERE id = ${orderId}::uuid FOR UPDATE`);
  const order = await tx.supplierOrder.updateMany({ where: { id: orderId, paymentAllocation: { is: { id: allocation.id } },
    paymentStatus: "PROCESSING", status: { in: ["CONFIRMED", "AWAITING_PAYMENT"] } }, data: { paymentStatus: "UNPAID", version: { increment: 1 } } });
  if (order.count !== 1) return false;

  await tx.paymentIntent.update({ where: { id: intent.id }, data: { status: "FAILED" } });
  await tx.paymentAllocation.update({ where: { id: allocation.id }, data: { activeSupplierOrderId: null, status: "FAILED" } });
  await tx.paymentAuthorization.updateMany({ where: { paymentIntentId: intent.id, status: "PENDING" }, data: { status: "FAILED" } });
  await tx.paymentSession.updateMany({ where: { paymentIntentId: intent.id, status: { in: ["ACTIVE", "PENDING"] } },
    data: { status: "FAILED", checkoutUrl: null, completedAt: new Date() } });
  const details = { orderId, paymentIntentId: intent.id, paymentTransactionId: transaction.id };
  await tx.auditLog.create({ data: { actorId: null, organizationId: intent.buyerOrganizationId, action: "payment.clinic.authorization_declined",
    entityType: "PaymentIntent", entityId: intent.id, after: details } });
  return true;
}

// A contradictory callback belongs to the old attempt, even if a new method has started.
export async function reconcileSuccessAfterClinicDecline(tx: Prisma.TransactionClient, transaction: PaymentTransaction) {
  const old = await tx.paymentAllocation.findFirst({ where: { paymentIntentId: transaction.paymentIntentId, activeSupplierOrderId: null, status: "FAILED" },
    select: { supplierOrderId: true } });
  if (!old) return false;
  if (transaction.type === "AUTHORIZATION" || transaction.type === "CAPTURE") {
    const kind = "SUCCESS_AFTER_CONFIRMED_DECLINE";
    const where = { providerId: transaction.providerId, paymentIntentId: transaction.paymentIntentId, paymentTransactionId: transaction.id,
      status: "MISMATCH" as const, actual: { path: ["kind"], equals: kind } };
    if (!await tx.paymentReconciliationEntry.findFirst({ where, select: { id: true } })) {
      await tx.paymentReconciliationEntry.create({ data: {
        providerId: transaction.providerId, paymentIntentId: transaction.paymentIntentId, paymentTransactionId: transaction.id,
        externalRef: transaction.externalTransactionId, status: "MISMATCH",
        expected: { status: "FAILED", supplierOrderId: old.supplierOrderId, amountMinor: transaction.amountMinor.toString(), currency: transaction.currency },
        actual: { kind, status: "SUCCEEDED", type: transaction.type },
      } });
    }
  }
  return true;
}
