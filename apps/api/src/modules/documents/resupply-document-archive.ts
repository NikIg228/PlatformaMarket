import type { Document, DocumentSignature } from "@prisma/client";
import { createHash } from "node:crypto";
import { resupplyArchiveManifestSchema } from "@marketplace/schemas";
import { resupplyDocumentConflict } from "./resupply-document.rules";
import { storedZip } from "./stored-zip";

type ArchiveDocument = Pick<Document, "id" | "documentNumber" | "version" | "storageKey" | "checksumSha256" | "byteSize" | "generatedAt">;
export type ResupplyArchiveSelection = {
  orderId: string; orderNumber: string; discrepancyId: string; sourceShipmentId: string; resupplyShipmentId: string;
  original: ArchiveDocument; transfer: ArchiveDocument; settlement: ArchiveDocument;
  signature: Pick<DocumentSignature, "id" | "signerName" | "signerOrganizationId" | "signedAt">;
};
const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const json = (value: unknown) => Buffer.from(`${JSON.stringify(value, null, 2)}\n`);

async function pdf(document: ArchiveDocument, path: string, read: (key: string) => Promise<Buffer>) {
  if (!document.storageKey || !document.checksumSha256) throw resupplyDocumentConflict("В архиве отсутствует файл документа");
  const bytes = await read(document.storageKey).catch(() => { throw resupplyDocumentConflict("В архиве отсутствует файл документа"); });
  const checksumSha256 = sha256(bytes);
  if (document.checksumSha256 !== checksumSha256 || document.byteSize !== bytes.length || bytes.subarray(0, 4).toString() !== "%PDF")
    throw resupplyDocumentConflict("Проверка целостности файла архива не пройдена");
  return { entry: { path, bytes }, manifest: {
    path, checksumSha256, byteSize: bytes.length, documentId: document.id, number: document.documentNumber, version: document.version,
    generatedAt: document.generatedAt?.toISOString() ?? null,
  } };
}

export async function createResupplyDocumentArchive(selection: ResupplyArchiveSelection, read: (key: string) => Promise<Buffer>) {
  const { original, transfer, settlement, signature, ...scope } = selection;
  const [waybillFile, transferFile, settlementFile] = await Promise.all([
    pdf(original, "documents/original-waybill.pdf", read),
    pdf(transfer, "documents/resupply-transfer.pdf", read),
    pdf(settlement, "documents/shortage-settlement.pdf", read),
  ]);
  const signatureReference = { method: "MOCK", side: "SUPPLIER", documentId: original.id,
    documentVersion: original.version, documentChecksumSha256: waybillFile.manifest.checksumSha256 };
  const evidence = {
    path: "signatures/supplier-test-signature.json", bytes: json({ ...signatureReference, mode: "TEST", status: "SIGNED", signatureId: signature.id,
      signerOrganizationId: signature.signerOrganizationId, signerName: signature.signerName, signedAt: signature.signedAt?.toISOString() }),
  };
  const manifest = resupplyArchiveManifestSchema.parse({
    formatVersion: 1, mode: "TEST", documentStatus: "INCOMPLETE", ...scope,
    documents: [
      { ...waybillFile.manifest, kind: "ORIGINAL_WAYBILL", status: "PARTIALLY_SIGNED" },
      { ...transferFile.manifest, kind: "TRANSFER", status: "DRAFT", sourceDocumentId: original.id },
      { ...settlementFile.manifest, kind: "SETTLEMENT", status: "DRAFT", sourceDocumentId: original.id },
    ],
    signatures: [{ ...signatureReference, path: evidence.path, checksumSha256: sha256(evidence.bytes), byteSize: evidence.bytes.length }],
  });
  const entries = [waybillFile.entry, transferFile.entry, settlementFile.entry, evidence, { path: "manifest.json", bytes: json(manifest) }];
  const checksums = Buffer.from(entries.map(entry => `${sha256(entry.bytes)}  ${entry.path}`).join("\n") + "\n");
  return storedZip([...entries, { path: "SHA256SUMS.txt", bytes: checksums }]);
}
