import { randomInt, randomUUID, createHmac } from "node:crypto";
import { Prisma, PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { PrismaService } from "../../platform/prisma/prisma.service";
import { PaymentSettlementService } from "./payment-settlement.service";
import { PaymentWebhooksService } from "./payment-webhooks.service";

describe.skipIf(!process.env.POSTGRES_TEST_DATABASE_URL)("payment webhook recovery on PostgreSQL", () => {
  let db: PrismaClient;
  let providerId: string;
  let organizationId: string;
  let cardMerchantId: string;
  const code = `WEBHOOK_TEST_${randomUUID().replaceAll("-", "")}`.toUpperCase();
  const secret = randomUUID();
  const service = (client = db) => new PaymentWebhooksService(client as PrismaService,
    new PaymentSettlementService(client as PrismaService, {} as never, {} as never));
  const stale = () => new Date(Date.now() - 301_000);
  const read = (id: string) => db.paymentWebhookEvent.findUniqueOrThrow({ where: { id } });
  const event = (payload: Prisma.InputJsonObject = {}, attempt = 0, status: "RECEIVED" | "PROCESSING" = "RECEIVED") =>
    db.paymentWebhookEvent.create({ data: { providerId, externalEventId: randomUUID(), eventType: "test",
      signatureStatus: "VERIFIED", status, payload, attempt, updatedAt: status === "PROCESSING" ? stale() : new Date() } });
  const signed = (payload: object): [Buffer, Record<string, string>] => {
    const body = Buffer.from(JSON.stringify(payload)), timestamp = String(Date.now());
    return [body, { "x-payment-timestamp": timestamp,
      "x-payment-signature": createHmac("sha256", secret).update(timestamp).update(".").update(body).digest("hex") }];
  };
  async function fixture(merchantAccountId?: string) {
    const cart = await db.cart.create({ data: { buyerOrganizationId: organizationId, status: "CHECKED_OUT" } });
    const checkout = await db.checkout.create({ data: { cartId: cart.id, buyerOrganizationId: organizationId,
      totalAmountMinor: 1000, currency: "KZT", idempotencyKey: randomUUID(), pricingSnapshot: {} } });
    const intent = await db.paymentIntent.create({ data: {
      ...(merchantAccountId ? { cardPayerType: "ORGANIZATION", status: "PENDING" } : { checkoutId: checkout.id, status: "PROCESSING" }),
      buyerOrganizationId: organizationId, providerId, totalAmountMinor: 1000, currency: "KZT", idempotencyKey: randomUUID() } });
    const order = await db.supplierOrder.create({ data: { checkoutId: checkout.id, buyerOrganizationId: organizationId,
      ...(merchantAccountId ? { status: "CONFIRMED", paymentStatus: "PROCESSING", proposalState: "AGREED" } : {}),
      supplierOrganizationId: organizationId, subtotalAmountMinor: 1000, currency: "KZT", orderNumber: randomUUID() } });
    const allocation = await db.paymentAllocation.create({ data: { paymentIntentId: intent.id, supplierOrderId: order.id,
      recipientOrganizationId: organizationId, grossAmountMinor: 1000,
      ...(merchantAccountId ? { merchantAccountId, netAmountMinor: 1000, platformFeeMinor: 0 } : { netAmountMinor: 900, platformFeeMinor: 100 }) } });
    const transaction = async (type: "AUTHORIZATION" | "CAPTURE" | "REFUND" | "VOID", externalTransactionId = randomUUID()) =>
      db.paymentTransaction.create({ data: { paymentIntentId: intent.id, providerId, type, externalTransactionId,
        status: "PROCESSING", amountMinor: 1000, currency: "KZT", idempotencyKey: randomUUID(), requestPayload: { allocationIds: [allocation.id] } } });
    return { intent, order, allocation, transaction };
  }
  beforeAll(async () => {
    const target = new URL(process.env.POSTGRES_TEST_DATABASE_URL!);
    const hostedCi = process.env.GITHUB_ACTIONS === "true" && process.env.RUNNER_ENVIRONMENT === "github-hosted"
      && target.hostname === "localhost" && target.port === "5432" && target.pathname === "/marketplace"
      && process.env.DATABASE_URL === process.env.POSTGRES_TEST_DATABASE_URL;
    if (!["localhost", "127.0.0.1"].includes(target.hostname) ||
      (!hostedCi && !["/dentmarket_audit_20260914", "/market_cdek_local_20261118"].includes(target.pathname)) ||
      process.env.NODE_ENV === "production") throw new Error("Disposable local payment test database required");
    db = new PrismaClient({ datasourceUrl: target.toString() });
    providerId = (await db.paymentProvider.create({ data: { code, name: "Synthetic webhook recovery", capabilities: { supports_partial_refund: true } } })).id;
    organizationId = (await db.organization.create({ data: { legalName: "Webhook test", displayName: "Webhook test",
      bin: String(randomInt(100_000_000_000, 999_999_999_999)), commerceDataset: "TEST" } })).id;
    cardMerchantId = (await db.paymentMerchantAccount.create({ data: { providerId, organizationId, onboardingStatus: "ACTIVE",
      verificationStatus: "VERIFIED", payoutStatus: "READY", capabilities: {} } })).id;
    process.env[`PAYMENT_WEBHOOK_SECRET_${code}`] = secret;
  });
  afterAll(async () => { delete process.env[`PAYMENT_WEBHOOK_SECRET_${code}`]; await db?.$disconnect(); });

  it("reclaims a crashed claim after timeout but leaves a fresh claim alone", async () => {
    const old = await event({}, 1, "PROCESSING");
    const fresh = await event({}, 1, "PROCESSING");
    await db.paymentWebhookEvent.update({ where: { id: fresh.id }, data: { updatedAt: new Date() } });
    await service().process(fresh.id);
    expect((await read(fresh.id)).attempt).toBe(1);
    await service().process(old.id);
    expect(await read(old.id)).toMatchObject({ status: "PROCESSED", attempt: 2 });
  });
  it("cron discovers a stale final attempt and dead-letters it", async () => {
    const row = await event({}, 10, "PROCESSING");
    // Limit the scheduler scan to this fixture; other suites share the test DB.
    const client = new Proxy(db, { get(target, key) {
      if (key === "paymentWebhookEvent") return new Proxy(target.paymentWebhookEvent, { get(model, op) {
        if (op === "findMany") return (args: Prisma.PaymentWebhookEventFindManyArgs) =>
          model.findMany({ ...args, where: { AND: [args.where ?? {}, { id: row.id }] } });
        return Reflect.get(model, op);
      } });
      return Reflect.get(target, key);
    } });
    await service(client).retryInbox();
    expect(await read(row.id)).toMatchObject({ status: "DEAD_LETTER", attempt: 10 });
  });
  it("two reclaimers apply one claim", async () => {
    const row = await event({}, 1, "PROCESSING");
    await Promise.all([service().process(row.id), service().process(row.id)]);
    expect(await read(row.id)).toMatchObject({ status: "PROCESSED", attempt: 2 });
  });
  it("preserves signature, payload identity and provider isolation on retries", async () => {
    const payload = { id: randomUUID(), status: "SUCCEEDED" };
    const first = await service().receive(code, ...signed(payload));
    expect(await service().receive(code, ...signed(payload))).toMatchObject({ duplicate: true, eventId: first.eventId });
    await expect(service().receive(code, ...signed({ ...payload, status: "FAILED" }))).rejects.toThrow("different payload");
    const [body, headers] = signed({ id: randomUUID() });
    await expect(service().receive(code, body, { ...headers, "x-payment-signature": "00" })).rejects.toThrow("signature");
    const invalid = await event({}, 1, "PROCESSING");
    await db.paymentWebhookEvent.update({ where: { id: invalid.id }, data: { signatureStatus: "INVALID", updatedAt: stale() } });
    await service().process(invalid.id);
    expect((await read(invalid.id)).attempt).toBe(1);
    const f = await fixture(), capture = await f.transaction("CAPTURE");
    const otherProvider = await db.paymentProvider.create({ data: { code: randomUUID(), name: "Other synthetic provider", capabilities: {} } });
    const foreign = await event({ transactionId: capture.externalTransactionId!, status: "SUCCEEDED" });
    await db.paymentWebhookEvent.update({ where: { id: foreign.id }, data: { providerId: otherProvider.id } });
    await service().process(foreign.id);
    expect((await read(foreign.id)).status).toBe("FAILED");
    expect((await db.paymentTransaction.findUniqueOrThrow({ where: { id: capture.id } })).status).toBe("PROCESSING");
  });
  it("fences a delayed old owner after another process reclaims", async () => {
    const row = await event();
    let signal!: () => void, release!: () => void;
    const claimed = new Promise<void>(resolve => { signal = resolve; });
    const resume = new Promise<void>(resolve => { release = resolve; });
    const client = new Proxy(db, { get(target, key) {
      if (key === "paymentWebhookEvent") return new Proxy(target.paymentWebhookEvent, { get(model, op) {
        if (op === "updateMany") return async (args: Prisma.PaymentWebhookEventUpdateManyArgs) => {
          const result = await model.updateMany(args); signal(); await resume; return result;
        };
        return Reflect.get(model, op);
      } });
      return Reflect.get(target, key);
    } });
    const first = service(client).process(row.id);
    await claimed;
    try {
      await db.paymentWebhookEvent.update({ where: { id: row.id }, data: { updatedAt: stale() } });
      await service().process(row.id);
    } finally { release(); }
    await first;
    expect(await read(row.id)).toMatchObject({ status: "PROCESSED", attempt: 2 });
  });
  it("rolls back money and transaction status if inbox acknowledgement fails", async () => {
    const f = await fixture(), capture = await f.transaction("CAPTURE");
    const row = await event({ transactionId: capture.externalTransactionId!, status: "SUCCEEDED" });
    const client = new Proxy(db, { get(target, key) {
      if (key === "$transaction") return (run: (tx: Prisma.TransactionClient) => Promise<unknown>) => target.$transaction(tx => run(new Proxy(tx, { get(t, k) {
        if (k === "paymentWebhookEvent") return new Proxy(t.paymentWebhookEvent, { get(model, op) {
          if (op === "update") return async () => { throw new Error("synthetic acknowledgement failure"); };
          return Reflect.get(model, op);
        } });
        return Reflect.get(t, k);
      } })));
      return Reflect.get(target, key);
    } });
    await expect(service(client).process(row.id)).rejects.toThrow("synthetic acknowledgement failure");
    expect((await read(row.id)).status).toBe("FAILED");
    expect((await db.paymentTransaction.findUniqueOrThrow({ where: { id: capture.id } })).status).toBe("PROCESSING");
    expect(await db.financialLedgerEntry.count({ where: { referenceId: f.intent.id } })).toBe(0);
    await service().process(row.id);
    await service().process(row.id);
    expect(await db.financialLedgerEntry.count({ where: { referenceId: f.intent.id } })).toBe(2);
    expect(await db.paymentCapture.count({ where: { paymentIntentId: f.intent.id } })).toBe(1);
    expect((await read(row.id)).status).toBe("PROCESSED");
  });
  it("replays a signed capture after the commit confirmation is lost", async () => {
    const f = await fixture();
    const capture = await f.transaction("CAPTURE");
    const payload = { id: randomUUID(), transactionId: capture.externalTransactionId!, status: "SUCCEEDED" };
    const lostResponse = new Error("Synthetic connection loss after commit");
    const client = new Proxy(db, { get(target, key) {
      if (key !== "$transaction") return Reflect.get(target, key);
      return async (run: (tx: Prisma.TransactionClient) => Promise<unknown>) => {
        await target.$transaction(run);
        throw lostResponse;
      };
    } });
    await expect(service(client).receive(code, ...signed(payload))).rejects.toBe(lostResponse);

    const where = { providerId_externalEventId: { providerId, externalEventId: payload.id } };
    const saved = await db.paymentWebhookEvent.findUniqueOrThrow({ where });
    expect(saved).toMatchObject({ attempt: 1, status: "PROCESSED", signatureStatus: "VERIFIED", lastError: null, payload });
    const paidOrder = await db.supplierOrder.findUniqueOrThrow({ where: { id: f.order.id } });
    expect(paidOrder).toMatchObject({ status: "PAID", paymentStatus: "PAID", version: f.order.version + 1 });
    const captures = { paymentIntentId: f.intent.id };
    const ledger = { referenceType: "PaymentIntent", referenceId: f.intent.id };
    const outbox = { aggregateId: f.intent.id, eventType: "PaymentCaptured" };
    expect(await db.paymentCapture.count({ where: captures })).toBe(1);
    expect(await db.financialLedgerEntry.count({ where: ledger })).toBe(2);
    expect(await db.outboxEvent.count({ where: outbox })).toBe(1);

    const restarted = service();
    expect(await restarted.receive(code, ...signed(payload))).toEqual({ duplicate: true, eventId: saved.id, status: "PROCESSED" });
    expect(await restarted.receive(code, ...signed({ ...payload, id: randomUUID() }))).toMatchObject({ duplicate: false, status: "PROCESSED" });

    expect(await db.paymentWebhookEvent.findUniqueOrThrow({ where })).toEqual(saved);
    expect(await db.supplierOrder.findUniqueOrThrow({ where: { id: f.order.id } })).toEqual(paidOrder);
    expect(await db.paymentTransaction.findUniqueOrThrow({ where: { id: capture.id } })).toMatchObject({ status: "SUCCEEDED" });
    const recorded = await db.paymentCapture.findMany({ where: captures });
    expect(recorded).toEqual([expect.objectContaining({ paymentTransactionId: capture.id, amountMinor: capture.amountMinor })]);
    const entries = await db.financialLedgerEntry.findMany({ where: ledger });
    expect(entries.map(entry => entry.amountMinor.toString()).sort()).toEqual(["100", "900"]);
    expect(await db.outboxEvent.count({ where: outbox })).toBe(1);
    expect(await db.paymentReconciliationEntry.count({ where: { paymentIntentId: f.intent.id } })).toBe(0);
  });
  it("signed callback before its transaction is retried and reconciliation resolves", async () => {
    const f = await fixture(), external = randomUUID();
    const received = await service().receive(code, ...signed({ id: randomUUID(), transactionId: external, status: "SUCCEEDED" }));
    expect(received.status).toBe("FAILED");
    await f.transaction("CAPTURE", external);
    await service().process(received.eventId);
    expect((await read(received.eventId)).status).toBe("PROCESSED");
    expect(await db.paymentReconciliationEntry.findFirst({ where: { providerId, externalRef: external } })).toMatchObject({ status: "RESOLVED" });
  });
  it("reconciles the early signed card webhook after the original capture call returns", async () => {
    const f = await fixture(cardMerchantId);
    const bankRef = randomUUID();
    const payload = { id: randomUUID(), transactionId: bankRef, status: "SUCCEEDED" };
    let adapterCalled!: () => void, releaseReply!: () => void;
    const adapterReady = new Promise<void>(resolve => { adapterCalled = resolve; });
    const bankReply = new Promise<void>(resolve => { releaseReply = resolve; });
    const adapter = { capture: vi.fn(async () => {
      adapterCalled();
      await bankReply;
      return { externalId: bankRef, status: "SUCCEEDED", data: { confirmed: true } };
    }) };
    const settlement = new PaymentSettlementService(db as PrismaService, { resolve: () => ({ adapter, context: {} }) } as never,
      { assertActive: async () => undefined } as never);
    const context = { organizationId, actorId: randomUUID() };
    const command = { idempotencyKey: randomUUID() };
    const intentWhere = { paymentIntentId: f.intent.id };
    const ledgerWhere = { referenceType: "PaymentIntent", referenceId: f.intent.id };
    const caseWhere = { providerId, externalRef: bankRef };
    const capture = Promise.allSettled([settlement.capture(f.intent.id, command, context)]);
    let eventId: string;
    try {
      await Promise.race([adapterReady, capture.then(() => { throw new Error("Capture ended before calling the synthetic bank"); })]);
      const before = await service().receive(code, ...signed(payload));
      eventId = before.eventId;
      expect(before).toMatchObject({ duplicate: false, status: "FAILED" });
      expect(await service().receive(code, ...signed(payload))).toEqual({ duplicate: true, eventId, status: "FAILED" });
      expect(await read(eventId)).toMatchObject({ signatureStatus: "VERIFIED", payload, attempt: 1 });
      expect(await db.paymentReconciliationEntry.findMany({ where: caseWhere })).toEqual([
        expect.objectContaining({ status: "MISSING_INTERNAL", actual: { webhookEventId: eventId } }),
      ]);
      expect(await db.paymentAttempt.findFirstOrThrow({ where: intentWhere })).toMatchObject({ status: "PROCESSING" });
      expect(await db.paymentTransaction.count({ where: intentWhere })).toBe(0);
      expect(await db.financialLedgerEntry.count({ where: ledgerWhere })).toBe(0);
      expect(await db.supplierOrder.findUniqueOrThrow({ where: { id: f.order.id } })).toEqual(f.order);
    } finally {
      releaseReply();
      await capture;
    }
    const [completed] = await capture;
    if (completed.status === "rejected") throw completed.reason;
    expect(completed.value).toMatchObject({ status: "CAPTURED" });

    const restarted = service();
    await Promise.all([restarted.process(eventId), service().process(eventId)]);
    expect(await restarted.receive(code, ...signed(payload))).toEqual({ duplicate: true, eventId, status: "PROCESSED" });
    expect(await restarted.receive(code, ...signed({ ...payload, id: randomUUID() }))).toMatchObject({ status: "PROCESSED" });
    expect(await settlement.capture(f.intent.id, command, context)).toMatchObject({ status: "CAPTURED" });
    expect(adapter.capture).toHaveBeenCalledTimes(1);
    expect(await read(eventId)).toMatchObject({ status: "PROCESSED", attempt: 2, lastError: null });
    expect(await db.paymentReconciliationEntry.findMany({ where: caseWhere })).toEqual([
      expect.objectContaining({ status: "RESOLVED", resolvedAt: expect.any(Date), actual: { webhookEventId: eventId } }),
    ]);
    const transactions = await db.paymentTransaction.findMany({ where: intentWhere });
    expect(transactions).toEqual([expect.objectContaining({ externalTransactionId: bankRef, type: "CAPTURE", status: "SUCCEEDED" })]);
    expect(await db.paymentCapture.findMany({ where: intentWhere })).toEqual([
      expect.objectContaining({ paymentTransactionId: transactions[0].id, amountMinor: f.intent.totalAmountMinor }),
    ]);
    const ledger = await db.financialLedgerEntry.findMany({ where: ledgerWhere });
    expect(ledger.map(row => row.amountMinor.toString())).toEqual(["1000"]);
    expect(await db.payout.count({ where: { paymentAllocationId: f.allocation.id } })).toBe(1);
    expect(await db.outboxEvent.count({ where: { aggregateId: f.intent.id, eventType: "PaymentCaptured" } })).toBe(1);
    expect(await db.supplierOrder.findUniqueOrThrow({ where: { id: f.order.id } })).toMatchObject({
      status: "PAID", paymentStatus: "PAID", version: f.order.version + 1,
    });
  });
  it("does not revert captured funds on late authorization or stale status callbacks", async () => {
    const f = await fixture(), auth = await f.transaction("AUTHORIZATION"), capture = await f.transaction("CAPTURE");
    for (const [transactionId, status] of [[capture.externalTransactionId!, "SUCCEEDED"], [auth.externalTransactionId!, "SUCCEEDED"],
      [capture.externalTransactionId!, "PROCESSING"], [capture.externalTransactionId!, "FAILED"], [capture.externalTransactionId!, "CANCELLED"]]) {
      const row = await event({ transactionId, status }); await service().process(row.id);
    }
    expect((await db.paymentIntent.findUniqueOrThrow({ where: { id: f.intent.id } })).status).toBe("CAPTURED");
    expect(await db.financialLedgerEntry.count({ where: { referenceId: f.intent.id } })).toBe(2);
  });
  it("serializes different success event IDs for the same capture", async () => {
    const f = await fixture(), capture = await f.transaction("CAPTURE");
    const rows = await Promise.all([event({ transactionId: capture.externalTransactionId!, status: "SUCCEEDED" }), event({ transactionId: capture.externalTransactionId!, status: "SUCCEEDED" })]);
    await Promise.all(rows.map(row => service().process(row.id)));
    expect(await db.financialLedgerEntry.count({ where: { referenceId: f.intent.id } })).toBe(2);
    expect(await db.paymentCapture.count({ where: { paymentIntentId: f.intent.id } })).toBe(1);
    expect((await Promise.all(rows.map(row => read(row.id)))).every(row => row.status === "PROCESSED")).toBe(true);
  });
  it("accepts concurrent signed deliveries of the same late capture event exactly once", async () => {
    const f = await fixture(), capture = await f.transaction("CAPTURE");
    const payload = { transactionId: capture.externalTransactionId!, status: "SUCCEEDED", id: randomUUID() };
    const incoming = signed(payload);
    expect((await db.paymentIntent.findUniqueOrThrow({ where: { id: f.intent.id } })).status).toBe("PROCESSING");

    async function deliverConcurrently() {
      const target = new URL(process.env.POSTGRES_TEST_DATABASE_URL!);
      target.searchParams.set("connection_limit", "1");
      const receivers = [new PrismaClient({ datasourceUrl: target.href }), new PrismaClient({ datasourceUrl: target.href })];
      try {
        // Other payment suites write to the same test database. Check only these two sessions.
        const pids = await Promise.all(receivers.map(async client =>
          (await client.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`)[0]!.pid));
        let locked!: () => void, release!: () => void;
        const ready = new Promise<void>(resolve => { locked = resolve; });
        const resume = new Promise<void>(resolve => { release = resolve; });
        const hold = db.$transaction(async tx => {
          await tx.$executeRaw`LOCK TABLE "PaymentWebhookEvent" IN SHARE MODE`;
          locked();
          await resume;
        }, { timeout: 15_000 });
        await Promise.race([ready, hold]);
        const deliveries = Promise.allSettled(receivers.map(client => service(client).receive(code, ...incoming)));
        try {
          const waiting = async () => (await db.$queryRaw<{ count: number }[]>`
            SELECT count(*)::int AS count FROM pg_locks
            WHERE relation = '"PaymentWebhookEvent"'::regclass AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
              AND mode = 'RowExclusiveLock' AND NOT granted AND pid IN (${Prisma.join(pids)})
          `)[0]!.count;
          await expect.poll(waiting).toBe(2);
        } finally {
          release();
          await Promise.all([hold, deliveries]);
        }
        return await deliveries;
      } finally {
        await Promise.all(receivers.map(client => client.$disconnect()));
      }
    }
    const results = (await deliverConcurrently()).map(delivery => {
      if (delivery.status === "rejected") throw delivery.reason;
      return delivery.value;
    });
    const accepted = results.find(value => !value.duplicate);
    expect(accepted).toMatchObject({ duplicate: false, status: "PROCESSED" });
    expect(results.filter(value => value.duplicate)).toMatchObject([{ duplicate: true, eventId: accepted?.eventId }]);
    const repeated = await service().receive(code, ...signed({ id: payload.id, status: payload.status, transactionId: payload.transactionId }));
    expect(repeated).toEqual({ duplicate: true, eventId: accepted?.eventId, status: "PROCESSED" });
    await expect(service().receive(code, ...signed({ ...payload, status: "FAILED" }))).rejects.toMatchObject({ status: 409 });
    expect(await db.paymentWebhookEvent.count({ where: { providerId, externalEventId: payload.id } })).toBe(1);
    expect(await read(repeated.eventId)).toMatchObject({ attempt: 1, status: "PROCESSED", payload });
    expect(await db.paymentIntent.findUniqueOrThrow({ where: { id: f.intent.id } })).toMatchObject({ status: "CAPTURED" });
    expect(await db.supplierOrder.findUniqueOrThrow({ where: { id: f.order.id } })).toMatchObject({ status: "PAID", paymentStatus: "PAID", version: f.order.version + 1 });
    const captures = await db.paymentCapture.findMany({ where: { paymentIntentId: f.intent.id } });
    expect(captures.map(row => row.amountMinor.toString())).toEqual(["1000"]);
    const ledger = await db.financialLedgerEntry.findMany({ where: { referenceId: f.intent.id } });
    expect(ledger.map(row => row.amountMinor.toString()).sort()).toEqual(["100", "900"]);
  }, 20_000);
  it("repairs a previously unverified event once under concurrent verified delivery", async () => {
    const externalEventId = randomUUID();
    const old = await db.paymentWebhookEvent.create({ data: { providerId, externalEventId, eventType: "test", signatureStatus: "INVALID",
      status: "FAILED", payload: {}, attempt: 3, lastError: "Synthetic invalid signature" } });
    const payload = { id: externalEventId, status: "PENDING" };
    const incoming = signed(payload);
    const deliveries = await Promise.all([service().receive(code, ...incoming), service().receive(code, ...incoming)]);
    expect(deliveries.every(value => value.eventId === old.id)).toBe(true);
    expect(deliveries.filter(value => !value.duplicate)).toHaveLength(1);
    expect(await read(old.id)).toMatchObject({ signatureStatus: "VERIFIED", status: "PROCESSED", attempt: 1, lastError: null, payload });
  });
  it("defers refund before capture, then refunds exactly once", async () => {
    const f = await fixture(), refundTx = await f.transaction("REFUND"), capture = await f.transaction("CAPTURE");
    const refund = await db.refund.create({ data: { paymentIntentId: f.intent.id, paymentAllocationId: f.allocation.id,
      supplierOrderId: f.order.id, paymentTransactionId: refundTx.id, amountMinor: 1000, netRefundMinor: 900,
      platformFeeRefundMinor: 100, reason: "Synthetic", idempotencyKey: randomUUID() } });
    const early = await event({ transactionId: refundTx.externalTransactionId!, status: "SUCCEEDED" });
    await expect(service().process(early.id)).rejects.toThrow("prerequisites");
    const paid = await event({ transactionId: capture.externalTransactionId!, status: "SUCCEEDED" });
    await service().process(paid.id); await service().process(early.id);
    const duplicate = await event({ transactionId: refundTx.externalTransactionId!, status: "SUCCEEDED" });
    await service().process(duplicate.id);
    expect((await db.refund.findUniqueOrThrow({ where: { id: refund.id } })).status).toBe("COMPLETED");
    expect((await db.paymentIntent.findUniqueOrThrow({ where: { id: f.intent.id } })).status).toBe("REFUNDED");
    expect((await db.paymentAllocation.findUniqueOrThrow({ where: { id: f.allocation.id } })).refundedAmountMinor.toString()).toBe("1000");
    expect(await db.financialLedgerEntry.count({ where: { referenceId: f.intent.id } })).toBe(4);
  });
  it("books a pending partial card refund only after the signed confirmation", async () => {
    const f = await fixture(cardMerchantId);
    const refundBankRef = randomUUID();
    const adapter = {
      capture: vi.fn().mockResolvedValue({ status: "SUCCEEDED", externalId: randomUUID(), data: {} }),
      refund: vi.fn().mockResolvedValue({ status: "PENDING", externalId: refundBankRef, data: {} }),
    };
    const settlement = new PaymentSettlementService(db as PrismaService, { resolve: () => ({ adapter, context: {} }) } as never,
      { assertActive: async () => undefined } as never);
    const supplier = { organizationId, actorId: randomUUID() };
    const command = { amountMinor: 400, reason: "Synthetic partial refund", idempotencyKey: randomUUID() };
    const replayAsNew = (amountMinor: number) => ({ ...command, amountMinor, idempotencyKey: randomUUID() });
    const ledgerWhere = { referenceType: "PaymentIntent", referenceId: f.intent.id };
    const outbox = { eventType: "RefundCompleted" };
    const paid = await settlement.capture(f.intent.id, { idempotencyKey: randomUUID() }, supplier);
    const paidOrder = await db.supplierOrder.findUniqueOrThrow({ where: { id: f.order.id } });
    await expect(settlement.refund(f.allocation.id, command, { ...supplier, organizationId: randomUUID() })).rejects.toMatchObject({ status: 403 });
    const pending = await settlement.refund(f.allocation.id, command, supplier);
    expect(pending).toMatchObject({ status: "PROCESSING", externalRefundId: refundBankRef, completedAt: null });
    expect((await settlement.refund(f.allocation.id, command, supplier)).id).toBe(pending.id);
    for (const changed of [{ amountMinor: 500 }, { reason: "Different reason" }, { supplierOrderItemId: randomUUID() }, { quantity: 1 }]) {
      await expect(settlement.refund(f.allocation.id, { ...command, ...changed }, supplier)).rejects.toMatchObject({ status: 409 });
    }
    await expect(settlement.refund(f.allocation.id, replayAsNew(600), supplier)).rejects.toMatchObject({ status: 409 });
    const refundTx = await db.paymentTransaction.findUniqueOrThrow({ where: { id: pending.paymentTransactionId! } });
    expect(refundTx).toMatchObject({ type: "REFUND", parentTransactionId: paid.transactions[0].id, providerId, status: "PROCESSING" });
    expect(refundTx.amountMinor.toString()).toBe("400");

    const webhook = service();
    expect(await webhook.receive(code, ...signed({ id: randomUUID(), transactionId: refundBankRef, status: "PROCESSING" }))).toMatchObject({ status: "PROCESSED" });
    expect(await db.supplierOrder.findUniqueOrThrow({ where: { id: f.order.id } })).toEqual(paidOrder);
    expect((await db.paymentAllocation.findUniqueOrThrow({ where: { id: f.allocation.id } })).refundedAmountMinor.toString()).toBe("0");
    const payout = () => db.payout.findFirstOrThrow({ where: { paymentAllocationId: f.allocation.id } });
    expect((await payout()).amountMinor.toString()).toBe("1000");
    expect(await db.outboxEvent.count({ where: { ...outbox, aggregateId: pending.id } })).toBe(0);
    expect(await db.financialLedgerEntry.count({ where: ledgerWhere })).toBe(1);

    const event = { id: randomUUID(), transactionId: refundBankRef, status: "SUCCEEDED" };
    expect(await webhook.receive(code, ...signed(event))).toMatchObject({ status: "PROCESSED", duplicate: false });
    expect(await service().receive(code, ...signed(event))).toMatchObject({ status: "PROCESSED", duplicate: true });
    expect(await webhook.receive(code, ...signed({ ...event, id: randomUUID() }))).toMatchObject({ status: "PROCESSED" });
    const completed = await settlement.refund(f.allocation.id, command, supplier);
    expect(completed).toMatchObject({ id: pending.id, status: "COMPLETED", completedAt: expect.any(Date) });
    await expect(settlement.refund(f.allocation.id, { ...command, amountMinor: 500 }, supplier)).rejects.toMatchObject({ status: 409 });
    await expect(settlement.refund(f.allocation.id, replayAsNew(601), supplier)).rejects.toThrow("Refund exceeds the remaining captured allocation amount");
    const allocation = await db.paymentAllocation.findUniqueOrThrow({ where: { id: f.allocation.id } });
    expect(allocation.refundedAmountMinor.toString()).toBe("400");
    expect(allocation.status).toBe("PARTIALLY_REFUNDED");
    expect(await db.supplierOrder.findUniqueOrThrow({ where: { id: f.order.id } })).toMatchObject({
      status: "PAID", paymentStatus: "PARTIALLY_REFUNDED", version: paidOrder.version + 1,
    });
    expect((await payout()).amountMinor.toString()).toBe("600");
    const ledger = await db.financialLedgerEntry.findMany({ where: ledgerWhere });
    expect(ledger.map(row => row.amountMinor.toString()).sort()).toEqual(["1000", "400"]);
    expect(await db.outboxEvent.count({ where: { ...outbox, aggregateId: pending.id } })).toBe(1);
    expect(await db.refund.count({ where: { paymentAllocationId: f.allocation.id } })).toBe(1);
    expect(adapter.refund).toHaveBeenCalledTimes(1);
  });
  it("rejects void after captured funds without undoing payment", async () => {
    const f = await fixture(), capture = await f.transaction("CAPTURE"), cancel = await f.transaction("VOID");
    await service().process((await event({ transactionId: capture.externalTransactionId!, status: "SUCCEEDED" })).id);
    const late = await event({ transactionId: cancel.externalTransactionId!, status: "SUCCEEDED" });
    await expect(service().process(late.id)).rejects.toThrow("captured funds");
    expect((await read(late.id)).status).toBe("FAILED");
    expect((await db.paymentIntent.findUniqueOrThrow({ where: { id: f.intent.id } })).status).toBe("CAPTURED");
  });
  it("keeps failed terminal state on late pending, but accepts confirmed success", async () => {
    const f = await fixture(), capture = await f.transaction("CAPTURE");
    for (const status of ["FAILED", "PROCESSING"]) await service().process((await event({ transactionId: capture.externalTransactionId!, status })).id);
    expect((await db.paymentTransaction.findUniqueOrThrow({ where: { id: capture.id } })).status).toBe("FAILED");
    await service().process((await event({ transactionId: capture.externalTransactionId!, status: "SUCCEEDED" })).id);
    expect((await db.paymentIntent.findUniqueOrThrow({ where: { id: f.intent.id } })).status).toBe("CAPTURED");
  });
});
