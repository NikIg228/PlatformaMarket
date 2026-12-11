import { z } from "zod";

const version = z.number().int().positive();
const quantity = z.string().regex(/^(0|[1-9]\d{0,11})(\.\d{1,6})?$/);
export const resupplyDocumentKindSchema = z.enum(["TRANSFER", "SETTLEMENT"]);
export const prepareResupplyDocumentSchema = z.object({
  kind: resupplyDocumentKindSchema, expectedOrderVersion: version, expectedShipmentVersion: version,
  expectedExceptionVersion: version, expectedResupplyVersion: version,
  idempotencyKey: z.string().trim().min(8).max(160),
}).strict();
export const resupplyDocumentSnapshotSchema = z.object({
  templateVersion: z.literal("PM_RESUPPLY_WORKING_DRAFT_V1"), kind: resupplyDocumentKindSchema,
  orderId: z.uuid(), orderNumber: z.string(), discrepancyId: z.uuid(), exceptionVersion: version,
  supplier: z.object({ id: z.uuid(), name: z.string() }).strict(), buyer: z.object({ id: z.uuid(), name: z.string() }).strict(),
  sourceShipmentId: z.uuid(), sourceShipmentNumber: z.string(),
  sourceDocumentId: z.uuid().nullable(), sourceDocumentVersion: version.nullable(), sourceDocumentChecksum: z.string().nullable(),
  sourceDocumentNumber: z.string().optional(),
  resupplyShipmentId: z.uuid(), resupplyShipmentNumber: z.string(), resupplyVersion: version,
  dispatchedAt: z.string().nullable(), deliveredAt: z.string().nullable(), carrierName: z.string().nullable(), trackingNumber: z.string().nullable(),
  reason: z.string(), number: z.string(), version, preparedAt: z.iso.datetime(),
  preparedBy: z.object({ id: z.uuid(), name: z.string() }).strict(),
  lines: z.array(z.object({ orderItemId: z.uuid(), name: z.string(), uom: z.string(),
    originalQuantity: quantity, originalReceivedQuantity: quantity, resupplyQuantity: quantity, receivedQuantity: quantity }).strict()).min(1),
}).strict();
export const resupplyDocumentViewSchema = z.object({
  documentId: z.uuid(), version, status: z.enum(["PREVIEW", "STALE"]), checksum: z.string(), snapshot: resupplyDocumentSnapshotSchema,
}).strict();
const archiveChecksum = z.string().regex(/^[0-9a-f]{64}$/);
const archiveFile = {
  path: z.string(), checksumSha256: archiveChecksum, byteSize: z.number().int().nonnegative(),
};
const archiveDocument = { ...archiveFile, documentId: z.uuid(), number: z.string(), version, generatedAt: z.iso.datetime().nullable() };
export const resupplyArchiveManifestSchema = z.strictObject({
  formatVersion: z.literal(1), mode: z.literal("TEST"), documentStatus: z.literal("INCOMPLETE"),
  orderId: z.uuid(), orderNumber: z.string(), discrepancyId: z.uuid(), sourceShipmentId: z.uuid(), resupplyShipmentId: z.uuid(),
  documents: z.tuple([
    z.strictObject({ ...archiveDocument, kind: z.literal("ORIGINAL_WAYBILL"), status: z.literal("PARTIALLY_SIGNED") }),
    z.strictObject({ ...archiveDocument, kind: z.literal("TRANSFER"), status: z.literal("DRAFT"), sourceDocumentId: z.uuid() }),
    z.strictObject({ ...archiveDocument, kind: z.literal("SETTLEMENT"), status: z.literal("DRAFT"), sourceDocumentId: z.uuid() }),
  ]),
  signatures: z.tuple([z.strictObject({ ...archiveFile, method: z.literal("MOCK"), side: z.literal("SUPPLIER"), documentId: z.uuid(),
    documentVersion: version, documentChecksumSha256: archiveChecksum })]),
});
export const resupplyArchiveBlockerSchema = z.enum([
  "ORIGINAL_WAYBILL", "SUPPLIER_SIGNATURE", "RESUPPLY_PENDING", "RELATED_DISCREPANCY", "TRANSFER_DRAFT", "SETTLEMENT_DRAFT",
]);
export const resupplyDocumentsResponseSchema = z.object({
  orderId: z.uuid(), discrepancyId: z.uuid(), party: z.enum(["BUYER", "SUPPLIER"]),
  orderVersion: version, shipmentVersion: version, exceptionVersion: version, resupplyVersion: version.nullable(),
  canPrepare: z.boolean(), canPrepareSettlement: z.boolean(), issues: z.array(z.string()), settlementIssues: z.array(z.string()),
  archive: z.strictObject({ ready: z.boolean(), blockers: z.array(resupplyArchiveBlockerSchema).optional() }).optional(),
  documents: z.array(resupplyDocumentViewSchema),
}).strict();
export type PrepareResupplyDocumentInput = z.infer<typeof prepareResupplyDocumentSchema>;
export type ResupplyDocumentSnapshot = z.infer<typeof resupplyDocumentSnapshotSchema>;
export type ResupplyDocumentView = z.infer<typeof resupplyDocumentViewSchema>;
export type ResupplyArchiveBlocker = z.infer<typeof resupplyArchiveBlockerSchema>;
export type ResupplyDocumentsResponse = z.infer<typeof resupplyDocumentsResponseSchema>;
