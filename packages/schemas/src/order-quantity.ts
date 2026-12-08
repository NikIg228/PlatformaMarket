import { z } from "zod";

export const MAX_ORDER_QUANTITY = 100;
export const ORDER_QUANTITY_STEP = 0.000001;
export function orderLineQuantityLimit(quantity: string | number, giftForItemId?: string | null) {
  return giftForItemId ? Number(quantity) : Math.min(MAX_ORDER_QUANTITY, Number(quantity));
}
export const orderQuantitySchema = z.number().positive().max(MAX_ORDER_QUANTITY).multipleOf(ORDER_QUANTITY_STEP);
export const orderDecisionQuantitySchema = z.number().nonnegative().max(MAX_ORDER_QUANTITY).multipleOf(ORDER_QUANTITY_STEP);
export const orderDecisionQuantityTextSchema = z.string().regex(/^\d{1,3}(?:\.\d{1,6})?$/).refine(value => orderDecisionQuantitySchema.safeParse(Number(value)).success, "Количество должно быть от 0 до 100");
export const orderQuantityTextSchema = orderDecisionQuantityTextSchema.refine(value => Number(value) > 0, "Количество должно быть больше 0 и не более 100");

export function parseOrderQuantity(value: string, allowZero = false): number | null {
  const normalized = value.trim().replace(",", ".");
  const result = (allowZero ? orderDecisionQuantityTextSchema : orderQuantityTextSchema).safeParse(normalized);
  return result.success ? Number(result.data) : null;
}

/** Fulfillment includes calculated gifts; it is bounded by the agreed line. */
export function parseFulfillmentQuantity(value: string, maximum: string | number, allowZero = true): number | null {
  const normalized = value.trim().replace(",", ".");
  if (!/^\d{1,12}(?:\.\d{1,6})?$/.test(normalized)) return null;
  const quantity = Number(normalized);
  return Number.isFinite(quantity) && quantity >= (allowZero ? 0 : ORDER_QUANTITY_STEP) && quantity <= Number(maximum) ? quantity : null;
}

/** Limit typing/paste length without silently changing the requested quantity. */
export function boundedQuantityInput(value: string, previous = "", maxLength = 10) {
  return value.length <= maxLength ? value : previous;
}
