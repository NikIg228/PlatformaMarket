import { describe, expect, it } from "vitest";
import { agreedPickupAddress, orderProposalCommandSchema, orderProposalDraftSchema, orderProposalMoneySchema, orderProposalSnapshotSchema } from "./order-proposals.js";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const line = { lineId: id(1), sourceItemId: id(2), offerId: id(3), warehouseId: id(4), quantity: "1.5", unitPriceMinor: "9007199254740993", giftForLineId: null, priceTerms: "", readyAt: "2026-11-18T09:00:00Z" };
const pickup = { method: "PICKUP", address: "Склад поставщика", readyAt: line.readyAt };
const draft = () => ({ lines: [{ ...line }], delivery: pickup, terms: "" });

describe("unpaid order proposal contract", () => {
  it("reads pickup only from the agreed snapshot, including snapshots without newer display fields", () => {
    const snapshot = { proposal: draft(), money: { currency: "KZT", goodsAmountMinor: "100", deliveryAmountMinor: "0", totalAmountMinor: "100", deliveryRecipient: "NONE" }, deliveryValidUntil: null, deliveryGuaranteeReference: null };
    expect(agreedPickupAddress(snapshot)).toBe(pickup.address);
    expect(agreedPickupAddress(null)).toBeNull();
    expect(agreedPickupAddress({ method: "PICKUP", address: pickup.address })).toBeNull();
  });
  it("retains the optional structured reduction reason and rejects unknown categories", () => {
    const withReason = (reasonCode: string) => ({ ...draft(), lines: [{ ...line, reasonCode }] });
    expect(orderProposalDraftSchema.parse(withReason("STOCK")).lines[0]).toMatchObject({ reasonCode: "STOCK" });
    expect(orderProposalDraftSchema.safeParse(withReason("UNKNOWN")).success).toBe(false);
    expect(orderProposalDraftSchema.parse(draft()).lines[0]).not.toHaveProperty("reasonCode");
  });
  it("caps newly published quantities while preserving readable historical snapshots", () => {
    const historical = {...draft(),lines:[{...line,quantity:"101"}]};
    expect(orderProposalDraftSchema.safeParse(historical).success).toBe(true);
    const command = {action:"PUBLISH",expectedVersion:1,idempotencyKey:id(9),reason:"Изменение",proposal:historical};
    expect(orderProposalCommandSchema.safeParse(command).success).toBe(false);
    expect(orderProposalCommandSchema.safeParse({...command,proposal:{...draft(),lines:[{...line,quantity:"100"}]}}).success).toBe(true);
    expect(orderProposalCommandSchema.safeParse({...command,proposal:{...draft(),lines:[line,{...line,lineId:id(10),sourceItemId:null,giftForLineId:line.lineId,quantity:"200",unitPriceMinor:"0"}]}}).success).toBe(true);
  });
  it("preserves exact monetary and fractional quantity strings", () => {
    const parsed = orderProposalDraftSchema.parse(draft());
    expect(parsed.lines[0].unitPriceMinor).toBe("9007199254740993");
    expect(parsed.lines[0].quantity).toBe("1.5");
  });
  it.each(["-1", "1e3", "NaN", "01", "0.0000001"])("rejects ambiguous quantity %s", quantity => {
    expect(orderProposalDraftSchema.safeParse({ ...draft(), lines: [{ ...line, quantity }] }).success).toBe(false);
  });
  it("requires a complete version-bound command, never a partial acceptance", () => {
    const accept = { action: "ACCEPT", proposalId: id(5), expectedVersion: 2, idempotencyKey: id(6) };
    expect(orderProposalCommandSchema.safeParse(accept).success).toBe(true);
    expect(orderProposalCommandSchema.safeParse({ ...accept, lineIds: [id(1)] }).success).toBe(false);
    expect(orderProposalCommandSchema.safeParse({ ...accept, expectedVersion: undefined }).success).toBe(false);
  });
  it("rejects repeated lines and duplicate source items", () => {
    expect(orderProposalDraftSchema.safeParse({ ...draft(), lines: [line, line] }).success).toBe(false);
    expect(orderProposalDraftSchema.safeParse({ ...draft(), lines: [line, { ...line, lineId: id(8) }] }).success).toBe(false);
  });
  it("requires gifts to remain free and bound to retained goods", () => {
    const gift = { ...line, lineId: id(7), sourceItemId: null, unitPriceMinor: "0", giftForLineId: line.lineId };
    expect(orderProposalDraftSchema.safeParse({ ...draft(), lines: [line, gift] }).success).toBe(true);
    expect(orderProposalDraftSchema.safeParse({ ...draft(), lines: [{ ...line, quantity: "0" }, gift] }).success).toBe(false);
    expect(orderProposalDraftSchema.safeParse({ ...draft(), lines: [line, { ...gift, unitPriceMinor: "1" }] }).success).toBe(false);
  });
  it("does not treat supplier assertions as carrier guarantees", () => {
    const delivery = { method: "PLATFORMA", origin: "Склад", destination: "Клиника", service: "Курьер", additionalServices: [], parcels: [{ weightGrams: 1000, lengthMm: 100, widthMm: 100, heightMm: 100 }], readyAt: line.readyAt, quoteId: id(9) };
    expect(orderProposalDraftSchema.safeParse({ ...draft(), delivery }).success).toBe(true);
    expect(orderProposalDraftSchema.safeParse({ ...draft(), delivery: { ...delivery, verified: true, amountMinor: "100" } }).success).toBe(false);
  });
  it("checks the complete monetary total without Number rounding", () => {
    const money = { currency: "KZT", goodsAmountMinor: "9007199254740993", deliveryAmountMinor: "7", totalAmountMinor: "9007199254741000", deliveryRecipient: "SUPPLIER" };
    expect(orderProposalMoneySchema.safeParse(money).success).toBe(true);
    expect(orderProposalMoneySchema.safeParse({ ...money, totalAmountMinor: "9007199254740999" }).success).toBe(false);
    expect(orderProposalMoneySchema.safeParse({ ...money, deliveryRecipient: "NONE" }).success).toBe(false);
    expect(orderProposalMoneySchema.safeParse({ ...money, goodsAmountMinor: "NaN" }).success).toBe(false);
  });
  it("rejects response snapshots that change the delivery recipient or omit carrier evidence", () => {
    const snapshot = { proposal: draft(), money: { currency: "KZT", goodsAmountMinor: "100", deliveryAmountMinor: "0", totalAmountMinor: "100", deliveryRecipient: "NONE" }, deliveryValidUntil: null, deliveryGuaranteeReference: null };
    expect(orderProposalSnapshotSchema.safeParse(snapshot).success).toBe(true);
    expect(orderProposalSnapshotSchema.safeParse({ ...snapshot, money: { ...snapshot.money, deliveryRecipient: "SUPPLIER" } }).success).toBe(false);
    const delivery = { method: "PLATFORMA", origin: "Склад", destination: "Клиника", service: "Курьер", additionalServices: [], parcels: [{ weightGrams: 1000, lengthMm: 100, widthMm: 100, heightMm: 100 }], readyAt: line.readyAt, quoteId: id(9) };
    expect(orderProposalSnapshotSchema.safeParse({ ...snapshot, proposal: { ...draft(), delivery }, money: { ...snapshot.money, deliveryRecipient: "PLATFORMA" } }).success).toBe(false);
  });
});
