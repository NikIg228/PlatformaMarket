import { createHash, randomBytes, randomInt, randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext, type Page, type TestInfo } from "@playwright/test";
import { agentAccountProgramSchema, agentReconciliationSchema } from "@marketplace/schemas";
import { passwordHash } from "../../api/src/modules/identity/password-codec";
import { offerPromotionFixture } from "../fixtures/offer-promotion";

test("R6.2: исправление первой приёмки сохраняет месяц и пересчитывает окно", async ({ page, request }, info) => {
  test.setTimeout(150_000);
  await verifyReceiptCorrection(page, request, info, "remaining-receipt");
});

test("R6.2: исправление единственной приёмки сбрасывает окно до нового получения", async ({ page, request }, info) => {
  test.setTimeout(150_000);
  await verifyReceiptCorrection(page, request, info, "only-receipt");
});

test("R6.2: исправление приёмки переводит ранее подтверждённый возврат на сверку", async ({ page, request }, info) => {
  test.setTimeout(150_000);
  await verifyReceiptCorrection(page, request, info, "after-return");
});

const windowDurationMs = 90 * 86_400_000;

test("R6.2: только приёмка до точной границы 90 суток входит в сверку", async ({ page, request }, info) => {
  test.setTimeout(150_000);
  const now = new Date();
  const endsAt = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 15, 12));
  const startsAt = new Date(+endsAt - windowDurationMs);
  const originalMonth = startsAt.toISOString().slice(0, 7);
  const boundaryMonth = endsAt.toISOString().slice(0, 7);
  const { db, supplier, agent, prefix, dispose, createShippedOrder, receiveHistoricalShipment,
    program, reconciliation, signIn, region, supplierCard, supplierDates, show } =
    await createAgentReceiptFixture(page, request, startsAt, "window-boundary");
  try {
    const firstOrder = await createShippedOrder(`${prefix}-first`);
    const firstReceipt = await receiveHistoricalShipment(firstOrder, 10, startsAt);
    const attributionKey = { supplierOrganizationId: supplier.organizationId };
    await db.supplierAgentAttribution.update({ where: attributionKey, data: { firstReceivedAt: startsAt } });

    await signIn();
    await show(originalMonth);
    await region.getByRole("button", { name: "Сохранить черновик" }).click();
    await expect(region.getByText(/Черновик сохранён/)).toBeVisible();
    const saved = await reconciliation(originalMonth);
    expect(saved.rows).toMatchObject([{ id: firstReceipt.fact.id, kind: "RECEIPT", orderNumber: firstOrder.orderNumber }]);
    const draftKey = { agentUserId_month: { agentUserId: agent.id, month: originalMonth } };
    const storedDraft = await db.agentReconciliationDraft.findUniqueOrThrow({ where: draftKey });
    const windowBefore = await program();
    expect(windowBefore).toMatchObject({
      status: "WINDOW_ENDED", windowStartsAt: startsAt.toISOString(), windowEndsAt: endsAt.toISOString(),
    });
    expect((await reconciliation(boundaryMonth)).rows).toEqual([]);

    const receipts = [];
    for (const [label, offset] of [["before", -1000], ["exact", 0], ["after", 1000]] as const) {
      const order = await createShippedOrder(`${prefix}-${label}`);
      const occurredAt = new Date(+endsAt + offset);
      const { shipment, fact } = await receiveHistoricalShipment(order, 10, occurredAt);
      expect(fact).toMatchObject({ kind: "RECEIVED", supplierOrderId: order.id, occurredAt });
      const delivered = await db.shipment.findUniqueOrThrow({ where: { id: shipment.id }, include: { items: true } });
      expect(delivered.status).toBe("DELIVERED");
      expect(delivered.items[0]!.deliveredQuantity.toFixed()).toBe("10");
      receipts.push({ orderNumber: order.orderNumber, fact });
    }

    const eligibleReceipt = receipts[0]!;
    const boundaryDraft = await reconciliation(boundaryMonth);
    expect(boundaryDraft.rateStatus).toBe("UNAPPROVED");
    expect(boundaryDraft.rows).toMatchObject([{
      id: eligibleReceipt.fact.id, kind: "RECEIPT", orderNumber: eligibleReceipt.orderNumber,
      occurredAt: eligibleReceipt.fact.occurredAt.toISOString(), quantity: "10",
    }]);
    expect(await program()).toEqual(windowBefore);
    expect(await reconciliation(originalMonth)).toEqual(saved);
    expect(await db.agentReconciliationDraft.findUniqueOrThrow({ where: draftKey })).toEqual(storedDraft);
    expect((await db.supplierAgentAttribution.findUniqueOrThrow({ where: attributionKey })).firstReceivedAt).toEqual(startsAt);

    await show(boundaryMonth);
    await expect(supplierCard.getByText("Период завершён")).toBeVisible();
    await expect(supplierDates.first()).toHaveAttribute("datetime", startsAt.toISOString());
    await expect(supplierDates.nth(1)).toHaveAttribute("datetime", endsAt.toISOString());
    const rows = region.getByRole("listitem");
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText(eligibleReceipt.orderNumber);
    await page.screenshot({ path: info.outputPath("agent-window-boundary.png"), fullPage: true });

    await show(originalMonth);
    await expect(region.getByText(/Черновик сохранён/)).toBeVisible();
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText(firstOrder.orderNumber);
    console.log(`R6.2 ${prefix}: ${startsAt.toISOString()} → ${endsAt.toISOString()}; receipts ${receipts.map(({ fact }) => fact.occurredAt.toISOString()).join(", ")}; only the first is eligible, saved ${originalMonth} unchanged`);
  } finally {
    await dispose();
  }
});

