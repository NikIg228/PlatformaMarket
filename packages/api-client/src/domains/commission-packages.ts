import type {
  ApplyCommissionCredit, CommissionCreditApplication, CommissionDocumentKind, CommissionPackageList, CommissionPackageQuery, CommissionPackageView, CorrectCommissionPackage,
  PublishCommissionPackage, ReconcileCommissionPayment, UploadCommissionReceipt,
} from "@marketplace/schemas";
import type { ClientTransport } from "../transport-contract";

const root = "/commission-packages";
const revisionPath = (id: string) => `${root}/${encodeURIComponent(id)}`;
const operatorRevision = (id: string) => `${root}/operator/${encodeURIComponent(id)}`;

export function listCommissionPackages(transport: ClientTransport, query: CommissionPackageQuery, operator: boolean, signal?: AbortSignal) {
  const params = new URLSearchParams();
  if (query.supplierId) params.set("supplierId", query.supplierId);
  if (query.month) params.set("month", query.month);
  return transport.get<CommissionPackageList>(`${root}${operator ? "/operator" : ""}${params.size ? `?${params}` : ""}`, { signal });
}

export function publishCommissionPackage(transport: ClientTransport, input: PublishCommissionPackage) {
  return transport.post<CommissionPackageView>(`${root}/operator/publish`, input);
}

export function correctCommissionPackage(transport: ClientTransport, id: string, input: CorrectCommissionPackage) {
  return transport.post<CommissionPackageView>(`${operatorRevision(id)}/correct`, input);
}

export function uploadCommissionReceipt(transport: ClientTransport, id: string, input: UploadCommissionReceipt) {
  return transport.post<CommissionPackageView>(`${revisionPath(id)}/receipts`, input);
}

export function reconcileCommissionPayment(transport: ClientTransport, id: string, input: ReconcileCommissionPayment) {
  return transport.post<CommissionPackageView>(`${operatorRevision(id)}/bank-receipts`, input);
}

export function applyCommissionCredit(transport: ClientTransport, id: string, input: ApplyCommissionCredit) {
  return transport.post<CommissionCreditApplication>(`${operatorRevision(id)}/credit-applications`, input);
}

export function downloadCommissionDocument(transport: ClientTransport, id: string, kind: CommissionDocumentKind, operator: boolean) {
  return transport.download(`${revisionPath(id)}/documents/${encodeURIComponent(kind)}${operator ? "?scope=operator" : ""}`);
}

export function downloadCommissionSettlement(transport: ClientTransport, id: string, operator: boolean) {
  return transport.download(`${revisionPath(id)}/settlement.xlsx${operator ? "?scope=operator" : ""}`);
}

export function downloadCommissionReceipt(transport: ClientTransport, id: string, receiptId: string, operator: boolean) {
  return transport.download(`${revisionPath(id)}/receipts/${encodeURIComponent(receiptId)}${operator ? "?scope=operator" : ""}`);
}
