import { ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { Prisma, type Document, type DocumentSignature } from "@prisma/client";
import { createHash } from "node:crypto";
import { cancellationHandoffHoldStatuses, pickupDefectWaitHoldStatuses, shipmentWaybillSnapshotSchema, type PrepareShipmentWaybillInput, type ShipmentWaybillSnapshot, type ShipmentWaybillTestCommand, type ShipmentWaybillView, type ShipmentWaybillsResponse } from "@marketplace/schemas";
import { PrismaService } from "../../platform/prisma/prisma.service";
import { ObjectStorageService } from "../../platform/storage/object-storage.service";
import { AccessControlService } from "../access-control/access-control.service";
import { membershipPermission } from "../access-control/access-mode";
import type { SupplierActorContext } from "../suppliers/supplier-access.service";
import { invoiceRequisites } from "./order-invoice.rules";
import { TEST_WAYBILL_ORIGINAL, WAYBILL_PREVIEW, testWaybillEnabled, waybillConflict, waybillIssues, waybillLines, waybillShipmentInclude, waybillSnapshot, type WaybillShipment } from "./shipment-waybill.rules";
import { WaybillRendererService } from "./waybill-renderer.service";

const hash = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const issuePermissions = ["shipment.manage", "document.issue"];

async function pickupDefectHoldsIssue(tx: Prisma.TransactionClient, orderId: string) {
  const wait = await tx.pickupDefectWait.findUnique({ where: { supplierOrderId: orderId }, select: { status: true } });
  return Boolean(wait && pickupDefectWaitHoldStatuses.includes(wait.status)) ||
    await tx.orderManualReturn.count({ where: { supplierOrderId: orderId, kind: "PICKUP_DEFECT", status: { in: cancellationHandoffHoldStatuses } } }) > 0;
}

function receivedExactly(shipment: WaybillShipment, snapshot: ShipmentWaybillSnapshot) {
  return shipment.status === "DELIVERED" && shipment.items.length === snapshot.lines.length && snapshot.lines.every(line => {
    const item = shipment.items.find(value => value.id === line.shipmentItemId && value.supplierOrderItemId === line.id);
    return item?.quantity.eq(line.quantity) && item.deliveredQuantity.eq(line.quantity);
  });
}

@Injectable()
export class ShipmentWaybillService {
  constructor(private readonly prisma: PrismaService, private readonly access: AccessControlService,
    private readonly renderer: WaybillRendererService, private readonly storage: ObjectStorageService) {}

  private async visible(orderId: string, shipmentId: string, context: SupplierActorContext) {
    if (!context.actorId || !context.organizationId || !await this.access.hasAll(context.actorId, context.organizationId, issuePermissions)) throw new ForbiddenException("Недостаточно прав для подготовки накладной");
    const shipment = await this.prisma.shipment.findFirst({ where: { id: shipmentId, supplierOrderId: orderId, supplierOrder: { supplierOrganizationId: context.organizationId } }, select: { id: true } });
    if (!shipment) throw new NotFoundException("Партия не найдена");
  }

  private async inputs(tx: Prisma.TransactionClient, shipment: WaybillShipment) {
    const order = shipment.supplierOrder;
    const supplier = await invoiceRequisites(tx, order.supplierOrganizationId, "SUPPLIER");
    const buyer = await invoiceRequisites(tx, order.buyerOrganizationId, "BUYER");
    // Bank details are a payment prerequisite, not a prerequisite for a goods waybill.
    const issues = [...supplier.issues, ...buyer.issues].filter(issue => issue.code !== "BANK_ACCOUNT_REQUIRED").map(issue => issue.message);
    issues.push(...waybillIssues(shipment));
    try { waybillLines(shipment); } catch (error) { if (error instanceof Error) issues.push(error.message); else throw error; }
    return { supplier: supplier.current, buyer: buyer.current, issues };
  }

  private async lock(tx: Prisma.TransactionClient, orderId: string, shipmentId: string, context: SupplierActorContext, allowBuyer = false) {
    // Same first lock as logistics transitions, so quantities/status cannot change during preparation.
    await tx.$queryRaw`SELECT id FROM "SupplierOrder" WHERE id = ${orderId}::uuid FOR UPDATE`;
    const party = { supplierOrganizationId: context.organizationId };
    const shipment = await tx.shipment.findFirst({ where: { id: shipmentId, supplierOrderId: orderId,
      supplierOrder: allowBuyer ? { OR: [party, { buyerOrganizationId: context.organizationId }] } : party }, include: waybillShipmentInclude });
    if (!shipment) throw new NotFoundException("Партия не найдена");
    for (const id of [shipment.supplierOrder.supplierOrganizationId, shipment.supplierOrder.buyerOrganizationId].sort()) {
      await tx.$queryRaw`SELECT id FROM "Organization" WHERE id = ${id}::uuid FOR UPDATE`;
      await tx.$queryRaw`SELECT "organizationId" FROM "OrganizationRequisites" WHERE "organizationId" = ${id}::uuid FOR UPDATE`;
    }
    return shipment;
  }

  private matches(saved: ShipmentWaybillSnapshot, shipment: WaybillShipment, data: Awaited<ReturnType<ShipmentWaybillService["inputs"]>>) {
    if (data.issues.length || !data.supplier || !data.buyer) return false;
    return JSON.stringify(saved) === JSON.stringify(waybillSnapshot(shipment, data.supplier, data.buyer, saved.version, saved.preparedBy, saved.date));
  }

  private view(document: Document, current: boolean): ShipmentWaybillView {
    return { documentId: document.id, number: document.documentNumber, version: document.version,
      status: document.externalId?.startsWith(TEST_WAYBILL_ORIGINAL) ? "TEST_ORIGINAL"
        : !current ? "STALE" : document.status === "FAILED" ? "FAILED" : document.status === "GENERATING" ? "GENERATING" : "PREVIEW",
      checksum: document.checksumSha256, snapshot: shipmentWaybillSnapshotSchema.parse(document.dataSnapshot) };
  }

  private testView(document: Document, shipment: WaybillShipment, signatures: DocumentSignature[], context: SupplierActorContext, maySign: boolean): ShipmentWaybillView {
    const view = this.view(document, true), order = shipment.supplierOrder;
    const signed = new Set(signatures.filter(signature => signature.method === "MOCK" && signature.status === "SIGNED" &&
      (signature.evidence as { checksumSha256?: string } | null)?.checksumSha256 === document.checksumSha256).map(signature => signature.signerOrganizationId));
    const supplierSigned = signed.has(order.supplierOrganizationId), buyerSigned = signed.has(order.buyerOrganizationId);
    const supplier = context.organizationId === order.supplierOrganizationId;
    const canSign = maySign && ["AWAITING_SIGNATURE", "PARTIALLY_SIGNED"].includes(document.status) &&
      (supplier ? !supplierSigned && ["PACKING", "READY"].includes(shipment.status)
        : supplierSigned && !buyerSigned && receivedExactly(shipment, view.snapshot));
    return { ...view, testSigning: { supplierSigned, buyerSigned, canSign } };
  }

  async list(orderId: string, shipmentId: string, context: SupplierActorContext): Promise<ShipmentWaybillsResponse> {
    if (!context.actorId || !context.organizationId) throw new ForbiddenException("Требуется активная организация");
    const canPrepare = await this.access.hasAll(context.actorId, context.organizationId, issuePermissions);
    const canView = await this.access.hasAll(context.actorId, context.organizationId, ["document.view"]);
    const testViewer = canView && testWaybillEnabled({ commerceDataset: "TEST" });
    if (!canPrepare && !testViewer) throw new ForbiddenException("Недостаточно прав для просмотра накладной");
    return this.prisma.$transaction(async tx => {
      const shipment = await tx.shipment.findFirst({ where: { id: shipmentId, supplierOrderId: orderId, supplierOrder: { OR: [
        ...(canPrepare ? [{ supplierOrganizationId: context.organizationId }] : []), ...(testViewer ? [{ buyerOrganizationId: context.organizationId }] : []),
      ] } }, include: waybillShipmentInclude });
      if (!shipment) throw new NotFoundException("Партия не найдена");
      const supplier = shipment.supplierOrder.supplierOrganizationId === context.organizationId;
      const test = testWaybillEnabled(shipment.supplierOrder);
      if (!supplier && !test) throw new ForbiddenException("Недостаточно прав для просмотра накладной");
      const maySign = test && canView && await this.access.hasAll(context.actorId, context.organizationId, ["document.sign"]);
      const data = supplier ? await this.inputs(tx, shipment) : null;
      const documents = supplier || test ? await tx.document.findMany({ where: { shipmentId, supplierOrderId: orderId,
        ownerOrganizationId: shipment.supplierOrder.supplierOrganizationId, kind: "WAYBILL", OR: [
          ...(supplier ? [{ externalId: { startsWith: WAYBILL_PREVIEW } }] : []), ...(test ? [{ externalId: { startsWith: TEST_WAYBILL_ORIGINAL } }] : []),
        ] }, orderBy: { version: "desc" }, include: { signatures: true } }) : [];
      const deliveryDocuments = supplier ? await tx.document.findMany({ where: { shipmentId, supplierOrderId: orderId, checkoutId: shipment.supplierOrder.checkoutId,
        ownerOrganizationId: context.organizationId, kind: "ACCOMPANYING_DOCUMENT", status: { notIn: ["FAILED", "SUPERSEDED", "ARCHIVED"] } }, select: { id: true, title: true, status: true } })
        : [];
      const hasOriginal = documents.some(document => document.externalId?.startsWith(TEST_WAYBILL_ORIGINAL));
      const mayIssueTest = test && supplier && !hasOriginal && !await pickupDefectHoldsIssue(tx, orderId);
      return { orderId, shipmentId, orderVersion: shipment.supplierOrder.version, shipmentVersion: shipment.version,
        canPrepare: Boolean(data && !hasOriginal && data.issues.length === 0), issues: hasOriginal ? [] : data?.issues ?? [], deliveryDocuments,
        ...(mayIssueTest ? { canIssueTest: true } : {}),
        waybills: documents.map(document => document.externalId?.startsWith(TEST_WAYBILL_ORIGINAL)
          ? this.testView(document, shipment, document.signatures, context, maySign)
          : this.view(document, Boolean(data && this.matches(shipmentWaybillSnapshotSchema.parse(document.dataSnapshot), shipment, data)))) };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  async testCommand(orderId: string, shipmentId: string, input: ShipmentWaybillTestCommand, context: SupplierActorContext) {
    const issue = input.action === "ISSUE";
    const required = issue ? issuePermissions : ["document.view", "document.sign"];
    if (!context.actorId || !context.organizationId || !await this.access.hasAll(context.actorId, context.organizationId, required))
      throw new ForbiddenException("Недостаточно прав для работы с накладной");

    return this.prisma.$transaction(async tx => {
      const shipment = await this.lock(tx, orderId, shipmentId, context, !issue);
      const order = shipment.supplierOrder;
      if (!testWaybillEnabled(order) || order.buyerOrganizationId === order.supplierOrganizationId) throw new NotFoundException("Тестовое подписание недоступно");
      await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${context.actorId}::uuid FOR SHARE`;
      await tx.$queryRaw`SELECT id FROM "OrganizationMembership" WHERE "userId" = ${context.actorId}::uuid AND "organizationId" = ${context.organizationId}::uuid FOR SHARE`;
      const membership = await tx.organizationMembership.findFirst({ where: { organizationId: context.organizationId,
        userId: context.actorId, status: "ACTIVE", user: { status: "ACTIVE" }, organization: { status: "ACTIVE" },
        AND: required.map(permission => membershipPermission(context.organizationId, permission)) }, select: { user: { select: { displayName: true } } } });
      if (!membership) throw new ForbiddenException("Полномочия участника больше не действуют");
      await tx.$queryRaw`SELECT id FROM "Document" WHERE id = ${input.documentId}::uuid AND "shipmentId" = ${shipmentId}::uuid FOR UPDATE`;
      const document = await tx.document.findFirst({ where: { id: input.documentId, shipmentId, supplierOrderId: orderId, checkoutId: order.checkoutId,
        ownerOrganizationId: order.supplierOrganizationId, kind: "WAYBILL" }, include: { signatures: true } });
      if (!document) throw new NotFoundException("Накладная этой партии не найдена");
      if (document.version !== input.version) throw waybillConflict("Откройте актуальную версию накладной");
      const original = document.externalId?.startsWith(TEST_WAYBILL_ORIGINAL);
      if (issue) {
        if (original && (document.metadata as { testPreviewChecksum?: string } | null)?.testPreviewChecksum === input.checksum)
          return this.testView(document, shipment, document.signatures, context, false);
        if (!document.externalId?.startsWith(WAYBILL_PREVIEW) || document.checksumSha256 !== input.checksum || document.status !== "DRAFT" || document.immutableAt)
          throw waybillConflict("Выпустить можно только актуальный предпросмотр");
        if (await pickupDefectHoldsIssue(tx, orderId)) throw waybillConflict("Выпуск приостановлен до согласования изменения заказа из-за брака.");
        return this.issueTestOriginal(tx, shipment, document, context);
      }
      if (!original || !document.immutableAt || !document.storageKey || document.checksumSha256 !== input.checksum)
        throw waybillConflict("Откройте выпущенную накладную и проверьте её контрольную сумму");
      const current = this.testView(document, shipment, document.signatures, context, true);
      const existing = document.signatures.find(signature => signature.method === "MOCK" && signature.status === "SIGNED" &&
        signature.signerOrganizationId === context.organizationId);
      if (existing?.signerUserId === context.actorId && (existing.evidence as { checksumSha256?: string } | null)?.checksumSha256 === input.checksum) return current;
      if (existing || !current.testSigning?.canSign) throw waybillConflict("Подписание недоступно для этой стороны на текущем этапе поставки");
      if (context.organizationId === order.supplierOrganizationId && !this.matches(current.snapshot, shipment, await this.inputs(tx, shipment)))
        throw waybillConflict("Данные партии изменились после выпуска накладной");
      const bytes = await this.storage.get(document.storageKey);
      if (hash(bytes) !== input.checksum) throw waybillConflict("Не удалось подтвердить целостность PDF");
      const signature = await tx.documentSignature.create({ data: { documentId: document.id, signerOrganizationId: context.organizationId,
        signerUserId: context.actorId, signerName: membership.user.displayName, method: "MOCK", status: "SIGNED", signedAt: new Date(),
        evidence: { mode: "TEST", documentVersion: document.version, checksumSha256: input.checksum } } });
      const status = context.organizationId === order.buyerOrganizationId ? "SIGNED" : "PARTIALLY_SIGNED";
      const updated = await tx.document.update({ where: { id: document.id }, data: { status } });
      await this.recordTestEvent(tx, context, document.id, "TestWaybillSigned", {
        documentId: document.id, shipmentId, version: document.version, checksumSha256: input.checksum, signatureId: signature.id, status,
      });
      return this.testView(updated, shipment, [...document.signatures, signature], context, true);
    }, { timeout: 15000 });
  }

  private async issueTestOriginal(tx: Prisma.TransactionClient, shipment: WaybillShipment, document: Document, context: SupplierActorContext) {
    const snapshot = shipmentWaybillSnapshotSchema.parse(document.dataSnapshot);
    if (!this.matches(snapshot, shipment, await this.inputs(tx, shipment)) || await tx.document.count({ where: {
      ownerOrganizationId: document.ownerOrganizationId, documentNumber: document.documentNumber, version: { gt: document.version },
    } })) throw waybillConflict("Данные накладной устарели. Откройте актуальный предпросмотр");
    const bytes = await this.renderer.render(snapshot, true), checksum = hash(bytes);
    const key = `documents/${context.organizationId}/${document.id}/test-original-${checksum}.pdf`;
    try { await this.storage.put(key, bytes, "application/pdf"); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST" || hash(await this.storage.get(key)) !== checksum) throw error;
    }
    const updated = await tx.document.update({ where: { id: document.id }, data: { title: `Тестовая накладная ${document.documentNumber}`,
      status: "AWAITING_SIGNATURE", immutableAt: new Date(), externalId: `${TEST_WAYBILL_ORIGINAL}${document.externalId}`,
      storageKey: key, fileName: `${document.documentNumber}-R${document.version}-test.pdf`, byteSize: bytes.length, checksumSha256: checksum,
      metadata: { ...(document.metadata as Prisma.JsonObject), purpose: "TEST_SHIPMENT_WAYBILL", testPreviewChecksum: document.checksumSha256 },
      participants: { create: { organizationId: shipment.supplierOrder.buyerOrganizationId, role: "RECIPIENT" } },
    } });
    await this.recordTestEvent(tx, context, document.id, "TestWaybillIssued", {
      documentId: document.id, shipmentId: shipment.id, version: document.version, checksumSha256: checksum,
    });
    return this.testView(updated, shipment, [], context, false);
  }

  private async recordTestEvent(tx: Prisma.TransactionClient, context: SupplierActorContext, documentId: string, eventType: string, payload: Prisma.InputJsonObject) {
    await tx.auditLog.create({ data: { ...context, action: eventType, entityType: "Document", entityId: documentId, after: payload } });
    await tx.outboxEvent.create({ data: { aggregateType: "Document", aggregateId: documentId, eventType, payload } });
  }

  async prepare(orderId: string, shipmentId: string, input: PrepareShipmentWaybillInput, context: SupplierActorContext): Promise<ShipmentWaybillView> {
    await this.visible(orderId, shipmentId, context);
    const requestHash = hash(JSON.stringify({ ...input, ...context }));
    const externalId = WAYBILL_PREVIEW + hash(input.idempotencyKey);
    const documentId = await this.prisma.$transaction(async tx => {
      const shipment = await this.lock(tx, orderId, shipmentId, context);
      const replay = await tx.document.findFirst({ where: { shipmentId, ownerOrganizationId: context.organizationId,
        externalId: { in: [externalId, `${TEST_WAYBILL_ORIGINAL}${externalId}`] } } });
      if (replay) {
        if ((replay.metadata as { requestHash?: string } | null)?.requestHash !== requestHash) throw waybillConflict("Ключ повтора принадлежит другому запросу");
        return replay.id;
      }
      if (shipment.version !== input.expectedShipmentVersion || shipment.supplierOrder.version !== input.expectedOrderVersion) throw waybillConflict("Заказ или партия изменились. Обновите данные и проверьте состав");
      const data = await this.inputs(tx, shipment);
      if (data.issues.length || !data.supplier || !data.buyer) throw waybillConflict(data.issues.join(". "));
      const number = `WB-${shipment.shipmentNumber}`;
      const previous = await tx.document.findFirst({ where: { ownerOrganizationId: context.organizationId, documentNumber: number }, orderBy: { version: "desc" } });
      if (previous && (previous.shipmentId !== shipmentId || previous.supplierOrderId !== orderId || previous.kind !== "WAYBILL")) throw waybillConflict("Номер документа уже связан с другой партией");
      if (previous?.immutableAt || previous && !previous.externalId?.startsWith(WAYBILL_PREVIEW)) throw waybillConflict("Для выпущенной накладной требуется отдельный процесс исправления");
      const actor = await tx.user.findUniqueOrThrow({ where: { id: context.actorId }, select: { displayName: true } });
      const snapshot = waybillSnapshot(shipment, data.supplier, data.buyer, (previous?.version ?? 0) + 1, { id: context.actorId, name: actor.displayName });
      const document = await tx.document.create({ data: { ownerOrganizationId: context.organizationId, supplierOrderId: orderId,
        checkoutId: shipment.supplierOrder.checkoutId, shipmentId, kind: "WAYBILL", category: "SHIPMENT", source: "GENERATED", format: "PDF", status: "GENERATING",
        title: `Предпросмотр накладной ${number}`, documentNumber: number, version: snapshot.version, previousVersionId: previous?.id,
        amountMinor: snapshot.totalMinor, currency: snapshot.currency, requiredSignatureCount: 2,
        dataSnapshot: snapshot as unknown as Prisma.InputJsonValue, templateSnapshot: { code: snapshot.templateVersion }, externalId,
        metadata: { purpose: "SHIPMENT_WAYBILL_PREVIEW", requestHash },
        participants: { create: [{ organizationId: context.organizationId, role: "OWNER" }] } } });
      await tx.auditLog.create({ data: { ...context, action: "shipment.waybill.prepared", entityType: "Document", entityId: document.id, after: { orderId, shipmentId, version: snapshot.version } } });
      return document.id;
    }, { timeout: 15000 });
    try {
      return await this.prisma.$transaction(async tx => {
        const shipment = await this.lock(tx, orderId, shipmentId, context);
        await tx.$queryRaw`SELECT id FROM "Document" WHERE id = ${documentId}::uuid FOR UPDATE`;
        const document = await tx.document.findUniqueOrThrow({ where: { id: documentId } });
        if (document.externalId?.startsWith(TEST_WAYBILL_ORIGINAL)) throw waybillConflict("Накладная уже выпущена. Откройте текущую версию партии");
        const saved = shipmentWaybillSnapshotSchema.parse(document.dataSnapshot), data = await this.inputs(tx, shipment);
        if (!this.matches(saved, shipment, data)) throw waybillConflict("Данные накладной устарели. Сформируйте новую версию по актуальной партии");
        if (document.status === "DRAFT") return this.view(document, true);
        const body = await this.renderer.render(saved), checksum = hash(body);
        const key = `documents/${context.organizationId}/${documentId}/preview-${checksum}.pdf`;
        await this.storage.put(key, body, "application/pdf");
        const updated = await tx.document.update({ where: { id: documentId }, data: { status: "DRAFT", storageKey: key,
          fileName: `${saved.number}-R${saved.version}-preview.pdf`, contentType: "application/pdf", byteSize: body.length,
          checksumSha256: checksum, generatedAt: new Date(), failureReason: null } });
        return this.view(updated, true);
      }, { timeout: 15000 });
    } catch (error) {
      await this.prisma.document.updateMany({ where: { id: documentId, status: { in: ["GENERATING", "FAILED"] }, immutableAt: null }, data: { status: "FAILED", failureReason: "Не удалось сформировать предпросмотр. Проверьте актуальность партии и повторите запрос." } });
      throw error;
    }
  }
}
