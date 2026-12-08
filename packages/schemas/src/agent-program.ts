import { z } from "zod";
import { detachedCmsBase64Schema } from "./pilot-document-signing.js";

export { agentProgramPath } from "./product-navigation.js";
export const agentCodeSchema = z.string().trim().toUpperCase().regex(/^[0-9A-F]{16}$/, "Введите 16 символов кода агента");
export const agentInvitationSourceSchema = z.enum(["MANUAL", "LINK"]);

export const agentProgramSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("NOT_ENROLLED") }),
  z.object({ status: z.literal("INACTIVE") }),
  z.object({ status: z.literal("ACTIVE"), code: agentCodeSchema, suppliers: z.array(z.object({
    id: z.uuid(), name: z.string(), attributedAt: z.iso.datetime(),
    status: z.enum(["WAITING_RECEIPT", "WINDOW_ACTIVE", "WINDOW_ENDED"]),
    windowStartsAt: z.iso.datetime().nullable(), windowEndsAt: z.iso.datetime().nullable(),
  })) }),
]);

export const agentAccountProgramSchema = z.object({
  account: z.object({ id: z.uuid(), displayName: z.string() }), program: agentProgramSchema,
});
export const activateAgentProgramSchema = z.strictObject({ expectedAccountId: z.uuid() });
export type AgentAccountProgram = z.infer<typeof agentAccountProgramSchema>;

const agreementVersion = z.number().int().positive();
export const agentAgreementPreparationSchema = z.object({ id: z.uuid(), checksumSha256: z.string().regex(/^[a-f0-9]{64}$/), expiresAt: z.iso.datetime() });
export const agentAgreementViewSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("UNAVAILABLE") }),
  z.object({ status: z.literal("AWAITING_SIGNATURE"), version: agreementVersion, title: z.string(), effectiveFrom: z.iso.datetime(),
    signingAvailable: z.boolean(), preparation: agentAgreementPreparationSchema.nullable() }),
  z.object({ status: z.literal("SIGNED"), version: agreementVersion, title: z.string(), effectiveFrom: z.iso.datetime(),
    signatureId: z.uuid(), signedAt: z.iso.datetime() }),
]);
export const prepareAgentAgreementSchema = z.strictObject({ expectedAccountId: z.uuid(), version: agreementVersion });
export const signAgentAgreementSchema = prepareAgentAgreementSchema.extend({ preparationId: z.uuid(), cmsBase64: detachedCmsBase64Schema });
export type AgentAgreementView = z.infer<typeof agentAgreementViewSchema>;
export type PrepareAgentAgreement = z.infer<typeof prepareAgentAgreementSchema>;
export type SignAgentAgreement = z.infer<typeof signAgentAgreementSchema>;

export const agentReconciliationMonthSchema = z.string().regex(/^20\d{2}-(0[1-9]|1[0-2])$/);
export const saveAgentReconciliationSchema = activateAgentProgramSchema;
const reconciliationSha256 = z.string().regex(/^[a-f0-9]{64}$/);
export const agentReconciliationSigningPreparationSchema = z.object({
  preparedAt: z.iso.datetime(), originalSha256: reconciliationSha256, proof: reconciliationSha256,
  pdfBase64: z.string().min(4).max(131_072),
});
export const verifyAgentReconciliationSignatureSchema = activateAgentProgramSchema.extend({
  ...agentReconciliationSigningPreparationSchema.omit({ pdfBase64: true }).shape,
  cmsBase64: detachedCmsBase64Schema,
});
export const agentReconciliationTestReceiptSchema = z.object({
  verifiedAt: z.iso.datetime(), originalSha256: reconciliationSha256,
});
export type AgentReconciliationSigningPreparation = z.infer<typeof agentReconciliationSigningPreparationSchema>;
export type VerifyAgentReconciliationSignature = z.infer<typeof verifyAgentReconciliationSignatureSchema>;
export type AgentReconciliationTestReceipt = z.infer<typeof agentReconciliationTestReceiptSchema>;
export const openAgentReconciliationDisputeSchema = activateAgentProgramSchema.extend({
  reason: z.string().trim().min(3).max(1000),
});
export const agentReconciliationRowIdSchema = z.uuid();

const agentReconciliationRow = z.object({
  id: z.uuid(), occurredAt: z.iso.datetime(),
  kind: z.enum(["RECEIPT", "RETURN", "RETURN_REVIEW", "RECEIPT_CORRECTION"]),
  supplierName: z.string(), orderNumber: z.string(),
  quantity: z.string().regex(/^\d+(\.\d{1,6})?$/).nullable(),
  goodsAmountMinor: z.string().regex(/^-?\d+$/), currency: z.string(),
  receiptMonths: z.array(agentReconciliationMonthSchema),
  correctedReceipt: z.object({ eventId: z.uuid(), occurredAt: z.iso.datetime() }).optional(),
});
export const agentReconciliationSchema = z.object({
  month: agentReconciliationMonthSchema,
  timeZone: z.literal("UTC"),
  rateStatus: z.literal("UNAPPROVED"),
  canSave: z.boolean(),
  savedAt: z.iso.datetime().nullable(),
  rows: z.array(agentReconciliationRow),
  disputes: z.array(z.object({
    rowId: agentReconciliationRowIdSchema,
    status: z.literal("OPEN"),
    reason: z.string(),
    openedAt: z.iso.datetime(),
  })),
  undisputedRowCount: z.number().int().nonnegative(),
  testDeadline: z.object({ nominalDate: z.iso.date(), dueDate: z.iso.date() }).nullable(),
  testSignatureStatus: z.enum(["AWAITING_SIGNATURE", "VERIFIED"]).nullable(),
  testSignatureVerificationAvailable: z.boolean().optional(),
  testSignatureReceipt: agentReconciliationTestReceiptSchema.optional(),
});
export type AgentReconciliation = z.infer<typeof agentReconciliationSchema>;
