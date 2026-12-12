import { transferCorrectionSchema } from "./transfer-corrections.js";
import { z } from "zod";
import { supplierOrderResponseSchema } from "./core-api.js";
import { supplierOrderContactsSchema } from "./organization-profile.js";
import { paymentReviewStatusSchema, paymentSummarySchema, paymentReductionLineSchema, paymentReductionSchema, positiveMinorAmountSchema } from "./manual-payments.js";
import { defectProposalLineSchema, orderReturnSchema, returnKindSchema, returnLineSchema } from "./order-returns.js";

const command = { expectedVersion: z.number().int().positive(), idempotencyKey: z.string().uuid() };
const pickupDefectWaitStatus = z.enum(["PROPOSED", "DECLINED", "AWAITING_STOCK", "STOCK_SECURED", "EXPIRED", "SUPERSEDED_BY_REDUCTION"]);
export const pickupDefectWaitHoldStatuses: string[] = ["PROPOSED", "DECLINED", "AWAITING_STOCK", "EXPIRED"];
export const pickupDefectReplacementSchema = z.object({
  offerId: z.uuid(), productVariantId: z.uuid(), offerVersion: z.number().int().positive(),
  originalName: z.string(), name: z.string(), sku: z.string().nullable(), unit: z.string().nullable(),
  baseUnitsPerSaleUnit: z.string(), unitPriceMinor: z.string(), orderTotalMinor: z.string(), currency: z.string(),
});
const pickupDefectWaitSchema = defectProposalLineSchema.extend({
  status: pickupDefectWaitStatus, reason: z.string(), originalReadyAt: z.iso.datetime(), proposedReadyAt: z.iso.datetime(),
  acceptedAt: z.iso.datetime().nullable(), stockSecuredAt: z.iso.datetime().nullable(),
  replacement: pickupDefectReplacementSchema.optional(),
  replacementResponse: z.object({ revision: z.number().int().positive(), deadlineAt: z.iso.datetime() }).optional(),
});
const tripNumber = z.union([z.literal(1), z.literal(2)]);
const platformaCarrierStatus = z.enum(["BOOKED", "IN_TRANSIT", "HANDED_OVER", "CANCELLED"]);
const platformaBookingIssue = z.enum(["RESPONSE_UNKNOWN", "REJECTED", "NOT_BOOKED"]);
export const platformaDeliveryProgressSchema = z.object({ number: tripNumber, deliveryPaid: z.boolean(), goodsPaid: z.boolean(), ready: z.boolean(),
  carrierRequest: z.string().nullable(), blocked: z.boolean(), carrierStatus: platformaCarrierStatus.nullable(),
  bookingIssue: platformaBookingIssue.nullable().optional(),
  canCancel: z.boolean(), refund: z.object({ reference: z.string(), amountMinor: z.string(), refundedAt: z.iso.datetime() }).nullable() });
