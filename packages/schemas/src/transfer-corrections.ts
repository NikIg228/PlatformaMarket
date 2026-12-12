import { z } from "zod";
const money = z.string().regex(/^(0|[1-9]\d{0,19})$/);
const reason = z.string().trim().min(3).max(1000);
const base = { expectedVersion: z.number().int().positive(), idempotencyKey: z.uuid() };
const step = { ...base, correctionId: z.uuid() };
export const transferCorrectionCommandSchema = z.discriminatedUnion("action", [
  z.strictObject({ ...base, action: z.literal("REQUEST_CORRECTION"), claimId: z.uuid(), proofId: z.uuid(), actualMinor: money, reason }),
  z.strictObject({ ...step, action: z.literal("SIGN_CORRECTION"), checksum: z.string().regex(/^[a-f0-9]{64}$/),
    signedContainerBase64: z.string().min(16).max(1000000).regex(/^[A-Za-z0-9+/]+={0,2}$/).optional(), testOnly: z.literal(true).optional() }),
  z.strictObject({ ...step, action: z.literal("REVIEW_CORRECTION"), approve: z.boolean(), reason }),
  z.strictObject({ ...step, action: z.literal("RESPOND_CORRECTION"), agree: z.boolean(), reason, proofId: z.uuid().optional() }),
  z.strictObject({ ...step, action: z.literal("RESOLVE_CORRECTION"), approve: z.boolean(), reason }),
]);
export const transferCorrectionSchema = z.object({
  id: z.uuid(), ticketId: z.uuid(), claimId: z.uuid(), proofId: z.uuid(), actualMinor: money, previousMinor: money, reason,
  status: z.enum(["SIGNATURE", "REVIEW", "CLINIC", "DISPUTED", "REJECTED", "APPLIED"]),
  handedMinor: money, debtMinor: money, unshippedMinor: money, checksum: z.string(), statement: z.string(),
  reviewerReason: reason.optional(), clinicReason: reason.optional(), clinicProofId: z.uuid().optional(), resolution: reason.optional(),
  testSignature: z.boolean().optional(),
});
export type TransferCorrection = z.infer<typeof transferCorrectionSchema>;
export type TransferCorrectionCommand = z.infer<typeof transferCorrectionCommandSchema>;
