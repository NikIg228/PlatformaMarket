import type { MarketplaceApiClient } from "@marketplace/api-client";
import { confirmationQuantity, type ConfirmableOrder, type ConfirmationDraft } from "./order-confirmation-model";

export type ConfirmationStock = { free: number; reserved: number; fresh: boolean; warehouse: string; expiresAt: string | null; requested: number };
export type ConfirmationStocks = Record<string, ConfirmationStock | null>;
type StockApi = Pick<MarketplaceApiClient, "workspaceInventory" | "workspaceReservations">;

/** Balance quantities already exclude reservations; own holds must not be subtracted twice. */
export async function loadConfirmationStock(api: StockApi, order: ConfirmableOrder): Promise<ConfirmationStocks> {
  const groups = new Map<string, typeof order.items>();
  for (const item of order.items) {
    const key = `${item.offerId}:${item.warehouseId}`;
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  const result: ConfirmationStocks = {};
  // Bound request concurrency without fetching an entire supplier catalogue.
  const queue = [...groups.values()];
  await Promise.all(Array.from({ length: Math.min(4, queue.length) }, async () => {
    while (queue.length) {
      const items = queue.shift()!;
      const item = items[0]!;
      if (!item.offerId || !item.warehouseId) { for (const row of items) result[row.id] = null; continue; }
      const page = await api.workspaceInventory({ offerId: item.offerId, warehouseId: item.warehouseId, limit: 100 });
      if (page.items.length !== 1 || page.nextCursor) { for (const row of items) result[row.id] = null; continue; }
      const balance = page.items[0]!;
      let cursor: string | undefined, reserved = 0;
      const deadlines: string[] = [];
      const visited = new Set<string>();
      do {
        const reservations = await api.workspaceReservations(balance.id, { limit: 100, cursor });
        for (const reservation of reservations.items) if (reservation.order?.id === order.id && Date.parse(reservation.expiresAt) > Date.now()) {
          reserved += Number(reservation.quantity); deadlines.push(reservation.expiresAt);
        }
        cursor = reservations.nextCursor ?? undefined;
        if (cursor && visited.has(cursor)) throw new Error("Не удалось проверить все резервы заказа");
        if (cursor) visited.add(cursor);
      } while (cursor);
      const stock = { free: Number(balance.quantityAvailable), reserved, warehouse: balance.warehouse.name,
        fresh: balance.freshnessStatus === "FRESH" && (!balance.freshnessExpiresAt || Date.parse(balance.freshnessExpiresAt) > Date.now()),
        expiresAt: deadlines.sort()[0] ?? null, requested: items.reduce((sum, row) => sum + Number(row.quantity), 0) };
      for (const row of items) result[row.id] = stock;
    }
  }));
  return result;
}

export function confirmationStockWarning(stock: ConfirmationStock | null | undefined) {
  if (!stock) return "Наличие не проверено";
  if (!stock.fresh) return "Данные об остатке устарели";
  if (stock.free + stock.reserved < stock.requested) return "Недостаточно товара для заказа";
  if (stock.reserved < stock.requested) return "Резерв заказа требует проверки";
  return null;
}

export function confirmationExceedsStock(order: ConfirmableOrder, draft: ConfirmationDraft, stocks: ConfirmationStocks) {
  const groups = new Map<ConfirmationStock, number>();
  for (const item of order.items) {
    const stock = stocks[item.id];
    const quantity = confirmationQuantity(draft[item.id]?.acceptedQuantity, item.quantity, item.giftForItemId);
    if (stock && quantity !== null) groups.set(stock, (groups.get(stock) ?? 0) + quantity);
  }
  return [...groups].some(([stock, quantity]) => stock.fresh && quantity > stock.free + stock.reserved);
}
