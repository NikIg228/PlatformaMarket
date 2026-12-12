import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import type { CreateDeliveryRuleInput, CreateDeliveryZoneInput, CreateOfferDeliveryOptionInput, CreateShipmentInput, DeliveryQuoteInput, TransitionFulfillmentStepInput, TransitionShipmentInput, UpdateDeliveryRuleInput } from "@marketplace/schemas";
import { agreedPickupAddress, cancellationHandoffHoldKinds, cancellationHandoffHoldStatuses, pickupDefectWaitHoldStatuses } from "@marketplace/schemas";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../../platform/prisma/prisma.service";
import { SupplierAccessService, type SupplierActorContext } from "../suppliers/supplier-access.service";
import { canTransitionFulfillment, canTransitionShipment } from "./shipment-state";
import { refreshFulfillmentStatus } from "./order-fulfillment-state";
import { assertShipmentLotsUsable } from "../inventory/lot-eligibility";
import { orderConfirmationConflict } from "../commerce/order-confirmation-conflict";
import { shipmentCovered } from "./shipment-payment-coverage";
import { randomUUID } from "node:crypto";
import { agreedSupplierTrips } from "../commerce/supplier-delivery-trips";
import { agreedPlatformaPlan, isPlatformaTestShipment } from "../commerce/platforma-delivery-trips";

@Injectable()
export class LogisticsService {
  constructor(private readonly prisma: PrismaService, private readonly supplierAccess: SupplierAccessService) {}

  private async isOperator(organizationId: string) {
    return Boolean(await this.prisma.organizationCapability.findUnique({
      where: { organizationId_capability: { organizationId, capability: "MARKETPLACE_OPERATOR" } },
    }));
  }

  private async requireOrder(orderId: string, context: SupplierActorContext) {
    const order = await this.prisma.supplierOrder.findUnique({
      where: { id: orderId },
      include: {
        items: { include: { offer: { include: { productVariant: { include: { product: { include: { categories: true } } } } } } } },
        shipments: { include: { items: true, fulfillmentSteps: { orderBy: { sequence: "asc" } } }, orderBy: { createdAt: "desc" } },
      },
    });
    if (!order) throw new NotFoundException("Supplier order not found");
    if (order.supplierOrganizationId !== context.organizationId && order.buyerOrganizationId !== context.organizationId && !(await this.isOperator(context.organizationId))) {
      throw new ForbiddenException("Order belongs to another organization");
    }
    return order;
  }

  async zones(supplierOrganizationId: string, context: SupplierActorContext) {
    await this.supplierAccess.assertCanManage(supplierOrganizationId, context);
    return this.prisma.deliveryZone.findMany({
      where: { supplierOrganizationId },
      include: { cities: { include: { city: { include: { region: true } } } }, rules: { orderBy: { priority: "asc" } } },
      orderBy: { name: "asc" },
    });
  }

  async createZone(supplierOrganizationId: string, input: CreateDeliveryZoneInput, context: SupplierActorContext) {
    await this.supplierAccess.assertCanManage(supplierOrganizationId, context);
    await this.supplierAccess.requireProfile(supplierOrganizationId);
    const cityIds = [...new Set(input.cityIds)];
    const cityCount = await this.prisma.city.count({ where: { id: { in: cityIds } } });
    if (cityCount !== cityIds.length) throw new BadRequestException("One or more delivery-zone cities do not exist");
    return this.prisma.$transaction(async (tx) => {
      const zone = await tx.deliveryZone.create({
        data: { supplierOrganizationId, name: input.name, cities: { create: cityIds.map((cityId) => ({ cityId })) } },
        include: { cities: { include: { city: true } } },
      });
      await tx.auditLog.create({ data: { ...context, action: "delivery.zone.created", entityType: "DeliveryZone", entityId: zone.id, after: zone } });
      await tx.outboxEvent.create({ data: { aggregateType: "DeliveryZone", aggregateId: zone.id, eventType: "DeliveryZoneCreated", payload: { supplierOrganizationId, deliveryZoneId: zone.id, cityIds } } });
      return zone;
    });
  }

