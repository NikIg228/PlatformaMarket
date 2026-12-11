import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, UnauthorizedException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { createHash, randomUUID } from "node:crypto";
import {
  commissionCreditApplicationSchema, commissionPackageListSchema, commissionPackageViewSchema, commissionReceiptMaxBytes, supplierCalendarFieldsSchema,
  type ApplyCommissionCredit, type CommissionDocumentKind, type CommissionPackageList, type CommissionPackageQuery, type CorrectCommissionPackage,
  type CommissionSettlement, type PublishCommissionPackage, type ReconcileCommissionPayment, type UploadCommissionReceipt,
} from "@marketplace/schemas";
import { PrismaService } from "../../platform/prisma/prisma.service";
import { FileUploadPolicyService } from "../../platform/security/file-upload-policy.service";
import { ObjectStorageService } from "../../platform/storage/object-storage.service";
import { AccessControlService } from "../access-control/access-control.service";
import { DocumentRendererService } from "../documents/document-renderer.service";
import type { SupplierActorContext } from "../suppliers/supplier-access.service";
import { commissionInvoiceBalance, commissionPackageDeadline, commissionTestCalendar, commissionTestMonthBounds } from "./commission-package-rules";
import { commissionSettlementMonth, commissionSnapshotOrders, projectCommissionSettlement, type CommissionSettlementEvent } from "./commission-settlement";
import { renderCommissionSettlementXlsx } from "./commission-settlement-xlsx";

const documentTitles = {
  INVOICE: "Счёт на оплату комиссии",
  CALCULATION: "Расчёт комиссии по заказам",
  ACT: "Акт оказанных услуг",
} satisfies Record<CommissionDocumentKind, string>;
const documentKinds = Object.keys(documentTitles) as CommissionDocumentKind[];
const uploadPurpose = "commission-payment-proof";
const bankReceiptConflict = "Банковская операция уже учтена с другими данными";
const revisionDetails = {
  documents: { select: { kind: true, fileName: true, sha256: true } },
  notification: { select: { status: true, sentAt: true } },
  declarations: { orderBy: { submittedAt: "asc" }, include: { asset: { select: { safeName: true } } } },
} satisfies Prisma.CommissionPackageRevisionInclude;
type Revision = Prisma.CommissionPackageRevisionGetPayload<{ include: typeof revisionDetails }>;
type Period = { id: string; month: string; supplierOrganizationId: string; operatorOrganizationId: string };
type PackageRevision = { period: Period; revision: Revision };

function checksum(body: Uint8Array) {
  return createHash("sha256").update(body).digest("hex");
}

function enabled() {
  return process.env.NODE_ENV === "test" && process.env.COMMISSION_PACKAGES_TEST_MODE === "true"
    && Boolean(process.env.POSTGRES_TEST_DATABASE_URL)
    && process.env.DATABASE_URL === process.env.POSTGRES_TEST_DATABASE_URL;
}

function major(minor: bigint) {
  const absolute = minor < 0n ? -minor : minor;
  return `${minor < 0n ? "−" : ""}${absolute / 100n},${String(absolute % 100n).padStart(2, "0")} KZT`;
}

@Injectable()
export class CommissionPackagesService {
  constructor(
    private readonly db: PrismaService,
    private readonly access: AccessControlService,
    private readonly renderer: DocumentRendererService,
    private readonly files: FileUploadPolicyService,
    private readonly storage: ObjectStorageService,
  ) {}

  private async authorize(context: SupplierActorContext, operator: boolean) {
    if (!context.actorId) throw new UnauthorizedException("Требуется вход в систему");
    if (!context.organizationId) throw new ForbiddenException("Требуется активная организация");
    const permission = operator ? "payment.reconcile" : "order.confirm";
    if (!await this.access.hasAll(context.actorId, context.organizationId, [permission]))
      throw new ForbiddenException("Недостаточно прав для доступа к комплектам комиссии");
    const capability = await this.db.organizationCapability.findFirst({ where: {
      organizationId: context.organizationId,
      capability: operator ? "MARKETPLACE_OPERATOR" : "SUPPLIER",
      organization: { commerceDataset: "TEST" },
    }, select: { capability: true } });
    if (!capability) throw new ForbiddenException("Требуется доступ к тестовой организации");
  }

