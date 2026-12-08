import { parseOrderQuantity } from "@marketplace/schemas";
export function parseCartQuantity(value: string) {
  return parseOrderQuantity(value);
}
