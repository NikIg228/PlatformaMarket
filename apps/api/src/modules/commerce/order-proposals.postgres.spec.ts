import { randomInt, randomUUID } from "node:crypto";
import { PrismaClient, Prisma } from "@prisma/client";
import { expect, it, vi } from "vitest";
import type { OrderProposalDraft } from "@marketplace/schemas";
import { AccessControlService } from "../access-control/access-control.service";
import { OrderProposalsService } from "./order-proposals.service";
import { OrderProposalTimersService } from "./order-proposal-timers.service";
import { OrderWorkflowService } from "./order-workflow.service";
import { ReservationExpiryService } from "../inventory/reservation-expiry.service";
import { InventoryService } from "../inventory/inventory.service";
import { OrderPaymentService } from "../payments/order-payment.service";
import { PaymentSettlementService } from "../payments/payment-settlement.service";
import { invoiceLines, invoiceOrderInclude } from "../documents/order-invoice.rules";
import { supplierOrderPayableMinor, assertProposalPaymentAllowed } from "./order-proposal-payment";

it.skipIf(!process.env.POSTGRES_TEST_DATABASE_URL)("proposal PostgreSQL: immutable versions, permissions, replay, accept/replacement race and stock rollback", async () => {
  const url = new URL(process.env.POSTGRES_TEST_DATABASE_URL!);
  const database = process.env.GITHUB_ACTIONS === "true" && process.env.RUNNER_ENVIRONMENT === "github-hosted" ? "marketplace" : "dentmarket_audit_20260914";
  if (process.env.DATABASE_URL !== process.env.POSTGRES_TEST_DATABASE_URL || !["localhost", "127.0.0.1"].includes(url.hostname) || url.pathname !== `/${database}`)
    throw new Error("Disposable proposal test database required");
  vi.useFakeTimers({toFake:["Date"]});
  vi.setSystemTime(new Date("2026-11-17T15:00:00Z"));
  const db = new PrismaClient({ datasourceUrl: url.toString() });
  const supplier = { actorId: randomUUID(), organizationId: randomUUID() }, buyer = { actorId: randomUUID(), organizationId: randomUUID() };
  const foreign = { actorId: randomUUID(), organizationId: randomUUID() }, deniedActor = randomUUID();
  const organizations = [supplier.organizationId, buyer.organizationId, foreign.organizationId], actors = [supplier.actorId, buyer.actorId, foreign.actorId, deniedActor];
  const warehouseId = randomUUID(), productId = randomUUID(), variantId = randomUUID(), offerId = randomUUID(), balanceId = randomUUID();
  const cartId = randomUUID(), checkoutId = randomUUID(), orderId = randomUUID(), itemId = randomUUID(), providerId = randomUUID();
  const service = (client: object) => new OrderProposalsService(client as never, new AccessControlService(db as never),
    { assertActive: async () => ({ admitted: true }) } as never, { assertOfferAllowed: async () => ({ status: "ALLOWED" }) } as never);
  const domain = service(db);
  const draft = (quantity = "3", unitPriceMinor = "90"): OrderProposalDraft => ({ lines: [{ lineId: itemId, sourceItemId: itemId, offerId, warehouseId, quantity, unitPriceMinor, giftForLineId: null, priceTerms: "Цена предложения", readyAt: "2090-01-01T00:00:00Z" }], delivery: { method: "PICKUP", address: "Тестовый склад", readyAt: "2090-01-01T00:00:00Z" }, terms: "Согласованная версия" });
  const publish = (expectedVersion: number, proposal = draft()) => ({ action: "PUBLISH" as const, expectedVersion, proposal, reason: "Согласование состава", idempotencyKey: randomUUID() });
  const current = () => db.supplierOrder.findUniqueOrThrow({ where: { id: orderId } });
  try {
    expect((await db.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`)[0].name).toBe(database);
    await db.organization.createMany({ data: organizations.map(id => ({ id, legalName: "Synthetic proposal", displayName: "Synthetic proposal", bin: String(randomInt(100_000_000_000, 999_999_999_999)), status: "ACTIVE" })) });
    await db.user.createMany({ data: actors.map(id => ({ id, email: `${id}@proposal.test.invalid`, displayName: "Synthetic proposal", status: "ACTIVE" })) });
    for (const [actor, codes] of [[supplier, ["order.confirm"]], [buyer, ["order.approve", "order.create", "payment.view"]], [foreign, ["order.approve", "order.create"]]] as const) {
      const role = await db.role.create({ data: { organizationId: actor.organizationId, code: randomUUID(), name: "Synthetic proposal",
        permissions: { create: codes.map(code => ({ permission: { connect: { code } } })) } } });
      await db.organizationMembership.create({ data: { userId: actor.actorId, organizationId: actor.organizationId, status: "ACTIVE", roles: { create: { roleId: role.id } } } });
    }
    await db.organizationMembership.create({ data: { userId: deniedActor, organizationId: buyer.organizationId, status: "BLOCKED" } });
    await db.supplierProfile.create({ data: { organizationId: supplier.organizationId } });
    await db.warehouse.create({ data: { id: warehouseId, supplierOrganizationId: supplier.organizationId, code: randomUUID(), name: "Synthetic proposal", status: "ACTIVE" } });
    await db.product.create({ data: { id: productId, canonicalName: "Synthetic proposal", slug: randomUUID(), productType: "CONSUMABLE" } });
    await db.productVariant.create({ data: { id: variantId, productId } });
    await db.supplierOffer.create({ data: { id: offerId, supplierOrganizationId: supplier.organizationId, productVariantId: variantId, status: "ACTIVE" } });
    await db.inventoryBalance.create({ data: { id: balanceId, supplierOrganizationId: supplier.organizationId, productVariantId: variantId, warehouseId, offerId, quantityOnHand: 10, quantityAvailable: 8, quantityReserved: 2, freshnessStatus: "FRESH", lastSuccessfulSyncAt: new Date(), freshnessExpiresAt: new Date(Date.now() + 86400000) } });
    await db.cart.create({ data: { id: cartId, buyerOrganizationId: buyer.organizationId, createdById: buyer.actorId } });
    await db.cartItem.create({ data: { id: itemId, cartId, offerId, quantity: 2, unitPriceMinor: 100, totalPriceMinor: 200, currency: "KZT", priceSource: "BASE", pricingSnapshot: {} } });
    await db.checkout.create({ data: { id: checkoutId, cartId, buyerOrganizationId: buyer.organizationId, totalAmountMinor: 200, currency: "KZT", status: "COMPLETED", idempotencyKey: randomUUID(), pricingSnapshot: {} } });
    await db.supplierOrder.create({ data: { id: orderId, checkoutId, supplierOrganizationId: supplier.organizationId, buyerOrganizationId: buyer.organizationId, orderNumber: randomUUID(), status: "CONFIRMED", subtotalAmountMinor: 200, currency: "KZT" } });
    await db.supplierOrderItem.create({ data: { id: itemId, cartItemId: itemId, supplierOrderId: orderId, offerId, warehouseId, productVariantId: variantId, quantity: 2, acceptedQuantity: 2, unitPriceMinor: 100, totalPriceMinor: 200, currency: "KZT", offerSnapshot: {}, inventorySnapshot: {}, status: "CONFIRMED" } });
    await db.inventoryReservation.create({ data: { supplierOrderItemId: itemId, supplierOrganizationId: supplier.organizationId, inventoryBalanceId: balanceId, warehouseId, productVariantId: variantId, quantity: 2, expiresAt: new Date(Date.now() + 1800000), idempotencyKey: randomUUID() } });

    await expect(domain.get(orderId, foreign)).rejects.toMatchObject({ status: 404 });
    await expect(domain.get(orderId, { ...buyer, actorId: deniedActor })).rejects.toMatchObject({ status: 403 });
    await db.organizationMembership.update({ where: { userId_organizationId: { userId: buyer.actorId, organizationId: buyer.organizationId } }, data: { branchId: randomUUID() } });
    await expect(domain.get(orderId, buyer)).rejects.toMatchObject({ status: 404 });
    await db.organizationMembership.update({ where: { userId_organizationId: { userId: buyer.actorId, organizationId: buyer.organizationId } }, data: { branchId: null } });
    await expect(domain.execute(orderId, publish(1), buyer)).rejects.toMatchObject({ status: 403 });
    const command = publish(1), published = await domain.execute(orderId, command, supplier);
    expect(await domain.execute(orderId, command, supplier)).toEqual(published);
    expect((await current()).subtotalAmountMinor.toString()).toBe("200");
    expect((await db.supplierOrderItem.findUniqueOrThrow({ where: { id: itemId } })).acceptedQuantity.toString()).toBe("2");
    expect(await db.orderProposal.count({ where: { supplierOrderId: orderId } })).toBe(1);
    await expect(domain.execute(orderId, { ...command, reason: "Другой запрос" }, supplier)).rejects.toThrow("Ключ повтора");
    await expect(domain.execute(orderId, publish(2), supplier)).rejects.toThrow("не изменились");
    const first = await db.orderProposal.findUniqueOrThrow({ where: { id: published.proposalId! } });
    await expect(domain.execute(orderId, { action: "ACCEPT", expectedVersion: 2, proposalId: first.id, idempotencyKey: randomUUID() }, buyer, first.expiresAt)).rejects.toThrow("истёк");
    const acceptance = { action: "ACCEPT" as const, expectedVersion: 2, proposalId: first.id, idempotencyKey: randomUUID() };
    const accepted = await domain.execute(orderId, acceptance, buyer);
    expect(await domain.execute(orderId, acceptance, buyer)).toEqual(accepted);
    expect((await current()).subtotalAmountMinor.toString()).toBe("270");
    expect((await db.inventoryBalance.findUniqueOrThrow({ where: { id: balanceId } })).quantityAvailable.toString()).toBe("7");
    expect((await db.orderProposal.findUniqueOrThrow({ where: { id: first.id } })).snapshot).toEqual(first.snapshot);
    expect((await domain.get(orderId, buyer)).proposals[0].previous.goodsAmountMinor).toBe("200");

    const request = await domain.execute(orderId, { action: "REQUEST_CHANGE", expectedVersion: 3, idempotencyKey: randomUUID(), comment: "Нужно больше товара" }, buyer);
    expect((await current()).subtotalAmountMinor.toString()).toBe("270");
    await domain.execute(orderId, { action: "WITHDRAW_REQUEST", expectedVersion: 4, requestId: request.requestId!, idempotencyKey: randomUUID() }, buyer);
    const second = await domain.execute(orderId, publish(5, draft("4")), supplier);
    await domain.execute(orderId, { action: "DISCUSS", expectedVersion: 6, proposalId: second.proposalId!, comment: "Другой вариант", idempotencyKey: randomUUID() }, buyer);
    expect((await current()).proposalState).toBe("REVIEW_REQUIRED");
    await domain.execute(orderId, { action: "CONFIRM_UNCHANGED", expectedVersion: 7, idempotencyKey: randomUUID() }, supplier);
    expect((await current()).proposalState).toBe("AGREED");
    const third = await domain.execute(orderId, publish(8, draft("4")), supplier);
    const race = await Promise.allSettled([
      domain.execute(orderId, { action: "ACCEPT", expectedVersion: 9, proposalId: third.proposalId!, idempotencyKey: randomUUID() }, buyer),
      domain.execute(orderId, publish(9, draft("5")), supplier),
    ]);
    expect(race.filter(value => value.status === "fulfilled")).toHaveLength(1);
    expect((race.find(value => value.status === "rejected") as PromiseRejectedResult).reason.getStatus()).toBe(409);
    const beforeFailure = await current();
    const final = await domain.execute(orderId, publish(beforeFailure.version, draft("6")), supplier);
    const beforeStock = await db.inventoryBalance.findUniqueOrThrow({ where: { id: balanceId } });
    const failing = new Proxy(db, { get(target, property, receiver) {
      if (property !== "$transaction") return Reflect.get(target, property, receiver);
      return (work: (tx: Prisma.TransactionClient) => Promise<unknown>, options: object) => db.$transaction(tx => work(new Proxy(tx, { get(inner, member, proxy) {
        if (member === "outboxEvent") return { ...inner.outboxEvent, create: async () => { throw new Error("synthetic outbox failure"); } };
        return Reflect.get(inner, member, proxy);
      } })), options);
    } });
    await expect(service(failing).execute(orderId, { action: "ACCEPT", expectedVersion: final.version, proposalId: final.proposalId!, idempotencyKey: randomUUID() }, buyer)).rejects.toThrow("synthetic outbox failure");
    expect((await current()).version).toBe(final.version);
    expect(await db.inventoryBalance.findUniqueOrThrow({ where: { id: balanceId } })).toEqual(beforeStock);
    expect((await db.orderProposal.findUniqueOrThrow({ where: { id: final.proposalId! } })).status).toBe("PENDING");
    const oversized = await domain.execute(orderId, publish(final.version, draft("11")), supplier);
    await expect(domain.execute(orderId, { action: "ACCEPT", expectedVersion: oversized.version, proposalId: oversized.proposalId!, idempotencyKey: randomUUID() }, buyer)).rejects.toThrow("остатка недостаточно");
    expect(await db.inventoryBalance.findUniqueOrThrow({ where: { id: balanceId } })).toEqual(beforeStock);
    const additionId = randomUUID(), giftId = randomUUID();
    const withAdditions = draft("3");
    withAdditions.lines.push({ ...withAdditions.lines[0], lineId: additionId, sourceItemId: null, quantity: "1" });
    withAdditions.lines.push({ ...withAdditions.lines[0], lineId: giftId, sourceItemId: null, quantity: "1", unitPriceMinor: "0", giftForLineId: itemId });
    const additions = await domain.execute(orderId, publish(oversized.version, withAdditions), supplier);
    await domain.execute(orderId, { action: "ACCEPT", expectedVersion: additions.version, proposalId: additions.proposalId!, idempotencyKey: randomUUID() }, buyer);
    const added = await db.supplierOrderItem.findUniqueOrThrow({ where: { id: additionId } });
    expect(added.sourceProposalId).toBe(additions.proposalId);
    expect(added.cartItemId).toBeNull();
    expect((await db.supplierOrderItem.findUniqueOrThrow({ where: { id: giftId } })).giftForItemId).toBe(itemId);
    expect((await current()).subtotalAmountMinor.toString()).toBe("360");
    expect((await db.inventoryBalance.findUniqueOrThrow({ where: { id: balanceId } })).quantityReserved.toString()).toBe("5");
    const reorderRollback = new Error("Rollback synthetic reorder fixtures");
    await expect(db.$transaction(async tx => {
      const client = new Proxy(tx, { get(target, key) {
        if (key === "$transaction") return (work: (unit: Prisma.TransactionClient) => Promise<unknown>) => work(tx);
        return Reflect.get(target, key);
      } });
      await tx.cart.update({ where: { id: cartId }, data: { status: "CHECKED_OUT" } });
      const delivered = await tx.supplierOrder.update({ where: { id: orderId }, data: { status: "DELIVERED", paymentStatus: "PAID" } });
      const orderWorkflow = new OrderWorkflowService(client as never, new AccessControlService(db as never),
        {} as never, {} as never, {} as never, {} as never);
      const reorder = { action: "REORDER" as const, expectedVersion: delivered.version, idempotencyKey: randomUUID() };
      await expect(orderWorkflow.execute(orderId, reorder, foreign)).rejects.toMatchObject({ status: 404 });
      const result = await orderWorkflow.execute(orderId, reorder, buyer);
      expect(await orderWorkflow.execute(orderId, reorder, buyer)).toEqual(result);
      const repeated = await tx.cart.findUniqueOrThrow({ where: { id: result.cartId }, include: { items: true } });
      expect(repeated.buyerOrganizationId).toBe(buyer.organizationId);
      expect(repeated.items).toEqual([expect.objectContaining({ offerId, quantity: new Prisma.Decimal(4),
        unitPriceMinor: new Prisma.Decimal(90), totalPriceMinor: new Prisma.Decimal(360) })]);
      expect(await tx.outboxEvent.count({ where: { aggregateId: repeated.id, eventType: "OrderReordered" } })).toBe(1);
      throw reorderRollback;
    })).rejects.toBe(reorderRollback);
    const timerDraft = (await domain.get(orderId, buyer)).agreed!.proposal;
    timerDraft.lines[0].quantity = "4";
    const timerStart = new Date("2026-11-17T16:00:00Z");
    const timed = await domain.execute(orderId, publish((await current()).version, timerDraft), supplier, timerStart);
    const expiry = new ReservationExpiryService(db as never, new InventoryService(db as never, {} as never, {} as never), {} as never);
    await expiry.expireOrder(orderId, new Date("2026-11-17T17:00:00Z"));
    expect((await current()).status).toBe("CONFIRMED");
    expect((await current()).proposalState).toBe("PENDING");
    expect((await db.inventoryBalance.findUniqueOrThrow({ where: { id: balanceId } })).quantityReserved.toString()).toBe("0");
    const timers = new OrderProposalTimersService(db as never, {} as never);
    await timers.processOrder(orderId, new Date("2026-11-18T03:59:59Z"));
    expect(await db.notification.count({ where: { aggregateId: orderId, eventType: "OrderProposalReminder" } })).toBe(0);
    await timers.processOrder(orderId, new Date("2026-11-18T04:00:00Z"));
    await timers.processOrder(orderId, new Date("2026-11-18T04:01:00Z"));
    expect(await db.notification.count({ where: { aggregateId: orderId, eventType: "OrderProposalReminder" } })).toBe(1);
    await timers.processOrder(orderId, new Date("2026-11-18T16:00:00Z"));
    await timers.processOrder(orderId, new Date("2026-11-18T16:01:00Z"));
    expect((await db.orderProposal.findUniqueOrThrow({ where: { id: timed.proposalId! } })).status).toBe("EXPIRED");
    expect((await current()).status).toBe("CONFIRMED");
    expect((await current()).proposalState).toBe("REVIEW_REQUIRED");
    expect(await db.notification.count({ where: { aggregateId: orderId, eventType: "OrderProposalExpired" } })).toBe(1);

    await db.organizationRequisites.create({ data: { organizationId: supplier.organizationId, version: 1 } });
    await db.organizationRequisitesRevision.create({ data: { organizationId: supplier.organizationId, version: 1,
      createdById: supplier.actorId, createdByName: "Synthetic supplier", confirmedAt: new Date(), confirmedById: supplier.actorId, confirmedByName: "Synthetic supplier",
      fields: { legalForm: "LEGAL_ENTITY", bankAccounts: [], defaultBankAccountId: null,
        taxPeriods: [{ id: randomUUID(), status: "NOT_VAT_PAYER", effectiveFrom: "2026-01-01", effectiveTo: null, reference: null }] },
      source: { organizationVersion: 1, legalName: "Synthetic supplier", displayName: "Synthetic supplier", identifier: "000000000000",
        profile: null, legalAddressText: null, deliveryAddressText: null, profileComplete: false, requiresPaymentDetails: true } } });
    const deliveryDraft = (await domain.get(orderId, buyer)).agreed!.proposal;
    const deliveryUntil = new Date(Date.now() + 3600000);
    deliveryDraft.delivery = { method: "SUPPLIER", origin: "Synthetic warehouse", destination: "Synthetic buyer", service: "Delivery",
      additionalServices: [], parcels: [{ weightGrams: 1000, lengthMm: 100, widthMm: 100, heightMm: 100 }], readyAt: new Date().toISOString(),
      amountMinor: "123", terms: "Supplier guarantees the agreed price", validUntil: deliveryUntil.toISOString(),
      tax: { expectedRequisitesVersion: 1, acknowledged: true, selection: { mode: "NOT_VAT_PAYER", rate: null, basis: null } } };
    const deliveryProposal = await domain.execute(orderId, publish((await current()).version, deliveryDraft), supplier);
    const pendingDelivery = await current();
    expect(() => assertProposalPaymentAllowed(pendingDelivery)).toThrow("Сначала согласуйте");
    await expect(domain.execute(orderId, { action: "ACCEPT", expectedVersion: deliveryProposal.version, proposalId: deliveryProposal.proposalId!, idempotencyKey: randomUUID() }, buyer, deliveryUntil)).rejects.toThrow("стоимости доставки истёк");
    await domain.execute(orderId, { action: "ACCEPT", expectedVersion: deliveryProposal.version, proposalId: deliveryProposal.proposalId!, idempotencyKey: randomUUID() }, buyer);
    const withDelivery = await current();
    expect(supplierOrderPayableMinor(withDelivery)).toBe("483");
    expect(withDelivery.subtotalAmountMinor.toString()).toBe("360");
    expect(() => assertProposalPaymentAllowed(withDelivery, deliveryUntil)).toThrow("стоимости доставки истёк");
    const invoice = invoiceLines(await db.supplierOrder.findUniqueOrThrow({ where: { id: orderId }, include: invoiceOrderInclude }));
    expect(invoice.lines.at(-1)).toMatchObject({ name: "Доставка поставщика", totalMinor: "123", quantity: "1", gift: false });
    expect(invoice.issues.some(issue => issue.code === "DELIVERY_TAX_REQUIRED" || issue.code === "AMOUNT_CONFLICT")).toBe(false);

    const reductionDraft = (await domain.get(orderId, buyer)).agreed!.proposal;
    const removedLine = reductionDraft.lines.find(line => line.lineId === additionId)!;
    Object.assign(removedLine, { quantity: "0", reasonCode: "STOCK" });
    // A reason on an unchanged line cannot manufacture a refusal.
    reductionDraft.lines.find(line => line.lineId === itemId)!.reasonCode = "PRICE";
    const facts = () => db.commerceMetricEvent.findMany({ where: { supplierOrderId: orderId } });
    const discussed = await domain.execute(orderId, publish(withDelivery.version, reductionDraft), supplier);
    expect(await facts()).toHaveLength(0);
    const discussion = await domain.execute(orderId, { action: "DISCUSS", expectedVersion: discussed.version, proposalId: discussed.proposalId!, idempotencyKey: randomUUID(), comment: "Уточнить остаток" }, buyer);
    expect(await facts()).toHaveLength(0);
    const reduction = await domain.execute(orderId, publish(discussion.version, reductionDraft), supplier);
    const acceptReduction = { action: "ACCEPT" as const, expectedVersion: reduction.version, proposalId: reduction.proposalId!, idempotencyKey: randomUUID() };
    const failingNotification = new Proxy(db, { get(target, property, receiver) {
      if (property !== "$transaction") return Reflect.get(target, property, receiver);
      return (work: (tx: Prisma.TransactionClient) => Promise<unknown>, options: object) => db.$transaction(tx => work(new Proxy(tx, { get(inner, member, proxy) {
        if (member === "notification") return { ...inner.notification, create: async () => { throw new Error("synthetic notification failure"); } };
        return Reflect.get(inner, member, proxy);
      } })), options);
    } });
    await expect(service(failingNotification).execute(orderId, acceptReduction, buyer)).rejects.toThrow("synthetic notification failure");
    expect((await current()).version).toBe(reduction.version);
    expect(await facts()).toHaveLength(0);
    const [acceptedReduction, replayedReduction] = await Promise.all([domain.execute(orderId, acceptReduction, buyer), domain.execute(orderId, acceptReduction, buyer)]);
    expect(replayedReduction).toEqual(acceptedReduction);
    const [fact] = await facts();
    expect(fact).toMatchObject({ kind: "REFUSED_STOCK", sourceKey: `refused:${orderId}:STOCK` });
    expect(fact.goodsAmountMinor.toString()).toBe("0");
    expect(fact.commissionAmountMinor.toString()).toBe("0");
    const nextReductionDraft = (await domain.get(orderId, buyer)).agreed!.proposal;
    Object.assign(nextReductionDraft.lines.find(line => line.lineId === itemId)!, { quantity: "2", reasonCode: "STOCK" });
    const nextReduction = await domain.execute(orderId, publish(acceptedReduction.version, nextReductionDraft), supplier);
    await domain.execute(orderId, { ...acceptReduction, proposalId: nextReduction.proposalId!, expectedVersion: nextReduction.version, idempotencyKey: randomUUID() }, buyer);
    expect(await facts()).toEqual([fact]);

    await db.paymentProvider.create({ data: { id: providerId, code: randomUUID(), name: "Synthetic proposal payment", capabilities: {} } });
    await db.paymentMerchantAccount.create({ data: { providerId, organizationId: supplier.organizationId, onboardingStatus: "ACTIVE",
      verificationStatus: "VERIFIED", payoutStatus: "READY", capabilities: {} } });
    const access = new AccessControlService(db as never);
    const sessions = { createSession: vi.fn().mockResolvedValue({}) };
    const card = (client: object) => new OrderPaymentService(client as never, access, { resolve: () => ({}) } as never, sessions as never);
    const start = (expectedVersion: number) => ({ expectedVersion, method: "CORPORATE_CARD" as const, idempotencyKey: randomUUID() });

    // Start the losing request first, then delay its transaction until the other request commits.
    async function commitFirst<T>(other: (client: object) => Promise<unknown>, first: () => Promise<T>) {
      let reached!: () => void, resume!: () => void;
      const ready = new Promise<void>(resolve => { reached = resolve; });
      const proceed = new Promise<void>(resolve => { resume = resolve; });
      const waiting = new Proxy(db, { get(target, key) {
        if (key !== "$transaction") return Reflect.get(target, key);
        return async (work: (tx: Prisma.TransactionClient) => Promise<unknown>) => {
          reached();
          await proceed;
          return target.$transaction(work);
        };
      } });
      const pending = Promise.allSettled([other(waiting)]);
      let result: T;
      try {
        await Promise.race([ready, pending.then(() => { throw new Error("Competing order command never reached its transaction"); })]);
        result = await first();
      } finally {
        resume();
        await pending;
      }
      expect((await pending)[0]).toMatchObject({ status: "rejected", reason: { status: 409 } });
      return result;
    }

    const base = await domain.get(orderId, buyer);
    const newPrice = structuredClone(base.agreed!.proposal);
    newPrice.lines.find(line => line.lineId === itemId)!.unitPriceMinor = "95";
    const originalStock = await db.inventoryBalance.findUniqueOrThrow({ where: { id: balanceId } });
    expect((await card(db).options(orderId, buyer)).selectable).toBe(true);
    const changed = await commitFirst(client => card(client).start(orderId, start(base.version), buyer),
      () => domain.execute(orderId, publish(base.version, newPrice), supplier));
    expect(await db.paymentIntent.count({ where: { providerId } })).toBe(0);
    expect(sessions.createSession).not.toHaveBeenCalled();
    expect(await domain.get(orderId, buyer)).toMatchObject({ state: "PENDING", canAccept: true, agreed: base.agreed });
    expect(await db.inventoryBalance.findUniqueOrThrow({ where: { id: balanceId } })).toEqual(originalStock);
    expect(await card(db).options(orderId, buyer)).toMatchObject({ selectable: false, cardPayment: null });
    await expect(card(db).start(orderId, start(changed.version), buyer)).rejects.toMatchObject({ status: 409 });
    await domain.execute(orderId, { action: "ACCEPT", expectedVersion: changed.version, proposalId: changed.proposalId!, idempotencyKey: randomUUID() }, buyer);
    const acceptedTerms = await domain.get(orderId, buyer);
    const beforePayment = await current();
    const amount = supplierOrderPayableMinor(beforePayment);
    expect(acceptedTerms.agreed?.proposal.lines.find(line => line.lineId === itemId)?.unitPriceMinor).toBe("95");
    expect(amount).not.toBe(base.agreed!.money.totalAmountMinor);
    const stock = await db.inventoryBalance.findUniqueOrThrow({ where: { id: balanceId } });
    const laterPrice = structuredClone(acceptedTerms.agreed!.proposal);
    laterPrice.lines.find(line => line.lineId === itemId)!.unitPriceMinor = "96";
    const payment = await commitFirst(client => service(client).execute(orderId, publish(beforePayment.version, laterPrice), supplier),
      () => card(db).start(orderId, start(beforePayment.version), buyer));
    const onReview = await current();
    expect(onReview).toMatchObject({ proposalState: "AGREED", paymentStatus: "PROCESSING", version: beforePayment.version + 1,
      agreedProposalSnapshot: beforePayment.agreedProposalSnapshot });
    await expect(domain.execute(orderId, publish(onReview.version, laterPrice), supplier)).rejects.toThrow("обрабатывается платёж");
    await expect(domain.execute(orderId, { action: "REQUEST_CHANGE", expectedVersion: onReview.version, idempotencyKey: randomUUID(),
      comment: "Изменить состав" }, buyer)).rejects.toThrow("обрабатывается платёж");
    expect(await domain.get(orderId, supplier)).toMatchObject({ canPublish: false, proposals: acceptedTerms.proposals });
    expect(await domain.get(orderId, buyer)).toMatchObject({ canRequestChange: false, agreed: acceptedTerms.agreed });
    const options = await card(db).options(orderId, buyer);
    expect(options).toMatchObject({ selectable: false, cardPayment: payment });
    expect(options.methods.every(method => !method.available)).toBe(true);
    expect(await db.inventoryBalance.findUniqueOrThrow({ where: { id: balanceId } })).toEqual(stock);
    const allocation = await db.paymentAllocation.findUniqueOrThrow({ where: { activeSupplierOrderId: orderId } });
    expect(allocation.paymentIntentId).toBe(payment.paymentIntentId);
    expect(allocation.grossAmountMinor.toString()).toBe(amount);

    const held = await db.inventoryReservation.findMany({ where: { status: "ACTIVE", supplierOrderItem: { supplierOrderId: orderId } }, orderBy: { id: "asc" } });
    expect(held.length).toBeGreaterThan(0);
    const inventoryDeadline = new Date(Math.min(...held.map(reservation => +reservation.expiresAt)));
    const cardIntent = await db.paymentIntent.findUniqueOrThrow({ where: { id: payment.paymentIntentId } });
    expect(cardIntent.expiresAt).toBeInstanceOf(Date);
    const bothExpired = new Date(Math.max(...held.map(reservation => +reservation.expiresAt), +cardIntent.expiresAt!) + 1);
    expect(await expiry.expireOrder(orderId, inventoryDeadline)).toBe(false);
    expect(await expiry.expireBatch(bothExpired, 25, supplier.organizationId)).toEqual({ orders: 0, standalone: 0 });
    expect(await expiry.expireOrder(orderId, bothExpired)).toBe(false);
    expect(await current()).toEqual(onReview);
    expect(await db.inventoryReservation.findMany({ where: { id: { in: held.map(reservation => reservation.id) } }, orderBy: { id: "asc" } })).toEqual(held);
    expect(await db.inventoryBalance.findUniqueOrThrow({ where: { id: balanceId } })).toEqual(stock);
    vi.setSystemTime(bothExpired);
    await expect(card(db).start(orderId, start(onReview.version), buyer)).rejects.toThrow("Срок оплаты истёк");
    expect(sessions.createSession).toHaveBeenCalledTimes(1);
    expect(await db.paymentIntent.count({ where: { providerId } })).toBe(1);

    const rollback = new Error("Rollback synthetic capture and immutable ledger records");
    await expect(db.$transaction(async tx => {
      const capture = await tx.paymentTransaction.create({ data: { paymentIntentId: payment.paymentIntentId, paymentAllocationId: allocation.id, providerId,
        type: "CAPTURE", status: "PROCESSING", currency: "KZT", amountMinor: amount, idempotencyKey: randomUUID(),
        requestPayload: { allocationIds: [allocation.id] } } });
      const settlement = new PaymentSettlementService(db as never, {} as never, {} as never);
      await settlement.applyProviderWebhook(capture.id, "SUCCEEDED", {}, tx);
      await settlement.applyProviderWebhook(capture.id, "SUCCEEDED", {}, tx);
      expect(await tx.supplierOrder.findUniqueOrThrow({ where: { id: orderId } })).toMatchObject({
        status: "PAID", paymentStatus: "PAID", version: onReview.version + 1, agreedProposalSnapshot: beforePayment.agreedProposalSnapshot,
      });
      expect(await tx.paymentCapture.count({ where: { paymentIntentId: payment.paymentIntentId } })).toBe(1);
      expect(await tx.outboxEvent.count({ where: { aggregateId: payment.paymentIntentId, eventType: "PaymentCaptured" } })).toBe(1);
      const ledger = await tx.financialLedgerEntry.findMany({ where: { referenceId: payment.paymentIntentId } });
      expect(ledger.map(entry => entry.amountMinor.toString())).toEqual([amount]);
      const consumed = await tx.inventoryBalance.findUniqueOrThrow({ where: { id: balanceId } });
      expect(stock.quantityReserved.gt(0)).toBe(true);
      expect(consumed.quantityReserved.toString()).toBe("0");
      expect(consumed.quantityOnHand.toString()).toBe(stock.quantityOnHand.minus(stock.quantityReserved).toString());
      throw rollback;
    })).rejects.toBe(rollback);
  } finally {
    vi.useRealTimers();
    const reservations = await db.inventoryReservation.findMany({ where: { supplierOrganizationId: supplier.organizationId }, select: { id: true } });
    await db.notification.deleteMany({ where: { recipientOrganizationId: { in: organizations } } });
    const intents = await db.paymentIntent.findMany({ where: { providerId }, select: { id: true } });
    await db.outboxEvent.deleteMany({ where: { aggregateId: { in: [orderId, ...reservations.map(row => row.id), ...intents.map(row => row.id)] } } });
    await db.auditLog.deleteMany({ where: { OR: [{ actorId: { in: actors } }, { entityId: { in: [orderId, ...reservations.map(row => row.id)] } }] } });
    await db.orderWorkflowEvent.deleteMany({ where: { supplierOrderId: orderId } });
    await db.commerceMetricEvent.deleteMany({ where: { supplierOrderId: orderId } });
    await db.orderChangeRequest.deleteMany({ where: { supplierOrderId: orderId } });
    await db.inventoryReservation.deleteMany({ where: { supplierOrganizationId: supplier.organizationId } });
    await db.supplierOrderItem.deleteMany({ where: { supplierOrderId: orderId } });
    await db.orderProposal.deleteMany({ where: { supplierOrderId: orderId } });
    await db.paymentAllocation.deleteMany({ where: { supplierOrderId: orderId } });
    await db.paymentIntent.deleteMany({ where: { providerId } });
    await db.paymentMerchantAccount.deleteMany({ where: { providerId } });
    await db.paymentProvider.deleteMany({ where: { id: providerId } });
    await db.supplierOrder.deleteMany({ where: { id: orderId } });
    await db.checkout.deleteMany({ where: { id: checkoutId } });
    await db.cart.deleteMany({ where: { id: cartId } });
    await db.inventoryBalance.deleteMany({ where: { id: balanceId } });
    await db.supplierOffer.deleteMany({ where: { id: offerId } });
    await db.productVariant.deleteMany({ where: { id: variantId } });
    await db.product.deleteMany({ where: { id: productId } });
    await db.organizationRequisitesRevision.deleteMany({ where: { organizationId: supplier.organizationId } });
    await db.organizationRequisites.deleteMany({ where: { organizationId: supplier.organizationId } });
    await db.organization.deleteMany({ where: { id: { in: organizations } } });
    await db.user.deleteMany({ where: { id: { in: actors } } });
    await db.$disconnect();
  }
}, 60000);
