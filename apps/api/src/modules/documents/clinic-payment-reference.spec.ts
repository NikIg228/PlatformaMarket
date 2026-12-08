import { expect, it } from "vitest";
import { operationalReferenceError } from "./document-reference-graph";
it("keeps per-order payment documents bound to their clinic order", () => {
  const intent = { id: "payment", buyerOrganizationId: "clinic", checkoutId: null, allocations: [{ recipientOrganizationId: "supplier", supplierOrderId: "order" }] };
  const order = { id: "order", buyerOrganizationId: "clinic", supplierOrganizationId: "supplier", checkoutId: "checkout" };
  const input = { ownerOrganizationId: "clinic", supplierOrderId: "order", paymentIntentId: "payment", checkoutId: "checkout" };
  expect(operationalReferenceError(input, { paymentIntent: intent, supplierOrder: order })).toBeNull();
  expect(operationalReferenceError({ ...input, supplierOrderId: "other" }, { paymentIntent: intent, supplierOrder: order })).toContain("does not include");
  expect(operationalReferenceError({ ...input, ownerOrganizationId: "stranger" }, { paymentIntent: intent, supplierOrder: order })).toContain("not a party");
  expect(operationalReferenceError({ ownerOrganizationId: "clinic", checkoutId: "unrelated" }, { paymentIntent: intent })).toContain("requires its supplier order");
});
