import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { agentReconciliationSchema, type AgentReconciliation } from "@marketplace/schemas";
import { PrismaService } from "../../platform/prisma/prisma.service";
import { identityHash } from "../identity-signing/identity-signing.store";
import { NcaIdentityVerifierService } from "../identity-signing/nca-identity-verifier.service";
import { agentReconciliationOrderSelect, agentReconciliationRows } from "./agent-reconciliation-facts";
import { agentReconciliationTestDeadline, agentReconciliationTestEnabled } from "./agent-reconciliation-deadline";
import { renderAgentReconciliationTestPdf } from "./agent-reconciliation-test-pdf";

type Rows = AgentReconciliation["rows"];
const disputeSelection = { orderBy: { rowId: "asc" }, select: { rowId: true, reason: true, openedAt: true } } as const;
type Dispute = Prisma.AgentReconciliationDisputeGetPayload<{ select: typeof disputeSelection.select }>;
const receiptSelection = { select: { verifiedAt: true, originalSha256: true } } as const;
type Receipt = Prisma.AgentReconciliationTestSignatureGetPayload<typeof receiptSelection>;

@Injectable()
export class AgentReconciliationService {
  constructor(private readonly prisma: PrismaService, private readonly verifier: NcaIdentityVerifierService) {}

  async testSigningPdf(agentUserId: string, month: string) {
    if (!agentReconciliationTestEnabled()) throw new NotFoundException("Тестовый черновик недоступен");
    const saved = await this.prisma.agentReconciliationDraft.findFirst({
      where: { agentUserId, month, agent: { status: "ACTIVE" } }, select: { savedAt: true, rows: true, testSignature: { select: { original: true } } },
    });
    if (!saved) throw new NotFoundException("Тестовый черновик недоступен");
    if (saved.testSignature) return saved.testSignature.original;
    const rows = agentReconciliationSchema.shape.rows.parse(saved.rows);
    const reference = identityHash(Buffer.from(JSON.stringify([agentUserId, month, saved.savedAt.toISOString()])));
    return renderAgentReconciliationTestPdf(month, saved.savedAt, rows, reference);
  }

