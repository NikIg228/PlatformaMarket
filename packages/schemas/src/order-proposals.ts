import { z } from "zod";
import { orderDecisionQuantityTextSchema } from "./order-quantity.js";
import { offerVatInputSchema, vatPriceSnapshotSchema } from "./vat";
import { orderDecisionReasonCodeSchema } from "./commands/order-commands.js";

const minor = z.string().regex(/^(0|[1-9]\d{0,19})$/);
const quantity = z.string().regex(/^(0|[1-9]\d{0,11})(\.\d{1,6})?$/);
const text = z.string().trim().min(1).max(2000);

export const orderProposalLineSchema = z.object({
  lineId: z.uuid(),
  sourceItemId: z.uuid().nullable(),
  offerId: z.uuid(),
  warehouseId: z.uuid(),
  quantity,
  unitPriceMinor: minor,
  giftForLineId: z.uuid().nullable(),
  reasonCode: orderDecisionReasonCodeSchema.optional(),
  priceTerms: z.string().trim().max(2000),
  readyAt: z.iso.datetime(),
}).strict();

export const orderProposalParcelSchema = z.object({
  weightGrams: z.number().int().positive().max(1_000_000_000),
  lengthMm: z.number().int().positive().max(100_000),
  widthMm: z.number().int().positive().max(100_000),
  heightMm: z.number().int().positive().max(100_000),
}).strict();

const shipment = {
  origin: text,
  destination: text,
  service: text,
  additionalServices: z.array(text).max(30),
  parcels: z.array(orderProposalParcelSchema).min(1).max(100),
  readyAt: z.iso.datetime(),
};

const supplierDeliveryScheduleSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("ONE") }).strict(),
  z.object({ kind: z.literal("TWO"), firstAmountMinor: minor, secondAmountMinor: minor, secondReadyAt: z.iso.datetime(),
    first: z.array(z.object({ lineId: z.uuid(), quantity }).strict()).min(1).max(500) }).strict(),
]);

// Carrier guarantees are server-owned evidence. A supplier can reference one,
// but cannot assert its verified status, amount or validity through this input.
export const orderProposalDeliveryInputSchema = z.discriminatedUnion("method", [
  z.object({ method: z.literal("PICKUP"), address: text, readyAt: z.iso.datetime() }).strict(),
  z.object({ method: z.literal("SUPPLIER"), ...shipment, amountMinor: minor, terms: text, validUntil: z.iso.datetime(), tax: offerVatInputSchema.optional(),
    schedule: supplierDeliveryScheduleSchema.optional() }).strict(),
  z.object({ method: z.literal("PLATFORMA"), ...shipment, quoteId: z.uuid() }).strict(),
]);

export const orderProposalDraftSchema = z.object({
  lines: z.array(orderProposalLineSchema).min(1).max(500),
  delivery: orderProposalDeliveryInputSchema,
  terms: z.string().trim().max(4000),
}).strict().superRefine((value, ctx) => {
  const ids = new Set<string>();
  const sources = new Set<string>();
  for (const [index, line] of value.lines.entries()) {
    if (ids.has(line.lineId)) ctx.addIssue({ code: "custom", path: ["lines", index, "lineId"], message: "Duplicate line" });
    ids.add(line.lineId);
    if (line.sourceItemId && sources.has(line.sourceItemId)) ctx.addIssue({ code: "custom", path: ["lines", index, "sourceItemId"], message: "Duplicate source item" });
    if (line.sourceItemId) sources.add(line.sourceItemId);
    if (line.giftForLineId) {
      const parent = value.lines.find(candidate => candidate.lineId === line.giftForLineId);
      if (!parent || parent.giftForLineId || parent.lineId === line.lineId || !/[1-9]/.test(parent.quantity))
        ctx.addIssue({ code: "custom", path: ["lines", index, "giftForLineId"], message: "Gift requires an active non-gift line" });
      if (line.unitPriceMinor !== "0") ctx.addIssue({ code: "custom", path: ["lines", index, "unitPriceMinor"], message: "Gift must be free" });
    }
  }
  if (!value.lines.some(line => /[1-9]/.test(line.quantity) && !line.giftForLineId))
    ctx.addIssue({ code: "custom", path: ["lines"], message: "Use order cancellation when no goods remain" });
  if (value.delivery.method === "SUPPLIER" && value.delivery.schedule) {
    const message = supplierDeliveryScheduleIssue(value.lines, value.delivery);
    if (message) ctx.addIssue({ code: "custom", path: ["delivery", "schedule"], message });
  }
});

const quantityScale = 1_000_000n;
function quantityUnits(value: string) {
  const [whole, fraction = ""] = value.split(".");
  return BigInt(whole) * quantityScale + BigInt(fraction.padEnd(6, "0"));
}

