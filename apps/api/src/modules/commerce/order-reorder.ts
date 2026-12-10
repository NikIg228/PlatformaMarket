import { ConflictException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { cartLineSnapshotSchema } from "@marketplace/schemas";
import type { Order } from "./order-workflow.service";
import type { SupplierActorContext } from "../suppliers/supplier-access.service";

export async function reorder(tx: Prisma.TransactionClient, order: Order, context: SupplierActorContext) {
  if (!["DELIVERED", "CANCELLED"].includes(order.status)) throw new ConflictException("Повторная закупка доступна из завершённого заказа.");
  await tx.$queryRaw`SELECT id FROM "Organization" WHERE id = ${context.organizationId}::uuid FOR UPDATE`;
  const active = await tx.cart.findFirst({ where: { buyerOrganizationId: context.organizationId, status: "ACTIVE" }, include: { items: true, checkout: true } });
  if (active?.items.length || active?.checkout) throw new ConflictException("Сначала завершите работу с текущей корзиной. Её состав сохранён.");
  const items = order.items.filter(item => (item.cartItemId || item.replacementForItemId) && !item.giftForItemId && item.acceptedQuantity.gt(0));
  if (!items.length) throw new ConflictException("В заказе нет согласованных товаров для повторной закупки.");
  if (active) await tx.cart.update({ where: { id: active.id }, data: { status: "ABANDONED", version: { increment: 1 } } });
  const source = await tx.cartItem.findMany({ where: { id: { in: items.flatMap(item => item.cartItemId ? [item.cartItemId] : []) } } });
  // The old snapshot only explains the diff. Existing checkout revalidates
  // every offer and requires explicit acceptance of changed commercial terms.
  const cartLines = new Map<string, Prisma.CartItemUncheckedCreateWithoutCartInput>();
  for (const item of items) {
    const previous = source.find(line => line.id === item.cartItemId);
    const replacementSnapshot = item.replacementForItemId && item.offerSnapshot && typeof item.offerSnapshot === "object" && !Array.isArray(item.offerSnapshot)
      ? cartLineSnapshotSchema.safeParse(item.offerSnapshot.pricing).data : undefined;
    if (!previous && !replacementSnapshot) throw new ConflictException("История позиции недоступна.");
    const line = cartLines.get(item.offerId);
    const stored = line?.pricingSnapshot ?? previous?.pricingSnapshot ?? replacementSnapshot;
    const snapshot = stored && typeof stored === "object" && !Array.isArray(stored) ? stored : {};
    const quantity = item.acceptedQuantity.plus(line?.quantity?.toString() ?? "0");
    const totalPriceMinor = item.totalPriceMinor.plus(line?.totalPriceMinor?.toString() ?? "0");
    const unitPriceMinor = line?.unitPriceMinor ?? item.unitPriceMinor;
    cartLines.set(item.offerId, { offerId: item.offerId, quantity, unitPriceMinor, totalPriceMinor, currency: order.currency,
      priceSource: line?.priceSource ?? previous?.priceSource ?? replacementSnapshot!.source,
      priceRuleId: line ? line.priceRuleId : previous ? previous.priceRuleId : replacementSnapshot!.ruleId,
      pricingSnapshot: { ...snapshot, quantity: quantity.toString(), unitPriceMinor: unitPriceMinor.toString(), totalPriceMinor: totalPriceMinor.toString() } as Prisma.InputJsonValue });
  }
  const cart = await tx.cart.create({ data: { buyerOrganizationId: context.organizationId, currency: order.currency, createdById: context.actorId,
    items: { create: [...cartLines.values()] },
  } });
  await tx.outboxEvent.create({ data: { aggregateType: "Cart", aggregateId: cart.id, eventType: "OrderReordered", payload: { sourceOrderId: order.id, buyerOrganizationId: context.organizationId, cartId: cart.id } } });
  return cart.id;
}