  async offerOptions(supplierOrganizationId: string, offerId: string, context: SupplierActorContext) {
    await this.supplierAccess.assertCanManage(supplierOrganizationId, context);
    await this.requireSupplierOffer(supplierOrganizationId, offerId);
    return this.prisma.offerDeliveryOption.findMany({ where: { offerId }, include: { warehouse: true }, orderBy: [{ method: "asc" }, { createdAt: "asc" }] });
  }

  async createOfferOption(supplierOrganizationId: string, offerId: string, input: CreateOfferDeliveryOptionInput, context: SupplierActorContext) {
    await this.supplierAccess.assertCanManage(supplierOrganizationId, context);
    await this.requireSupplierOffer(supplierOrganizationId, offerId);
    const warehouse = await this.prisma.warehouse.findFirst({ where: { id: input.warehouseId, supplierOrganizationId, status: "ACTIVE" } });
    if (!warehouse) throw new BadRequestException("Warehouse does not belong to this supplier");
    return this.prisma.$transaction(async (tx) => {
      const option = await tx.offerDeliveryOption.upsert({
        where: { offerId_warehouseId_method: { offerId, warehouseId: input.warehouseId, method: input.method } },
        update: {
          priceType: input.priceType,
          fixedAmountMinor: input.fixedAmountMinor,
          freeFromAmountMinor: input.freeFromAmountMinor,
          currency: input.currency,
          minLeadTimeHours: input.minLeadTimeHours,
          maxLeadTimeHours: input.maxLeadTimeHours,
          pickupInstructions: input.pickupInstructions,
          temperatureControlled: input.temperatureControlled,
          installationRequired: input.installationRequired,
          status: "ACTIVE",
        },
        create: { offerId, ...input },
      });
      await tx.auditLog.create({ data: { ...context, action: "delivery.offer_option.upserted", entityType: "OfferDeliveryOption", entityId: option.id, after: option } });
      await tx.outboxEvent.create({ data: { aggregateType: "SupplierOffer", aggregateId: offerId, eventType: "OfferDeliveryOptionChanged", payload: { supplierOrganizationId, offerId, deliveryOptionId: option.id } } });
      return option;
    });
  }

  private async requireSupplierOffer(supplierOrganizationId: string, offerId: string) {
    const offer = await this.prisma.supplierOffer.findFirst({ where: { id: offerId, supplierOrganizationId } });
    if (!offer) throw new NotFoundException("Supplier offer not found");
    return offer;
  }

  async rules(supplierOrganizationId: string, context: SupplierActorContext) {
    await this.supplierAccess.assertCanManage(supplierOrganizationId, context);
    return this.prisma.deliveryRule.findMany({ where: { supplierOrganizationId }, include: { warehouse: true, deliveryZone: { include: { cities: { include: { city: true } } } }, category: true }, orderBy: [{ priority: "asc" }, { createdAt: "asc" }] });
  }

  async createRule(supplierOrganizationId: string, input: CreateDeliveryRuleInput, context: SupplierActorContext) {
    await this.supplierAccess.assertCanManage(supplierOrganizationId, context);
    await this.supplierAccess.requireProfile(supplierOrganizationId);
    await this.validateRuleReferences(supplierOrganizationId, input);
    return this.prisma.$transaction(async (tx) => {
      const rule = await tx.deliveryRule.create({ data: { supplierOrganizationId, ...input, conditions: input.conditions as Prisma.InputJsonValue | undefined } });
      await tx.auditLog.create({ data: { ...context, action: "delivery.rule.created", entityType: "DeliveryRule", entityId: rule.id, after: rule } });
      await tx.outboxEvent.create({ data: { aggregateType: "DeliveryRule", aggregateId: rule.id, eventType: "DeliveryRuleChanged", payload: { supplierOrganizationId, deliveryRuleId: rule.id, version: rule.version } } });
      return rule;
    });
  }

