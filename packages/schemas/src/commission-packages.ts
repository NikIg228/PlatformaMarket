import { z } from "zod";

const month = z.string().regex(/^20(?:2[6-9]|[3-9][0-9])-(?:0[1-9]|1[0-2])$/);
const id = z.uuid();
const instant = z.iso.datetime();
const signedMinor = z.string().regex(/^-?[0-9]{1,20}$/);
const minor = z.string().regex(/^[0-9]{1,20}$/);
const positiveMinor = z.string().regex(/^[1-9][0-9]{0,19}$/);
export const commissionReceiptMaxBytes = 2 * 1024 * 1024;
export const commissionReceiptMaxJsonBytes = 4 * Math.ceil(commissionReceiptMaxBytes / 3) + 4096;
export const commissionDocumentKindSchema = z.enum(["INVOICE", "CALCULATION", "ACT"]);
export const commissionPackageQuerySchema = z.object({ supplierId: id.optional(), month: month.optional() }).strict();
export const commissionDownloadQuerySchema = z.object({ scope: z.enum(["supplier", "operator"]).default("supplier") }).strict();
export const publishCommissionPackageSchema = z.object({ supplierId: id, month }).strict();
export const correctCommissionPackageSchema = z.object({
  expectedRevision: z.number().int().positive(),
  reason: z.string().trim().min(3).max(300),
}).strict();
export const uploadCommissionReceiptSchema = z.object({
  fileName: z.string().trim().min(1).max(240),
  contentBase64: z.string().min(1).max(4 * Math.ceil(commissionReceiptMaxBytes / 3)),
}).strict();
export const reconcileCommissionPaymentSchema = z.object({
  bankReference: z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9./_-]{2,79}$/),
  amountMinor: positiveMinor,
  receivedAt: instant,
}).strict();

export const applyCommissionCreditSchema = z.object({
  sourcePackageId: id,
  idempotencyKey: id,
  amountMinor: positiveMinor,
}).strict();

export const commissionCreditApplicationSchema = z.object({
  id, sourcePackageId: id, targetPackageId: id, amountMinor: positiveMinor, appliedAt: instant,
});

const receipt = z.object({ id, fileName: z.string(), submittedAt: instant });
export const commissionPackageViewSchema = z.object({
  id, supplierId: id, month, timezone: z.string(), currency: z.literal("KZT"),
  revision: z.number().int().positive(), isCurrent: z.boolean(),
  reason: z.string().nullable(), invoiceNumber: z.string(),
  documents: z.array(z.object({ kind: commissionDocumentKindSchema, fileName: z.string(), sha256: z.string() })),
  availableAt: instant, noticeSentAt: instant.nullable(), dueAt: instant.nullable(),
  noticeStatus: z.enum(["WAITING", "FAILED", "SENT"]),
  commissionMinor: signedMinor, invoiceMinor: minor, confirmedMinor: minor, outstandingMinor: minor,
  status: z.enum(["AWAITING_PAYMENT", "UNDER_REVIEW", "PARTIALLY_PAID", "PAID", "PARTIALLY_SETTLED", "SETTLED", "NO_PAYMENT_DUE", "SUPERSEDED"]),
  receipts: z.array(receipt),
});
const settlementMinor = z.string().regex(/^[0-9]+$/);
export const commissionSettlementSchema = z.object({
  packageId: id,
  confirmedPayments: z.array(z.object({ id, receivedAt: instant, amountMinor: settlementMinor })),
  lateReturns: z.array(z.object({ id, orderNumber: z.string(), occurredAt: instant, amountMinor: settlementMinor })),
  accruedAfterReturnsMinor: settlementMinor.nullable(),
  debtMinor: settlementMinor.nullable(),
  returnCreditMinor: settlementMinor.nullable(),
  appliedCreditMinor: settlementMinor,
  usedReturnCreditMinor: settlementMinor,
  unallocatedPaymentMinor: settlementMinor,
});
export const commissionPackageListSchema = z.object({
  enabled: z.boolean(), packages: z.array(commissionPackageViewSchema), settlements: z.array(commissionSettlementSchema),
});

export type CommissionPackageQuery = z.infer<typeof commissionPackageQuerySchema>;
export type PublishCommissionPackage = z.infer<typeof publishCommissionPackageSchema>;
export type CorrectCommissionPackage = z.infer<typeof correctCommissionPackageSchema>;
export type UploadCommissionReceipt = z.infer<typeof uploadCommissionReceiptSchema>;
export type ReconcileCommissionPayment = z.infer<typeof reconcileCommissionPaymentSchema>;
export type ApplyCommissionCredit = z.infer<typeof applyCommissionCreditSchema>;
export type CommissionCreditApplication = z.infer<typeof commissionCreditApplicationSchema>;
export type CommissionPackageView = z.infer<typeof commissionPackageViewSchema>;
export type CommissionPackageList = z.infer<typeof commissionPackageListSchema>;
export type CommissionSettlement = z.infer<typeof commissionSettlementSchema>;
export type CommissionDocumentKind = z.infer<typeof commissionDocumentKindSchema>;
