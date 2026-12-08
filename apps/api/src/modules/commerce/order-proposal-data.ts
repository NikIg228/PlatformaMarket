import { ConflictException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { orderProposalBaselineSchema, orderProposalSnapshotSchema, type OrderProposalDraft } from "@marketplace/schemas";
import { resolveTestPlatformaQuote } from "./platforma-delivery-trips";
import { proposalMoney } from "./order-proposal-rules";
import { assertVatCurrent, resolvePriceVat, storedVat } from "../vat/vat-rules";

export const proposalOrderInclude = {
  checkout: { include: { paymentIntent: true } }, paymentAllocation: true, transferClaims: true, shipments: true,
  items: { include: { productVariant: { include: { product: true } }, reservation: { include: { externalReservation: true, inventoryLot: true } } }, orderBy: { id: "asc" as const } },
} satisfies Prisma.SupplierOrderInclude;
export type ProposalOrder = Prisma.SupplierOrderGetPayload<{ include: typeof proposalOrderInclude }>;

export function proposalBaseline(order: ProposalOrder) {
  return orderProposalBaselineSchema.parse({
    agreed: order.agreedProposalSnapshot ? orderProposalSnapshotSchema.parse(order.agreedProposalSnapshot) : null,
    goodsAmountMinor: order.subtotalAmountMinor.toString(),
    lines: order.items.map(item => ({ itemId: item.id, offerId: item.offerId, warehouseId: item.warehouseId,
      name: item.productVariant.product.canonicalName, quantity: (order.status === "AWAITING_CONFIRMATION" ? item.quantity : item.acceptedQuantity).toString(),
      unitPriceMinor: item.unitPriceMinor.toString(), giftForItemId: item.giftForItemId })),
  });
}

export async function validateProposalReferences(tx: Prisma.TransactionClient, order: ProposalOrder, draft: OrderProposalDraft) {
  const offers = await tx.supplierOffer.findMany({ where: { id: { in: draft.lines.map(line => line.offerId) }, supplierOrganizationId: order.supplierOrganizationId, status: "ACTIVE" }, include: { productVariant: { include: { product: true } } } });
  const warehouses = await tx.warehouse.findMany({ where: { id: { in: draft.lines.map(line => line.warehouseId) }, supplierOrganizationId: order.supplierOrganizationId, status: "ACTIVE" } });
  for (const line of draft.lines) {
    if (line.sourceItemId && !order.items.some(item => item.id === line.sourceItemId))
      throw new ConflictException("Позиция не принадлежит этому заказу");
    if (new Prisma.Decimal(line.quantity).isZero()) {
      if (!line.sourceItemId) throw new ConflictException("Новая позиция должна иметь положительное количество");
      continue;
    }
    const offer = offers.find(candidate => candidate.id === line.offerId);
    const warehouse = warehouses.find(candidate => candidate.id === line.warehouseId);
    if (!offer || !warehouse) throw new ConflictException("Предложение или склад поставщика недоступны");
    const qty = new Prisma.Decimal(line.quantity);
    if (qty.gt(0) && !line.giftForLineId && (qty.lt(offer.minimumOrderQuantity) || !qty.minus(offer.minimumOrderQuantity).mod(offer.orderIncrement).isZero()))
      throw new ConflictException("Количество не соответствует минимуму и шагу продажи");
  }
  const sourceIds = new Set(draft.lines.flatMap(line => line.sourceItemId ? [line.sourceItemId] : []));
  if (order.items.some(item => (order.status === "AWAITING_CONFIRMATION" ? item.quantity : item.acceptedQuantity).gt(0) && !sourceIds.has(item.id)))
    throw new ConflictException("Укажите все позиции заказа; для исключаемой позиции задайте нулевое количество");
  return offers;
}

export async function resolveProposalSnapshot(tx: Prisma.TransactionClient, order: ProposalOrder, draft: OrderProposalDraft, actorId: string, now: Date) {
  const offers = await validateProposalReferences(tx, order, draft);
  const delivery = draft.delivery;
  const quote = delivery.method === "PLATFORMA" ? await resolveTestPlatformaQuote(tx, order, draft, now) : null;
  if (delivery.method === "SUPPLIER" && new Date(delivery.validUntil) <= now)
    throw new ConflictException("Срок окончательной стоимости доставки истёк");
  const deliveryTax = delivery.method === "SUPPLIER" && delivery.amountMinor !== "0"
    ? await resolvePriceVat(tx, order.supplierOrganizationId, actorId, null, delivery.tax) : null;
  if (delivery.method === "SUPPLIER" && delivery.amountMinor !== "0" && !deliveryTax)
    throw new ConflictException("Укажите подтверждённые налоговые условия доставки поставщика");
  const prices = await tx.offerPrice.findMany({ where: { offerId: { in: offers.map(offer => offer.id) }, status: "ACTIVE", validFrom: { lte: now }, OR: [{ validTo: null }, { validTo: { gt: now } }] }, orderBy: { createdAt: "desc" } });
  const lineTaxes = Object.fromEntries(draft.lines.map(line => [line.lineId, storedVat(prices.find(price => price.offerId === line.offerId)?.taxSnapshot)]));
  for (const tax of Object.values(lineTaxes)) if (tax) await assertVatCurrent(tx, order.supplierOrganizationId, tax);
  return orderProposalSnapshotSchema.parse({ proposal: draft, money: proposalMoney(draft, order.currency, quote?.totalAmountMinor.toString()),
    deliveryValidUntil: delivery.method === "SUPPLIER" ? delivery.validUntil : quote?.guaranteedUntil.toISOString() ?? null,
    deliveryGuaranteeReference: delivery.method === "SUPPLIER" ? `supplier:${order.supplierOrganizationId}` : quote ? `test:${quote.id}` : null,
    platformaTariff: quote?.tariff, deliveryTax, lineTaxes,
    lineNames: Object.fromEntries(draft.lines.map(line => [line.lineId, offers.find(offer => offer.id === line.offerId)?.productVariant.product.canonicalName ?? order.items.find(item => item.id === line.sourceItemId)?.productVariant.product.canonicalName ?? ""])) });
}
