import { z } from "zod";
export const returnKindSchema = z.enum(["CANCELLATION", "PARTIAL_CANCELLATION", "GOODS", "OVERPAYMENT"]);
export const returnStatusSchema = z.enum(["REQUESTED", "WITHDRAWAL_REQUESTED", "WITHDRAWN", "DEFECT_PROPOSAL_DECLINED", "REJECTED", "AGREED", "GOODS_SENT", "GOODS_RECEIVED", "REFUND_SENT", "REFUND_RECEIVED"]);
export const unagreedClosedReturnStatuses: string[] = ["REJECTED", "WITHDRAWN"];
export const closedReturnStatuses = [...unagreedClosedReturnStatuses, "REFUND_RECEIVED"];
export const cancellationHandoffHoldKinds: string[] = ["CANCELLATION", "PARTIAL_CANCELLATION", "PICKUP_DEFECT"];
export const cancellationHandoffHoldStatuses: string[] = ["REQUESTED", "WITHDRAWAL_REQUESTED", "DEFECT_PROPOSAL_DECLINED"];
export const returnLineSchema = z.object({ orderItemId: z.uuid(), quantity: z.string().regex(/^(?:[1-9]\d{0,11}(?:\.\d{1,6})?|0\.\d{1,6})$/).refine(value => /[1-9]/.test(value), "Quantity must be positive"), condition: z.string().trim().min(3).max(1000) });
export const defectProposalLineSchema = returnLineSchema.omit({ condition: true });
export const defectReturnLineSchema = returnLineSchema.extend({ previousQuantity: z.string(), remainingQuantity: z.string() });
export const orderReturnSchema = z.object({ id: z.uuid(), supplierOrderId: z.uuid(), kind: z.enum([...returnKindSchema.options, "UNALLOCATED_TRANSFER", "PICKUP_DEFECT"]), status: returnStatusSchema,
  reason: z.string(), decisionReason: z.string().nullable(), amountMinor: z.string(), currency: z.string(), items: z.array(returnLineSchema.extend({ previousQuantity: z.string().optional(), remainingQuantity: z.string().optional() })),
  requestedById: z.uuid(), createdAt: z.string(), decidedAt: z.string().nullable(), goodsSentAt: z.string().nullable(), goodsReceivedAt: z.string().nullable(),
  refundDocumentId: z.uuid().nullable(), refundSentAt: z.string().nullable(), refundReceivedAt: z.string().nullable(),
  refundDisputed: z.boolean().optional(),
  refundDueAt: z.iso.datetime().nullable().optional(),
  refundEscalatedAt: z.iso.datetime().nullable().optional(),
});
export type OrderReturn = z.infer<typeof orderReturnSchema>;