function quantityFromUnits(value: bigint) {
  const fraction = (value % quantityScale).toString().padStart(6, "0").replace(/0+$/, "");
  return `${value / quantityScale}${fraction ? `.${fraction}` : ""}`;
}

type ProposalLine = z.infer<typeof orderProposalLineSchema>;
type SupplierDelivery = Extract<z.infer<typeof orderProposalDeliveryInputSchema>, { method: "SUPPLIER" }>;

export const platformaTestTariffSchema = z.object({ provider: z.enum(["YANDEX", "CDEK", "JANAPOST"]),
  schedule: supplierDeliveryScheduleSchema, mode: z.literal("TEST") }).strict();

function supplierDeliveryScheduleIssue(lines: ProposalLine[], delivery: SupplierDelivery): string | null {
  const schedule = delivery.schedule!;
  const positive = lines.filter(line => /[1-9]/.test(line.quantity));
  if (schedule.kind === "ONE")
    return new Set(positive.map(line => line.warehouseId)).size !== 1 ? "Выезд должен относиться к одному складу." : null;
  if (Date.parse(schedule.secondReadyAt) < Date.parse(delivery.readyAt)) return "Второй выезд должен быть не раньше первого.";
  if (![delivery.amountMinor, schedule.firstAmountMinor, schedule.secondAmountMinor].every(amount => minor.safeParse(amount).success) ||
      BigInt(schedule.firstAmountMinor) + BigInt(schedule.secondAmountMinor) !== BigInt(delivery.amountMinor)) return "Укажите окончательную стоимость каждого выезда.";
  const first = new Map(schedule.first.map(line => [line.lineId, line.quantity]));
  if (first.size !== schedule.first.length || [...first].some(([id, count]) => {
    const line = positive.find(item => item.lineId === id);
    return !line || !quantity.safeParse(count).success || !/[1-9]/.test(count) || !quantity.safeParse(line.quantity).success || quantityUnits(count) > quantityUnits(line.quantity);
  })) return "Проверьте количество каждой позиции на первый выезд.";
  if (positive.some(line => !quantity.safeParse(line.quantity).success && first.has(line.lineId))) return "Проверьте количество позиций.";
  const inFirst = positive.filter(line => first.has(line.lineId));
  const inSecond = positive.filter(line => !first.has(line.lineId) || quantityUnits(first.get(line.lineId)!) < quantityUnits(line.quantity));
  if (!inFirst.some(line => line.unitPriceMinor !== "0") || !inSecond.some(line => line.unitPriceMinor !== "0")) return "Распределите товары между обоими выездами.";
  if ([inFirst, inSecond].some(trip => new Set(trip.map(line => line.warehouseId)).size !== 1)) return "Каждый выезд должен относиться к одному складу.";
  for (const gift of positive.filter(line => line.giftForLineId)) {
    const parent = positive.find(line => line.lineId === gift.giftForLineId);
    if (!parent || inFirst.includes(gift) !== inFirst.includes(parent) || inSecond.includes(gift) !== inSecond.includes(parent) ||
        (inFirst.includes(gift) && inSecond.includes(gift))) return "Товар и связанный подарок должны ехать вместе.";
  }
  return null;
}

const command = { expectedVersion: z.number().int().positive(), idempotencyKey: z.uuid() };
export const orderProposalCommandSchema = z.discriminatedUnion("action", [
  z.object({ ...command, action: z.literal("PUBLISH"), proposal: orderProposalDraftSchema.superRefine((draft, ctx) => {
    draft.lines.forEach((line, index) => {
      if (!line.giftForLineId && !orderDecisionQuantityTextSchema.safeParse(line.quantity).success)
        ctx.addIssue({code: "custom", path: ["lines", index, "quantity"], message: "Количество должно быть от 0 до 100"});
    });
  }), reason: text }).strict(),
  z.object({ ...command, action: z.literal("ACCEPT"), proposalId: z.uuid() }).strict(),
  z.object({ ...command, action: z.literal("DISCUSS"), proposalId: z.uuid(), comment: text }).strict(),
  z.object({ ...command, action: z.literal("KEEP_DELIVERY_PLAN"), proposalId: z.uuid() }).strict(),
  z.object({ ...command, action: z.literal("REQUEST_CHANGE"), comment: text }).strict(),
  z.object({ ...command, action: z.literal("WITHDRAW_REQUEST"), requestId: z.uuid() }).strict(),
  z.object({ ...command, action: z.literal("CONFIRM_UNCHANGED") }).strict(),
]);