async function createAgentReceiptFixture(page: Page, request: APIRequestContext, attributedAt: Date, label: string) {
  const fixture = await offerPromotionFixture();
  const { db, key, main, supplier, buyer, operator } = fixture;
  const now = new Date();
  const prefix = `agent-${label}-${key.slice(0, 12)}`;
  const password = `TestPass9-${prefix}`;
  let agentId: string | undefined;
  let registrationId: string | undefined;
  const orderIds: string[] = [];

  async function dispose() {
    for (const orderId of orderIds) {
      await db.orderManualReturn.deleteMany({ where: { supplierOrderId: orderId } });
      await db.orderTransferClaim.deleteMany({ where: { supplierOrderId: orderId } });
      await db.agentReceiptCorrection.deleteMany({ where: { receiptEvent: { supplierOrderId: orderId } } });
      await db.orderDiscrepancyEvent.deleteMany({ where: { supplierOrderId: orderId } });
      await db.orderDiscrepancy.deleteMany({ where: { supplierOrderId: orderId } });
      await db.shipment.deleteMany({ where: { supplierOrderId: orderId } });
    }
    if (agentId) {
      await db.auditLog.deleteMany({ where: { actorId: agentId } });
      await db.agentReconciliationDraft.deleteMany({ where: { agentUserId: agentId } });
      await db.supplierAgentAttribution.deleteMany({ where: { agentUserId: agentId } });
      if (registrationId) await db.registrationIntent.delete({ where: { id: registrationId } });
      await db.supplierAgentProfile.deleteMany({ where: { userId: agentId } });
      await db.authSession.deleteMany({ where: { userId: agentId } });
      await db.user.delete({ where: { id: agentId } });
    }
    await fixture.dispose();
  }

  try {
    const agent = await db.user.create({ data: {
      email: `${prefix}@example.invalid`, displayName: "Тестовый агент", passwordHash: passwordHash(password), emailVerifiedAt: now,
      agentProfile: { create: { code: randomBytes(8).toString("hex").toUpperCase() } },
    } });
    agentId = agent.id;
    const registration = await db.registrationIntent.create({ data: {
      email: `${prefix}-supplier@example.invalid`, bin: String(randomInt(100000000000, 999999999999)),
      ownerDisplayName: "Учебный владелец", legalName: "", organizationDisplayName: "Учебный поставщик", capability: "SUPPLIER",
      idempotencyKey: randomUUID(), tokenHash: createHash("sha256").update(key).digest("hex"), consentVersion: "2026-07-17",
      termsAcceptedAt: attributedAt, privacyAcceptedAt: attributedAt, expiresAt: new Date(+now + 60_000),
    } });
    registrationId = registration.id;
    await db.supplierAgentAttribution.create({ data: {
      supplierOrganizationId: supplier.organizationId, agentUserId: agent.id, registrationId, source: "MANUAL", attributedAt,
    } });

    const offer = await db.supplierOffer.findUniqueOrThrow({ where: { id: main.id } });
    const warehouse = await db.warehouse.findFirstOrThrow({ where: { supplierOrganizationId: supplier.organizationId } });
    async function createShippedOrder(orderNumber: string) {
      const cart = await db.cart.create({ data: { buyerOrganizationId: buyer.organizationId, status: "CHECKED_OUT" } });
      const cartItem = await db.cartItem.create({ data: { cartId: cart.id, offerId: offer.id, quantity: 10,
        unitPriceMinor: "1000000", totalPriceMinor: "10000000", currency: "KZT", priceSource: "MANUAL", pricingSnapshot: {} } });
      const order = await db.supplierOrder.create({ data: {
        orderNumber: orderNumber.toUpperCase(), status: "SHIPPED", paymentStatus: "PAID", subtotalAmountMinor: "10000000",
        currency: "KZT", commerceDataset: "TEST",
        buyer: { connect: { id: buyer.organizationId } }, supplier: { connect: { id: supplier.organizationId } },
        checkout: { create: { cartId: cart.id, buyerOrganizationId: buyer.organizationId, totalAmountMinor: "10000000",
          currency: "KZT", status: "COMPLETED", idempotencyKey: randomUUID(), pricingSnapshot: {} } },
        items: { create: { cartItemId: cartItem.id, offerId: offer.id, warehouseId: warehouse.id, productVariantId: offer.productVariantId,
          status: "CONFIRMED", quantity: 10, acceptedQuantity: 10, unitPriceMinor: "1000000", totalPriceMinor: "10000000",
          currency: "KZT", offerSnapshot: {}, inventorySnapshot: {} } },
      }, include: { items: true } });
      orderIds.push(order.id);
      return order;
    }
    const auth = (actor: typeof buyer) => ({ authorization: `Bearer ${actor.accessToken}` });
    async function post(orderId: string, path: string, actor: typeof buyer, data: object, expectedStatus = 201) {
      const response = await request.post(`/api/supplier-orders/${orderId}/${path}`, { headers: auth(actor), data });
      expect(response.status(), await response.text()).toBe(expectedStatus);
      return response.json();
    }
    async function receiveShipment(order: Awaited<ReturnType<typeof createShippedOrder>>, quantity: number, dispatchedAt: Date) {
      const shipment = await db.shipment.create({ data: {
        supplierOrderId: order.id, warehouseId: warehouse.id, shipmentNumber: `${order.orderNumber}-${quantity}`, method: "PICKUP",
        pickup: true, status: "DISPATCHED", dispatchedAt, recipientName: "Тестовая клиника",
        items: { create: { supplierOrderItemId: order.items[0]!.id, quantity } },
      }, include: { items: true } });
      const state = await db.supplierOrder.findUniqueOrThrow({ where: { id: order.id }, select: { version: true } });
      const receipt = await post(order.id, "workflow", buyer, { action: "RECEIVE_SHIPMENT", shipmentId: shipment.id, expectedVersion: state.version,
        idempotencyKey: randomUUID(), items: [{ shipmentItemId: shipment.items[0]!.id, deliveredQuantity: String(quantity) }] });
      const event = await db.orderWorkflowEvent.findUniqueOrThrow({ where: { id: receipt.eventId } });
      return { shipment, event };
    }
    async function receiveHistoricalShipment(order: Awaited<ReturnType<typeof createShippedOrder>>, quantity: number, date: Date) {
      const { shipment, event } = await receiveShipment(order, quantity, date);
      // Receipts run through the order API. Assign the historical test dates
      // to both receipt evidence and the corresponding ledger fact.
      const [, fact] = await db.$transaction([
        db.orderWorkflowEvent.update({ where: { id: event.id }, data: {
          details: { ...(event.details as object), receiptOccurredAt: date.toISOString() },
        } }),
        db.commerceMetricEvent.update({ where: { sourceKey: `workflow:${event.id}` }, data: { occurredAt: date } }),
      ]);
      return { shipment, event, fact };
    }
    async function confirmOneUnitReturn(order: Awaited<ReturnType<typeof createShippedOrder>>, paidAt: Date) {
      await db.orderTransferClaim.create({ data: {
        supplierOrderId: order.id, invoiceDocumentId: randomUUID(), amountMinor: "10000000", receivedAmountMinor: "10000000",
        currency: "KZT", paidAt, confirmedAt: paidAt, status: "CONFIRMED", comment: "Тестовая оплата",
      } });
      async function step(actor: typeof buyer, action: string, fields: object) {
        const state = await db.supplierOrder.findUniqueOrThrow({ where: { id: order.id }, select: { version: true } });
        return post(order.id, "workflow", actor, { ...fields, action, expectedVersion: state.version, idempotencyKey: randomUUID() });
      }
      await step(buyer, "REQUEST_RETURN", { kind: "GOODS", reason: "Проверка возврата одной единицы",
        items: [{ orderItemId: order.items[0]!.id, quantity: "1", condition: "Упаковка целая" }] });
      const claim = await db.orderManualReturn.findFirstOrThrow({ where: { supplierOrderId: order.id } });
      await step(supplier, "DECIDE_RETURN", { returnId: claim.id, accepted: true, reason: "Подтверждаем возврат" });
      await step(buyer, "SEND_RETURN_GOODS", { returnId: claim.id });
      const result = await step(supplier, "RECEIVE_RETURN_GOODS", { returnId: claim.id });
      const returned = await db.orderManualReturn.findUniqueOrThrow({ where: { id: claim.id } });
      expect(returned.status).toBe("GOODS_RECEIVED");
      const fact = await db.commerceMetricEvent.findUniqueOrThrow({ where: { sourceKey: `workflow:${result.eventId}` } });
      expect(fact).toMatchObject({ kind: "RETURNED", occurredAt: returned.goodsReceivedAt });
      return { returned, fact };
    }
    const program = async () => {
      const response = await page.request.get("/api/auth/agent-program");
      expect(response.status()).toBe(200);
      const result = agentAccountProgramSchema.parse(await response.json()).program;
      if (result.status !== "ACTIVE") throw new Error("Expected active agent");
      return result.suppliers[0]!;
    };
    async function reconciliation(requestedMonth: string) {
      const response = await page.request.get(`/api/auth/agent-program/reconciliation/${requestedMonth}?expectedAccountId=${agent.id}`);
      expect(response.status()).toBe(200);
      return agentReconciliationSchema.parse(await response.json());
    }
    async function signIn() {
      await page.goto("/login");
      await page.getByLabel("Рабочий email").fill(agent.email);
      await page.getByLabel(/^Пароль/).fill(password);
      await page.getByRole("button", { name: "Войти", exact: true }).click();
    }
    const region = page.getByRole("region", { name: "Месячная сверка" });
    const supplierCard = page.getByRole("listitem").filter({
      has: page.getByRole("heading", { name: supplier.organizationDisplayName, exact: true }),
    });
    const supplierDates = supplierCard.locator("time");
    const show = async (shownMonth: string) => {
      await region.getByLabel("Расчётный месяц").fill(shownMonth);
      await region.getByRole("button", { name: "Показать сверку" }).click();
    };
    return { db, supplier, buyer, operator, agent, prefix, dispose, post, createShippedOrder,
      receiveShipment, receiveHistoricalShipment, confirmOneUnitReturn, program, reconciliation, signIn, region, supplierCard, supplierDates, show };
  } catch (error) {
    await dispose();
    throw error;
  }
}

