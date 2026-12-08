import { describe, expect, it } from "vitest";
import { orderQuantitySchema, orderDecisionQuantitySchema, parseOrderQuantity, boundedQuantityInput, parseFulfillmentQuantity, orderLineQuantityLimit } from "./order-quantity";
import { addCartItemSchema, updateCartItemSchema } from "./commands/cart-commands";
import { createPurchaseDraftSchema } from "./purchase-draft";
import { confirmSupplierOrderSchema } from "./commands/order-commands";
import { orderWorkflowCommandSchema } from "./order-workflow";
import { createRefundSchema } from "./commands/payments";
import { createShipmentSchema } from "./commands/delivery";
const id = "27171aca-87e6-42ec-9b63-110dfb83a286";
describe("order quantity contract", () => {
  it.each([0.000001, 0.5, 1, 99.999999, 100])("accepts boundary %s", quantity => {
    expect(orderQuantitySchema.safeParse(quantity).success).toBe(true);
    expect(addCartItemSchema.safeParse({ offerId:id,quantity }).success).toBe(true);
    expect(updateCartItemSchema.safeParse({expectedVersion:1,quantity}).success).toBe(true);
    expect(createPurchaseDraftSchema.safeParse({requestId:id,offerId:id,quantity}).success).toBe(true);
  });
  it.each([0,-1,100.000001,101,1e20,Infinity,NaN,0.0000001])("rejects invalid purchase %s", quantity => {
    expect(orderQuantitySchema.safeParse(quantity).success).toBe(false);
    expect(addCartItemSchema.safeParse({offerId:id,quantity}).success).toBe(false);
    expect(updateCartItemSchema.safeParse({expectedVersion:1,quantity}).success).toBe(false);
    expect(createPurchaseDraftSchema.safeParse({requestId:id,offerId:id,quantity}).success).toBe(false);
  });
  it("retains zero only for decisions and checks receipt/reduction commands", () => {
    expect(orderDecisionQuantitySchema.parse(0)).toBe(0);
    for (const quantity of [0,100,200]) {
      expect(confirmSupplierOrderSchema.safeParse({decisions:[{itemId:id,acceptedQuantity:quantity}]}).success).toBe(true);
      expect(orderWorkflowCommandSchema.safeParse({expectedVersion:1,idempotencyKey:id,action:"RECEIVE_SHIPMENT",shipmentId:id,items:[{shipmentItemId:id,deliveredQuantity:String(quantity)}]}).success).toBe(true);
      expect(orderWorkflowCommandSchema.safeParse({expectedVersion:1,idempotencyKey:id,action:"PROPOSE_PAYMENT_REDUCTION",reason:"Тест",items:[{itemId:id,acceptedQuantity:String(quantity)}]}).success).toBe(true);
    }
  });
  it.each(["", " ", "1e2", "Infinity", "NaN", "-1", "101", "100.000001", "1.0000001", "9999999999999999999999"])("rejects text %s", value => expect(parseOrderQuantity(value)).toBeNull());
  it("supports decimal comma and does not truncate a pasted quantity into a valid one", () => {
    expect(parseOrderQuantity("0,5")).toBe(0.5);
    expect(parseOrderQuantity("100")).toBe(100);
    expect(boundedQuantityInput("100.00000099", "2")).toBe("2");
  });
  it("preserves calculated gifts in fulfillment, bounded by the agreed line", () => {
    expect(orderLineQuantityLimit("200", null)).toBe(100);
    expect(orderLineQuantityLimit("200", id)).toBe(200);
    expect(parseFulfillmentQuantity("200", 200)).toBe(200);
    expect(parseFulfillmentQuantity("201", 200)).toBeNull();
    expect(parseFulfillmentQuantity("-1", 200)).toBeNull();
    expect(createRefundSchema.safeParse({amountMinor:100,supplierOrderItemId:id,quantity:200,reason:"Возврат",idempotencyKey:"quantity-boundary"}).success).toBe(true);
    expect(createShipmentSchema.shape.items.safeParse([{supplierOrderItemId:id,quantity:200}]).success).toBe(true);
  });
});
