import { afterEach, describe, expect, it, vi } from "vitest";
import { ResupplyDocumentService } from "./resupply-document.service";
import { DocumentsService } from "./documents.service";
import { resupplyDocumentFixture, rdId as id } from "./resupply-document.test-fixture";
afterEach(() => vi.unstubAllEnvs());
const context = { actorId: id(91), organizationId: id(1) };
const input = { kind: "TRANSFER" as const, expectedOrderVersion: 2, expectedShipmentVersion: 3, expectedExceptionVersion: 4, expectedResupplyVersion: 2, idempotencyKey: "draft-request-one" };
function setup() {
  const claim = resupplyDocumentFixture(), docs: any[] = [];
  const db: any = { $queryRaw: vi.fn(), supplierOrder: { findFirst: vi.fn(async () => claim.supplierOrder) },
    orderDiscrepancy: { findFirst: vi.fn(async () => claim), count: vi.fn(async () => 0) },
    user: { findUniqueOrThrow: vi.fn(async () => ({ displayName: "Сотрудник" })) },
    document: { findFirst: vi.fn(async ({ where }: any) => docs.filter(d => where.storageKey ? d.storageKey === where.storageKey :
      typeof where.externalId === "string" ? d.externalId === where.externalId : where.id ? d.id === where.id : d.documentNumber === where.documentNumber).at(-1) ?? null),
      findMany: vi.fn(async () => docs), create: vi.fn(async ({ data }: any) => { docs.push(data); return data; }) },
    auditLog: { create: vi.fn() }, outboxEvent: { create: vi.fn() } };
  db.$transaction = vi.fn(async (run: any) => { const before = docs.length; try { return await run(db); } catch (e) { docs.splice(before); throw e; } });
  const access = { hasAll: vi.fn(async () => true) }, renderer = { render: vi.fn(async () => Buffer.from("draft PDF")) },
    storage = { put: vi.fn(), delete: vi.fn(), get: vi.fn(async () => Buffer.from("draft PDF")) };
  return { claim, docs, db, access, renderer, storage, service: new ResupplyDocumentService(db, access as never, renderer as never, storage as never) };
}
describe("resupply working draft service", () => {
  it("persists one immutable snapshot on replay, exposes both parties and preserves operational state", async () => {
    const f = setup(), before = JSON.stringify(f.claim);
    const first = await f.service.prepare(id(10), id(2), input, context);
    expect(await f.service.prepare(id(10), id(2), input, context)).toEqual(first);
    expect(f.db.document.create).toHaveBeenCalledTimes(1); expect(f.storage.put).toHaveBeenCalledTimes(1);
    expect(f.docs[0]).toMatchObject({ status: "DRAFT", kind: "OTHER", requiredSignatureCount: 2 });
    expect(f.docs[0].participants.create).toContainEqual({ organizationId: id(20), role: "RECIPIENT" });
    expect(JSON.stringify(f.claim)).toBe(before);
    expect((await f.service.list(id(10), id(2), { ...context, organizationId: id(20) })).documents).toHaveLength(1);
    await expect(f.service.prepare(id(10), id(2), { ...input, kind: "SETTLEMENT" }, context)).rejects.toThrow("Ключ повтора");
  });
  it("denies missing permission, buyer writes, foreign order and claim", async () => {
    const f = setup(); f.access.hasAll.mockResolvedValue(false);
    await expect(f.service.prepare(id(10), id(2), input, context)).rejects.toMatchObject({ status: 403 });
    expect(f.db.supplierOrder.findFirst).not.toHaveBeenCalled();
    f.access.hasAll.mockResolvedValue(true);
    await expect(f.service.prepare(id(10), id(2), input, { ...context, organizationId: id(20) })).rejects.toMatchObject({ status: 403 });
    f.db.supplierOrder.findFirst.mockResolvedValueOnce(null);
    await expect(f.service.list(id(10), id(2), context)).rejects.toMatchObject({ status: 404 });
    f.db.orderDiscrepancy.findFirst.mockResolvedValue(null);
    await expect(f.service.prepare(id(10), id(2), input, context)).rejects.toMatchObject({ status: 404 });
    expect(f.db.document.create).not.toHaveBeenCalled();
  });
  it("rejects stale versions and unresolved replacement statements", async () => {
    const f = setup();
    await expect(f.service.prepare(id(10), id(2), { ...input, expectedResupplyVersion: 1 }, context)).rejects.toThrow("изменились");
    f.db.orderDiscrepancy.count.mockResolvedValue(1);
    await expect(f.service.prepare(id(10), id(2), { ...input, kind: "SETTLEMENT" }, context)).rejects.toThrow("отдельное заявление");
    expect(f.storage.put).not.toHaveBeenCalled();
  });
  it("pins both drafts to the original waybill number, version and checksum", async () => {
    const f = setup(), source = { id: id(33), number: "WB-SHP-1", version: 2, checksum: "a".repeat(64) };
    Object.assign(f.claim.source!, { documentId: source.id, documentVersion: source.version, documentChecksum: source.checksum, documentNumber: source.number });
    f.docs.push({ id: source.id });
    const transfer = await f.service.prepare(id(10), id(2), input, context);
    const settlement = await f.service.prepare(id(10), id(2), { ...input, kind: "SETTLEMENT", idempotencyKey: "settlement-request-one" }, context);
    for (const draft of [transfer, settlement]) expect(draft.snapshot).toMatchObject({ sourceDocumentId: source.id, sourceDocumentNumber: source.number,
      sourceDocumentVersion: source.version, sourceDocumentChecksum: source.checksum });
    expect(f.db.document.findFirst).toHaveBeenCalledWith({ where: { id: source.id, shipmentId: id(5), supplierOrderId: id(10), kind: "WAYBILL",
      documentNumber: source.number, version: source.version, checksumSha256: source.checksum, immutableAt: { not: null },
      participants: { some: { organizationId: id(20) } } } });
    expect(f.renderer.render).toHaveBeenCalledWith("PDF", expect.any(String), "{{body}}", { body: expect.stringContaining(`Накладная: ${source.number}; версия ${source.version}; SHA-256 ${source.checksum}.`) });
  });
  it("rejects a source that no longer matches the submitted reference before writing a PDF", async () => {
    const f = setup();
    Object.assign(f.claim.source!, { documentId: id(33), documentVersion: 1, documentChecksum: "a".repeat(64), documentNumber: "WB-MISSING" });
    await expect(f.service.prepare(id(10), id(2), input, context)).rejects.toThrow("Исходная накладная недоступна");
    expect(f.storage.put).not.toHaveBeenCalled();
  });
  it("shows the missing archive prerequisites and enables the same selection once complete", async () => {
    vi.stubEnv("WAYBILL_TEST_SIGNING", "true");
    vi.stubEnv("OBJECT_STORAGE_DRIVER", "local");
    vi.stubEnv("DATABASE_URL", "postgresql://localhost:5432/dentmarket_audit_20260914?schema=public");
    const f = setup(), sourceId = id(33), checksumSha256 = "a".repeat(64);
    f.claim.supplierOrder.commerceDataset = "TEST";
    f.db.document.findMany.mockImplementation(async () => f.docs.filter(document => document.kind === "OTHER"));
    const read = () => f.service.list(id(10), id(2), context);
    expect((await read()).archive).toEqual({ ready: false, blockers: ["ORIGINAL_WAYBILL"] });
    const original = { id: sourceId, version: 1, checksumSha256, storageKey: "original.pdf", status: "GENERATED", signatures: [] as unknown[] };
    Object.assign(f.claim.source!, { documentId: sourceId, documentVersion: 1, documentChecksum: checksumSha256, documentNumber: "WB-1" });
    f.docs.push(original);
    expect((await read()).archive).toEqual({ ready: false, blockers: ["TRANSFER_DRAFT", "SETTLEMENT_DRAFT", "SUPPLIER_SIGNATURE"] });
    original.status = "PARTIALLY_SIGNED";
    original.signatures = [{ method: "MOCK", signedAt: new Date(), signerOrganizationId: context.organizationId,
      evidence: { mode: "TEST", documentVersion: 1, checksumSha256 } }];
    await f.service.prepare(id(10), id(2), input, context);
    expect((await read()).archive).toEqual({ ready: false, blockers: ["SETTLEMENT_DRAFT"] });
    await expect(f.service.downloadArchive(id(10), id(2), context)).rejects.toMatchObject({ status: 409 });
    await f.service.prepare(id(10), id(2), { ...input, kind: "SETTLEMENT", idempotencyKey: "settlement-request-one" }, context);
    expect((await read()).archive).toEqual({ ready: true, blockers: [] });
    f.db.orderDiscrepancy.count.mockResolvedValue(1);
    expect((await read()).archive).toEqual({ ready: false, blockers: ["RELATED_DISCREPANCY"] });
    expect(f.storage.get).not.toHaveBeenCalled();
  });
  it("rolls back a failed event and retries without a phantom document", async () => {
    const f = setup(); f.db.outboxEvent.create.mockRejectedValueOnce(new Error("outbox unavailable"));
    await expect(f.service.prepare(id(10), id(2), input, context)).rejects.toThrow("outbox unavailable");
    expect(f.docs).toHaveLength(0); expect(f.storage.delete).toHaveBeenCalledTimes(1);
    expect(await f.service.prepare(id(10), id(2), input, context)).toMatchObject({ version: 1, status: "PREVIEW" });
  });
  it("keeps prior bytes on new version and checks checksum on download", async () => {
    const f = setup(), first = await f.service.prepare(id(10), id(2), input, context), saved = JSON.stringify(f.docs[0]);
    const next = await f.service.prepare(id(10), id(2), { ...input, idempotencyKey: "new-draft-request" }, context);
    expect(next.version).toBe(2); expect(f.docs[1].previousVersionId).toBe(first.documentId);
    expect(JSON.stringify(f.docs[0])).toBe(saved);
    f.storage.get.mockResolvedValue(Buffer.from("corrupted"));
    await expect(f.service.download(id(10), id(2), first.documentId, context)).rejects.toThrow("целостности");
  });
  it("blocks generic regeneration, mock/EDS signing and local EDS signing", async () => {
    const s = new DocumentsService({} as never, {} as never, {} as never, {} as never, {} as never);
    vi.spyOn(s, "get").mockResolvedValue({ ownerOrganizationId: context.organizationId, externalId: "RESUPPLY_DOCUMENT_PREVIEW:test", status: "DRAFT" } as never);
    await expect(s.createVersion(id(3), { reason: "change", data: {} }, context)).rejects.toThrow("только из заявления");
    for (const method of ["MOCK", "EDS"] as const) await expect(s.createSignatureSession(id(3), { method, expiresInMinutes: 60 }, context)).rejects.toThrow("не утверждены");
    await expect(s.createLocalEdsSignatureSession(id(3), { method: "EDS", expiresInMinutes: 60 }, context)).rejects.toThrow("не утверждены");
  });
});