  async list(query: CommissionPackageQuery, context: SupplierActorContext, operator: boolean): Promise<CommissionPackageList> {
    if (!enabled()) return { enabled: false, packages: [], settlements: [] };
    await this.authorize(context, operator);
    if (!operator && query.supplierId) throw new ForbiddenException("Доступен комплект своей организации");
    if (operator && !query.supplierId) return { enabled: true, packages: [], settlements: [] };
    const supplierId = query.supplierId ?? context.organizationId;
    return this.db.$transaction(async tx => {
      const periods = await tx.commissionPeriod.findMany({
        where: {
          supplierOrganizationId: supplierId,
          operatorOrganizationId: operator ? context.organizationId : undefined,
          month: query.month,
        },
        orderBy: { month: "desc" },
        include: { revisions: { orderBy: { revision: "desc" }, include: revisionDetails } },
      });
      const current = periods.flatMap(period => period.revisions[0] ? [{ period, revision: period.revisions[0] }] : []);
      if (!current.length) return { enabled: true, packages: [], settlements: [] };
      const settlements = await this.settlements(tx, supplierId, current);
      const packages = periods.flatMap(period => {
        const settlement = settlements.get(period.revisions[0]?.id ?? "");
        const cash = (settlement?.confirmedPayments ?? []).reduce((sum, entry) => sum + BigInt(entry.amountMinor), 0n);
        return period.revisions.map((revision, index) => this.view(period, revision, index === 0, cash,
          index === 0 ? BigInt(settlement?.appliedCreditMinor ?? "0") : 0n));
      });
      return commissionPackageListSchema.parse({ enabled: true, packages, settlements: [...settlements.values()] });
    }, { isolationLevel: "RepeatableRead" });
  }

  private async settlements(tx: Prisma.TransactionClient, supplierId: string, current: PackageRevision[]) {
    const bankReceipts = await tx.commissionBankReceipt.findMany({
      where: { periodId: { in: current.map(({ period }) => period.id) } },
      orderBy: [{ receivedAt: "asc" }, { id: "asc" }],
      select: { id: true, periodId: true, amountMinor: true, receivedAt: true },
    });
    const paymentsByPeriod = new Map<string, CommissionSettlement["confirmedPayments"]>();
    for (const { periodId, id, amountMinor, receivedAt } of bankReceipts) {
      const payments = paymentsByPeriod.get(periodId) ?? [];
      payments.push({ id, amountMinor: amountMinor.toFixed(0), receivedAt: receivedAt.toISOString() });
      paymentsByPeriod.set(periodId, payments);
    }
    const packageIds = current.map(({ revision }) => revision.id);
    const credits = await tx.commissionCreditApplication.findMany({ where: {
      OR: [{ sourcePackageId: { in: packageIds } }, { targetPackageId: { in: packageIds } }],
    } });
    const incoming = new Map<string, bigint>();
    const outgoing = new Map<string, bigint>();
    for (const credit of credits) {
      const amount = BigInt(credit.amountMinor.toFixed(0));
      incoming.set(credit.targetPackageId, (incoming.get(credit.targetPackageId) ?? 0n) + amount);
      outgoing.set(credit.sourcePackageId, (outgoing.get(credit.sourcePackageId) ?? 0n) + amount);
    }
    const orderNumbers = [...new Set(current.flatMap(({ revision }) => [...(commissionSnapshotOrders(revision.facts)?.keys() ?? [])]))];
    const returnInputs = await this.settlementEvents(tx, supplierId, orderNumbers);
    return new Map(current.map(({ period, revision }) => [revision.id, projectCommissionSettlement({
      packageId: revision.id, month: period.month, snapshot: revision.facts, accruedMinor: BigInt(revision.commissionMinor.toFixed(0)),
      confirmedPayments: paymentsByPeriod.get(period.id) ?? [], appliedCredit: incoming.get(revision.id),
      usedReturnCredit: outgoing.get(revision.id), ...returnInputs,
    })]));
  }

