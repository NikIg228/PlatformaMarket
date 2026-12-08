import { createHash } from "node:crypto";
import { crc32 } from "node:zlib";
import { describe, expect, it } from "vitest";
import { resupplyArchiveManifestSchema } from "@marketplace/schemas";
import { assertSafeZipPackage } from "../../platform/security/zip-resource-policy";
import { createResupplyDocumentArchive, type ResupplyArchiveSelection } from "./resupply-document-archive";
import { rdId as id } from "./resupply-document.test-fixture";

const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const contents = new Map(["original", "transfer", "settlement"].map(key => [key, Buffer.from(`%PDF test ${key}`)]));
const document = (storageKey: string, documentId: string) => ({ id: documentId, documentNumber: storageKey, version: 1, storageKey,
  checksumSha256: sha(contents.get(storageKey)!), byteSize: contents.get(storageKey)!.length, generatedAt: null });
const selection: ResupplyArchiveSelection = {
  orderId: id(10), orderNumber: "SO-TEST", discrepancyId: id(2), sourceShipmentId: id(3), resupplyShipmentId: id(4),
  original: document("original", id(5)), transfer: document("transfer", id(6)), settlement: document("settlement", id(7)),
  signature: { id: id(8), signerName: "Тестовый поставщик", signerOrganizationId: id(9), signedAt: new Date("2026-12-04T12:00:00Z") },
};

function entries(zip: Buffer) {
  const files = new Map<string, Buffer>();
  for (let offset = 0; zip.readUInt32LE(offset) === 0x04034b50;) {
    const start = offset + 30, nameEnd = start + zip.readUInt16LE(offset + 26);
    const dataStart = nameEnd + zip.readUInt16LE(offset + 28), end = dataStart + zip.readUInt32LE(offset + 18);
    const bytes = zip.subarray(dataStart, end);
    expect(crc32(bytes)).toBe(zip.readUInt32LE(offset + 14));
    files.set(zip.toString("ascii", start, nameEnd), bytes);
    offset = end;
  }
  return files;
}

describe("resupply document archive", () => {
  it("exports the same files, links and verifiable checksums on repeat", async () => {
    const read = async (key: string) => contents.get(key)!;
    const zip = await createResupplyDocumentArchive(selection, read);
    expect(await createResupplyDocumentArchive(selection, read)).toEqual(zip);
    await expect(assertSafeZipPackage(zip)).resolves.toBeUndefined();
    const files = entries(zip);
    const manifest = resupplyArchiveManifestSchema.parse(JSON.parse(files.get("manifest.json")!.toString()));
    expect(files.size).toBe(6);
    expect(manifest.documentStatus).toBe("INCOMPLETE");
    expect([manifest.documents[1].sourceDocumentId, manifest.documents[2].sourceDocumentId]).toEqual([selection.original.id, selection.original.id]);
    const evidence = JSON.parse(files.get(manifest.signatures[0].path)!.toString());
    expect(evidence).toMatchObject({ method: "MOCK", side: "SUPPLIER", documentId: selection.original.id, documentChecksumSha256: selection.original.checksumSha256 });
    for (const file of [...manifest.documents, ...manifest.signatures]) expect(sha(files.get(file.path)!)).toBe(file.checksumSha256);
    expect(files.get("SHA256SUMS.txt")!.toString()).toContain(`${sha(files.get("manifest.json")!)}  manifest.json`);
    expect(files.get("documents/original-waybill.pdf")).toEqual(contents.get("original"));
  });

  it("rejects altogether rather than exporting a partial or corrupt archive", async () => {
    await expect(createResupplyDocumentArchive(selection, async key => {
      if (key === "settlement") throw new Error("ENOENT");
      return contents.get(key)!;
    })).rejects.toThrow(/отсутствует файл/);
    await expect(createResupplyDocumentArchive(selection, async key => key === "original" ? Buffer.from("%PDF changed bytes") : contents.get(key)!))
      .rejects.toThrow(/целостности/);
  });
});
