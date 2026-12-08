import type { OrderCardPaymentInput } from "@marketplace/schemas";
import type { MarketplaceApiClient } from "../index";

export async function orderPaymentOptions(client: MarketplaceApiClient, id: string, signal?: AbortSignal) {
  const { orderPaymentOptionsSchema } = await import("@marketplace/schemas");
  return orderPaymentOptionsSchema.parse(await client.get<unknown>(`/supplier-orders/${encodeURIComponent(id)}/payment-options`, { signal }));
}
export async function startOrderCardPayment(client: MarketplaceApiClient, id: string, input: OrderCardPaymentInput) {
  const { orderCardPaymentResultSchema } = await import("@marketplace/schemas");
  return orderCardPaymentResultSchema.parse(await client.post<unknown>(`/supplier-orders/${encodeURIComponent(id)}/card-payment`, input));
}