  private async settlementEvents(tx: Prisma.TransactionClient, supplierId: string, orderNumbers: string[]) {
    const orderHistory = new Map<string, CommissionSettlementEvent[]>();
    const monthsWithPositiveReceipts = new Set<string>();
    if (!orderNumbers.length) return { orderHistory, monthsWithPositiveReceipts };
    const supplierOrder = { supplierOrganizationId: supplierId, currency: "KZT", commerceDataset: "TEST" };
    const asOf = new Date();
    const history = await tx.commerceMetricEvent.findMany({
      where: {
        supplierOrder: { ...supplierOrder, orderNumber: { in: orderNumbers } },
        kind: { in: ["RETURNED", "RECEIVED"] }, occurredAt: { lte: asOf },
      },
      orderBy: [{ occurredAt: "asc" }, { id: "asc" }],
      select: { id: true, kind: true, occurredAt: true, commissionAmountMinor: true, supplierOrder: { select: { orderNumber: true } } },
    });
    for (const { supplierOrder: order, commissionAmountMinor, ...fact } of history) {
      const events = orderHistory.get(order.orderNumber) ?? [];
      events.push({ ...fact, orderNumber: order.orderNumber, amountMinor: BigInt(commissionAmountMinor.toFixed(0)) });
      orderHistory.set(order.orderNumber, events);
    }
    const firstReturn = history.find(fact => fact.kind === "RETURNED" && fact.commissionAmountMinor.lt(0));
    if (firstReturn) {
      const { from } = commissionTestMonthBounds(commissionSettlementMonth(firstReturn.occurredAt));
      const receiptDates = await tx.commerceMetricEvent.findMany({
        where: { supplierOrder, kind: "RECEIVED", commissionAmountMinor: { gt: 0 }, occurredAt: { gte: from, lte: asOf } },
        select: { occurredAt: true },
      });
      for (const { occurredAt } of receiptDates) monthsWithPositiveReceipts.add(commissionSettlementMonth(occurredAt));
    }
    return { orderHistory, monthsWithPositiveReceipts };
  }

  async publish(input: PublishCommissionPackage, context: SupplierActorContext) {
    await this.requireAccess(context, true);
    const { from, to } = commissionTestMonthBounds(input.month);
    if (to > new Date()) throw new BadRequestException("Расчётный месяц ещё не завершён");
    const supplier = await this.db.organization.findFirst({ where: {
      id: input.supplierId, status: "ACTIVE", commerceDataset: "TEST", capabilities: { some: { capability: "SUPPLIER" } },
    }, select: { id: true } });
    if (!supplier) throw new NotFoundException("Тестовый поставщик не найден");
    const agreement = await this.db.marketplaceAgreement.findFirst({ where: {
      supplierOrganizationId: supplier.id, operatorOrganizationId: context.organizationId, document: { status: "SIGNED" },
    }, select: { id: true } });
    if (!agreement) throw new NotFoundException("Тестовый поставщик не найден");
    return this.db.$transaction(async tx => {
      const key = { supplierOrganizationId: input.supplierId, month: input.month };
      await tx.commissionPeriod.createMany({ skipDuplicates: true, data: { ...key, operatorOrganizationId: context.organizationId } });
      const period = await tx.commissionPeriod.findUniqueOrThrow({ where: { supplierOrganizationId_month: key } });
      if (period.operatorOrganizationId !== context.organizationId) throw new NotFoundException("Расчётный месяц не найден");
      await this.lock(tx, period);
      const current = await this.latest(tx, period);
      if (current) return this.summarize(tx, period, current, true);
      const revision = await this.issue(tx, period, 1, null, from, to, context);
      return this.summarize(tx, period, revision, true);
    }, { timeout: 20_000 });
  }

  async correct(id: string, input: CorrectCommissionPackage, context: SupplierActorContext) {
    await this.requireAccess(context, true);
    return this.db.$transaction(async tx => {
      const { period, revision } = await this.scopedRevision(tx, id, context, true);
      await this.lock(tx, period);
      const latest = (await this.latest(tx, period))!;
      if (revision.revision !== input.expectedRevision) throw new ConflictException("Проверьте версию комплекта");
      const existing = await tx.commissionPackageRevision.findUnique({ where: {
        periodId_revision: { periodId: period.id, revision: input.expectedRevision + 1 },
      }, include: revisionDetails });
      if (existing?.reason === input.reason) return this.summarize(tx, period, existing, existing.id === latest.id);
      if (latest.id !== id) throw new ConflictException("Комплект уже исправлен");
      const allocations = await tx.commissionCreditApplication.count({ where: {
        OR: [{ sourcePackageId: id }, { targetPackageId: id }],
      } });
      if (allocations) throw new ConflictException("Комплект с проведённым зачётом требует отдельной сверки");
      const { from, to } = commissionTestMonthBounds(period.month);
      const corrected = await this.issue(tx, period, latest.revision + 1, input.reason, from, to, context);
      return this.summarize(tx, period, corrected, true);
    }, { timeout: 20_000 });
  }

