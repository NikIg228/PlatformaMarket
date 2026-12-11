import { describe, expect, it } from "vitest";
import { prepareResupplyDocumentSchema, resupplyDocumentsResponseSchema } from "./resupply-document";
describe("working resupply document commands", () => {
  const input = { kind: "TRANSFER", expectedOrderVersion: 1, expectedShipmentVersion: 1, expectedExceptionVersion: 1, expectedResupplyVersion: 1, idempotencyKey: "draft-request-1" };
  it("accepts version-bound preparation and rejects injected quantities or sign flags", () => {
    expect(prepareResupplyDocumentSchema.safeParse(input).success).toBe(true);
    for (const value of [{ ...input, quantity: "10" }, { ...input, signed: true }, { ...input, expectedResupplyVersion: 0 }, { ...input, kind: "INVOICE" }])
      expect(prepareResupplyDocumentSchema.safeParse(value).success).toBe(false);
  });
  it("accepts typed archive blockers and keeps compatibility with readiness-only responses", () => {
    const archive = resupplyDocumentsResponseSchema.shape.archive;
    expect(archive.parse({ ready: false })).toEqual({ ready: false });
    expect(archive.parse({ ready: false, blockers: ["SETTLEMENT_DRAFT"] })).toEqual({ ready: false, blockers: ["SETTLEMENT_DRAFT"] });
    expect(archive.safeParse({ ready: false, blockers: ["INTERNAL_FILE_PATH"] }).success).toBe(false);
  });
});
