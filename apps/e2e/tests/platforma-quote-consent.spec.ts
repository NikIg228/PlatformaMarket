import { expect, test, type APIResponse } from "@playwright/test";
import { orderProposalDraftSchema, orderProposalResultSchema, orderProposalsResponseSchema, type OrderProposalDraft } from "@marketplace/schemas";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { offerPromotionFixture } from "../fixtures/offer-promotion";

test("a changed or expired Platforma tariff requires a new proposal and explicit clinic consent", async ({ request }) => {
  const fixture = await offerPromotionFixture();
  const { db, buyer, supplier, operator, main } = fixture;
  const auth = ({ accessToken }: { accessToken: string }) => ({ authorization: `Bearer ${accessToken}` });
  const created = async (reply: APIResponse) => {
    expect(reply.status(), await reply.text()).toBe(201);
    return reply.json();
  };
  try {
    const cart = await created(await request.post(`/api/buyers/${buyer.organizationId}/carts`, { headers: auth(buyer), data: { currency: "KZT" } }));
    await created(await request.post(`/api/carts/${cart.id}/items`, { headers: auth(buyer), data: { offerId: main.id, quantity: 10 } }));
    const checkout = await created(await request.post(`/api/carts/${cart.id}/checkout`, { headers: auth(buyer), data: { idempotencyKey: randomUUID() } }));
    const order = await db.supplierOrder.findFirstOrThrow({ where: { checkoutId: checkout.id }, include: { items: true } });
    await db.supplierOrder.update({ where: { id: order.id }, data: { commerceDataset: "TEST" } });
    const [item] = order.items;
    const warehouse = await db.warehouse.findFirstOrThrow({ where: { supplierOrganizationId: supplier.organizationId } });
    const date = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
    const firstDate = date(1), secondDate = date(2), guaranteedUntil = date(3);
    const require = createRequire(__filename);
    const { platformaQuoteFingerprint } = require("../../api/dist/src/modules/commerce/platforma-delivery-trips.js") as {
      platformaQuoteFingerprint(draft: OrderProposalDraft): string;
    };
    const tariff = (amountMinor: string) => ({ provider: "YANDEX", mode: "TEST", schedule: { kind: "TWO", firstAmountMinor: "50000",
      secondAmountMinor: amountMinor, secondReadyAt: secondDate, first: [{ lineId: item!.id, quantity: "6" }] } });
    const quote = async (secondAmount: string) => {
      const quoteId = randomUUID();
      const proposal = orderProposalDraftSchema.parse({ lines: [{ lineId: item!.id, sourceItemId: item!.id, offerId: main.id, warehouseId: warehouse.id,
        quantity: "10", unitPriceMinor: "100000", giftForLineId: null, priceTerms: "", readyAt: firstDate }], terms: "Доставка двух партий",
        delivery: { method: "PLATFORMA", quoteId, origin: "Учебный склад", destination: "Учебная клиника", service: "Курьер", readyAt: firstDate,
          additionalServices: [], parcels: [{ weightGrams: 100, lengthMm: 100, widthMm: 100, heightMm: 100 }] } });
      await db.platformaTestDeliveryQuote.create({ data: { id: quoteId, supplierOrderId: order.id, recipientOrgId: operator.organizationId,
        fingerprint: platformaQuoteFingerprint(proposal), totalAmountMinor: (50000n + BigInt(secondAmount)).toString(), tariff: tariff(secondAmount), guaranteedUntil } });
      return { quoteId, proposal };
    };
    const path = `/api/supplier-orders/${order.id}/proposals`;
    const publish = async (expectedVersion: number, proposal: OrderProposalDraft) => orderProposalResultSchema.parse(await created(await request.post(path, {
      headers: auth(supplier), data: { action: "PUBLISH", expectedVersion, proposal, reason: "Подтверждена стоимость двух поездок", idempotencyKey: randomUUID() },
    })));
    const accept = (expectedVersion: number, proposalId: string) => request.post(path, { headers: auth(buyer), data: {
      action: "ACCEPT", expectedVersion, proposalId, idempotencyKey: randomUUID(),
    } });
    const proposalState = async (actor: typeof buyer) => {
      const result = await request.get(path, { headers: auth(actor) });
      expect(result.status()).toBe(200);
      return orderProposalsResponseSchema.parse(await result.json());
    };
    const initialQuote = await quote("50000");
    const first = await publish(order.version, initialQuote.proposal);
    const original = await db.supplierOrder.findUniqueOrThrow({ where: { id: order.id } });
    const reservationBefore = await db.inventoryReservation.findMany({ where: { supplierOrderItemId: item!.id } });
    await db.platformaTestDeliveryQuote.update({ where: { id: initialQuote.quoteId }, data: { tariff: tariff("60000"), totalAmountMinor: "110000" } });
    expect((await accept(original.version, first.proposalId!)).status()).toBe(409);
    await db.platformaTestDeliveryQuote.update({ where: { id: initialQuote.quoteId }, data: { guaranteedUntil: new Date(Date.now() - 1000) } });
    expect((await accept(original.version, first.proposalId!)).status()).toBe(409);
    expect(await db.supplierOrder.findUniqueOrThrow({ where: { id: order.id } })).toEqual(original);
    expect(await db.inventoryReservation.findMany({ where: { supplierOrderItemId: item!.id } })).toEqual(reservationBefore);
    expect(await db.paymentIntent.count({ where: { buyerOrganizationId: buyer.organizationId } })).toBe(0);
    expect(await db.platformaDeliveryTrip.count({ where: { supplierOrderId: order.id } })).toBe(0);

    const revisedQuote = await quote("60000");
    const revised = await publish(original.version, revisedQuote.proposal);
    const pending = await db.supplierOrder.findUniqueOrThrow({ where: { id: order.id } });
    expect(pending.agreedProposalSnapshot).toEqual(original.agreedProposalSnapshot);
    for (const actor of [buyer, supplier]) {
      const state = await proposalState(actor);
      expect(state.proposals.find(proposal => proposal.id === revised.proposalId)).toMatchObject({ status: "PENDING", snapshot: {
        money: { goodsAmountMinor: "1000000", deliveryAmountMinor: "110000", totalAmountMinor: "1110000", deliveryRecipient: "PLATFORMA" },
        platformaTariff: tariff("60000"),
      } });
    }
    expect((await accept(pending.version, first.proposalId!)).status()).toBe(409);
    await created(await accept(pending.version, revised.proposalId!));
    const agreed = await db.supplierOrder.findUniqueOrThrow({ where: { id: order.id } });
    expect(agreed).toMatchObject({ paymentStatus: "UNPAID", agreedProposalSnapshot: { money: { deliveryAmountMinor: "110000", totalAmountMinor: "1110000" } } });
    expect(await db.platformaDeliveryTrip.count({ where: { supplierOrderId: order.id } })).toBe(0);
  } finally {
    await fixture.dispose();
  }
});