  async upload(id: string, input: UploadCommissionReceipt, context: SupplierActorContext) {
    await this.requireAccess(context, false);
    const { period, revision } = await this.scopedRevision(this.db, id, context, false);
    const body = this.files.decodeBase64(input.contentBase64, commissionReceiptMaxBytes);
    const sha256 = checksum(body);
    const existing = revision.declarations.some(proof => proof.sha256 === sha256);
    if (existing) return this.summarize(this.db, period, revision, (await this.latest(this.db, period))?.id === id);
    const asset = await this.files.quarantine({
      organizationId: context.organizationId, actorId: context.actorId, purpose: uploadPurpose,
      fileName: input.fileName, body, allowedKinds: ["PDF"], maxBytes: commissionReceiptMaxBytes,
    });
    let linked = false;
    try {
      const result = await this.db.$transaction(async tx => {
        await this.lock(tx, period);
        const current = (await this.latest(tx, period))!;
        if (current.id !== id) throw new ConflictException("Квитанцию можно приложить к действующему счёту");
        if (!current.commissionMinor.gt(0)) throw new ConflictException("По счёту нет суммы к оплате");
        if (current.declarations.some(proof => proof.sha256 === sha256))
          return { view: await this.summarize(tx, period, current, true), linked: false };
        await tx.commissionPaymentProof.create({ data: { revisionId: id, assetId: asset.id, sha256 } });
        await tx.uploadAsset.update({ where: { id: asset.id }, data: { metadata: { commissionPackageRevisionId: id } } });
        await this.audit(tx, context, "commission.payment.declared", id, { sha256 });
        return { view: await this.summarize(tx, period, (await this.latest(tx, period))!, true), linked: true };
      });
      linked = result.linked;
      return result.view;
    } finally {
      if (!linked) await this.files.release(asset.id).catch(() => undefined);
    }
  }

  async reconcile(id: string, input: ReconcileCommissionPayment, context: SupplierActorContext) {
    await this.requireAccess(context, true);
    const receivedAt = new Date(input.receivedAt);
    if (receivedAt > new Date()) throw new BadRequestException("Дата поступления не может быть в будущем");
    return this.db.$transaction(async tx => {
      const { period, revision } = await this.scopedRevision(tx, id, context, true);
      await this.lock(tx, period);
      const current = (await this.latest(tx, period))!;
      // The bank reference is unique across all suppliers of this operator.
      const key = { operatorOrganizationId: context.organizationId, bankReference: input.bankReference };
      const existing = await tx.commissionBankReceipt.findUnique({ where: { operatorOrganizationId_bankReference: key } });
      if (existing) {
        if (existing.revisionId !== id || existing.amountMinor.toFixed(0) !== input.amountMinor || +existing.receivedAt !== +receivedAt)
          throw new ConflictException(bankReceiptConflict);
        return this.summarize(tx, period, revision, current.id === id);
      }
      if (current.id !== id || !current.commissionMinor.gt(0)) throw new ConflictException("Требуется действующий счёт с положительной суммой");
      if (receivedAt < current.availableAt) {
        const original = await tx.commissionPackageRevision.findUniqueOrThrow({ where: { periodId_revision: { periodId: period.id, revision: 1 } }, select: { availableAt: true } });
        if (receivedAt < original.availableAt) throw new BadRequestException("Дата поступления раньше выпуска счёта");
      }
      const inserted = await tx.commissionBankReceipt.createMany({ skipDuplicates: true, data: {
        ...key, periodId: period.id, revisionId: id, amountMinor: input.amountMinor, receivedAt,
      } });
      if (inserted.count !== 1) throw new ConflictException(bankReceiptConflict);
      await this.audit(tx, context, "commission.payment.confirmed", id, { bankReference: input.bankReference, amountMinor: input.amountMinor, receivedAt: input.receivedAt });
      return this.summarize(tx, period, current, true);
    });
  }