  async month(agentUserId: string, month: string, save = false): Promise<AgentReconciliation> {
    return this.prisma.$transaction(async tx => {
      await this.requireActive(tx, agentUserId, save);

      const from = new Date(`${month}-01T00:00:00.000Z`);
      const until = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + 1, 1));
      const now = new Date();
      if (from > now) throw new BadRequestException("Этот месяц ещё не начался");
      const key = { agentUserId, month };
      const saved = await tx.agentReconciliationDraft.findUnique({
        where: { agentUserId_month: key }, include: { disputes: disputeSelection, testSignature: receiptSelection },
      });
      if (saved) return this.view(month, saved.rows, saved.savedAt, false, saved.disputes, saved.testSignature);
      const completed = until <= now;
      if (save && !completed) throw new ConflictException("Черновик можно сохранить после окончания месяца");

      const rows = await this.rows(tx, agentUserId, from, completed ? until : now);
      if (!save) return this.view(month, rows, null, completed);
      await tx.agentReconciliationDraft.create({ data: { ...key, savedAt: now, rows } });
      await tx.auditLog.create({ data: { actorId: agentUserId, action: "agent.reconciliation.saved",
        entityType: "AgentReconciliationDraft", entityId: month, after: { rowCount: rows.length, timeZone: "UTC" } } });
      return this.view(month, rows, now, false);
    }, { isolationLevel: save ? Prisma.TransactionIsolationLevel.ReadCommitted : Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  async openDispute(agentUserId: string, month: string, rowId: string, reason: string) {
    return this.prisma.$transaction(async tx => {
      await this.requireActive(tx, agentUserId, true);
      const key = { agentUserId, month };
      const saved = await tx.agentReconciliationDraft.findUnique({
        where: { agentUserId_month: key }, include: { disputes: disputeSelection, testSignature: receiptSelection },
      });
      if (!saved) throw new NotFoundException("Строка сохранённой сверки не найдена");
      const rows = agentReconciliationSchema.shape.rows.parse(saved.rows);
      if (!rows.some(row => row.id === rowId)) throw new NotFoundException("Строка сохранённой сверки не найдена");
      const existing = saved.disputes.find(dispute => dispute.rowId === rowId);
      if (existing) {
        if (existing.reason !== reason) throw new ConflictException("По этой строке уже открыт спор");
        return this.view(month, rows, saved.savedAt, false, saved.disputes, saved.testSignature);
      }
      const dispute = await tx.agentReconciliationDispute.create({
        data: { ...key, rowId, reason }, select: disputeSelection.select,
      });
      await tx.auditLog.create({ data: { actorId: agentUserId, action: "agent.reconciliation.dispute_opened",
        entityType: "AgentReconciliationDispute", entityId: rowId, after: { month, openedAt: dispute.openedAt.toISOString() } } });
      return this.view(month, rows, saved.savedAt, false, [...saved.disputes, dispute], saved.testSignature);
    });
  }

  private async requireActive(tx: Prisma.TransactionClient, agentUserId: string, lock: boolean) {
    const profile = lock ? (await tx.$queryRaw<{ status: string }[]>`
      SELECT status FROM "SupplierAgentProfile" WHERE "userId" = ${agentUserId}::uuid FOR UPDATE
    `)[0] : await tx.supplierAgentProfile.findUnique({ where: { userId: agentUserId }, select: { status: true } });
    if (profile?.status !== "ACTIVE") throw new ForbiddenException("Агентская программа недоступна");
  }

  private view(month: string, data: unknown, savedAt: Date | null, canSave: boolean, disputes: Dispute[] = [], receipt: Receipt | null = null) {
    const rows = agentReconciliationSchema.shape.rows.parse(data);
    const disputedIds = new Set(disputes.map(dispute => dispute.rowId));
    const undisputedRowCount = rows.filter(row => row.kind !== "RETURN_REVIEW" &&
      row.kind !== "RECEIPT_CORRECTION" && !disputedIds.has(row.id)).length;
    const testSigningEnabled = Boolean(savedAt && agentReconciliationTestEnabled());
    return agentReconciliationSchema.parse({
      month, rows, savedAt: savedAt?.toISOString() ?? null, canSave, timeZone: "UTC", rateStatus: "UNAPPROVED",
      disputes: disputes.map(dispute => ({ ...dispute, status: "OPEN", openedAt: dispute.openedAt.toISOString() }))
        .sort((a, b) => a.rowId.localeCompare(b.rowId)),
      undisputedRowCount,
      testDeadline: savedAt && undisputedRowCount > 0 ? agentReconciliationTestDeadline(month) : null,
      testSignatureStatus: testSigningEnabled ? (receipt ? "VERIFIED" : "AWAITING_SIGNATURE") : null,
      testSignatureVerificationAvailable: testSigningEnabled && this.verifier.configured() ? true : undefined,
      testSignatureReceipt: testSigningEnabled && receipt ? { ...receipt, verifiedAt: receipt.verifiedAt.toISOString() } : undefined,
    });
  }

  private async rows(tx: Prisma.TransactionClient, agentUserId: string, from: Date, until: Date): Promise<Rows> {
    const range = { gte: from, lt: until };
    const scope = { supplier: { supplierAgentAttribution: { agentUserId } } } satisfies Prisma.SupplierOrderWhereInput;
    const [orders, corrections] = await Promise.all([tx.supplierOrder.findMany({
      where: {
        ...scope,
        OR: [
          { metricEvents: { some: { kind: "RECEIVED", occurredAt: range } } },
          { manualReturns: { some: { kind: "GOODS", goodsReceivedAt: range } } },
          // Pre-upgrade transaction timestamps can cross a month boundary.
          { supplier: { supplierAgentAttribution: { firstReceivedAt: range } },
            metricEvents: { some: { kind: "RECEIVED", occurredAt: { lt: from } } } },
        ],
      },
      select: { ...agentReconciliationOrderSelect, supplierOrganizationId: true },
    }), tx.agentReceiptCorrection.findMany({
      where: { confirmedAt: range, includedInReconciliation: true, receiptEvent: { supplierOrder: scope } },
      include: { receiptEvent: { select: { supplierOrder: { select: {
        orderNumber: true, currency: true, supplier: { select: { displayName: true } },
      } } } } },
    })]);
    const supplierIds = [...new Set(orders.filter(order => {
      const first = order.supplier.supplierAgentAttribution?.firstReceivedAt;
      return first && order.metricEvents.some(event => event.occurredAt < first);
    }).map(order => order.supplierOrganizationId))];
    const audits = supplierIds.length ? await tx.auditLog.findMany({
      where: { entityType: "SupplierAgentAttribution", action: "agent.supplier.first_receipt", entityId: { in: supplierIds } },
      select: { entityId: true, after: true, createdAt: true },
    }) : [];
    const anchors = new Map(audits.flatMap(audit => {
      const after = audit.after as { orderId?: string; receivedAt?: string } | null;
      return after?.orderId && after.receivedAt ? [[`${audit.entityId}:${after.orderId}:${after.receivedAt}`, audit.createdAt] as const] : [];
    }));
    const rows = orders.flatMap(order => agentReconciliationRows(order, from, until,
      anchors.get(`${order.supplierOrganizationId}:${order.id}:${order.supplier.supplierAgentAttribution?.firstReceivedAt?.toISOString()}`)));
    for (const correction of corrections) {
      const { supplier, orderNumber, currency } = correction.receiptEvent.supplierOrder;
      rows.push({
        id: correction.id, kind: "RECEIPT_CORRECTION", occurredAt: correction.confirmedAt.toISOString(),
        supplierName: supplier.displayName, orderNumber, currency, quantity: correction.quantity?.toFixed() ?? null,
        goodsAmountMinor: correction.goodsAmountMinor.negated().toFixed(0),
        receiptMonths: [correction.originalReceiptAt.toISOString().slice(0, 7)],
        correctedReceipt: { eventId: correction.receiptEventId, occurredAt: correction.originalReceiptAt.toISOString() },
      });
    }
    return rows.sort((a, b) => a.occurredAt.localeCompare(b.occurredAt) || a.id.localeCompare(b.id));
  }
}