  async updateRule(supplierOrganizationId: string, ruleId: string, input: UpdateDeliveryRuleInput, context: SupplierActorContext) {
    await this.supplierAccess.assertCanManage(supplierOrganizationId, context);
    const current = await this.prisma.deliveryRule.findFirst({ where: { id: ruleId, supplierOrganizationId } });
    if (!current) throw new NotFoundException("Delivery rule not found");
    const { version, conditions, ...changes } = input;
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.deliveryRule.updateMany({
        where: { id: ruleId, supplierOrganizationId, version },
        data: { ...changes, conditions: conditions === undefined ? undefined : conditions === null ? Prisma.JsonNull : conditions as Prisma.InputJsonValue, version: { increment: 1 } },
      });
      if (updated.count !== 1) throw new ConflictException("Delivery rule was changed by another request");
      const rule = await tx.deliveryRule.findUniqueOrThrow({ where: { id: ruleId } });
      await tx.auditLog.create({ data: { ...context, action: "delivery.rule.updated", entityType: "DeliveryRule", entityId: rule.id, before: current, after: rule } });
      await tx.outboxEvent.create({ data: { aggregateType: "DeliveryRule", aggregateId: rule.id, eventType: "DeliveryRuleChanged", payload: { supplierOrganizationId, deliveryRuleId: rule.id, version: rule.version } } });
      return rule;
    });
  }

  private async validateRuleReferences(supplierOrganizationId: string, input: CreateDeliveryRuleInput) {
    if (input.warehouseId && !(await this.prisma.warehouse.findFirst({ where: { id: input.warehouseId, supplierOrganizationId } }))) throw new BadRequestException("Warehouse does not belong to this supplier");
    if (input.deliveryZoneId && !(await this.prisma.deliveryZone.findFirst({ where: { id: input.deliveryZoneId, supplierOrganizationId } }))) throw new BadRequestException("Delivery zone does not belong to this supplier");
    if (input.categoryId && !(await this.prisma.category.findUnique({ where: { id: input.categoryId } }))) throw new BadRequestException("Category does not exist");
  }

  async quote(orderId: string, input: DeliveryQuoteInput, context: SupplierActorContext) {
    const order = await this.requireOrder(orderId, context);
    const rules = await this.prisma.deliveryRule.findMany({
      where: { supplierOrganizationId: order.supplierOrganizationId, status: "ACTIVE" },
      include: { deliveryZone: { include: { cities: true } }, warehouse: true, category: true },
      orderBy: [{ priority: "asc" }, { createdAt: "asc" }],
    });
    const warehouseIds = new Set(order.items.map(({ warehouseId }) => warehouseId));
    const categoryIds = new Set(order.items.flatMap(({ offer }) => offer.productVariant.product.categories.map(({ categoryId }) => categoryId)));
    const now = new Date();
    const subtotal = new Prisma.Decimal(order.subtotalAmountMinor);
    const matching = rules.filter((rule) => {
      if (rule.warehouseId && !warehouseIds.has(rule.warehouseId)) return false;
      if (rule.categoryId && !categoryIds.has(rule.categoryId)) return false;
      if (rule.deliveryZoneId && (!input.destinationCityId || !rule.deliveryZone?.cities.some(({ cityId }) => cityId === input.destinationCityId))) return false;
      const conditions = rule.conditions && typeof rule.conditions === "object" && !Array.isArray(rule.conditions) ? rule.conditions as Record<string, unknown> : {};
      if (typeof conditions.minimumOrderAmountMinor === "number" && subtotal.lt(conditions.minimumOrderAmountMinor)) return false;
      if (typeof conditions.maximumOrderAmountMinor === "number" && subtotal.gt(conditions.maximumOrderAmountMinor)) return false;
      return true;
    });
    return matching.map((rule) => {
      const amount = rule.priceType === "FREE"
        ? new Prisma.Decimal(0)
        : rule.priceType === "FIXED"
          ? rule.fixedAmountMinor
          : rule.priceType === "FREE_FROM_AMOUNT"
            ? (rule.freeFromAmountMinor && subtotal.gte(rule.freeFromAmountMinor) ? new Prisma.Decimal(0) : rule.fixedAmountMinor)
            : null;
      return {
        deliveryRuleId: rule.id,
        name: rule.name,
        method: rule.method,
        priceType: rule.priceType,
        amountMinor: amount?.toString() ?? null,
        currency: rule.currency,
        priceOnRequest: rule.priceType === "PRICE_ON_REQUEST",
        estimatedWindowStart: new Date(now.getTime() + rule.minLeadTimeHours * 3_600_000).toISOString(),
        estimatedWindowEnd: rule.maxLeadTimeHours == null ? null : new Date(now.getTime() + rule.maxLeadTimeHours * 3_600_000).toISOString(),
        priority: rule.priority,
      };
    });
  }

  async shipments(orderId: string, context: SupplierActorContext) {
    const order = await this.requireOrder(orderId, context);
    return order.shipments;
  }

  async createShipment(orderId: string, input: CreateShipmentInput, context: SupplierActorContext) {
    const order = await this.requireOrder(orderId, context);
    if (order.supplierOrganizationId !== context.organizationId && !(await this.isOperator(context.organizationId))) throw new ForbiddenException("Only the supplier or operator can create a shipment");
    if (["CANCELLED", "REJECTED", "DELIVERED", "RETURN_DISPUTE"].includes(order.status)) throw new ConflictException("The supplier order cannot be shipped in its current state");
    const warehouse = await this.prisma.warehouse.findFirst({ where: { id: input.warehouseId, supplierOrganizationId: order.supplierOrganizationId, status: "ACTIVE" } });
    if (!warehouse) throw new BadRequestException("Active warehouse does not belong to the supplier");
    const requested = new Map<string, Prisma.Decimal>();
    for (const line of input.items) requested.set(line.supplierOrderItemId, (requested.get(line.supplierOrderItemId) ?? new Prisma.Decimal(0)).plus(line.quantity));
    const number = `SHP-${order.orderNumber}-${randomUUID().slice(0, 12).toUpperCase()}`;
    const defaultStep = { type: input.method === "PICKUP" ? "PICKUP" as const : "DELIVERY" as const };
    const steps = input.fulfillmentSteps.length > 0 ? input.fulfillmentSteps : [defaultStep];
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "SupplierOrder" WHERE id = ${order.id}::uuid FOR UPDATE`;
      const current = await tx.supplierOrder.findUniqueOrThrow({ where: { id: order.id }, include: { items: true, shipments: { include: { items: true } } } });
      if (current.transferCorrectionId) throw new ConflictException("Оплата на повторной проверке");
      if (!["PAID", "UNPAID"].includes(current.paymentStatus) || ["CANCELLED", "REJECTED", "DELIVERED", "RETURN_DISPUTE"].includes(current.status)) throw new ConflictException("Order can no longer be shipped");
      if (input.method !== "PICKUP" && agreedPickupAddress(current.agreedProposalSnapshot)) {
        throw new ConflictException("По заказу согласован самовывоз. Создайте отгрузку для самовывоза.");
      }
      if (agreedPlatformaPlan(current.agreedProposalSnapshot))
        throw new ConflictException("Заявку на доставку Platforma создаёт система после оплаты и готовности партии.");
      const trips = agreedSupplierTrips(current.agreedProposalSnapshot);
      const trip = trips.find(value => value.number === input.deliveryTripNumber);
      if ((trips.length || input.deliveryTripNumber) && !trip) throw new ConflictException("Выберите согласованный выезд.");
      if (trip) {
        if (input.method !== "SUPPLIER_CITY" || trip.items.length !== requested.size || trip.items.some(line =>
          line.warehouseId !== input.warehouseId || !requested.get(line.itemId)?.eq(line.quantity)))
          throw new ConflictException("Способ, склад и количество должны совпадать с согласованным выездом.");
        if (current.shipments.some(shipment => shipment.deliveryTripNumber === trip.number && shipment.status !== "CANCELLED"))
          throw new ConflictException("Отгрузка для этого выезда уже создана.");
        if (trip.number === 2 && !current.shipments.some(shipment => shipment.deliveryTripNumber === 1 && shipment.dispatchedAt))
          throw new ConflictException("Сначала передайте первую партию.");
        if (current.paymentStatus !== "PAID" && (trip.number !== 1 || trips.length !== 2))
          throw new ConflictException("Сначала подтвердите полную оплату товаров и доставки этой партии.");
      }
      const paid = current.paymentStatus === "PAID";
      const mayReplanReturned = paid && !current.items.some(item => item.paidPartQuantity.gt(0));
      const planned = new Map<string, Prisma.Decimal>();
      for (const shipment of current.shipments) {
        if (shipment.resupplyDiscrepancyId || shipment.status === "CANCELLED" || (mayReplanReturned && shipment.status === "RETURNED")) continue;
        for (const line of shipment.items) planned.set(line.supplierOrderItemId, (planned.get(line.supplierOrderItemId) ?? new Prisma.Decimal(0)).plus(line.quantity));
      }
      for (const [itemId, quantity] of requested) {
        const item = current.items.find(item => item.id === itemId);
        if (!item || item.warehouseId !== input.warehouseId) throw new BadRequestException("Shipment item does not belong to this order and warehouse");
        if ((planned.get(itemId) ?? new Prisma.Decimal(0)).plus(quantity).gt(paid ? item.acceptedQuantity : item.paidPartQuantity))
          throw new ConflictException(paid ? "Shipment quantity exceeds accepted quantity" : "К отгрузке доступно только согласованное и оплаченное количество.");
      }
      await assertShipmentLotsUsable(tx, current.supplierOrganizationId, current.items.filter(item => requested.has(item.id)));
      const shipment = await tx.shipment.create({
        data: {
          supplierOrderId: order.id,
          warehouseId: input.warehouseId,
          shipmentNumber: number,
          deliveryTripNumber: trip?.number,
          method: input.method,
          pickup: input.method === "PICKUP",
          recipientName: input.recipientName,
          recipientPhone: input.recipientPhone,
          destinationAddress: trip ? { line1: trip.destination } : input.destinationAddress == null ? Prisma.JsonNull : input.destinationAddress as Prisma.InputJsonValue,
          deliveryWindowStart: trip ? new Date(trip.readyAt) : input.deliveryWindowStart ? new Date(input.deliveryWindowStart) : null,
          deliveryWindowEnd: !trip && input.deliveryWindowEnd ? new Date(input.deliveryWindowEnd) : null,
          trackingNumber: input.trackingNumber,
          carrierName: input.carrierName,
          items: { create: [...requested].map(([supplierOrderItemId, quantity]) => ({ supplierOrderItemId, quantity })) },
          fulfillmentSteps: { create: steps.map((step, index) => ({
            type: step.type,
            sequence: index + 1,
            providerOrganizationId: "providerOrganizationId" in step ? step.providerOrganizationId : null,
            scheduledAt: "scheduledAt" in step && step.scheduledAt ? new Date(step.scheduledAt) : null,
            notes: "notes" in step ? step.notes : null,
          })) },
        },
        include: { items: { include: { supplierOrderItem: true } }, fulfillmentSteps: { orderBy: { sequence: "asc" } }, warehouse: true },
      });
      await tx.auditLog.create({ data: { ...context, action: "shipment.created", entityType: "Shipment", entityId: shipment.id, after: { shipmentNumber: shipment.shipmentNumber, supplierOrderId: order.id, itemCount: shipment.items.length } } });
      await tx.outboxEvent.create({ data: { aggregateType: "Shipment", aggregateId: shipment.id, eventType: "ShipmentCreated", payload: { shipmentId: shipment.id, supplierOrderId: order.id, supplierOrganizationId: order.supplierOrganizationId, buyerOrganizationId: order.buyerOrganizationId } } });
      return shipment;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  }

  async transitionShipment(shipmentId: string, input: TransitionShipmentInput, context: SupplierActorContext) {
    const shipment = await this.prisma.shipment.findUnique({ where: { id: shipmentId }, include: { items: true, supplierOrder: true, fulfillmentSteps: true } });
    if (!shipment) throw new NotFoundException("Shipment not found");
    await this.requireOrder(shipment.supplierOrderId, context);
    if (shipment.supplierOrder.supplierOrganizationId !== context.organizationId && !(await this.isOperator(context.organizationId))) throw new ForbiddenException("Only the supplier or operator can transition a shipment");
    if (["DELIVERED", "PARTIALLY_DELIVERED"].includes(input.status)) throw new ConflictException("Получение подтверждает клиника на странице этапов заказа");
    if (input.deliveredItems?.length) throw new ConflictException("Количество полученного товара изменяет клиника");
    if (!canTransitionShipment(shipment.status, input.status)) throw new ConflictException(`Shipment cannot transition from ${shipment.status} to ${input.status}`);
    const deliveredById = new Map((input.deliveredItems ?? []).map((item) => [item.shipmentItemId, new Prisma.Decimal(item.deliveredQuantity)]));
    for (const [itemId, delivered] of deliveredById) {
      const item = shipment.items.find(({ id }) => id === itemId);
      if (!item) throw new BadRequestException("Delivered item does not belong to this shipment");
      if (delivered.gt(item.quantity)) throw new BadRequestException("Delivered quantity exceeds shipment quantity");
    }
    if (input.status === "PARTIALLY_DELIVERED" && deliveredById.size === 0) throw new BadRequestException("Partial delivery requires delivered item quantities");
    if (input.status === "DELIVERED" && shipment.fulfillmentSteps.some(({ status }) => !["COMPLETED", "CANCELLED"].includes(status))) throw new ConflictException("All fulfillment steps must be completed before delivery closes");
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "SupplierOrder" WHERE id = ${shipment.supplierOrderId}::uuid FOR UPDATE`;
      const currentOrder = await tx.supplierOrder.findUniqueOrThrow({ where: { id: shipment.supplierOrderId }, include: { items: true, pickupDefectWait: true } });
      const currentShipment = await tx.shipment.findUniqueOrThrow({ where: { id: shipmentId }, include: { items: true } });
      if (isPlatformaTestShipment(currentOrder, currentShipment)) throw new ConflictException("Статус доставки Platforma обновляет тестовый перевозчик.");
      if (currentShipment.items.some(item => item.resupplyQuantity.gt(0))) throw new ConflictException("Исходная отгрузка сохранена с недостачей; используйте связанную допоставку.");
      if (currentShipment.resupplyDiscrepancyId && input.status !== "IN_TRANSIT") throw new ConflictException("Для допоставки доступна передача в пути; получение подтверждает клиника.");
      if (currentOrder.transferCorrectionId && !currentShipment.dispatchedAt) throw new ConflictException("Оплата на повторной проверке");
      if (!shipmentCovered(currentOrder, currentShipment) || ["CANCELLED", "REJECTED", "DELIVERED", "RETURN_DISPUTE"].includes(currentOrder.status)) throw new ConflictException("Order can no longer be shipped");
      if (input.status === "DISPATCHED" && ((currentOrder.pickupDefectWait && pickupDefectWaitHoldStatuses.includes(currentOrder.pickupDefectWait.status)) || await tx.orderManualReturn.findFirst({
        where: { supplierOrderId: currentOrder.id, kind: { in: cancellationHandoffHoldKinds }, status: { in: cancellationHandoffHoldStatuses } },
        select: { id: true },
      }))) throw new ConflictException("Передача приостановлена. Проверьте обращение в заказе.");
      if (["PLANNED", "PACKING", "READY", "DISPATCHED"].includes(input.status)) {
        const items = await tx.supplierOrderItem.findMany({ where: { supplierOrderId: shipment.supplierOrderId,
          id: { in: shipment.items.map(item => item.supplierOrderItemId) } } });
        await assertShipmentLotsUsable(tx, shipment.supplierOrder.supplierOrganizationId, items);
      }
      const now = new Date();
      const changed = await tx.shipment.updateMany({
        where: { id: shipmentId, version: input.version, status: shipment.status },
        data: {
          status: input.status,
          trackingNumber: input.trackingNumber,
          carrierName: input.carrierName,
          failureReason: input.failureReason,
          proofOfDelivery: input.proofOfDelivery === undefined ? undefined : input.proofOfDelivery === null ? Prisma.JsonNull : input.proofOfDelivery as Prisma.InputJsonValue,
          dispatchedAt: input.status === "DISPATCHED" ? now : undefined,
          deliveredAt: input.status === "DELIVERED" ? now : undefined,
          version: { increment: 1 },
        },
      });
      if (changed.count !== 1) throw new ConflictException("Shipment was changed by another request");
      if (input.status === "DELIVERED") {
        for (const item of shipment.items) await tx.shipmentItem.update({ where: { id: item.id }, data: { deliveredQuantity: deliveredById.get(item.id) ?? item.quantity } });
      } else {
        for (const [id, deliveredQuantity] of deliveredById) await tx.shipmentItem.update({ where: { id }, data: { deliveredQuantity } });
      }
      await tx.supplierOrder.update({ where: { id: shipment.supplierOrderId }, data: {
        status: await refreshFulfillmentStatus(tx, shipment.supplierOrderId), version: { increment: 1 },
      } });
      const updated = await tx.shipment.findUniqueOrThrow({ where: { id: shipmentId }, include: { items: { include: { supplierOrderItem: true } }, fulfillmentSteps: { orderBy: { sequence: "asc" } }, warehouse: true } });
      await tx.auditLog.create({ data: { ...context, action: "shipment.status_changed", entityType: "Shipment", entityId: shipment.id, before: { status: shipment.status, version: shipment.version }, after: { status: updated.status, version: updated.version, supplierOrderId: shipment.supplierOrderId, trackingNumber: updated.trackingNumber } } });
      await tx.outboxEvent.create({ data: { aggregateType: "Shipment", aggregateId: shipment.id, eventType: "ShipmentStatusChanged", payload: { shipmentId: shipment.id, shipmentNumber: updated.shipmentNumber, supplierOrderId: shipment.supplierOrderId, orderNumber: shipment.supplierOrder.orderNumber, supplierOrganizationId: shipment.supplierOrder.supplierOrganizationId, buyerOrganizationId: shipment.supplierOrder.buyerOrganizationId, previousStatus: shipment.status, status: updated.status, trackingNumber: updated.trackingNumber, carrierName: updated.carrierName } } });
      return updated;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }).catch((error: unknown) => {
      if (orderConfirmationConflict(error)) throw new ConflictException("Заказ изменился. Обновите страницу и повторите действие.");
      throw error;
    });
  }

  async transitionFulfillmentStep(stepId: string, input: TransitionFulfillmentStepInput, context: SupplierActorContext) {
    const step = await this.prisma.fulfillmentStep.findUnique({ where: { id: stepId }, include: { shipment: { include: { supplierOrder: true, fulfillmentSteps: true } } } });
    if (!step) throw new NotFoundException("Fulfillment step not found");
    await this.requireOrder(step.shipment.supplierOrderId, context);
    if (step.shipment.supplierOrder.supplierOrganizationId !== context.organizationId && !(await this.isOperator(context.organizationId))) throw new ForbiddenException("Only the supplier or operator can transition fulfillment");
    if (!canTransitionFulfillment(step.status, input.status)) throw new ConflictException(`Fulfillment step cannot transition from ${step.status} to ${input.status}`);
    if (["IN_PROGRESS", "COMPLETED"].includes(input.status) && step.shipment.fulfillmentSteps.some((candidate) => candidate.sequence < step.sequence && !["COMPLETED", "CANCELLED"].includes(candidate.status))) throw new ConflictException("Previous fulfillment steps must be completed first");
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "SupplierOrder" WHERE id = ${step.shipment.supplierOrderId}::uuid FOR UPDATE`;
      const current = await tx.fulfillmentStep.findUniqueOrThrow({ where: { id: stepId }, include: { shipment: { include: { items: true, supplierOrder: { include: { items: true } }, fulfillmentSteps: true } } } });
      if (isPlatformaTestShipment(current.shipment.supplierOrder, current.shipment)) throw new ConflictException("Статус доставки Platforma обновляет тестовый перевозчик.");
      if (current.shipment.items.some(item => item.resupplyQuantity.gt(0))) throw new ConflictException("Этап исходной отгрузки закрыт с недостачей; используйте допоставку.");
      if (current.status !== step.status || !canTransitionFulfillment(current.status, input.status)) throw new ConflictException("Fulfillment step changed; refresh the order");
      if (current.shipment.supplierOrder.transferCorrectionId && !current.shipment.dispatchedAt) throw new ConflictException("Оплата на повторной проверке");
      if (!shipmentCovered(current.shipment.supplierOrder, current.shipment) || ["CANCELLED", "REJECTED", "RETURN_DISPUTE"].includes(current.shipment.supplierOrder.status) || ["CANCELLED", "RETURNED"].includes(current.shipment.status)) throw new ConflictException("Fulfillment is no longer available");
      if (["DELIVERY", "PICKUP"].includes(current.type) && input.status === "COMPLETED") throw new ConflictException("Получение товара подтверждает клиника");
      if (["IN_PROGRESS", "COMPLETED"].includes(input.status) && current.shipment.fulfillmentSteps.some(candidate => candidate.sequence < current.sequence && !["COMPLETED", "CANCELLED"].includes(candidate.status))) throw new ConflictException("Previous fulfillment steps must be completed first");
      const now = new Date();
      const updated = await tx.fulfillmentStep.update({
        where: { id: stepId },
        data: {
          status: input.status,
          notes: input.notes,
          metadata: input.metadata === undefined ? undefined : input.metadata === null ? Prisma.JsonNull : input.metadata as Prisma.InputJsonValue,
          scheduledAt: input.status === "SCHEDULED" && !step.scheduledAt ? now : undefined,
          startedAt: input.status === "IN_PROGRESS" ? now : undefined,
          completedAt: input.status === "COMPLETED" ? now : undefined,
        },
      });
      await tx.auditLog.create({ data: { ...context, action: "fulfillment.status_changed", entityType: "FulfillmentStep", entityId: step.id, before: { status: step.status }, after: { status: updated.status } } });
      await tx.outboxEvent.create({ data: { aggregateType: "Shipment", aggregateId: step.shipmentId, eventType: "FulfillmentStepChanged", payload: { shipmentId: step.shipmentId, fulfillmentStepId: step.id, type: step.type, status: updated.status } } });
      const pending = await tx.fulfillmentStep.count({ where: { shipmentId: step.shipmentId, status: { notIn: ["COMPLETED", "CANCELLED"] } } });
      if (!pending && current.shipment.items.length && current.shipment.items.every(item => item.deliveredQuantity.eq(item.quantity)))
        await tx.shipment.update({ where: { id: step.shipmentId }, data: { status: "DELIVERED", version: { increment: 1 } } });
      await tx.supplierOrder.update({ where: { id: step.shipment.supplierOrderId }, data: { status: await refreshFulfillmentStatus(tx, step.shipment.supplierOrderId), version: { increment: 1 } } });
      return updated;
    });
  }
}