export const orderProposalMoneySchema = z.object({
  currency: z.string().regex(/^[A-Z]{3}$/),
  goodsAmountMinor: minor,
  deliveryAmountMinor: minor,
  totalAmountMinor: minor,
  deliveryRecipient: z.enum(["NONE", "SUPPLIER", "PLATFORMA"]),
}).strict().superRefine((value, ctx) => {
  if (![value.goodsAmountMinor, value.deliveryAmountMinor, value.totalAmountMinor].every(amount => /^(0|[1-9]\d{0,19})$/.test(amount))) return;
  if (BigInt(value.goodsAmountMinor) + BigInt(value.deliveryAmountMinor) !== BigInt(value.totalAmountMinor))
    ctx.addIssue({ code: "custom", path: ["totalAmountMinor"], message: "Total must equal goods plus delivery" });
  if (value.deliveryRecipient === "NONE" && value.deliveryAmountMinor !== "0")
    ctx.addIssue({ code: "custom", path: ["deliveryAmountMinor"], message: "Delivery payment requires a recipient" });
});

export type OrderProposalDraft = z.infer<typeof orderProposalDraftSchema>;
export type OrderProposalCommand = z.infer<typeof orderProposalCommandSchema>;
export type OrderProposalMoney = z.infer<typeof orderProposalMoneySchema>;

export const orderProposalSnapshotSchema = z.object({
  proposal: orderProposalDraftSchema,
  money: orderProposalMoneySchema,
  deliveryValidUntil: z.iso.datetime().nullable(),
  deliveryGuaranteeReference: z.string().min(1).nullable(),
  deliveryTax: vatPriceSnapshotSchema.nullable().default(null),
  lineTaxes: z.record(z.uuid(), vatPriceSnapshotSchema.nullable()).default({}),
  lineNames: z.record(z.uuid(), z.string()).default({}),
  platformaTariff: platformaTestTariffSchema.optional(),
}).strict().superRefine((value, ctx) => {
  const delivery = value.proposal.delivery;
  const recipient = delivery.method === "PICKUP" ? "NONE" : delivery.method;
  if (recipient !== value.money.deliveryRecipient)
    ctx.addIssue({ code: "custom", path: ["money", "deliveryRecipient"], message: "Recipient must match the agreed delivery method" });
  if (delivery.method === "SUPPLIER" && (delivery.amountMinor !== value.money.deliveryAmountMinor || delivery.validUntil !== value.deliveryValidUntil))
    ctx.addIssue({ code: "custom", path: ["money", "deliveryAmountMinor"], message: "Delivery amount and validity must match supplier terms" });
  if (delivery.method === "PLATFORMA" && (!value.deliveryValidUntil || !value.deliveryGuaranteeReference))
    ctx.addIssue({ code: "custom", path: ["deliveryGuaranteeReference"], message: "Carrier delivery requires server-verified final-price evidence" });
  if (value.platformaTariff) {
    if (delivery.method !== "PLATFORMA" || !value.deliveryValidUntil || value.platformaTariff.schedule.kind !== "TWO") {
      ctx.addIssue({ code: "custom", path: ["platformaTariff"], message: "Гарантия должна покрывать обе партии доставки Platforma." });
    } else {
      const message = supplierDeliveryScheduleIssue(value.proposal.lines, { ...delivery, method: "SUPPLIER", schedule: value.platformaTariff.schedule,
        amountMinor: value.money.deliveryAmountMinor, terms: "", validUntil: value.deliveryValidUntil });
      if (message) ctx.addIssue({ code: "custom", path: ["platformaTariff"], message });
    }
  }
});

export function agreedPickupAddress(snapshot: unknown): string | null {
  const parsed = orderProposalSnapshotSchema.safeParse(snapshot);
  const delivery = parsed.success ? parsed.data.proposal.delivery : null;
  return delivery?.method === "PICKUP" ? delivery.address : null;
}

export const orderProposalBaselineSchema = z.object({
  agreed: orderProposalSnapshotSchema.nullable(),
  goodsAmountMinor: minor,
  lines: z.array(z.object({
    itemId: z.uuid(), offerId: z.uuid(), warehouseId: z.uuid(), name: z.string(),
    quantity, unitPriceMinor: minor, giftForItemId: z.uuid().nullable(),
  }).strict()),
}).strict();

export const orderProposalViewSchema = z.object({
  id: z.uuid(), sequence: z.number().int().positive(),
  baseVersion: z.number().int().positive(), publishedVersion: z.number().int().positive(),
  status: z.enum(["PENDING", "ACCEPTED", "DISCUSSED", "SUPERSEDED", "EXPIRED", "CANCELLED"]),
  reason: text, proposedById: z.uuid(),
  issuedAt: z.iso.datetime(), expiresAt: z.iso.datetime(),
  decidedAt: z.iso.datetime().nullable(), decidedById: z.uuid().nullable(),
  previous: orderProposalBaselineSchema, snapshot: orderProposalSnapshotSchema,
}).strict();