  async applyCredit(targetId: string, input: ApplyCommissionCredit, context: SupplierActorContext) {
    await this.requireAccess(context, true);
    return this.db.$transaction(async tx => {
      const source = await this.scopedRevision(tx, input.sourcePackageId, context, true);
      const target = await this.scopedRevision(tx, targetId, context, true);
      if (source.period.supplierOrganizationId !== target.period.supplierOrganizationId)
        throw new NotFoundException("Комплект комиссии не найден");
      if (source.period.month >= target.period.month)
        throw new ConflictException("Выберите счёт за более поздний расчётный месяц");
      // Lock months in chronological order, also serializing against bank reconciliation and corrections.
      await this.lock(tx, source.period);
      await this.lock(tx, target.period);
      const existing = await tx.commissionCreditApplication.findUnique({ where: { id: input.idempotencyKey } });
      if (existing) {
        if (existing.sourcePackageId !== input.sourcePackageId || existing.targetPackageId !== targetId || existing.amountMinor.toFixed(0) !== input.amountMinor)
          throw new ConflictException("Ключ зачёта уже использован с другими данными");
        return commissionCreditApplicationSchema.parse({ ...existing, amountMinor: existing.amountMinor.toFixed(0), appliedAt: existing.appliedAt.toISOString() });
      }
      if ((await this.latest(tx, source.period))?.id !== input.sourcePackageId || (await this.latest(tx, target.period))?.id !== targetId)
        throw new ConflictException("Для зачёта нужны действующие версии комплектов");
      const settlements = await this.settlements(tx, source.period.supplierOrganizationId, [source, target]);
      const origin = settlements.get(input.sourcePackageId)!;
      const destination = settlements.get(targetId)!;
      const amount = BigInt(input.amountMinor);
      if (origin.returnCreditMinor === null || origin.lateReturns.some(entry => commissionSettlementMonth(new Date(entry.occurredAt)) >= target.period.month))
        throw new ConflictException("Кредитовый остаток требует сверки или относится к более позднему периоду");
      if (amount > BigInt(origin.returnCreditMinor)) throw new ConflictException("Сумма превышает доступный кредитовый остаток");
      if (destination.debtMinor === null || amount > BigInt(destination.debtMinor))
        throw new ConflictException("Сумма превышает подтверждённый долг по счёту или долг требует сверки");
      const application = {
        id: input.idempotencyKey, sourcePackageId: input.sourcePackageId, targetPackageId: targetId,
        amountMinor: input.amountMinor, appliedAt: new Date(),
      };
      const inserted = await tx.commissionCreditApplication.createMany({ skipDuplicates: true, data: application });
      if (inserted.count !== 1) throw new ConflictException("Ключ зачёта уже использован");
      await this.audit(tx, context, "commission.credit.applied", targetId, {
        id: application.id, sourcePackageId: application.sourcePackageId, amountMinor: application.amountMinor,
      });
      return commissionCreditApplicationSchema.parse({ ...application, appliedAt: application.appliedAt.toISOString() });
    });
  }

  async exportSettlement(id: string, context: SupplierActorContext, operator: boolean) {
    await this.requireAccess(context, operator);
    const { invoice, settlement } = await this.db.$transaction(async tx => {
      const { period, revision } = await this.scopedRevision(tx, id, context, operator);
      if ((await this.latest(tx, period))?.id !== revision.id)
        throw new ConflictException("Выберите действующую версию комплекта комиссии");
      const settlements = await this.settlements(tx, period.supplierOrganizationId, [{ period, revision }]);
      const settlement = settlements.get(revision.id)!;
      const cash = settlement.confirmedPayments.reduce((total, payment) => total + BigInt(payment.amountMinor), 0n);
      const invoice = this.view(period, revision, true, cash, BigInt(settlement.appliedCreditMinor));
      return { invoice, settlement };
    }, { isolationLevel: "RepeatableRead" });
    const body = await renderCommissionSettlementXlsx(invoice, settlement);
    await this.requireAccess(context, operator);
    return { body, fileName: `settlement-${invoice.invoiceNumber}.xlsx` };
  }

  async download(id: string, kind: CommissionDocumentKind, context: SupplierActorContext, operator: boolean) {
    await this.requireAccess(context, operator);
    await this.scopedRevision(this.db, id, context, operator);
    const file = await this.db.commissionPackageFile.findUnique({ where: { revisionId_kind: { revisionId: id, kind } } });
    if (!file) throw new NotFoundException("Документ комплекта не найден");
    return this.checkedFile(file.content, file.sha256, file.fileName);
  }

