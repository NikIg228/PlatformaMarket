import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ShipmentWaybillService } from "./shipment-waybill.service";
import { invoiceRequisites } from "./order-invoice.rules";
import { invoiceTestId as id, invoiceTestRevision } from "./order-invoice.test-fixture";
import { waybillTestShipment } from "./shipment-waybill.test-fixture";
vi.mock("./order-invoice.rules", async original => ({ ...await original<object>(), invoiceRequisites: vi.fn() }));
const context = { actorId: id(91), organizationId: id(20) };
const input = { expectedOrderVersion: 1, expectedShipmentVersion: 2, idempotencyKey: "prepare-batch-one" };
function setup() {
  const shipment = waybillTestShipment(), documents = new Map<string, any>(), signatures: any[] = []; let next = 100;
  const db: any = { $queryRaw: vi.fn(async () => []),
    shipment: { findFirst: vi.fn(async () => shipment), findFirstOrThrow: vi.fn(async () => shipment) },
    orderManualReturn: { count: vi.fn(async () => 0) },
    pickupDefectWait: { findUnique: vi.fn(async () => null) },
    document: {
      findFirst: vi.fn(async ({ where }: any) => {
        if (where.id) return documents.get(where.id);
        return [...documents.values()].filter(row => where.externalId ? where.externalId.in.includes(row.externalId) : row.documentNumber === where.documentNumber).at(-1) ?? null;
      }),
      findUniqueOrThrow: vi.fn(async ({ where }: any) => documents.get(where.id)),
      findMany: vi.fn(async ({ where }: any) => where.kind === "WAYBILL" ? [...documents.values()] : []),
      create: vi.fn(async ({ data }: any) => { const row = { id: id(next++), checksumSha256: null, immutableAt: null, signatures, ...data }; documents.set(row.id, row); return row; }),
      count: vi.fn(async ({ where }: any) => [...documents.values()].filter(row => row.version > where.version.gt).length),
      update: vi.fn(async ({ where, data }: any) => Object.assign(documents.get(where.id), data)),
      updateMany: vi.fn(async ({ where, data }: any) => { const row = documents.get(where.id); if (row && where.status.in.includes(row.status)) Object.assign(row, data); return { count: 1 }; }),
    }, documentSignature: { create: vi.fn(async ({ data }: any) => { const row = { id: id(next++), ...data }; signatures.push(row); return row; }) },
    organizationMembership: { findFirst: vi.fn(async () => ({ user: { displayName: "Подписант" } })) },
    user: { findUniqueOrThrow: vi.fn(async () => ({ displayName: "Поставщик" })) }, auditLog: { create: vi.fn() }, outboxEvent: { create: vi.fn() },
  };
  db.$transaction = vi.fn(async (run: any) => run(db));
  const renderer = { render: vi.fn(async (_snapshot: unknown, original?: boolean) => Buffer.from(original ? "test-original" : "waybill-preview")) };
  const storage = { put: vi.fn(), get: vi.fn(async () => Buffer.from("test-original")) }, access = { hasAll: vi.fn(async () => true) };
  return { db, shipment, documents, renderer, storage, access, service: new ShipmentWaybillService(db, access as never, renderer as never, storage as never) };
}
beforeEach(() => vi.mocked(invoiceRequisites).mockImplementation(async (_db, org) => ({ current: invoiceTestRevision(org === id(20) ? 1 : 2), issues: [] })));
afterEach(() => vi.unstubAllEnvs());

