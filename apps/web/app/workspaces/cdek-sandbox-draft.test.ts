import { describe, expect, it } from "vitest";
import { cdekDraftKey, emptyCdekDraft, readCdekDraft, writeCdekDraft } from "./cdek-sandbox-draft";

describe("CDEK tab draft", () => {
  it("restores incomplete input, cities, tariff and point choices without a payable quote", () => {
    const value = emptyCdekDraft();
    value.from = { query: "Алматы", city: { code: 4756, city: "Алматы", region: "" } };
    value.parcels[0]!.weight = "0";
    value.parcels.push({ id: "second", weight: "", length: "-1", width: "20", height: "10" });
    value.tariff = "136"; value.points = { from: "ALM1", to: "KAR1" };
    expect(readCdekDraft(writeCdekDraft(value, 1000), 2000)).toEqual(value);
    expect(readCdekDraft(writeCdekDraft(value), Date.now())).not.toHaveProperty("quote");
  });
  it("isolates each organization, session and order", () => {
    expect(new Set([cdekDraftKey("a","b","c"), cdekDraftKey("other","b","c"), cdekDraftKey("a","other","c"), cdekDraftKey("a","b","other")]).size).toBe(4);
    expect(cdekDraftKey("a:b","c","d")).not.toBe(cdekDraftKey("a","b:c","d"));
  });
  it("ignores corrupt, oversized, future and expired cached data", () => {
    expect(readCdekDraft("invalid")).toBeNull();
    expect(readCdekDraft("x".repeat(30_001))).toBeNull();
    expect(readCdekDraft(writeCdekDraft(emptyCdekDraft(), 1000), 999)).toBeNull();
    expect(readCdekDraft(writeCdekDraft(emptyCdekDraft(), 1000), 1000 + 8 * 3_600_000)).toBeNull();
    expect(readCdekDraft(JSON.stringify({ version: 2, savedAt: 1000, draft: emptyCdekDraft() }), 1001)).toBeNull();
  });
  it("rejects more than twenty parcels and duplicate identities", () => {
    const value = emptyCdekDraft();
    value.parcels.push({ ...value.parcels[0]! });
    expect(() => writeCdekDraft(value)).toThrow();
    value.parcels = Array.from({length: 21}, (_, i) => ({ ...value.parcels[0]!, id: String(i) }));
    expect(() => writeCdekDraft(value)).toThrow();
  });
});