export const orderChangeRequestViewSchema = z.object({
  id: z.uuid(), requestedById: z.uuid(), comment: text,
  status: z.enum(["OPEN", "WITHDRAWN", "ANSWERED", "CANCELLED"]),
  createdAt: z.iso.datetime(), closedAt: z.iso.datetime().nullable(),
}).strict();

export const orderProposalsResponseSchema = z.object({
  orderId: z.uuid(), version: z.number().int().positive(),
  state: z.enum(["NONE", "PENDING", "REVIEW_REQUIRED", "AGREED"]),
  agreed: orderProposalSnapshotSchema.nullable(),
  proposals: z.array(orderProposalViewSchema), requests: z.array(orderChangeRequestViewSchema),
  canPublish: z.boolean(), canAccept: z.boolean(), canRequestChange: z.boolean(),
  paymentBlockedReason: z.string().nullable(), serverNow: z.iso.datetime(),
}).strict();

export const orderProposalResultSchema = z.object({
  orderId: z.uuid(), version: z.number().int().positive(), eventId: z.uuid(),
  proposalId: z.uuid().nullable(), requestId: z.uuid().nullable(),
}).strict();

export type OrderProposalSnapshot = z.infer<typeof orderProposalSnapshotSchema>;
export type OrderProposalView = z.infer<typeof orderProposalViewSchema>;
export type OrderProposalsResponse = z.infer<typeof orderProposalsResponseSchema>;
export type OrderProposalResult = z.infer<typeof orderProposalResultSchema>;

/** Quantities and minor units stay exact and the two trip totals equal the accepted order. */
export function supplierDeliveryTrips({ proposal, money, lineNames }: OrderProposalSnapshot) {
  if (proposal.delivery.method !== "SUPPLIER" || !proposal.delivery.schedule) return [];
  return deliveryTrips({ proposal, money, lineNames }, proposal.delivery.schedule);
}

export function platformaDeliveryTrips(snapshot: OrderProposalSnapshot) {
  return snapshot.proposal.delivery.method === "PLATFORMA" && snapshot.platformaTariff
    ? deliveryTrips(snapshot, snapshot.platformaTariff.schedule) : [];
}

function deliveryTrips({ proposal, money, lineNames }: Pick<OrderProposalSnapshot, "proposal" | "money" | "lineNames">, schedule: z.infer<typeof supplierDeliveryScheduleSchema>) {
  const { delivery, lines } = proposal;
  if (delivery.method === "PICKUP") return [];
  const first = new Map(schedule.kind === "TWO" ? schedule.first.map(line => [line.lineId, line.quantity]) : []);
  let firstGoods = 0n;
  const travelLines = lines.filter(line => /[1-9]/.test(line.quantity)).map(line => {
    const full = quantityUnits(line.quantity);
    const count = schedule.kind === "ONE" ? full : quantityUnits(first.get(line.lineId) ?? "0");
    const lineTotal = (BigInt(line.unitPriceMinor) * full + quantityScale / 2n) / quantityScale;
    const firstAmount = (lineTotal * count * 2n + full) / (full * 2n);
    firstGoods += firstAmount;
    return { itemId: line.sourceItemId ?? line.lineId, name: lineNames[line.lineId] || "Товар", warehouseId: line.warehouseId,
      first: quantityFromUnits(count), second: quantityFromUnits(full - count), firstAmountMinor: firstAmount.toString() };
  });
  const trip = (number: 1 | 2, readyAt: string, goods: bigint, fee: string) => ({
    number, readyAt, destination: delivery.destination, goodsAmountMinor: goods.toString(), deliveryAmountMinor: fee,
    totalAmountMinor: (goods + BigInt(fee)).toString(), items: travelLines.flatMap(line => {
      const count = number === 1 ? line.first : line.second;
      return count === "0" ? [] : [{ itemId: line.itemId, name: line.name, warehouseId: line.warehouseId, quantity: count, firstAmountMinor: line.firstAmountMinor }];
    }),
  });
  if (schedule.kind === "ONE") return [trip(1, delivery.readyAt, firstGoods, money.deliveryAmountMinor)];
  return [trip(1, delivery.readyAt, firstGoods, schedule.firstAmountMinor), trip(2, schedule.secondReadyAt, BigInt(money.goodsAmountMinor) - firstGoods, schedule.secondAmountMinor)];
}