  async downloadProof(id: string, proofId: string, context: SupplierActorContext, operator: boolean) {
    await this.requireAccess(context, operator);
    const { period } = await this.scopedRevision(this.db, id, context, operator);
    const proof = await this.db.commissionPaymentProof.findFirst({ where: {
      id: proofId, revisionId: id, asset: { organizationId: period.supplierOrganizationId, purpose: uploadPurpose, status: "CLEAN", deletedAt: null },
    }, include: { asset: true } });
    if (!proof) throw new NotFoundException("Квитанция не найдена");
    return this.checkedFile(await this.storage.get(proof.asset.storageKey), proof.sha256, proof.asset.safeName);
  }

  private async requireAccess(context: SupplierActorContext, operator: boolean) {
    if (!enabled()) throw new NotFoundException("Месячный комплект комиссии недоступен");
    await this.authorize(context, operator);
  }

  private async scopedRevision(tx: Prisma.TransactionClient, id: string, context: SupplierActorContext, operator: boolean) {
    const scope = operator ? { operatorOrganizationId: context.organizationId } : { supplierOrganizationId: context.organizationId };
    const result = await tx.commissionPackageRevision.findFirst({ where: { id, period: scope }, include: { ...revisionDetails, period: true } });
    if (!result) throw new NotFoundException("Комплект комиссии не найден");
    const { period, ...revision } = result;
    return { period, revision };
  }

  private async lock(tx: Prisma.TransactionClient, period: Period) {
    await tx.$queryRaw`SELECT id FROM "CommissionPeriod" WHERE id = ${period.id}::uuid FOR UPDATE`;
  }

  private latest(tx: Prisma.TransactionClient, period: Period) {
    return tx.commissionPackageRevision.findFirst({ where: { periodId: period.id }, orderBy: { revision: "desc" }, include: revisionDetails });
  }

  private async issue(tx: Prisma.TransactionClient, period: Period, revision: number, reason: string | null, from: Date, to: Date, context: SupplierActorContext) {
    const events = await tx.commerceMetricEvent.findMany({ where: {
      kind: { in: ["RECEIVED", "RETURNED"] }, occurredAt: { gte: from, lt: to },
      supplierOrder: { supplierOrganizationId: period.supplierOrganizationId, currency: "KZT", commerceDataset: "TEST" },
    }, orderBy: [{ occurredAt: "asc" }, { id: "asc" }], select: {
      id: true, occurredAt: true, kind: true, goodsAmountMinor: true, commissionAmountMinor: true,
      commissionRuleVersion: true, supplierOrder: { select: { orderNumber: true } },
    } });
    const facts = events.map(event => ({
      id: event.id, orderNumber: event.supplierOrder.orderNumber, occurredAt: event.occurredAt.toISOString(),
      kind: event.kind, goodsMinor: event.goodsAmountMinor.toFixed(0), commissionMinor: event.commissionAmountMinor.toFixed(0), rule: event.commissionRuleVersion,
    }));
    const accrued = facts.reduce((total, entry) => total + BigInt(entry.commissionMinor), 0n);
    const invoiceNumber = `COM-${period.month}-${period.id}-R${revision}`;
    const supplier = await tx.organization.findUniqueOrThrow({ where: { id: period.supplierOrganizationId }, select: { displayName: true } });
    const header = `Тестовый документ. Оплата реальными средствами запрещена.\nНомер комплекта ${invoiceNumber}\nРасчётный месяц ${period.month}\nПлатформа: Platforma Market\nПоставщик: ${supplier.displayName}${reason ? `\nИсправление версии ${revision - 1}: ${reason}` : ""}`;
    const date = new Intl.DateTimeFormat("ru-RU", { dateStyle: "short", timeZone: commissionTestCalendar.timezone });
    const rows = facts.map(entry => `${entry.orderNumber} · ${date.format(new Date(entry.occurredAt))} · ${entry.kind === "RETURNED" ? "Подтверждённый возврат" : "Подтверждённое получение"}\nБаза после скидок: ${major(BigInt(entry.goodsMinor))}. Ставка: 10%. Комиссия: ${major(BigInt(entry.commissionMinor))}.`);
    const totals = `Начисление за период: ${major(accrued)}.\nСумма счёта: ${major(accrued > 0n ? accrued : 0n)}.`;
    const details = {
      INVOICE: totals,
      CALCULATION: `${rows.length ? rows.join("\n\n") : "За период нет начислений и корректировок."}\n\n${totals}`,
      ACT: `Услуга: предоставление площадки Platforma Market.\n${totals}`,
    };
    const documents = await Promise.all(documentKinds.map(async kind => {
      const content = await this.renderer.render("PDF", documentTitles[kind], "{{text}}", { text: `${header}\n\n${details[kind]}` });
      return { kind, content: new Uint8Array(content), sha256: checksum(content), fileName: `${invoiceNumber}-${kind.toLowerCase()}.pdf` };
    }));
    const id = randomUUID();
    const revisionRow = await tx.commissionPackageRevision.create({ data: {
      id, revision, reason, invoiceNumber, commissionMinor: accrued.toString(), facts, calendar: commissionTestCalendar,
      availableAt: new Date(), period: { connect: { id: period.id } }, documents: { create: documents },
      notification: { create: {
        recipientOrganizationId: period.supplierOrganizationId, eventType: "CommissionPackageIssued", channel: "IN_APP",
        subject: `Комплект комиссии за ${period.month}`,
        body: `Доступны счёт, расчёт комиссии и акт оказанных услуг. Версия ${revision}.`,
        aggregateType: "CommissionPackageRevision", aggregateId: id, idempotencyKey: `commission-package:${id}`,
      } },
    }, include: revisionDetails });
    await this.audit(tx, context, "commission.package.issued", id, { invoiceNumber, revision, supplierId: period.supplierOrganizationId, commissionMinor: accrued.toString() });
    return revisionRow;
  }

