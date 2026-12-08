import { describe, it, expect, vi } from "vitest";
import { loadConfirmationStock, confirmationStockWarning, confirmationExceedsStock } from "./order-confirmation-stock";
import type { ConfirmableOrder } from "./order-confirmation-model";
const order: ConfirmableOrder = { id: "order", orderNumber: "SO", currency: "KZT", subtotalAmountMinor: "100", items: [{ id: "item", offerId: "offer", warehouseId: "warehouse", quantity: "2", unitPriceMinor: "50", offer: { productVariant: { product: { canonicalName: "Материал" } } } }] };
function fixture() {
  const balance = { id: "balance", warehouse: { name: "Основной" }, quantityAvailable: "0", freshnessStatus: "FRESH", freshnessExpiresAt: null };
  const future = new Date(Date.now() + 60_000).toISOString();
  const api = { workspaceInventory: vi.fn().mockResolvedValue({ items: [balance], nextCursor: null }), workspaceReservations: vi.fn().mockResolvedValue({ items: [{ quantity: "2", expiresAt: future, order: { id: "order" } }], nextCursor: null }) };
  return { api, balance, future };
}
describe("confirmation stock", () => {
  it("does not call zero free stock a shortage when this order has its own reservation", async () => {
    const { api } = fixture(); const stock = await loadConfirmationStock(api, order);
    expect(stock.item).toMatchObject({ free: 0, reserved: 2, requested: 2 });
    expect(confirmationStockWarning(stock.item)).toBeNull();
    expect(api.workspaceInventory).toHaveBeenCalledWith({ offerId: "offer", warehouseId: "warehouse", limit: 100 });
  });
  it("excludes another order and expired holds, including across pages", async () => {
    const { api, future } = fixture();
    api.workspaceReservations.mockResolvedValueOnce({ items: [{ quantity: "10", expiresAt: future, order: { id: "other" } }], nextCursor: "next" }).mockResolvedValueOnce({ items: [{ quantity: "2", expiresAt: "2020-01-01T00:00:00Z", order: { id: "order" } }], nextCursor: null });
    const stock = await loadConfirmationStock(api, order);
    expect(stock.item?.reserved).toBe(0);
    expect(confirmationStockWarning(stock.item)).toBe("Недостаточно товара для заказа");
    expect(api.workspaceReservations).toHaveBeenCalledTimes(2);
  });
  it("groups identical offer and warehouse lines instead of counting the same stock twice", async () => {
    const { api } = fixture();
    const stock = await loadConfirmationStock(api, { ...order, items: [...order.items, { ...order.items[0]!, id: "second" }] });
    expect(stock.item?.requested).toBe(4); expect(api.workspaceInventory).toHaveBeenCalledTimes(1);
    expect(confirmationStockWarning(stock.item)).toBe("Недостаточно товара для заказа");
  });
  it("distinguishes missing and stale stock from zero", async () => {
    const { api, balance } = fixture(); balance.freshnessStatus = "STALE";
    expect(confirmationStockWarning((await loadConfirmationStock(api, order)).item)).toBe("Данные об остатке устарели");
    api.workspaceInventory.mockResolvedValue({ items: [], nextCursor: null });
    expect(confirmationStockWarning((await loadConfirmationStock(api, order)).item)).toBe("Наличие не проверено");
  });
  it("propagates unavailable data so the form preserves input and offers retry", async () => {
    const { api } = fixture(); api.workspaceReservations.mockRejectedValue(new Error("offline"));
    await expect(loadConfirmationStock(api, order)).rejects.toThrow("offline");
  });
  it("blocks a known shortage and allows a reduced decision", async () => {
    const { api, future } = fixture();
    api.workspaceReservations.mockResolvedValue({ items: [{ quantity: "1", expiresAt: future, order: { id: "order" } }], nextCursor: null });
    const stock = await loadConfirmationStock(api, order);
    expect(confirmationExceedsStock(order, { item: { acceptedQuantity: "2", reason: "" } }, stock)).toBe(true);
    expect(confirmationExceedsStock(order, { item: { acceptedQuantity: "1", reason: "Недостаточно" } }, stock)).toBe(false);
  });
});
