import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { OrderWorkflowResponse } from "@marketplace/schemas";
vi.mock("./actions", () => ({ DmButton: "button" }));
vi.mock("./controls", () => ({ DmField: "fieldset", DmInput: "input" }));
vi.mock("./primitives", () => ({ Section: "section" }));
import { OrderShipmentReceipts } from "./order-shipment-receipt";
type Shipment = NonNullable<OrderWorkflowResponse["order"]["shipments"]>[number];
describe("receipt quantity guard", () => {
  it.each<[Shipment["status"], string]>([["DISPATCHED", "Выдано"], ["PARTIALLY_DELIVERED", "Получено частично"], ["DELIVERED", "Получено"]])(
    "shows pickup progress without carrier metadata (%s)", (status, label) => {
      const timestamp = "2026-12-03T10:00:00Z";
      const shipment: Shipment = {
        id: "shipment", supplierOrderId: "order", warehouseId: "warehouse",
        shipmentNumber: "S1", method: "PICKUP", status, pickup: true,
        trackingNumber: null, carrierName: null, deliveryWindowStart: null,
        deliveryWindowEnd: null, recipientName: "Клиника", recipientPhone: null,
        dispatchedAt: timestamp, deliveredAt: status === "DELIVERED" ? timestamp : null,
        failureReason: null, version: 1, items: [], fulfillmentSteps: [],
        createdAt: timestamp, updatedAt: timestamp,
      };
      const html = renderToStaticMarkup(<OrderShipmentReceipts shipments={[shipment]} busy={false} onReceive={vi.fn()} />);
      expect(html).toContain(`Самовывоз · ${label}`);
      expect(html).not.toContain("Перевозчик");
      expect(html).not.toContain("Трек");
    },
  );
  it.each([["0","100",false],["100","100",false],["200","200",false],["201","200",true],["-1","100",true],["3","2",true]])("checks received %s against shipped %s", (received, shipped, disabled) => {
    const shipment = {id:"shipment",shipmentNumber:"S1",status:"DISPATCHED",items:[{id:"item",quantity:shipped,deliveredQuantity:received}]} as Shipment;
    const html = renderToStaticMarkup(<OrderShipmentReceipts shipments={[shipment]} busy={false} onReceive={vi.fn()}/>);
    expect(/<button[^>]*disabled/.test(html)).toBe(disabled);
  });
});