async function verifyReceiptCorrection(page: Page, request: APIRequestContext, info: TestInfo,
  scenario: "remaining-receipt" | "only-receipt" | "after-return") {
  const now = new Date();
  const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
  const currentMonth = now.toISOString().slice(0, 7);
  const incorrectAt = new Date(`${month}-10T10:00:00Z`);
  const actualAt = new Date(`${month}-12T10:00:00Z`);
  const soleReceipt = scenario === "only-receipt";
  const afterReturn = scenario === "after-return";
  const incorrectQuantity = soleReceipt ? 10 : 8;
  const { db, supplier, buyer, operator, agent, prefix, dispose, post, createShippedOrder, receiveShipment,
    receiveHistoricalShipment, confirmOneUnitReturn, program, reconciliation, signIn, region, supplierCard, supplierDates, show } =
    await createAgentReceiptFixture(page, request, incorrectAt, "correction");
  try {
    const order = await createShippedOrder(prefix);
    const erroneous = await receiveHistoricalShipment(order, incorrectQuantity, incorrectAt);
    if (!soleReceipt) await receiveHistoricalShipment(order, 2, actualAt);
    await db.supplierAgentAttribution.update({ where: { supplierOrganizationId: supplier.organizationId }, data: { firstReceivedAt: incorrectAt } });
    await signIn();
    await show(month);
    await region.getByRole("button", { name: "Сохранить черновик" }).click();
    await expect(region.getByText(/Черновик сохранён/)).toBeVisible();
    const originalDraft = await reconciliation(month);
    const draftKey = { agentUserId_month: { agentUserId: agent.id, month } };
    const storedDraft = await db.agentReconciliationDraft.findUniqueOrThrow({ where: draftKey });
    const originalQuantities = soleReceipt ? ["10"] : ["8", "2"];
    expect(originalDraft.rows.map(row => row.quantity)).toEqual(originalQuantities);
    const oldWindow = await program();
    expect(oldWindow.windowStartsAt).toBe(incorrectAt.toISOString());
    await expect(supplierDates.first()).toHaveAttribute("datetime", incorrectAt.toISOString());
    const confirmedReturn = afterReturn ? await confirmOneUnitReturn(order, incorrectAt) : null;
    const beforeCorrection = await reconciliation(currentMonth);
    if (confirmedReturn) {
      expect(beforeCorrection.rows).toMatchObject([{
        kind: "RETURN", id: confirmedReturn.returned.id, quantity: "1", orderNumber: order.orderNumber,
        occurredAt: confirmedReturn.fact.occurredAt.toISOString(), receiptMonths: [month],
      }]);
      await show(currentMonth);
      await expect(region.getByRole("listitem")).toHaveCount(1);
      await expect(region.getByText("Возврат", { exact: true })).toBeVisible();
    } else {
      expect(beforeCorrection.rows).toEqual([]);
    }
    const currentOrder = await db.supplierOrder.findUniqueOrThrow({ where: { id: order.id }, select: { version: true } });
    const currentShipment = await db.shipment.findUniqueOrThrow({ where: { id: erroneous.shipment.id }, select: { version: true } });
    const base = { expectedOrderVersion: currentOrder.version, expectedShipmentVersion: currentShipment.version };
    const prepared = await post(order.id, "discrepancies", buyer, {
      ...base, idempotencyKey: randomUUID(), action: "CREATE", shipmentId: erroneous.shipment.id, sourceReceiptEventId: erroneous.event.id,
      sourceDocumentId: null, sourceDocumentVersion: null, sourceDocumentChecksum: null, previousDiscrepancyId: null,
      statement: { kind: "RECEIPT_ERROR", requestedResolution: "CORRECTION", reason: "Приёмку 10-го отметили ошибочно",
        lines: [{ shipmentItemId: erroneous.shipment.items[0]!.id, actualQuantity: "0", damagedQuantity: "0" }], attachmentIds: [] },
    });
    const submitted = await post(order.id, "discrepancies", buyer, { ...base, idempotencyKey: randomUUID(), action: "SUBMIT",
      discrepancyId: prepared.discrepancyId, expectedExceptionVersion: prepared.version });
    expect(await program()).toEqual(oldWindow);
    expect((await reconciliation(currentMonth)).rows).toEqual(beforeCorrection.rows);
    const accept = { ...base, idempotencyKey: randomUUID(), action: "RESPOND", decision: "AGREE", resolution: "CORRECTION",
      reason: "Подтверждаем ошибочную приёмку", discrepancyId: submitted.discrepancyId, expectedExceptionVersion: submitted.version };
    await post(order.id, "discrepancies", buyer, accept, 403);
    await post(order.id, "discrepancies", operator, accept, 403);
    const [agreed, replayed] = await Promise.all([
      post(order.id, "discrepancies", supplier, accept), post(order.id, "discrepancies", supplier, accept),
    ]);
    expect(agreed.status).toBe("AGREED");
    expect(replayed).toEqual(agreed);
    await post(order.id, "discrepancies", supplier, { ...accept, reason: "Изменённая причина" }, 409);
    const corrected = await db.agentReceiptCorrection.findMany({ where: { receiptEventId: erroneous.event.id } });
    expect(corrected).toHaveLength(1);
    expect(await db.auditLog.count({ where: { action: "agent.supplier.receipt_corrected", entityId: corrected[0]!.id } })).toBe(1);
    const after = await program();
    expect(after).toMatchObject(soleReceipt
      ? { status: "WAITING_RECEIPT", windowStartsAt: null, windowEndsAt: null }
      : { windowStartsAt: actualAt.toISOString(), windowEndsAt: new Date(+actualAt + windowDurationMs).toISOString() });
    expect(await reconciliation(month)).toEqual(originalDraft);
    expect(await db.agentReconciliationDraft.findUniqueOrThrow({ where: draftKey })).toEqual(storedDraft);
    const correctionMonth = await reconciliation(currentMonth);
    expect(correctionMonth.rateStatus).toBe("UNAPPROVED");
    expect(correctionMonth.rows.filter(row => row.kind === "RECEIPT_CORRECTION")).toMatchObject([{
      kind: "RECEIPT_CORRECTION", id: corrected[0]!.id, orderNumber: order.orderNumber,
      quantity: String(incorrectQuantity), goodsAmountMinor: String(-incorrectQuantity * 1_000_000),
      receiptMonths: [month], correctedReceipt: { eventId: erroneous.event.id, occurredAt: incorrectAt.toISOString() },
    }]);
    expect(correctionMonth.rows).toHaveLength(confirmedReturn ? 2 : 1);
    if (confirmedReturn) {
      expect(correctionMonth.rows.filter(row => row.kind === "RETURN_REVIEW")).toEqual([
        { ...beforeCorrection.rows[0]!, kind: "RETURN_REVIEW" },
      ]);
      expect(await db.orderManualReturn.findUniqueOrThrow({ where: { id: confirmedReturn.returned.id } })).toEqual(confirmedReturn.returned);
      expect(await db.commerceMetricEvent.findMany({ where: { supplierOrderId: order.id, kind: "RETURNED" } })).toEqual([confirmedReturn.fact]);
    }
    expect(await db.commerceMetricEvent.findUniqueOrThrow({ where: { id: erroneous.fact.id } })).toEqual(erroneous.fact);
    await show(currentMonth);
    if (soleReceipt) {
      await expect(supplierCard.getByText("Ожидает первого получения")).toBeVisible();
      await expect(supplierDates).toHaveCount(0);
    } else {
      await expect(supplierDates.first()).toHaveAttribute("datetime", actualAt.toISOString());
      await expect(supplierDates.nth(1)).toHaveAttribute("datetime", new Date(+actualAt + windowDurationMs).toISOString());
    }
    await expect(region.getByRole("listitem")).toHaveCount(confirmedReturn ? 2 : 1);
    await expect(region.getByText("Исправление приёмки", { exact: true })).toBeVisible();
    if (confirmedReturn) {
      await expect(region.getByText("Возврат на сверке", { exact: true })).toBeVisible();
      await expect(region.getByText("Связь с приёмкой требует проверки.", { exact: true })).toBeVisible();
      await expect(region.getByText("Возврат", { exact: true })).toHaveCount(0);
      console.log(`R6.2 ${prefix}: confirmed return ${confirmedReturn.fact.occurredAt.toISOString()} moved to review; original return and one separate receipt correction retained`);
    }
    await expect(region.getByText(/Дата ошибочной приёмки/).locator("time")).toHaveAttribute("datetime", incorrectAt.toISOString());
    await page.screenshot({ path: info.outputPath("agent-receipt-correction.png"), fullPage: true });
    await show(month);
    await expect(region.getByRole("listitem")).toHaveCount(originalQuantities.length);
    await expect(region.getByText(/Черновик сохранён/)).toBeVisible();
    if (soleReceipt) {
      const nextOrder = await createShippedOrder(`${prefix}-next`);
      expect(await program()).toEqual(after);
      const { event } = await receiveShipment(nextOrder, 10, new Date());
      const startsAt = (event.details as { receiptOccurredAt: string }).receiptOccurredAt;
      const endsAt = new Date(Date.parse(startsAt) + windowDurationMs).toISOString();
      expect(await program()).toMatchObject({ status: "WINDOW_ACTIVE", windowStartsAt: startsAt, windowEndsAt: endsAt });
      expect(await reconciliation(month)).toEqual(originalDraft);
      const reopenedMonth = await reconciliation(currentMonth);
      expect(reopenedMonth.rows.filter(row => row.kind === "RECEIPT_CORRECTION")).toEqual(correctionMonth.rows);
      await show(currentMonth);
      await expect(supplierCard.getByText("Период активен")).toBeVisible();
      await expect(supplierDates.first()).toHaveAttribute("datetime", startsAt);
      await expect(supplierDates.nth(1)).toHaveAttribute("datetime", endsAt);
      await expect(region.getByRole("listitem").filter({ hasText: `Заказ ${nextOrder.orderNumber}` })).toHaveCount(1);
      await page.screenshot({ path: info.outputPath("agent-receipt-window-reopened.png"), fullPage: true });
      console.log(`R6.2 ${prefix}: cleared window → ${startsAt} / ${endsAt}; original 10 unchanged; one ${currentMonth} correction`);
    } else {
      console.log(`R6.2 ${prefix}: ${oldWindow.windowStartsAt} → ${after.windowStartsAt}; original 8 + 2 unchanged; one ${currentMonth} correction`);
    }
  } finally {
    await dispose();
  }
}
