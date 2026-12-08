import type { CartItemResponse, CartResponse } from "@marketplace/schemas";

export const catalogDeliveryMethods = ["PICKUP", "SUPPLIER", "CDEK", "YANDEX", "JANAPOST"] as const;
export type CatalogDeliveryMethod = typeof catalogDeliveryMethods[number];
export type CatalogDeliveryPreference = {
  method: CatalogDeliveryMethod;
  amount: string | null;
  demo: boolean;
  itemId: string;
  quantity: string;
  subtotal: string;
};

export function catalogDeliveryKey(organizationId: string, cartId: string) {
  return `catalog-delivery:${organizationId}:${cartId}`;
}

export function guestDeliveryChoice(offerId: string, method?: CatalogDeliveryMethod | null): CatalogDeliveryMethod | null {
  try {
    const key = `catalog-delivery-login:${offerId}`;
    if (method) {
      sessionStorage.setItem(key, method);
      return method;
    }
    if (method === null) sessionStorage.removeItem(key);
    const saved = sessionStorage.getItem(key);
    return catalogDeliveryMethods.find(value => value === saved) ?? null;
  } catch { return null; }
}

export function rememberCatalogDelivery(organizationId: string, item: CartItemResponse, preference: Omit<CatalogDeliveryPreference, "itemId" | "quantity" | "subtotal"> | null) {
  if (!preference) return;
  try {
    const key = catalogDeliveryKey(organizationId, item.cartId);
    sessionStorage.setItem(key, JSON.stringify({ ...preference, itemId: item.id, quantity: item.quantity, subtotal: item.totalPriceMinor }));
    const planKey = `delivery-plan:${organizationId}:${item.cartId}`;
    const plan = JSON.parse(sessionStorage.getItem(planKey) ?? "{}");
    sessionStorage.setItem(planKey, JSON.stringify({ ...plan, method: "", methods: {} }));
  } catch { /* The cart operation has already completed. */ }
}

export function readCatalogDelivery(organizationId: string, cart: Pick<CartResponse, "id" | "items">): CatalogDeliveryPreference | null {
  try {
    const saved: CatalogDeliveryPreference | null = JSON.parse(sessionStorage.getItem(catalogDeliveryKey(organizationId, cart.id)) ?? "null");
    if (!saved || !catalogDeliveryMethods.includes(saved.method) || (saved.demo && process.env.NODE_ENV !== "development")) return null;
    const item = cart.items.find(line => line.id === saved.itemId);
    if (!item) return null;
    const amount = cart.items.length === 1 && item.quantity === saved.quantity && item.totalPriceMinor === saved.subtotal
      && typeof saved.amount === "string" && /^\d+$/.test(saved.amount) ? saved.amount : null;
    return { ...saved, amount };
  } catch { return null; }
}
