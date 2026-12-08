import { describe, expect, it } from "vitest";
import { supplierWarehouseListSchema } from "./offer-editor";
describe("warehouse display contract", () => {
  it("preserves location fields returned by the warehouse list", () => {
    const row = { id: "11111111-1111-4111-8111-111111111111", name: "Склад", status: "ACTIVE", code: "MAIN", cityId: "22222222-2222-4222-8222-222222222222", addressLine: "Адрес склада" };
    expect(supplierWarehouseListSchema.parse([row])).toEqual([row]);
  });
  it("accepts existing minimal consumers and nullable location", () => {
    const row = { id: "11111111-1111-4111-8111-111111111111", name: "Склад", status: "ACTIVE" };
    expect(supplierWarehouseListSchema.parse([row])).toEqual([row]);
    expect(supplierWarehouseListSchema.parse([{ ...row, cityId: null, addressLine: null }])[0].cityId).toBeNull();
  });
});
