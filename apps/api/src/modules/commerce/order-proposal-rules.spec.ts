import { describe, expect, it } from "vitest";
import type { OrderProposalDraft } from "@marketplace/schemas";
import { assertProposalActive, assertProposalUnpaid, proposalFingerprint, proposalMoney, proposalReminderDue } from "./order-proposal-rules";

const draft: OrderProposalDraft = { lines: [{ lineId: "line", sourceItemId: "item", offerId: "offer", warehouseId: "warehouse", quantity: "1.5", unitPriceMinor: "9007199254740993", giftForLineId: null, priceTerms: "", readyAt: "2026-11-18T09:00:00Z" }], delivery: { method: "PICKUP", address: "Склад", readyAt: "2026-11-18T09:00:00Z" }, terms: "" };
const issuedAt = new Date("2026-11-17T06:00:00Z");
const expiresAt = new Date("2026-11-18T06:00:00Z");
const proposal = { id: "p", status: "PENDING", issuedAt, expiresAt, remindedAt: null };

describe("proposal invariants", () => {
  it("rounds each goods line with the existing minor-unit rule without Number", () => {
    expect(proposalMoney(draft, "KZT").goodsAmountMinor).toBe("13510798882111490");
  });
  it("does not manufacture a free carrier delivery", () => {
    const platforma = { ...draft, delivery: { method: "PLATFORMA", quoteId: "quote", origin: "Склад", destination: "Клиника", service: "Курьер", parcels: [], additionalServices: [], readyAt: draft.lines[0].readyAt } } as OrderProposalDraft;
    expect(() => proposalMoney(platforma, "KZT")).toThrow(/не подтверждена/);
    expect(proposalMoney(platforma, "KZT", "3100").totalAmountMinor).toBe("13510798882114590");
  });
  it("rejects overflow instead of rounding or clipping it", () => {
    expect(() => proposalMoney({ ...draft, lines: [{ ...draft.lines[0], unitPriceMinor: "99999999999999999999", quantity: "2" }] }, "KZT")).toThrow(/диапазона/);
  });
  it("normalizes quantity formatting for unchanged/no-op detection", () => {
    expect(proposalFingerprint(draft)).toBe(proposalFingerprint({ ...draft, lines: [{ ...draft.lines[0], quantity: "1.500000" }] }));
  });
  it("rejects exact expiry, replaced and previously accepted versions", () => {
    expect(() => assertProposalActive(proposal, "p", new Date(expiresAt.getTime() - 1))).not.toThrow();
    expect(() => assertProposalActive(proposal, "p", expiresAt)).toThrow();
    expect(() => assertProposalActive(proposal, "new", issuedAt)).toThrow();
    expect(() => assertProposalActive({ ...proposal, status: "ACCEPTED" }, "p", issuedAt)).toThrow();
  });
  it("delays a night reminder without extending the 24-hour deadline", () => {
    expect(proposalReminderDue(proposal, new Date("2026-11-17T18:00:00Z"))).toBe(false);
    expect(proposalReminderDue(proposal, new Date("2026-11-18T04:00:00Z"))).toBe(true);
    expect(proposalReminderDue(proposal, expiresAt)).toBe(false);
    expect(proposalReminderDue({ ...proposal, remindedAt: issuedAt }, new Date("2026-11-18T04:00:00Z"))).toBe(false);
  });
  it.each(["ACCEPTED", "DISCUSSED", "SUPERSEDED", "EXPIRED"])("does not remind about %s proposals", status => {
    expect(proposalReminderDue({ ...proposal, status }, new Date("2026-11-18T04:00:00Z"))).toBe(false);
  });
  it("keeps pending/unknown money and shipment facts outside unpaid amendments", () => {
    const order = { status: "CONFIRMED", paymentStatus: "UNPAID", paymentAllocation: null, transferClaims: [], shipments: [] };
    expect(() => assertProposalUnpaid(order, null)).not.toThrow();
    for (const changed of [{ ...order, paymentStatus: "PROCESSING" }, { ...order, paymentAllocation: {} }, { ...order, transferClaims: [{}] }, { ...order, shipments: [{}] }])
      expect(() => assertProposalUnpaid(changed, null)).toThrow();
    expect(() => assertProposalUnpaid(order, { status: "UNKNOWN" })).toThrow();
  });
});