function enableTestSigning() {
  vi.stubEnv("NODE_ENV", "test");
  vi.stubEnv("WAYBILL_TEST_SIGNING", "true");
  vi.stubEnv("OBJECT_STORAGE_DRIVER", "local");
  vi.stubEnv("DATABASE_URL", "postgresql://fixture@127.0.0.1:5432/dentmarket_audit_20260914?schema=public");
}
describe("shipment waybill preparation", () => {
  it("reserves one draft on replay, uses batch amounts and never signs it", async () => {
    const f = setup(), first = await f.service.prepare(id(10), id(60), input, context);
    expect(await f.service.prepare(id(10), id(60), input, context)).toEqual(first);
    expect(first).toMatchObject({ status: "PREVIEW", version: 1, snapshot: { totalMinor: "5800", shipmentId: id(60) } });
    expect(f.db.document.create).toHaveBeenCalledTimes(1); expect(f.renderer.render).toHaveBeenCalledTimes(1);
    expect([...f.documents.values()][0]).toMatchObject({ status: "DRAFT", immutableAt: null, requiredSignatureCount: 2 });
    await expect(f.service.prepare(id(10), id(60), { ...input, expectedShipmentVersion: 3 }, context)).rejects.toThrow("Ключ повтора");
  });
  it("resumes the same version after storage failure", async () => {
    const f = setup(); f.storage.put.mockRejectedValueOnce(new Error("storage unavailable"));
    await expect(f.service.prepare(id(10), id(60), input, context)).rejects.toThrow("storage unavailable");
    expect([...f.documents.values()][0].status).toBe("FAILED");
    expect(await f.service.prepare(id(10), id(60), input, context)).toMatchObject({ status: "PREVIEW", version: 1 });
    expect(f.db.document.create).toHaveBeenCalledTimes(1);
  });
  it("denies missing permission and foreign shipments before any write", async () => {
    const f = setup(); f.access.hasAll.mockResolvedValue(false);
    await expect(f.service.prepare(id(10), id(60), input, context)).rejects.toMatchObject({ status: 403 });
    expect(f.db.shipment.findFirst).not.toHaveBeenCalled();
    f.access.hasAll.mockResolvedValue(true); f.db.shipment.findFirst.mockResolvedValue(null);
    await expect(f.service.prepare(id(10), id(60), input, context)).rejects.toMatchObject({ status: 404 });
    expect(f.db.document.create).not.toHaveBeenCalled();
  });
  it("rejects stale request versions and a replay after the shipment changes", async () => {
    const f = setup();
    await expect(f.service.prepare(id(10), id(60), { ...input, expectedOrderVersion: 9 }, context)).rejects.toThrow("изменились");
    const first = await f.service.prepare(id(10), id(60), input, context);
    f.shipment.version++;
    await expect(f.service.prepare(id(10), id(60), input, context)).rejects.toThrow("устарели");
    expect((await f.service.list(id(10), id(60), context)).waybills[0].status).toBe("STALE");
    const second = await f.service.prepare(id(10), id(60), { ...input, expectedShipmentVersion: 3, idempotencyKey: "prepare-new-version" }, context);
    expect(second.version).toBe(2); expect(second.documentId).not.toBe(first.documentId);
    expect(f.documents.get(second.documentId).previousVersionId).toBe(first.documentId);
  });
  it("rejects changed requisites and blocks missing confirmation without requiring a bank account", async () => {
    const f = setup();
    vi.mocked(invoiceRequisites).mockResolvedValue({ current: invoiceTestRevision(), issues: [{ party: "SUPPLIER", code: "BANK_ACCOUNT_REQUIRED", message: "Нет банковского счёта" }] });
    await f.service.prepare(id(10), id(60), input, context);
    vi.mocked(invoiceRequisites).mockResolvedValue({ current: { ...invoiceTestRevision(), version: 2 }, issues: [] });
    await expect(f.service.prepare(id(10), id(60), input, context)).rejects.toThrow("устарели");
    vi.mocked(invoiceRequisites).mockResolvedValue({ current: null, issues: [{ party: "BUYER", code: "UNCONFIRMED", message: "Подтвердите реквизиты" }] });
    await expect(f.service.prepare(id(10), id(60), { ...input, idempotencyKey: "new-missing-requisites" }, context)).rejects.toThrow("Подтвердите реквизиты");
  });

  it("issues the latest preview, binds separate signatures to its PDF and requires acceptance before the clinic signs", async () => {
    enableTestSigning();
    const f = setup();
    f.shipment.supplierOrder.commerceDataset = "TEST";
    const a = await f.service.prepare(id(10), id(60), input, context);
    const b = await f.service.prepare(id(10), id(60), { ...input, idempotencyKey: "prepare-batch-two" }, context);
    const command = (view: typeof a, action: "ISSUE" | "SIGN", actor = context) => f.service.testCommand(id(10), id(60), {
      action, documentId: view.documentId, version: view.version, checksum: view.checksum!,
    }, actor);
    const buyer = { actorId: id(92), organizationId: f.shipment.supplierOrder.buyerOrganizationId };
    await expect(command(a, "ISSUE")).rejects.toThrow("устарели");
    const original = await command(b, "ISSUE");
    expect((await command(b, "ISSUE")).documentId).toBe(original.documentId);
    expect(original.checksum).not.toBe(b.checksum);
    await expect(command(b, "SIGN")).rejects.toThrow("контрольную сумму");
    await expect(command(original, "SIGN", buyer)).rejects.toThrow("Подписание недоступно");
    f.storage.get.mockResolvedValueOnce(Buffer.from("changed PDF"));
    await expect(command(original, "SIGN")).rejects.toThrow("целостность PDF");
    expect((await command(original, "SIGN")).testSigning).toMatchObject({ supplierSigned: true, buyerSigned: false });
    await command(original, "SIGN");
    await expect(command(original, "SIGN", buyer)).rejects.toThrow("Подписание недоступно");
    f.shipment.status = "DELIVERED";
    f.shipment.items[0].deliveredQuantity = f.shipment.items[0].quantity;
    expect((await command(original, "SIGN", buyer)).testSigning).toMatchObject({ supplierSigned: true, buyerSigned: true });
    expect(f.db.documentSignature.create).toHaveBeenCalledTimes(2);
    expect(f.db.outboxEvent.create).toHaveBeenCalledTimes(3);
  });

  it("keeps the original unissued while a paid pickup defect is unresolved", async () => {
    enableTestSigning();
    const f = setup();
    f.shipment.supplierOrder.commerceDataset = "TEST";
    const preview = await f.service.prepare(id(10), id(60), input, context);
    f.db.orderManualReturn.count.mockResolvedValue(1);
    expect((await f.service.list(id(10), id(60), context)).canIssueTest).toBeUndefined();
    await expect(f.service.testCommand(id(10), id(60), { action: "ISSUE", documentId: preview.documentId,
      version: preview.version, checksum: preview.checksum! }, context)).rejects.toThrow("Выпуск приостановлен");
    expect(f.documents.get(preview.documentId).immutableAt).toBeNull();
    f.db.orderManualReturn.count.mockResolvedValue(0);
    f.db.pickupDefectWait.findUnique.mockResolvedValue({ status: "AWAITING_STOCK" });
    expect((await f.service.list(id(10), id(60), context)).canIssueTest).toBeUndefined();
    await expect(f.service.testCommand(id(10), id(60), { action: "ISSUE", documentId: preview.documentId,
      version: preview.version, checksum: preview.checksum! }, context)).rejects.toThrow("Выпуск приостановлен");
    f.db.pickupDefectWait.findUnique.mockResolvedValue({ status: "STOCK_SECURED" });
    expect((await f.service.list(id(10), id(60), context)).canIssueTest).toBe(true);
  });

  it.each(["working database", "production", "remote storage"])("keeps test issuance closed on %s", async scene => {
    enableTestSigning();
    if (scene === "working database") vi.stubEnv("DATABASE_URL", "postgresql://fixture@127.0.0.1:5432/marketplace?schema=public");
    if (scene === "production") vi.stubEnv("NODE_ENV", "production");
    if (scene === "remote storage") vi.stubEnv("OBJECT_STORAGE_DRIVER", "s3");
    const f = setup();
    f.shipment.supplierOrder.commerceDataset = "TEST";
    await expect(f.service.testCommand(id(10), id(60), { action: "ISSUE", documentId: id(99), version: 1, checksum: "a".repeat(64) }, context))
      .rejects.toMatchObject({ status: 404 });
    expect(f.db.document.update).not.toHaveBeenCalled();
  });
});