const partQuantity = z.string().regex(/^\d{1,12}(\.\d{1,6})?$/).refine(value => /[1-9]/.test(value));
export const paidPartLineSchema = z.object({ itemId: z.uuid(), quantity: partQuantity });
export const orderPaidPartSchema = z.object({
  id: z.uuid(), status: z.enum(["PENDING", "ACCEPTED", "REJECTED", "SUPERSEDED", "STOCK_REVIEW"]),
  amountMinor: z.string(), deliveryAmountMinor: z.string(),
  items: z.array(paidPartLineSchema.extend({ previousQuantity: z.string(), unitPriceMinor: z.string(), amountMinor: z.string() })),
});
export const orderWorkflowCommandSchema = z.discriminatedUnion("action", [
  z.object({ ...command, action: z.literal("PAY_PLATFORM_DELIVERY"), tripNumber }),
  z.object({ ...command, action: z.literal("READY_PLATFORM_DELIVERY"), tripNumber }),
  z.object({ ...command, action: z.literal("UPDATE_PLATFORMA_TEST_CARRIER"), tripNumber, status: z.enum(["IN_TRANSIT", "HANDED_OVER"]) }),
  z.object({ ...command, action: z.literal("RECONCILE_PLATFORMA_TEST_BOOKING"), tripNumber }),
  z.object({ ...command, action: z.literal("CANCEL_PLATFORMA_DELIVERY"), tripNumber }),
  z.object({ ...command, action: z.literal("PROPOSE_PAID_PART"), items: z.array(paidPartLineSchema).min(1).max(500) }),
  z.object({ ...command, action: z.literal("DECIDE_PAID_PART"), partId: z.uuid(), accepted: z.boolean() }),
  z.object({ ...command, action: z.literal("REQUEST_RETURN"), kind: returnKindSchema, reason: z.string().trim().min(3).max(2000), items: z.array(returnLineSchema).max(500).default([]).describe("Required unique order lines for GOODS and PARTIAL_CANCELLATION. Empty for whole-order cancellation and overpayment.") }),
  z.object({ ...command, action: z.literal("DECIDE_RETURN"), returnId: z.uuid(), accepted: z.boolean(), reason: z.string().trim().min(3).max(2000) }),
  z.object({ ...command, action: z.literal("WITHDRAW_PARTIAL_CANCELLATION"), returnId: z.uuid() }),
  z.object({ ...command, action: z.literal("CONFIRM_PICKUP_RESUMPTION"), returnId: z.uuid() }),
  z.object({ ...command, action: z.literal("PROPOSE_PICKUP_DEFECT_REDUCTION"), reason: z.string().trim().min(3).max(2000), items: z.array(defectProposalLineSchema).min(1).max(500) }),
  z.object({ ...command, action: z.literal("DECIDE_PICKUP_DEFECT_REDUCTION"), returnId: z.uuid(), accepted: z.boolean() }),
  defectProposalLineSchema.extend({ ...command, action: z.literal("PROPOSE_PICKUP_DEFECT_WAIT"), reason: z.string().trim().min(3).max(2000), readyAt: z.iso.datetime() }),
  z.object({ ...command, action: z.literal("DECIDE_PICKUP_DEFECT_WAIT"), accepted: z.boolean() }),
  z.object({ ...command, action: z.literal("SECURE_PICKUP_DEFECT_STOCK") }),
  z.object({ ...command, action: z.literal("PROPOSE_PICKUP_DEFECT_REPLACEMENT"), orderItemId: z.uuid(),
    replacementOfferId: z.uuid(), reason: z.string().trim().min(3).max(2000), readyAt: z.iso.datetime() }),
  z.object({ ...command, action: z.literal("DECIDE_PICKUP_DEFECT_REPLACEMENT"), accepted: z.boolean(), revision: z.number().int().positive().optional() }),
  z.object({ ...command, action: z.literal("SEND_RETURN_GOODS"), returnId: z.uuid() }),
  z.object({ ...command, action: z.literal("RECEIVE_RETURN_GOODS"), returnId: z.uuid() }),
  z.object({ ...command, action: z.literal("SEND_MANUAL_REFUND"), returnId: z.uuid(), documentId: z.uuid() }),
  z.object({ ...command, action: z.literal("REPORT_MANUAL_REFUND_NOT_RECEIVED"), returnId: z.uuid() }),
  z.object({ ...command, action: z.literal("RECEIVE_MANUAL_REFUND"), returnId: z.uuid() }),
  z.object({ ...command, action: z.literal("REORDER") }),
  z.object({ ...command, action: z.literal("RECEIVE_SHIPMENT"), shipmentId: z.string().uuid(), items: z.array(z.object({ shipmentItemId: z.string().uuid(), deliveredQuantity: z.string().regex(/^\d{1,12}(\.\d{1,6})?$/) })).min(1).max(500) }),
  z.object({ ...command, action: z.literal("ACCEPT_COMPOSITION") }),
  z.object({ ...command, action: z.literal("ISSUE_INVOICE"), documentId: z.string().uuid(), previewChecksum: z.string().regex(/^[a-f0-9]{64}$/).optional() }),
  z.object({ ...command, action: z.literal("REPORT_TRANSFER"), documentId: z.string().uuid().optional(), invoiceDocumentId: z.string().uuid(), amountMinor: z.string().regex(/^[1-9]\d{0,19}$/), paidAt: z.string().datetime(), comment: z.string().trim().max(2000).default("") }),
  z.object({ ...command, action: z.literal("REQUEST_PAYMENT_DETAILS"), comment: z.string().trim().min(3).max(2000) }),
  z.object({ ...command, action: z.literal("CONFIRM_TRANSFER"), claimId: z.string().uuid(), receivedAmountMinor: positiveMinorAmountSchema.optional() }),
  z.object({ ...command, action: z.literal("RECORD_LATE_TRANSFER"), bankReference: z.string().trim().min(3).max(120), paidAt: z.iso.datetime(), receivedAmountMinor: positiveMinorAmountSchema }),
  z.object({ ...command, action: z.literal("DECLARE_LATE_REFUND"), reason: z.string().trim().min(3).max(2000) }),
  z.object({ ...command, action: z.literal("RECORD_TRANSFER_CHECK"), claimId: z.uuid(), nextCheckAt: z.iso.datetime(), comment: z.string().trim().min(3).max(2000) }),
  z.object({ ...command, action: z.literal("OPEN_PAYMENT_DISPUTE"), claimId: z.uuid(), reason: z.string().trim().min(3).max(2000) }),
  z.object({ ...command, action: z.literal("PROPOSE_PAYMENT_REDUCTION"), items: z.array(paymentReductionLineSchema).min(1).max(500), reason: z.string().trim().min(3).max(2000) }),
  z.object({ ...command, action: z.literal("DECIDE_PAYMENT_REDUCTION"), reductionId: z.uuid(), accepted: z.boolean() }),
  z.object({ ...command, action: z.literal("CANCEL"), reason: z.string().trim().min(3).max(2000), transferNotMade: z.literal(true) }),
]);
export const orderWorkflowEventSchema = z.object({ id: z.string().uuid(), action: z.string(), actorId: z.string().uuid(), organizationId: z.string().uuid(), createdAt: z.string(), details: z.record(z.string(), z.unknown()) });
export const orderTransferClaimSchema = z.object({ id: z.string().uuid(), invoiceDocumentId: z.string().uuid(), documentId: z.string().uuid().nullable(), amountMinor: z.string(), currency: z.string(), paidAt: z.string(), comment: z.string(), status: paymentReviewStatusSchema, createdAt: z.string(), confirmedAt: z.string().nullable(), confirmedById: z.string().uuid().nullable(), receivedAmountMinor: z.string().nullable().optional(), checkedAt: z.string().nullable().optional(), nextCheckAt: z.string().nullable().optional(), supportTicketId: z.uuid().nullable().optional() });
export const orderReservationStateSchema = z.object({ status: z.enum(["NONE", "ACTIVE", "DUE", "HELD_TRANSFER", "HELD_EXTERNAL", "SETTLED", "EXPIRED"]), expiresAt: z.string().datetime().nullable() });
export const manualInvoiceReservationSchema = z.object({ dueAt: z.iso.datetime(), reviewUntil: z.iso.datetime().nullable(), releasedAt: z.iso.datetime().nullable(), timezone: z.string().optional() });
export const orderWorkflowResponseSchema = z.object({ corrections: z.array(transferCorrectionSchema).optional(), correctionPending: z.boolean().optional(), correctionTestMode: z.boolean().optional(), orderId: z.string().uuid(), order: supplierOrderResponseSchema, supplierContacts: supplierOrderContactsSchema.optional(), version: z.number().int(), status: z.string(), paymentStatus: z.string(), paymentChannel: z.enum(["CARD", "BANK_TRANSFER"]).optional(), invoiceDocumentId: z.string().uuid().nullable(), claims: z.array(orderTransferClaimSchema), events: z.array(orderWorkflowEventSchema), reservationState: orderReservationStateSchema.optional(), manualInvoiceReservation: manualInvoiceReservationSchema.optional(), paymentSummary: paymentSummarySchema.optional(), reductions: z.array(paymentReductionSchema).optional(), paymentReviewConfigured: z.boolean().optional(), returns: z.array(orderReturnSchema).optional(), paidParts: z.array(orderPaidPartSchema).optional(), canProposePaidPart: z.boolean().optional(),
  testWaybillSigning: z.literal(true).optional(),
  canRequestPartialCancellation: z.boolean().optional().describe("A fully paid bank-transfer pickup is eligible for a pre-handoff partial cancellation request."),
  pickupDefectWait: pickupDefectWaitSchema.optional().describe("The active or historical paid pickup defect proposal, including an exact substitute offer when selected. The proposed date applies only after acceptance."),
  platformaDelivery: z.object({ recipientName: z.string(), enabled: z.boolean(), trips: z.array(platformaDeliveryProgressSchema) }).optional() });
export const orderWorkflowResultSchema = z.object({ orderId: z.string().uuid(), version: z.number().int(), status: z.string(), paymentStatus: z.string(), eventId: z.string().uuid(), cartId: z.uuid().optional() });
export type OrderWorkflowCommand = z.infer<typeof orderWorkflowCommandSchema>;
export type OrderWorkflowResponse = z.infer<typeof orderWorkflowResponseSchema>;
export type OrderWorkflowResult = z.infer<typeof orderWorkflowResultSchema>;
