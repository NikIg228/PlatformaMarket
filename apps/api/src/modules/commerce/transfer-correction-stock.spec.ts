import { describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";
import { handedAmounts } from "./transfer-correction-stock";
import { manualPaymentSummary } from "./manual-payment-rules";
const d = (n: number) => new Prisma.Decimal(n);
const order = { subtotalAmountMinor: d(10000000), deliveryAmountMinor: d(0), deliveryRecipient: "SUPPLIER",
  items: [{ id: "line", acceptedQuantity: d(10), totalPriceMinor: d(10000000) }] } as unknown as Parameters<typeof handedAmounts>[0];
describe("П12", () => {
  it.each([[0,0,0,100000],[6,0,60000,40000],[6,60000,0,40000],[8,60000,20000,20000],[10,0,100000,0],[10,60000,40000,0]])(
    "handed %i actual %i", (qty, paid, debt, rest) => {
      const shipment = { dispatchedAt: null, resupplyDiscrepancyId: null, status: "READY", items: [{ supplierOrderItemId:"line", quantity:d(qty) }] };
      const { amounts } = handedAmounts(order, qty ? [shipment, { ...shipment, status: "DISPATCHED" }] : [shipment], BigInt(paid)*100n);
      expect(amounts).toMatchObject({debtMinor:String(BigInt(debt)*100n), unshippedMinor:String(BigInt(rest)*100n)});
    });
  it("preserves the original and uses zero instead of the previous confirmation", () => {
    const original = { status:"CONFIRMED", amountMinor:"123", receivedAmountMinor:"112", correctedAmountMinor:"0" };
    expect(manualPaymentSummary("123", [original, { status:"CONFIRMED", amountMinor:"10" }]).remainingAmountMinor).toBe("113");
    expect(manualPaymentSummary("123", [original]).status).toBe("UNREPORTED");
    expect(original.receivedAmountMinor).toBe("112");
  });
});
