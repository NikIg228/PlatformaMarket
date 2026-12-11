import { createHmac, randomInt, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Prisma, PrismaClient } from "@prisma/client";
import { expect, it, vi } from "vitest";
import { AccessControlService } from "../access-control/access-control.service";
import { OrderPaymentService } from "./order-payment.service";
import { PaymentsService } from "./payments.service";
import { PaymentSettlementService } from "./payment-settlement.service";
import { PaymentMerchantService } from "./payment-merchant.service";
import { PaymentWebhooksService } from "./payment-webhooks.service";

it.skipIf(!process.env.POSTGRES_TEST_DATABASE_URL)("clinic payments: tenant, concurrent payer, exact amount and atomic rollback on PostgreSQL", async () => {
  const url = new URL(process.env.POSTGRES_TEST_DATABASE_URL!);
  const database = process.env.GITHUB_ACTIONS === "true" && process.env.RUNNER_ENVIRONMENT === "github-hosted" ? "marketplace" : "dentmarket_audit_20260914";
  if (process.env.DATABASE_URL !== process.env.POSTGRES_TEST_DATABASE_URL || !["localhost", "127.0.0.1"].includes(url.hostname) || url.pathname !== `/${database}`)
    throw new Error("Disposable clinic payment database required");
  const db = new PrismaClient({ datasourceUrl: url.href });
  const buyer = { actorId: randomUUID(), organizationId: randomUUID() }, foreign = { actorId: randomUUID(), organizationId: randomUUID() };
  const supplierId = randomUUID(), providerId = randomUUID();
  const providerCode = `TEST_${randomUUID().replaceAll("-", "").toUpperCase()}`;
  const secretKey = `PAYMENT_WEBHOOK_SECRET_${providerCode}`;
  const organizations = [buyer.organizationId, foreign.organizationId, supplierId];
  const orders: string[] = [], carts: string[] = [];
  const sessions = { createSession: vi.fn().mockResolvedValue({}) };
  const service = (client: object = db) => new OrderPaymentService(client as never, new AccessControlService(db as never), { resolve: () => ({}) } as never, sessions as never);
  async function order() {
    const cart = await db.cart.create({ data: { buyerOrganizationId: buyer.organizationId, status: "CHECKED_OUT" } }); carts.push(cart.id);
    const checkout = await db.checkout.create({ data: { cartId: cart.id, buyerOrganizationId: buyer.organizationId, totalAmountMinor: "9007199254740993", currency: "KZT", status: "COMPLETED", idempotencyKey: randomUUID(), pricingSnapshot: {} } });
    const row = await db.supplierOrder.create({ data: { checkoutId: checkout.id, buyerOrganizationId: buyer.organizationId, supplierOrganizationId: supplierId, subtotalAmountMinor: "9007199254740993", currency: "KZT", status: "CONFIRMED", proposalState: "AGREED", orderNumber: randomUUID() } });
    orders.push(row.id); return row;
  }
  const request = (version: number, method: "PERSONAL_CARD" | "CORPORATE_CARD" = "CORPORATE_CARD") => ({ expectedVersion: version, method, idempotencyKey: randomUUID() });
  try {
    expect((await db.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`)[0].name).toBe(database);
    const migration = await readFile("prisma/migrations/20261121190000_clinic_order_card_payment/migration.sql", "utf8");
    await db.$transaction(async tx => {
      await tx.$executeRawUnsafe('CREATE TEMP TABLE "PaymentIntent" ("id" UUID PRIMARY KEY, "checkoutId" UUID NOT NULL UNIQUE, "totalAmountMinor" NUMERIC(20,0)) ON COMMIT DROP');
      const id = randomUUID(), checkout = randomUUID();
      await tx.$executeRaw`INSERT INTO "PaymentIntent" ("id", "checkoutId", "totalAmountMinor") VALUES (${id}::uuid, ${checkout}::uuid, 9007199254740993)`;
      for (const statement of migration.split(";").map(value => value.trim()).filter(Boolean)) await tx.$executeRawUnsafe(statement);
      expect(await tx.$queryRaw`SELECT "id", "checkoutId", "cardPayerType", "totalAmountMinor"::text AS amount FROM "PaymentIntent"`).toEqual([{ id, checkoutId: checkout, cardPayerType: "ORGANIZATION", amount: "9007199254740993" }]);
      await tx.$executeRaw`INSERT INTO "PaymentIntent" ("id", "cardPayerType") VALUES (${randomUUID()}::uuid, 'INDIVIDUAL'), (${randomUUID()}::uuid, 'ORGANIZATION')`;
    });
    await db.organization.createMany({ data: organizations.map(id => ({ id, legalName: "Synthetic payment", displayName: "Synthetic payment", bin: String(randomInt(100000000000, 999999999999)), commerceDataset: "TEST" })) });
    await db.user.createMany({ data: [buyer, foreign].map(actor => ({ id: actor.actorId, email: `${actor.actorId}@example.invalid`, displayName: "Synthetic owner" })) });
    for (const actor of [buyer, foreign]) {
      const role = await db.role.create({ data: { organizationId: actor.organizationId, code: randomUUID(), name: "Payment fixture",
        permissions: { create: ["order.approve", "payment.view"].map(code => ({ permission: { connect: { code } } })) } } });
      await db.organizationMembership.create({ data: { organizationId: actor.organizationId, userId: actor.actorId, status: "ACTIVE", roles: { create: { roleId: role.id } } } });
    }
    await db.paymentProvider.create({ data: { id: providerId, code: providerCode, name: "Synthetic acquiring", capabilities: {} } });
    await db.paymentMerchantAccount.create({ data: { providerId, organizationId: supplierId, onboardingStatus: "ACTIVE", verificationStatus: "VERIFIED", payoutStatus: "READY", capabilities: {} } });
    const first = await order();
    await expect(service().start(first.id, request(first.version), foreign)).rejects.toMatchObject({ status: 404 });
    const branchId = randomUUID();
    await db.organizationMembership.update({ where: { userId_organizationId: { userId: buyer.actorId, organizationId: buyer.organizationId } }, data: { branchId } });
    await expect(service().options(first.id, buyer)).rejects.toMatchObject({ status: 404 });
    await expect(service().start(first.id, request(first.version), buyer)).rejects.toMatchObject({ status: 404 });
    expect(await db.paymentIntent.count({ where: { providerId } })).toBe(0);
    expect(sessions.createSession).not.toHaveBeenCalled();
    await db.supplierOrder.update({ where: { id: first.id }, data: { buyerBranchId: branchId } });
    expect((await service().options(first.id, buyer)).selectable).toBe(true);
    const failed = new Proxy(db, { get(target, key) {
      if (key !== "$transaction") return Reflect.get(target, key);
      return (work: (tx: Prisma.TransactionClient) => Promise<unknown>) => db.$transaction(tx => work(new Proxy(tx, { get(inner, field) {
        if (field === "outboxEvent") return { create: async () => { throw Error("synthetic payment rollback"); } };
        return Reflect.get(inner, field);
      } })));
    } });
    await expect(service(failed).start(first.id, request(first.version), buyer)).rejects.toThrow("synthetic payment rollback");
    expect(await db.paymentIntent.count({ where: { providerId } })).toBe(0);
    expect(await db.paymentAllocation.count({ where: { supplierOrderId: first.id } })).toBe(0);
    expect(await db.supplierOrder.findUnique({ where: { id: first.id } })).toMatchObject({ version: first.version, paymentStatus: "UNPAID" });
    expect(sessions.createSession).not.toHaveBeenCalled();
    const race = await Promise.allSettled([service().start(first.id, request(first.version), buyer), service().start(first.id, request(first.version, "PERSONAL_CARD"), buyer)]);
    expect(race.filter(row => row.status === "fulfilled")).toHaveLength(1);
    expect((race.find(row => row.status === "rejected") as PromiseRejectedResult).reason).toMatchObject({ status: 409 });
    const allocation = await db.paymentAllocation.findUniqueOrThrow({ where: { activeSupplierOrderId: first.id }, include: { paymentIntent: true } });
    expect(allocation.grossAmountMinor.toString()).toBe("9007199254740993");
    expect(allocation.platformFeeMinor.toString()).toBe("0");
    expect(allocation.netAmountMinor.equals(allocation.grossAmountMinor)).toBe(true);
    expect(await db.paymentFee.count({ where: { paymentAllocationId: allocation.id } })).toBe(0);
    expect(allocation.paymentIntent.buyerOrganizationId).toBe(buyer.organizationId);
    const method = allocation.paymentIntent.cardPayerType === "INDIVIDUAL" ? "PERSONAL_CARD" : "CORPORATE_CARD";
    await service().start(first.id, request(first.version, method), buyer);
    expect(await db.paymentIntent.count({ where: { providerId } })).toBe(1);
    expect(sessions.createSession.mock.calls.map(call => call[1])).toEqual(Array(2).fill({ idempotencyKey: `order-session:${allocation.paymentIntentId}` }));
    await db.organizationMembership.update({ where: { userId_organizationId: { userId: buyer.actorId, organizationId: buyer.organizationId } }, data: { branchId: randomUUID() } });
    await expect(service().start(first.id, request(first.version, method), buyer)).rejects.toMatchObject({ status: 404 });
    expect(sessions.createSession).toHaveBeenCalledTimes(2);
    await db.organizationMembership.update({ where: { userId_organizationId: { userId: buyer.actorId, organizationId: buyer.organizationId } }, data: { branchId: null } });
    const second = await order();
    await expect(service().start(second.id, { ...request(second.version), idempotencyKey: allocation.paymentIntent.idempotencyKey }, buyer)).rejects.toMatchObject({ status: 409 });
    expect(await db.supplierOrder.findUnique({ where: { id: second.id } })).toMatchObject({ paymentStatus: "UNPAID", version: second.version });

    const adapter = { capture: vi.fn().mockResolvedValue({ status: "SUCCEEDED", externalId: randomUUID(), data: {} }) };
    const checkoutPayments = new PaymentsService(db as never, {} as never);
    const intentInput = { providerCode, idempotencyKey: randomUUID() };
    const intent = await checkoutPayments.createIntent(second.checkoutId, intentInput, buyer);
    expect((await checkoutPayments.createIntent(second.checkoutId, intentInput, buyer)).id).toBe(intent.id);
    const [split] = intent.allocations;
    expect(split.platformFeeMinor.toString()).toBe("0");
    expect(split.netAmountMinor.equals(split.grossAmountMinor)).toBe(true);
    expect(split.fees).toEqual([]);
    const rollback = new Error("Rollback synthetic immutable ledger entries");
    await expect(db.$transaction(async tx => {
      const client = new Proxy(tx, { get(target, key) {
        if (key === "$transaction") return (work: (unit: Prisma.TransactionClient) => Promise<unknown>) => work(tx);
        return Reflect.get(target, key);
      } });
      const settlement = new PaymentSettlementService(client as never, { resolve: () => ({ adapter, context: {} }) } as never,
        { assertActive: vi.fn() } as never);
      const capture = { idempotencyKey: randomUUID() };
      await settlement.capture(intent.id, capture, buyer);
      await settlement.capture(intent.id, capture, buyer);
      expect(adapter.capture).toHaveBeenCalledTimes(1);
      const entries = await tx.financialLedgerEntry.findMany({ where: { referenceType: "PaymentIntent", referenceId: intent.id } });
      expect(entries).toHaveLength(1);
      expect(entries[0].creditAccount).toBe(`payable:supplier:${supplierId}`);
      expect(entries[0].amountMinor.equals(split.grossAmountMinor)).toBe(true);
      const payout = await tx.payout.findFirstOrThrow({ where: { paymentAllocationId: split.id } });
      expect(payout.amountMinor.equals(split.grossAmountMinor)).toBe(true);
      expect(await tx.commerceMetricEvent.count({ where: { supplierOrderId: second.id, kind: "RECEIVED" } })).toBe(0);
      throw rollback;
    })).rejects.toBe(rollback);
    expect(await db.financialLedgerEntry.count({ where: { referenceType: "PaymentIntent", referenceId: intent.id } })).toBe(0);

    const unknown = await order();
    const start = request(unknown.version);
    sessions.createSession.mockRejectedValueOnce(new Error("Synthetic gateway timeout"));
    await expect(service().start(unknown.id, start, buyer)).rejects.toThrow("Synthetic gateway timeout");
    const pending = await service().options(unknown.id, buyer);
    expect(pending).toMatchObject({ selectable: false, cardPayment: { method: "CORPORATE_CARD", status: "PENDING", checkoutUrl: null } });
    expect(pending.methods.every(method => !method.available)).toBe(true);
    await expect(service().start(unknown.id, request(pending.version, "PERSONAL_CARD"), buyer)).rejects.toMatchObject({ status: 409 });
    await expect(checkoutPayments.createIntent(unknown.checkoutId, { providerCode, idempotencyKey: randomUUID() }, buyer)).rejects.toMatchObject({ status: 409 });
    expect(await service().start(unknown.id, start, buyer)).toEqual(pending.cardPayment);
    expect(sessions.createSession).toHaveBeenLastCalledWith(pending.cardPayment!.paymentIntentId, { idempotencyKey: `order-session:${pending.cardPayment!.paymentIntentId}` }, buyer);
    await db.paymentIntent.update({ where: { id: pending.cardPayment!.paymentIntentId }, data: { expiresAt: new Date(0) } });
    await expect(service().start(unknown.id, start, buyer)).rejects.toMatchObject({ status: 409 });
    expect((await service().options(unknown.id, buyer)).selectable).toBe(false);
    expect(await db.paymentAllocation.count({ where: { supplierOrderId: unknown.id } })).toBe(1);

    const declined = await order();
    const originalInput = request(declined.version);
    const original = await service().start(declined.id, originalInput, buyer);
    const originalAllocation = await db.paymentAllocation.findUniqueOrThrow({ where: { activeSupplierOrderId: declined.id } });
    const declinedSession = await db.paymentSession.create({ data: { paymentIntentId: original.paymentIntentId,
      status: "ACTIVE", checkoutUrl: "https://bank.example.invalid/t13", idempotencyKey: randomUUID() } });
    const auth = await db.paymentTransaction.create({ data: { paymentIntentId: original.paymentIntentId, providerId, type: "AUTHORIZATION",
      status: "PROCESSING", externalTransactionId: randomUUID(), amountMinor: "9007199254740993", currency: "KZT", idempotencyKey: randomUUID() } });
    const oldCapture = await db.paymentTransaction.create({ data: { paymentIntentId: original.paymentIntentId, providerId, type: "CAPTURE",
      paymentAllocationId: originalAllocation.id, parentTransactionId: auth.id, status: "PROCESSING", externalTransactionId: randomUUID(),
      amountMinor: originalAllocation.grossAmountMinor, currency: "KZT", idempotencyKey: randomUUID(), requestPayload: { allocationIds: [originalAllocation.id] } } });
    const secret = randomUUID();
    process.env[secretKey] = secret;
    const settlementFor = (client: object) => new PaymentSettlementService(client as never, {} as never, {} as never);
    const webhookFor = (client: object) => new PaymentWebhooksService(client as never, settlementFor(client));
    const webhook = webhookFor(db);
    const send = (status: string, id = randomUUID(), externalTransactionId = auth.externalTransactionId, receiver = webhook) => {
      const timestamp = String(Date.now());
      const body = Buffer.from(JSON.stringify({ id, transactionId: externalTransactionId, status }));
      const signature = createHmac("sha256", secret).update(timestamp).update(".").update(body).digest("hex");
      return receiver.receive(providerCode, body, { "x-payment-timestamp": timestamp, "x-payment-signature": signature });
    };
    expect(await send("FAILED", randomUUID(), oldCapture.externalTransactionId)).toMatchObject({ status: "PROCESSED" });
    const eventId = randomUUID();
    expect(await send("FAILED", eventId)).toMatchObject({ status: "PROCESSED" });
    expect(await send("FAILED", eventId)).toMatchObject({ status: "PROCESSED", duplicate: true });
    const reopened = await service().options(declined.id, buyer);
    expect(reopened).toMatchObject({ selectable: true, cardPayment: null, version: declined.version + 2, declinedCardPaymentId: original.paymentIntentId });
    expect(await db.paymentSession.findUniqueOrThrow({ where: { id: declinedSession.id } })).toMatchObject({ status: "FAILED", checkoutUrl: null });
    const merchantService = new PaymentMerchantService(db as never, {} as never);
    await expect(merchantService.createSession(original.paymentIntentId, { idempotencyKey: declinedSession.idempotencyKey }, buyer)).rejects.toMatchObject({ status: 409 });
    expect(reopened.methods.every(method => method.available)).toBe(true);
    await expect(service().start(declined.id, originalInput, buyer)).rejects.toMatchObject({ status: 409 });
    const [alternate] = await Promise.all([service().start(declined.id, request(reopened.version, "PERSONAL_CARD"), buyer), send("FAILED")]);
    expect(alternate).toMatchObject({ method: "PERSONAL_CARD", status: "PENDING" });
    expect(alternate.paymentIntentId).not.toBe(original.paymentIntentId);
    expect(await db.paymentAllocation.count({ where: { activeSupplierOrderId: declined.id } })).toBe(1);
    await send("SUCCEEDED");
    await send("SUCCEEDED");
    expect((await service().options(declined.id, buyer)).cardPayment).toEqual(alternate);
    expect(await db.paymentTransaction.findUniqueOrThrow({ where: { id: auth.id } })).toMatchObject({ status: "FAILED" });
    expect(await db.paymentAllocation.count({ where: { supplierOrderId: declined.id, paymentIntentId: original.paymentIntentId, status: "FAILED" } })).toBe(1);
    expect(await db.paymentReconciliationEntry.count({ where: { providerId, paymentIntentId: original.paymentIntentId, status: "MISMATCH" } })).toBe(1);
    expect(await db.financialLedgerEntry.count({ where: { referenceId: original.paymentIntentId } })).toBe(0);

    const newAllocation = await db.paymentAllocation.findUniqueOrThrow({ where: { activeSupplierOrderId: declined.id } });
    const beforeLateCapture = await db.supplierOrder.findUniqueOrThrow({ where: { id: declined.id } });
    expect(beforeLateCapture.paymentStatus).toBe("PROCESSING");
    expect(newAllocation.paymentIntentId).toBe(alternate.paymentIntentId);
    const [lateEventId, repeatedEventId] = [randomUUID(), randomUUID()];
    const callbacks = await Promise.all([lateEventId, repeatedEventId].map(id => send("SUCCEEDED", id, oldCapture.externalTransactionId)));
    expect(callbacks).toEqual([
      expect.objectContaining({ status: "PROCESSED", duplicate: false }),
      expect.objectContaining({ status: "PROCESSED", duplicate: false }),
    ]);
    expect(await send("SUCCEEDED", lateEventId, oldCapture.externalTransactionId)).toMatchObject({ status: "PROCESSED", duplicate: true });
    const captureCases = await db.paymentReconciliationEntry.findMany({ where: { paymentTransactionId: oldCapture.id } });
    expect(captureCases).toEqual([expect.objectContaining({
      paymentIntentId: original.paymentIntentId, externalRef: oldCapture.externalTransactionId, status: "MISMATCH",
      expected: { status: "FAILED", supplierOrderId: declined.id, amountMinor: originalAllocation.grossAmountMinor.toString(), currency: "KZT" },
      actual: { kind: "SUCCESS_AFTER_CONFIRMED_DECLINE", status: "SUCCEEDED", type: "CAPTURE" },
    })]);
    expect(await db.paymentWebhookEvent.count({ where: { providerId, externalEventId: { in: [lateEventId, repeatedEventId] },
      status: "PROCESSED", signatureStatus: "VERIFIED" } })).toBe(2);
    expect(await settlementFor(db).reconciliation({ providerCode, status: "MISMATCH", limit: 10 }, buyer))
      .toEqual(expect.arrayContaining([expect.objectContaining({ id: captureCases[0].id })]));
    expect(await settlementFor(db).reconciliation({ providerCode, status: "MISMATCH", limit: 10 }, foreign)).toEqual([]);
    expect(await db.paymentIntent.findUniqueOrThrow({ where: { id: original.paymentIntentId } })).toMatchObject({ status: "FAILED" });
    expect(await db.paymentTransaction.findUniqueOrThrow({ where: { id: oldCapture.id } })).toMatchObject({ status: "FAILED" });
    expect(await db.supplierOrder.findUniqueOrThrow({ where: { id: declined.id } })).toEqual(beforeLateCapture);
    expect((await service().options(declined.id, buyer)).cardPayment).toEqual(alternate);
    expect(await db.paymentCapture.count({ where: { paymentIntentId: original.paymentIntentId } })).toBe(0);
    expect(await db.financialLedgerEntry.count({ where: { referenceId: original.paymentIntentId } })).toBe(0);
    expect(await db.payout.count({ where: { paymentAllocationId: originalAllocation.id } })).toBe(0);

    await expect(db.$transaction(async tx => {
      const client = new Proxy(tx, { get(target, key) {
        if (key === "$transaction") return (work: (unit: Prisma.TransactionClient) => Promise<unknown>) => work(tx);
        return Reflect.get(target, key);
      } });
      const newCapture = await tx.paymentTransaction.create({ data: { paymentIntentId: alternate.paymentIntentId, providerId, type: "CAPTURE",
        paymentAllocationId: newAllocation.id, status: "PROCESSING", externalTransactionId: randomUUID(),
        amountMinor: newAllocation.grossAmountMinor, currency: "KZT", idempotencyKey: randomUUID(), requestPayload: { allocationIds: [newAllocation.id] } } });
      const receiver = webhookFor(client);
      for (const event of [randomUUID(), randomUUID()]) {
        expect(await send("SUCCEEDED", event, newCapture.externalTransactionId, receiver)).toMatchObject({ status: "PROCESSED" });
      }
      expect(await send("SUCCEEDED", randomUUID(), oldCapture.externalTransactionId, receiver)).toMatchObject({ status: "PROCESSED" });
      expect(await tx.supplierOrder.findUniqueOrThrow({ where: { id: declined.id } })).toMatchObject({
        status: "PAID", paymentStatus: "PAID", version: beforeLateCapture.version + 1,
      });
      const intentIds = [original.paymentIntentId, alternate.paymentIntentId];
      const captures = await tx.paymentCapture.findMany({ where: { paymentIntentId: { in: intentIds } } });
      expect(captures).toEqual([expect.objectContaining({ paymentTransactionId: newCapture.id, amountMinor: newAllocation.grossAmountMinor })]);
      const ledger = await tx.financialLedgerEntry.findMany({ where: { referenceType: "PaymentIntent", referenceId: { in: intentIds } } });
      expect(ledger).toEqual([expect.objectContaining({ referenceId: alternate.paymentIntentId, amountMinor: newAllocation.grossAmountMinor,
        creditAccount: `payable:supplier:${supplierId}` })]);
      const payouts = await tx.payout.findMany({ where: { paymentAllocationId: { in: [originalAllocation.id, newAllocation.id] } } });
      expect(payouts).toEqual([expect.objectContaining({ paymentAllocationId: newAllocation.id, amountMinor: newAllocation.grossAmountMinor })]);
      expect(await tx.paymentReconciliationEntry.count({ where: { paymentTransactionId: oldCapture.id } })).toBe(1);
      throw rollback;
    })).rejects.toBe(rollback);

    const uncertainCapture = await db.paymentTransaction.create({ data: { paymentIntentId: pending.cardPayment!.paymentIntentId, providerId, type: "CAPTURE",
      status: "PROCESSING", externalTransactionId: randomUUID(), amountMinor: "9007199254740993", currency: "KZT", idempotencyKey: randomUUID() } });
    const uncertainAuth = await db.paymentTransaction.create({ data: { paymentIntentId: uncertainCapture.paymentIntentId, providerId, type: "AUTHORIZATION",
      status: "PROCESSING", externalTransactionId: randomUUID(), amountMinor: "9007199254740993", currency: "KZT", idempotencyKey: randomUUID() } });
    await send("FAILED", randomUUID(), uncertainAuth.externalTransactionId);
    expect((await service().options(unknown.id, buyer)).selectable).toBe(false);
    expect(await db.paymentTransaction.findUniqueOrThrow({ where: { id: uncertainCapture.id } })).toMatchObject({ status: "PROCESSING" });

    const synchronous = await order();
    const syncCard = await service().start(synchronous.id, request(synchronous.version), buyer);
    const authorizationAdapter = { authorize: vi.fn().mockResolvedValue({ status: "FAILED", externalId: randomUUID(), data: {} }) };
    const authorization = new PaymentSettlementService(db as never, { resolve: () => ({ adapter: authorizationAdapter, context: {} }) } as never, {} as never);
    await expect(authorization.authorize(syncCard.paymentIntentId, { idempotencyKey: randomUUID() }, buyer)).rejects.toMatchObject({ status: 409 });
    expect(await service().options(synchronous.id, buyer)).toMatchObject({ selectable: true, cardPayment: null, declinedCardPaymentId: syncCard.paymentIntentId });

    const reported = await order();
    await db.orderTransferClaim.create({ data: { supplierOrderId: reported.id, invoiceDocumentId: randomUUID(), amountMinor: "100", currency: "KZT", paidAt: new Date(), status: "PENDING", comment: "Синтетический перевод на сверке" } });
    expect((await service().options(reported.id, buyer)).selectable).toBe(false);
    await expect(service().start(reported.id, request(reported.version), buyer)).rejects.toMatchObject({ status: 409 });
    await expect(checkoutPayments.createIntent(reported.checkoutId, { providerCode, idempotencyKey: randomUUID() }, buyer)).rejects.toMatchObject({ status: 409 });
    expect(await db.paymentAllocation.count({ where: { supplierOrderId: reported.id } })).toBe(0);
    await db.organizationMembership.updateMany({ where: { userId: buyer.actorId }, data: { status: "BLOCKED" } });
    await expect(service().options(first.id, buyer)).rejects.toMatchObject({ status: 403 });
  } finally {
    delete process.env[secretKey];
    const intents = await db.paymentIntent.findMany({ where: { providerId }, select: { id: true } }); const ids = intents.map(row => row.id);
    await db.outboxEvent.deleteMany({ where: { aggregateId: { in: ids } } });
    await db.auditLog.deleteMany({ where: { OR: [{ actorId: { in: [buyer.actorId, foreign.actorId] } }, { entityType: "PaymentIntent", entityId: { in: ids } }] } });
    await db.paymentFee.deleteMany({ where: { paymentIntentId: { in: ids } } });
    await db.paymentReconciliationEntry.deleteMany({ where: { providerId } });
    await db.paymentWebhookEvent.deleteMany({ where: { providerId } });
    await db.paymentAttempt.deleteMany({ where: { providerId } });
    await db.paymentTransaction.deleteMany({ where: { providerId } });
    await db.paymentSession.deleteMany({ where: { paymentIntentId: { in: ids } } });
    await db.paymentAllocation.deleteMany({ where: { supplierOrderId: { in: orders } } });
    await db.paymentIntent.deleteMany({ where: { providerId } });
    await db.orderTransferClaim.deleteMany({ where: { supplierOrderId: { in: orders } } });
    await db.supplierOrder.deleteMany({ where: { id: { in: orders } } });
    await db.checkout.deleteMany({ where: { cartId: { in: carts } } }); await db.cart.deleteMany({ where: { id: { in: carts } } });
    await db.paymentMerchantAccount.deleteMany({ where: { providerId } }); await db.paymentProvider.deleteMany({ where: { id: providerId } });
    await db.organizationMembership.deleteMany({ where: { organizationId: { in: organizations } } });
    await db.role.deleteMany({ where: { organizationId: { in: organizations } } });
    await db.user.deleteMany({ where: { id: { in: [buyer.actorId, foreign.actorId] } } });
    await db.organization.deleteMany({ where: { id: { in: organizations } } });
    await db.$disconnect();
  }
}, 30000);
