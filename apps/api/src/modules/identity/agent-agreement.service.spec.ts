import { PDFDocument } from "pdf-lib";
import { describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { AgentAgreementService, prepareAgreementPdf } from "./agent-agreement.service";

describe("Agent agreement signing original", () => {
  it("binds the PDF to an individual preparation while preserving its pages and edition metadata", async () => {
    const source = await PDFDocument.create();
    source.addPage([512, 740]);
    source.setTitle("Agreement revision 1");
    source.setKeywords(["edition-1"]);
    const bytes = await source.save();
    const a = await prepareAgreementPdf(bytes, "preparation-a");
    const b = await prepareAgreementPdf(bytes, "preparation-b");
    const prepared = await PDFDocument.load(a);
    expect(a).not.toEqual(b);
    expect(prepared.getPage(0).getSize()).toEqual({ width: 512, height: 740 });
    expect(prepared.getTitle()).toBe("Agreement revision 1");
    expect(prepared.getKeywords()).toContain("edition-1");
    expect(prepared.getKeywords()).toContain("preparation-a");
  });

  it("rejects an unreadable edition instead of signing replacement bytes", async () => {
    await expect(prepareAgreementPdf(Buffer.from("%PDF-not a document"), "test")).rejects.toThrow("Не удалось подготовить PDF договора");
  });
});

it("returns the committed status when a matching replay overtakes a pending read", async () => {
  const cms = Buffer.from([1, 2, 3]);
  const signedAt = new Date("2026-12-04T15:00:00Z");
  const db = { agentAgreementAcceptance: { findUnique: vi.fn().mockResolvedValue({ id: "prepared", authSessionId: "session",
    cmsSha256: createHash("sha256").update(cms).digest("hex"), signedAt }) } } as unknown as ConstructorParameters<typeof AgentAgreementService>[0];
  const verify = vi.fn();
  const verifier = { verify } as unknown as ConstructorParameters<typeof AgentAgreementService>[1];
  const crypto = {} as ConstructorParameters<typeof AgentAgreementService>[2];
  const service = new AgentAgreementService(db, verifier, crypto);
  vi.spyOn(service, "read").mockResolvedValue({ status: "AWAITING_SIGNATURE", version: 1, title: "Agreement",
    effectiveFrom: "2026-12-04T12:00:00Z", signingAvailable: true, preparation: null });
  const actor = { userId: "agent", sessionId: "session" };
  await expect(service.sign(actor, { expectedAccountId: "agent", version: 1, preparationId: "prepared", cmsBase64: cms.toString("base64") }))
    .resolves.toMatchObject({ status: "SIGNED", signatureId: "prepared", signedAt: signedAt.toISOString() });
  expect(verify).not.toHaveBeenCalled();
});
