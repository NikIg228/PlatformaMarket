/** Maximum selectable sale units in a supplier offer, owner decision 31.10.2026. */
import { MAX_ORDER_QUANTITY, parseOrderQuantity, boundedQuantityInput } from "@marketplace/schemas";
export const MAX_SUPPLIER_QUANTITY = MAX_ORDER_QUANTITY;
type QuantityOffer = { minimumOrderQuantity?: string; orderIncrement?: string };

export function clampQuantityInput(value: string) {
  return Number(value) > MAX_SUPPLIER_QUANTITY ? String(MAX_SUPPLIER_QUANTITY) : boundedQuantityInput(value);
}

export function quantityRules(offer: QuantityOffer) {
  return { min: Number(offer.minimumOrderQuantity ?? 1), step: Number(offer.orderIncrement ?? 1) };
}
export function initialQuantity(offer: QuantityOffer) {
  return clampQuantityInput(String(quantityRules(offer).min));
}
export function validQuantity(value: string, offer: QuantityOffer) {
  const n = parseOrderQuantity(value);
  const { min, step } = quantityRules(offer);
  return n !== null && n >= min && step > 0
    && Math.abs((n - min) / step - Math.round((n - min) / step)) < 1e-9;
}
