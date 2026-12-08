import { z } from "zod";
import { cdekCitiesSchema } from "@marketplace/schemas";

const cityDraftSchema = z.object({ query: z.string().max(100), city: cdekCitiesSchema.element.nullable() });
const parcelDraftSchema = z.object({
  id: z.string().min(1).max(64),
  weight: z.string().max(12), length: z.string().max(12), width: z.string().max(12), height: z.string().max(12),
});
export const cdekDraftSchema = z.object({
  from: cityDraftSchema, to: cityDraftSchema,
  parcels: z.array(parcelDraftSchema).min(1).max(20).refine(rows => new Set(rows.map(row => row.id)).size === rows.length),
  tariff: z.string().regex(/^\d*$/).max(10),
  points: z.object({ from: z.string().max(40), to: z.string().max(40) }),
});
export type CdekDraft = z.infer<typeof cdekDraftSchema>;
export type CdekCityDraft = CdekDraft["from"];
export type CdekParcelDraft = CdekDraft["parcels"][number];
export const emptyCdekParcel = (id: string): CdekParcelDraft => ({ id, weight: "", length: "", width: "", height: "" });
export const emptyCdekDraft = (): CdekDraft => ({ from: { query: "", city: null }, to: { query: "", city: null }, parcels: [emptyCdekParcel("first")], tariff: "", points: { from: "", to: "" } });
export const cdekDraftKey = (organizationId: string, sessionId: string, orderId: string) => `cdek-draft:v1:${encodeURIComponent(organizationId)}:${encodeURIComponent(sessionId)}:${encodeURIComponent(orderId)}`;
const envelope = z.object({ version: z.literal(1), savedAt: z.number().finite(), draft: cdekDraftSchema });
export function readCdekDraft(raw: string | null, now = Date.now()): CdekDraft | null {
  if (!raw || raw.length > 30_000) return null;
  try {
    const value = envelope.parse(JSON.parse(raw));
    if (value.savedAt > now || now - value.savedAt >= 8 * 3_600_000) return null;
    return value.draft;
  } catch { return null; }
}
export const writeCdekDraft = (draft: CdekDraft, now = Date.now()) => JSON.stringify({ version: 1, savedAt: now, draft: cdekDraftSchema.parse(draft) });