  private async summarize(tx: Prisma.TransactionClient, period: Period, revision: Revision, isCurrent: boolean) {
    const cash = await tx.commissionBankReceipt.aggregate({ where: { periodId: period.id }, _sum: { amountMinor: true } });
    const credits = await tx.commissionCreditApplication.aggregate({ where: { targetPackageId: revision.id }, _sum: { amountMinor: true } });
    return this.view(period, revision, isCurrent, BigInt(cash._sum.amountMinor?.toFixed(0) ?? "0"),
      BigInt(credits._sum.amountMinor?.toFixed(0) ?? "0"));
  }

  private view(period: Period, revision: Revision, isCurrent: boolean, cash: bigint, appliedCredit: bigint) {
    const calendar = supplierCalendarFieldsSchema.parse(revision.calendar);
    const complete = documentKinds.every(kind => revision.documents.some(file => file.kind === kind));
    const sent = revision.notification.status === "SENT" ? revision.notification.sentAt : null;
    const due = commissionPackageDeadline(complete ? revision.availableAt : null, sent, calendar);
    const accrued = BigInt(revision.commissionMinor.toFixed(0));
    const receipts = revision.declarations.map(proof => ({ id: proof.id, fileName: proof.asset.safeName, submittedAt: proof.submittedAt.toISOString() }));
    return commissionPackageViewSchema.parse({
      id: revision.id, supplierId: period.supplierOrganizationId, month: period.month, timezone: calendar.timezone, currency: "KZT",
      revision: revision.revision, isCurrent, reason: revision.reason, invoiceNumber: revision.invoiceNumber,
      documents: revision.documents, availableAt: revision.availableAt.toISOString(), noticeSentAt: sent?.toISOString() ?? null,
      noticeStatus: sent ? "SENT" : ["FAILED", "DEAD"].includes(revision.notification.status) ? "FAILED" : "WAITING", dueAt: due?.toISOString() ?? null,
      commissionMinor: accrued.toString(), ...commissionInvoiceBalance(accrued, cash, isCurrent, receipts.length, appliedCredit), receipts,
    });
  }

  private checkedFile(content: Uint8Array, sha256: string, fileName: string) {
    if (checksum(content) !== sha256) throw new ConflictException("Контрольная сумма файла не совпадает");
    return { body: Buffer.from(content), fileName };
  }

  private audit(tx: Prisma.TransactionClient, context: SupplierActorContext, action: string, id: string, after: Prisma.InputJsonObject) {
    return tx.auditLog.create({ data: { ...context, action, entityType: "CommissionPackageRevision", entityId: id, after } });
  }
}
