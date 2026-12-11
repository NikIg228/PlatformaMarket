import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  type OnModuleInit,
} from "@nestjs/common";
import {
  supplierColumnMappingSchema,
  supplierImportPreviewSchema, type SupplierImportPreviewInput,
  importTaxPreviewIssue, importVatSelection, type SupplierImportTaxPreviewInput, type SupplierImportTaxPreview,
  IMPORT_UPLOAD_MAX_BYTES,
  supplierImportRollbackResponseSchema,
  type ConfirmSupplierItemMatchInput,
  type CreateImportBatchInput,
  type RollbackImportBatchInput,
  type SupplierImportRollbackResponse,
} from "@marketplace/schemas";
import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../../platform/prisma/prisma.service";
import {
  SupplierAccessService,
  type SupplierActorContext,
} from "../suppliers/supplier-access.service";
import { ImportFileParser } from "./import-file.parser";
import { applyImportedInventory } from "./import-inventory";
import { resolveImportPrice } from "./import-vat";
import { storedVat } from "../vat/vat-rules";
import { previewImportTax } from "./import-tax-preview";
import {
  isConfidentAutomaticMatch,
  normalizeCatalogText,
  rankVariants,
  scoreVariant,
} from "./matching";
import { BackgroundQueueService } from "../../platform/jobs/background-queue.service";
import { FileUploadPolicyService } from "../../platform/security/file-upload-policy.service";
import { SearchProjectionService } from "../search/search-projection.service";
import { SupplierTermsService } from "../agreements/supplier-terms.service";
import { isCatalogSerializationConflict, lockCatalogVariantForAdoption } from "../catalog/catalog-adoption";

import { normalizeRow, mappingKey, lineComplianceStatus, rowFormatError, type RawRow } from "./import-row";

@Injectable()
export class ImportsService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: SupplierAccessService,
    private readonly fileParser: ImportFileParser,
    private readonly backgroundQueue: BackgroundQueueService,
    private readonly uploads: FileUploadPolicyService,
    private readonly searchProjection: SearchProjectionService,
    private readonly terms: SupplierTermsService,
  ) {}

  private rollbackResponse(rollbackEvidence: Prisma.JsonValue | null): SupplierImportRollbackResponse {
    if (!rollbackEvidence || typeof rollbackEvidence !== "object" || Array.isArray(rollbackEvidence))
      throw new ConflictException("Import batch rollback evidence is missing");
    const parsed = supplierImportRollbackResponseSchema.safeParse(rollbackEvidence.response);
    if (!parsed.success) throw new ConflictException("Import batch rollback evidence is invalid");
    return parsed.data;
  }

  private rollbackProductIds(rollbackEvidence: Prisma.JsonValue | null) {
    if (!rollbackEvidence || typeof rollbackEvidence !== "object" || Array.isArray(rollbackEvidence)) return [];
    const affected = rollbackEvidence.affected;
    if (!affected || typeof affected !== "object" || Array.isArray(affected) || !Array.isArray(affected.productIds)) return [];
    return affected.productIds.filter((productId): productId is string => typeof productId === "string");
  }

  private async rebuildRollbackProducts(rollbackEvidence: Prisma.JsonValue | null) {
    for (const productId of this.rollbackProductIds(rollbackEvidence)) await this.searchProjection.rebuildProduct(productId);
  }

  onModuleInit() {
    this.backgroundQueue.register("imports.process", async (payload) =>
      this.processBatch(
        String(payload.supplierOrganizationId ?? ""),
        String(payload.batchId ?? ""),
        {
          actorId: String(payload.actorId ?? ""),
          organizationId: String(payload.organizationId ?? ""),
        },
      ),
    );
  }

  async batches(supplierOrganizationId: string, context: SupplierActorContext, query: { cursor?: string; limit?: number } = {}) {
    await this.access.assertCanManage(supplierOrganizationId, context);
    const anchor = query.cursor ? await this.prisma.importBatch.findFirst({ where: { id: query.cursor, supplierOrganizationId }, select: { id: true, createdAt: true } }) : null;
    if (query.cursor && !anchor) throw new NotFoundException("Import history cursor not found");
    return this.prisma.importBatch.findMany({
      where: { supplierOrganizationId, ...(anchor ? { OR: [{ createdAt: { lt: anchor.createdAt } }, { createdAt: anchor.createdAt, id: { lt: anchor.id } }] } : {}) },
      include: { source: true, _count: { select: { rows: true } } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: query.limit ?? 50,
    });
  }

  async onboardingReadiness(
    supplierOrganizationId: string,
    context: SupplierActorContext,
  ) {
    await this.access.assertCanManage(supplierOrganizationId, context);
    const [
      organization,
      profile,
      credentials,
      warehouses,
      sources,
      batches,
      items,
      memories,
      complianceReady,
      complianceIssues,
      offers,
      prices,
      inventory,
      agreement,
      testOrders,
    ] = await Promise.all([
      this.prisma.organization.findUnique({
        where: { id: supplierOrganizationId },
        select: { id: true, displayName: true, bin: true },
      }),
      this.prisma.supplierProfile.findUnique({
        where: { organizationId: supplierOrganizationId },
        select: { organizationId: true },
      }),
      this.prisma.organizationCredential.count({
        where: {
          organizationId: supplierOrganizationId,
          status: "VERIFIED",
          OR: [{ validTo: null }, { validTo: { gt: new Date() } }],
        },
      }),
      this.prisma.warehouse.count({
        where: { supplierOrganizationId, status: "ACTIVE" },
      }),
      this.prisma.supplierDataSource.count({
        where: { supplierOrganizationId, status: "ACTIVE" },
      }),
      this.prisma.importBatch.count({
        where: {
          supplierOrganizationId,
          status: { in: ["COMPLETED", "COMPLETED_WITH_ERRORS"] },
        },
      }),
      this.prisma.supplierExternalItem.count({
        where: { supplierOrganizationId, matchedVariantId: { not: null } },
      }),
      this.prisma.supplierMappingMemory.count({
        where: { supplierOrganizationId, status: "ACTIVE" },
      }),
      this.prisma.supplierExternalItem.count({
        where: { supplierOrganizationId, complianceStatus: "READY" },
      }),
      this.prisma.supplierExternalItem.count({
        where: { supplierOrganizationId, complianceStatus: { not: "READY" } },
      }),
      this.prisma.supplierOffer.count({
        where: { supplierOrganizationId, status: "ACTIVE" },
      }),
      this.prisma.offerPrice.count({
        where: {
          offer: { supplierOrganizationId },
          status: "ACTIVE",
          OR: [{ validTo: null }, { validTo: { gt: new Date() } }],
        },
      }),
      this.prisma.inventoryBalance.count({
        where: {
          supplierOrganizationId,
          freshnessStatus: "FRESH",
          quantityAvailable: { gt: 0 },
        },
      }),
      this.terms.commercialState(supplierOrganizationId),
      this.prisma.supplierOrder.count({
        where: {
          supplierOrganizationId,
          status: { notIn: ["DRAFT", "CANCELLED", "REJECTED"] },
        },
      }),
    ]);
    const steps = [
      {
        id: "organization",
        label: "Организация",
        complete: Boolean(organization?.id && organization.bin),
        action: "Заполнить BIN и юридические данные",
      },
      {
        id: "profile",
        label: "Профиль поставщика",
        complete: Boolean(profile),
        action: "Создать профиль поставщика",
      },
      {
        id: "credentials",
        label: "Разрешительные документы",
        complete: credentials > 0,
        action: "Добавить и подтвердить credentials",
      },
      {
        id: "warehouse",
        label: "Склад",
        complete: warehouses > 0,
        action: "Добавить активный склад",
      },
      {
        id: "source",
        label: "Источник каталога",
        complete: sources > 0,
        action: "Подключить CSV, PDF, API или ERP",
      },
      {
        id: "import",
        label: "Импорт",
        complete: batches > 0,
        action: "Завершить первый импорт",
      },
      {
        id: "matching",
        label: "Сопоставление",
        complete: items > 0 && memories > 0,
        action: "Подтвердить matching и сохранить memory",
      },
      {
        id: "compliance",
        label: "Compliance карточек",
        complete:
          items > 0 && complianceReady === items && complianceIssues === 0,
        action: "Устранить regulatory/compliance блокеры по строкам",
      },
      {
        id: "agreement",
        label: "Договор принят",
        complete: agreement.contractAccepted,
        action: "Ознакомиться с документами и принять договор",
      },
      {
        id: "admission",
        label: "Поставщик допущен к работе",
        complete: agreement.admitted,
        action: "Дождаться проверки организации и полномочий оператором",
      },
      {
        id: "offer",
        label: "Offer и цена",
        complete: offers > 0 && prices > 0,
        action: "Подтвердить offer и цену",
      },
      {
        id: "inventory",
        label: "Остаток",
        complete: inventory > 0,
        action: "Передать свежий остаток",
      },
      {
        id: "test_order",
        label: "Контрольный заказ",
        complete: testOrders > 0,
        action: "Пройти reserve → confirm → payment/test order → release",
      },
    ];
    const completedSteps = steps.filter((step) => step.complete).length;
    return {
      supplierOrganizationId,
      organization,
      completedSteps,
      totalSteps: steps.length,
      progressPercent: Math.round((completedSteps / steps.length) * 100),
      readyForCommercialActivation: steps.every((step) => step.complete),
      steps,
      counts: {
        credentials,
        warehouses,
        sources,
        batches,
        matchedItems: items,
        mappingMemories: memories,
        complianceReady,
        complianceIssues,
        activeOffers: offers,
        activePrices: prices,
        freshInventory: inventory,
        activeAgreements: agreement.admitted ? 1 : 0,
        testOrders,
      },
    };
  }

  async batch(
    supplierOrganizationId: string,
    batchId: string,
    context: SupplierActorContext,
  ) {
    await this.access.assertCanManage(supplierOrganizationId, context);
    const batch = await this.prisma.importBatch.findFirst({
      where: { id: batchId, supplierOrganizationId },
      include: {
        source: true,
        rows: { orderBy: { rowNumber: "asc" }, take: 200 },
      },
    });
    if (!batch) throw new NotFoundException("Import batch not found");
    return batch;
  }

  async diagnostics(
    supplierOrganizationId: string,
    batchId: string,
    context: SupplierActorContext,
  ) {
    await this.access.assertCanManage(supplierOrganizationId, context);
    const batch = await this.prisma.importBatch.findFirst({
      where: { id: batchId, supplierOrganizationId },
      include: {
        rows: {
          select: {
            rowNumber: true,
            status: true,
            errorCode: true,
            errorMessage: true,
            normalizedData: true,
          },
        },
      },
    });
    if (!batch) throw new NotFoundException("Import batch not found");
    const byStatus = batch.rows.reduce<Record<string, number>>(
      (result, row) => {
        result[row.status] = (result[row.status] ?? 0) + 1;
        return result;
      },
      {},
    );
    const conflicts = batch.rows
      .filter(
        (row) => row.status === "MATCH_PENDING" || row.status === "REJECTED",
      )
      .slice(0, 200)
      .map((row) => ({
        rowNumber: row.rowNumber,
        status: row.status,
        code: row.errorCode,
        message: row.errorMessage,
        data: row.normalizedData,
      }));
    return {
      batchId,
      status: batch.status,
      totalRows: batch.totalRows,
      processedRows: batch.processedRows,
      errorRows: batch.errorRows,
      byStatus,
      conflictCount: conflicts.length,
      conflicts,
      idempotency:
        "A completed batch returns its persisted result without reprocessing; SupplierExternalItem remains unique by sourceId + externalId.",
    };
  }

  async createBatch(
    supplierOrganizationId: string,
    input: CreateImportBatchInput,
    context: SupplierActorContext,
  ) {
    if (supplierOrganizationId !== context.organizationId && (input.columnMapping.taxAcknowledged || input.columnMapping.defaultVat || input.columnMapping.vatMode || input.columnMapping.vatRate || input.columnMapping.vatBasis)) throw new ForbiddenException("Налоговые условия подтверждает представитель поставщика");
    await this.access.assertCanManage(supplierOrganizationId, context);
    await this.access.requireProfile(supplierOrganizationId);
    const source = await this.prisma.supplierDataSource.findFirst({
      where: { id: input.sourceId, supplierOrganizationId },
    });
    if (!source) throw new NotFoundException("Supplier data source not found");
    let uploadAssetId: string | null = null;
    let sourceChecksum: string | null = null;
    if (input.contentBase64) {
      const body = this.uploads.decodeBase64(input.contentBase64, IMPORT_UPLOAD_MAX_BYTES);
      sourceChecksum = createHash("sha256").update(body).digest("hex");
      const allowedKind =
        input.fileType === "EXCEL"
          ? "XLSX"
          : input.fileType === "PDF"
            ? "PDF"
            : "CSV";
      const asset = await this.uploads.quarantine({
        organizationId: supplierOrganizationId,
        actorId: context.actorId,
        purpose: "supplier-import",
        fileName: input.fileName,
        body,
        allowedKinds: [allowedKind],
        maxBytes: IMPORT_UPLOAD_MAX_BYTES,
      });
      uploadAssetId = asset.id;
    }
    try {
      const parsedFile = await this.fileParser.parseWithDiagnostics(input);
      const rows = parsedFile.rows;
      if (rows.length === 0 && input.fileType !== "PDF")
        throw new BadRequestException("Import does not contain data rows");
      const checksum =
        sourceChecksum ??
        createHash("sha256").update(JSON.stringify(rows)).digest("hex");
      return await this.prisma.$transaction(
        async (tx) => {
        const reviewedTax = await previewImportTax(tx, supplierOrganizationId, context.actorId,
          { columnMapping: input.columnMapping, rows: rows.map((rawData, index) => ({ rowNumber: parsedFile.rowNumbers?.[index] ?? index + 2, rawData })) });
        const taxPreview = input.taxPreviewHash ? reviewedTax : null;
        if (taxPreview && taxPreview.previewHash !== input.taxPreviewHash) throw new ConflictException("Налоговые условия или товары изменились после предпросмотра. Проверьте файл повторно");
        if (taxPreview && taxPreview.items.every(item => importTaxPreviewIssue(item))) throw new BadRequestException("В файле нет строк, готовых к обработке. Исправьте ошибки и проверьте файл повторно.");
        const initialTax = reviewedTax.items.some(item => item.kind === "INHERITED")
          ? await resolveImportPrice(tx, supplierOrganizationId, context.actorId, {}, { ...input.columnMapping, priceIncludesVat: true }, "0", null) : null;
        const batch = await tx.importBatch.create({
          data: {
            supplierOrganizationId,
            sourceId: input.sourceId,
            fileName: input.fileName,
            fileType: input.fileType,
            checksum,
            status: parsedFile.requiresReview ? "REVIEW_REQUIRED" : "MAPPED",
            columnMapping: { ...input.columnMapping, vatContext: { actorId: context.actorId, defaultTax: initialTax?.declaration ?? null }, taxPreview } as Prisma.InputJsonValue,
            extractionMetadata: parsedFile.metadata as Prisma.InputJsonValue,
            totalRows: rows.length,
            rows: {
              create: rows.map((rawData, index) => ({
                rowNumber: parsedFile.rowNumbers?.[index] ?? index + 2,
                rawData: rawData as Prisma.InputJsonValue,
              })),
            },
          },
          include: { _count: { select: { rows: true } } },
        });
        if (uploadAssetId)
          await tx.uploadAsset.update({
            where: { id: uploadAssetId },
            data: {
              metadata: { importBatchId: batch.id, sourceId: batch.sourceId },
            },
          });
        await tx.auditLog.create({
          data: {
            ...context,
            action: "import.batch.created",
            entityType: "ImportBatch",
            entityId: batch.id,
            after: batch,
          },
        });
        await tx.outboxEvent.create({
          data: {
            aggregateType: "ImportBatch",
            aggregateId: batch.id,
            eventType: "ImportBatchCreated",
            payload: {
              supplierOrganizationId,
              batchId: batch.id,
              totalRows: rows.length,
            },
          },
        });
        return batch;
        },
        { maxWait: 15_000, timeout: 60_000, isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
      );
    } catch (error) {
      if (uploadAssetId) await this.uploads.release(uploadAssetId, "Import batch creation failed");
      throw error;
    }
  }

  async previewFile(supplierOrganizationId: string, input: SupplierImportPreviewInput, context: SupplierActorContext) {
    await this.access.assertCanManage(supplierOrganizationId, context);
    await this.access.requireProfile(supplierOrganizationId);
    const body = this.uploads.decodeBase64(input.contentBase64, IMPORT_UPLOAD_MAX_BYTES);
    const asset = await this.uploads.quarantine({ organizationId: supplierOrganizationId, actorId: context.actorId,
      purpose: "supplier-import", fileName: input.fileName, body, allowedKinds: [input.fileType === "EXCEL" ? "XLSX" : "CSV"], maxBytes: IMPORT_UPLOAD_MAX_BYTES });
    try {
      const parsed = await this.fileParser.parseWithDiagnostics({ ...input, sourceId: supplierOrganizationId, columnMapping: { externalId: "Код", name: "Название" } });
      if (!parsed.rows.length) throw new BadRequestException("В файле нет строк с товарами.");
      const result = supplierImportPreviewSchema.safeParse({ headers: Object.keys(parsed.rows[0]!), rows: parsed.rows.map((rawData, index) => ({ rowNumber: parsed.rowNumbers?.[index] ?? index + 2, rawData })) });
      if (!result.success) throw new BadRequestException("Слишком длинные значения или слишком много столбцов в файле.");
      return result.data;
    } finally { await this.uploads.release(asset.id, "Import preview complete"); }
  }

  async previewTax(supplierOrganizationId: string, input: SupplierImportTaxPreviewInput, context: SupplierActorContext) {
    await this.access.assertCanManage(supplierOrganizationId, context);
    await this.access.requireProfile(supplierOrganizationId);
    return this.prisma.$transaction(tx => previewImportTax(tx, supplierOrganizationId, context.actorId, input),
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 60_000 });
  }

  async enqueueBatch(
    supplierOrganizationId: string,
    batchId: string,
    context: SupplierActorContext,
  ) {
    await this.access.assertCanManage(supplierOrganizationId, context);
    const batch = await this.prisma.importBatch.findFirst({
      where: { id: batchId, supplierOrganizationId },
      select: { id: true },
    });
    if (!batch) throw new NotFoundException("Import batch not found");
    const queued = await this.backgroundQueue.enqueue(
      "imports.process",
      {
        supplierOrganizationId,
        batchId,
        actorId: context.actorId,
        organizationId: context.organizationId,
      },
      { jobId: `import-${batchId}` },
    );
    return queued
      ? { queued: true, batchId }
      : {
          queued: false,
          batchId,
          result: await this.processBatch(
            supplierOrganizationId,
            batchId,
            context,
          ),
        };
  }

  async processBatch(
    supplierOrganizationId: string,
    batchId: string,
    context: SupplierActorContext,
  ) {
    await this.access.assertCanManage(supplierOrganizationId, context);
    const batch = await this.prisma.importBatch.findFirst({
      where: { id: batchId, supplierOrganizationId },
      include: { rows: { orderBy: { rowNumber: "asc" } } },
    });
    if (!batch) throw new NotFoundException("Import batch not found");
    if (["COMPLETED", "COMPLETED_WITH_ERRORS"].includes(batch.status))
      return batch;
    if (batch.status === "REVIEW_REQUIRED")
      throw new BadRequestException(
        "Import requires OCR or manual mapping before processing",
      );
    if (batch.status !== "MAPPED")
      throw new ConflictException(
        `Import batch cannot be processed from ${batch.status}`,
      );
    const mappingResult = supplierColumnMappingSchema.safeParse(
      batch.columnMapping,
    );
    if (!mappingResult.success)
      throw new BadRequestException("Import batch column mapping is invalid");
    const storedMapping = batch.columnMapping as Record<string, Prisma.JsonValue>;
    const vatContext = storedMapping.vatContext as { actorId: string; defaultTax: Prisma.JsonValue } | undefined;
    const taxActorId = vatContext?.actorId ?? context.actorId;
    const frozenDefault = vatContext ? storedVat(vatContext.defaultTax) : undefined;
    const taxPreview = storedMapping.taxPreview as unknown as SupplierImportTaxPreview | null;
    const previewByRow = new Map(taxPreview?.items.map(item => [item.rowNumber, item]));
    const variants = await this.prisma.productVariant.findMany({
      include: { product: { include: { brand: true, manufacturer: true } } },
    });
    const defaultWarehouse = await this.prisma.warehouse.findFirst({
      where: { supplierOrganizationId, status: "ACTIVE" },
      orderBy: { createdAt: "asc" },
    });
    const memories = await this.prisma.supplierMappingMemory.findMany({
      where: { supplierOrganizationId, status: "ACTIVE" },
      orderBy: { version: "desc" },
    });
    const memoryByKey = new Map<string, (typeof memories)[number]>();
    for (const memory of memories)
      if (!memoryByKey.has(memory.externalKey))
        memoryByKey.set(memory.externalKey, memory);
    const variantById = new Map(
      variants.map((variant) => [variant.id, variant]),
    );

    const claimed = await this.prisma.importBatch.updateMany({
      where: {
        id: batch.id,
        supplierOrganizationId,
        status: "MAPPED",
      },
      data: { status: "PROCESSING", startedAt: new Date(), completedAt: null },
    });
    if (claimed.count !== 1) {
      const current = await this.prisma.importBatch.findFirst({
        where: { id: batch.id, supplierOrganizationId },
      });
      if (
        current &&
        ["COMPLETED", "COMPLETED_WITH_ERRORS"].includes(current.status)
      )
        return current;
      throw new ConflictException("Import batch is already being processed");
    }
    let processedRows = 0;
    let errorRows = 0;
    let cursor = 0;
    const processRow = async (row: (typeof batch.rows)[number]) => {
      const normalized = normalizeRow(
        row.rawData as RawRow,
        mappingResult.data,
      );
      let formatError = rowFormatError(normalized);
      try { importVatSelection(row.rawData as RawRow, mappingResult.data); }
      catch { formatError = { code: "INVALID_VAT_TERMS", message: "Проверьте режим, ставку и основание НДС в строке" }; }
      const expectedTax = previewByRow.get(row.rowNumber);
      const previewIssue = importTaxPreviewIssue(expectedTax);
      if (!formatError && previewIssue) formatError = { code: "IMPORT_PREVIEW_REJECTED", message: previewIssue };
      if (formatError) {
        errorRows += 1;
        await this.prisma.importRow.update({
          where: { id: row.id },
          data: {
            status: "REJECTED",
            errorCode: formatError.code,
            errorMessage: formatError.message,
            normalizedData: normalized as Prisma.InputJsonValue,
          },
        });
        return;
      }
      try {
        await this.prisma.$transaction(
          async (tx) => {
            const item = await tx.supplierExternalItem.upsert({
              where: {
                sourceId_externalId: {
                  sourceId: batch.sourceId,
                  externalId: normalized.externalId,
                },
              },
              update: {
                importRowId: row.id,
                supplierSku: normalized.supplierSku,
                name: normalized.name,
                normalizedName: normalizeCatalogText(normalized.name),
                brandText: normalized.brand,
                manufacturerText: normalized.manufacturer,
                gtin: normalized.gtin,
                unitText: normalized.unit,
                rawData: row.rawData as Prisma.InputJsonValue,
              },
              create: {
                supplierOrganizationId,
                sourceId: batch.sourceId,
                importRowId: row.id,
                externalId: normalized.externalId,
                supplierSku: normalized.supplierSku,
                name: normalized.name,
                normalizedName: normalizeCatalogText(normalized.name),
                brandText: normalized.brand,
                manufacturerText: normalized.manufacturer,
                gtin: normalized.gtin,
                unitText: normalized.unit,
                rawData: row.rawData as Prisma.InputJsonValue,
              },
            });
            const memory = memoryByKey.get(mappingKey(normalized));
            const rememberedVariant = memory
              ? variantById.get(memory.productVariantId)
              : undefined;
            const candidates =
              rememberedVariant && memory
                ? [
                    {
                      variant: rememberedVariant,
                      score: Number(memory.confidence),
                      reasons: [
                        "mapping_memory",
                        ...scoreVariant(item, rememberedVariant).reasons,
                        ...(Array.isArray(memory.reasons)
                          ? memory.reasons.map(String)
                          : []),
                      ],
                    },
                  ]
                : rankVariants(item, variants);
            await tx.supplierItemMatchCandidate.deleteMany({
              where: { externalItemId: item.id, status: "PROPOSED" },
            });
            const best = candidates[0];
            const lineCompliance = lineComplianceStatus(
              normalized,
              Boolean(best?.variant.product.regulatoryClass),
            );
            await tx.supplierExternalItem.update({
              where: { id: item.id },
              data: {
                complianceStatus: lineCompliance.status,
                complianceReasons: lineCompliance.reasons,
              },
            });
            const exactMatch = isConfidentAutomaticMatch(candidates);
            if (expectedTax && expectedTax.variantId !== (exactMatch && best ? best.variant.id : null))
              throw new ConflictException("Сопоставление изменилось после предпросмотра. Проверьте строку повторно");
            if (exactMatch && best) {
              await lockCatalogVariantForAdoption(tx, best.variant.id);
              await tx.supplierItemMatchCandidate.updateMany({
                where: { externalItemId: item.id, status: "CONFIRMED" },
                data: { status: "REJECTED" },
              });
              await tx.supplierItemMatchCandidate.upsert({
                where: {
                  externalItemId_productVariantId: {
                    externalItemId: item.id,
                    productVariantId: best.variant.id,
                  },
                },
                update: {
                  score: best.score,
                  reasons: best.reasons,
                  status: "CONFIRMED",
                },
                create: {
                  externalItemId: item.id,
                  productVariantId: best.variant.id,
                  score: best.score,
                  reasons: best.reasons,
                  status: "CONFIRMED",
                },
              });
              await tx.supplierExternalItem.update({
                where: { id: item.id },
                data: { matchedVariantId: best.variant.id },
              });
              const key = mappingKey(normalized);
              const currentMemory = await tx.supplierMappingMemory.findFirst({
                where: {
                  supplierOrganizationId,
                  externalKey: key,
                  status: "ACTIVE",
                },
                orderBy: { version: "desc" },
              });
              if (
                !currentMemory ||
                currentMemory.productVariantId !== best.variant.id
              ) {
                if (currentMemory)
                  await tx.supplierMappingMemory.update({
                    where: { id: currentMemory.id },
                    data: { status: "REVOKED" },
                  });
                await tx.supplierMappingMemory.create({
                  data: {
                    supplierOrganizationId,
                    sourceId: batch.sourceId,
                    externalKey: key,
                    externalId: normalized.externalId,
                    supplierSku: normalized.supplierSku,
                    productVariantId: best.variant.id,
                    version: (currentMemory?.version ?? 0) + 1,
                    confidence: best.score,
                    reasons: best.reasons,
                  },
                });
              }
              const existingOffer = await tx.supplierOffer.findFirst({
                where: {
                  supplierOrganizationId,
                  productVariantId: best.variant.id,
                  saleUnitId: best.variant.saleUnitId ?? null,
                },
              });
              if (existingOffer) await tx.$queryRaw`SELECT "id" FROM "SupplierOffer" WHERE "id" = ${existingOffer.id}::uuid FOR UPDATE`;
              const previousPrice = existingOffer ? await tx.offerPrice.findFirst({ where: { offerId: existingOffer.id, status: "ACTIVE" }, orderBy: { createdAt: "desc" } }) : null;
              const currentOffer = existingOffer ? await tx.supplierOffer.findUniqueOrThrow({ where: { id: existingOffer.id } }) : null;
              if (expectedTax && (expectedTax.offerId !== (currentOffer?.id ?? null) || expectedTax.offerVersion !== (currentOffer?.version ?? null) || expectedTax.priceId !== (previousPrice?.id ?? null)))
                throw new ConflictException("Предложение изменилось после предпросмотра. Проверьте строку повторно");
              const offer =
                existingOffer ??
                (await tx.supplierOffer.create({
                  data: {
                    supplierOrganizationId,
                    productVariantId: best.variant.id,
                    saleUnitId: best.variant.saleUnitId,
                    sourceId: batch.sourceId,
                    supplierSku: normalized.supplierSku,
                    baseUnitsPerSaleUnit: 1,
                    minimumOrderQuantity: 1,
                    orderIncrement: 1,
                    confirmationMode: "MANUAL",
                    sourceType: "IMPORT",
                    externalId: normalized.externalId,
                    status: "DRAFT",
                    publication: { create: {} },
                  },
                }));
              await tx.$queryRaw`SELECT "id" FROM "SupplierOffer" WHERE "id" = ${offer.id}::uuid FOR UPDATE`;
              if (existingOffer)
                await tx.supplierOffer.update({
                  where: { id: existingOffer.id },
                  data: {
                    sourceId: batch.sourceId,
                    supplierSku: normalized.supplierSku,
                    externalId: normalized.externalId,
                    status: existingOffer.status,
                    version: { increment: 1 },
                  },
                });
              const amountMinor = normalized.priceMinor;
              if (
                amountMinor &&
                /^[1-9]\d{0,19}$/.test(amountMinor) &&
                /^[A-Z]{3}$/.test(normalized.currency ?? "")
              ) {
                const { declaration, ...priceData } = await resolveImportPrice(tx, supplierOrganizationId, taxActorId,
                  row.rawData as RawRow, mappingResult.data, amountMinor, previousPrice, frozenDefault);
                Object.assign(normalized, { priceMinor: priceData.amountMinor, taxSnapshot: declaration });
                await tx.offerPrice.updateMany({
                  where: { offerId: offer.id, status: "ACTIVE" },
                  data: { status: "INACTIVE", validTo: new Date() },
                });
                await tx.offerPrice.create({
                  data: {
                    offerId: offer.id,
                    ...priceData,
                    currency: normalized.currency!,
                    source: "IMPORT",
                    freshnessExpiresAt: new Date(
                      Date.now() + 24 * 60 * 60 * 1000,
                    ),
                  },
                });
                await tx.offerPriceHistory.create({
                  data: {
                    offerId: offer.id,
                    ...priceData,
                    currency: normalized.currency!,
                    source: "IMPORT",
                    reason: "Auto-created from exact supplier import match",
                  },
                });
              }
              const quantity = normalized.quantityOnHand;
              if (
                defaultWarehouse &&
                quantity !== null &&
                /^\d+(?:\.\d{1,6})?$/.test(quantity)
              ) {
                await applyImportedInventory(tx, { supplierOrganizationId, warehouseId: defaultWarehouse.id, productVariantId: best.variant.id, offerId: offer.id, quantity });
              }
              await tx.importRow.update({
                where: { id: row.id },
                data: {
                  status: "MATCHED",
                  normalizedData: normalized as Prisma.InputJsonValue,
                  errorCode: null,
                  errorMessage: null,
                },
              });
            } else if (candidates.length > 0) {
              if (normalized.priceMinor) {
                const price = await resolveImportPrice(tx, supplierOrganizationId, taxActorId,
                  row.rawData as RawRow, mappingResult.data, normalized.priceMinor, null, frozenDefault);
                Object.assign(normalized, { priceMinor: price.amountMinor, taxSnapshot: price.declaration });
              }
              await tx.supplierItemMatchCandidate.createMany({
                data: candidates.map(({ variant, score, reasons }) => ({
                  externalItemId: item.id,
                  productVariantId: variant.id,
                  score,
                  reasons,
                })),
              });
              await tx.importRow.update({
                where: { id: row.id },
                data: {
                  status: "MATCH_PENDING",
                  normalizedData: normalized as Prisma.InputJsonValue,
                  errorCode: null,
                  errorMessage: null,
                },
              });
            } else {
              if (normalized.priceMinor) {
                const price = await resolveImportPrice(tx, supplierOrganizationId, taxActorId,
                  row.rawData as RawRow, mappingResult.data, normalized.priceMinor, null, frozenDefault);
                Object.assign(normalized, { priceMinor: price.amountMinor, taxSnapshot: price.declaration });
              }
              await tx.productCandidate.upsert({
                where: { externalItemId: item.id },
                update: {
                  proposedName: item.name,
                  proposedSku: item.supplierSku,
                  proposedGtin: item.gtin,
                  proposedBrand: item.brandText,
                },
                create: {
                  supplierOrganizationId,
                  externalItemId: item.id,
                  proposedName: item.name,
                  proposedSku: item.supplierSku,
                  proposedGtin: item.gtin,
                  proposedBrand: item.brandText,
                },
              });
              await tx.importRow.update({
                where: { id: row.id },
                data: {
                  status: "MATCH_PENDING",
                  normalizedData: normalized as Prisma.InputJsonValue,
                  errorCode: null,
                  errorMessage: null,
                },
              });
            }
          },
          { maxWait: 15_000, timeout: 45_000 },
        );
        processedRows += 1;
      } catch (error) {
        errorRows += 1;
        const message =
          error instanceof Error
            ? error.message.slice(0, 500)
            : "Unknown row processing error";
        await this.prisma.importRow.update({
          where: { id: row.id },
          data: {
            status: "REJECTED",
            errorCode: "PROCESSING_ERROR",
            errorMessage: message,
            normalizedData: normalized as Prisma.InputJsonValue,
          },
        });
      }
    };
    const workers = Array.from(
      { length: Math.min(8, batch.rows.length) },
      async () => {
        while (cursor < batch.rows.length) {
          const row = batch.rows[cursor++];
          if (row) await processRow(row);
        }
      },
    );
    await Promise.all(workers);
    return this.prisma.$transaction(
      async (tx) => {
        const completed = await tx.importBatch.update({
          where: { id: batch.id },
          data: {
            status: errorRows > 0 ? "COMPLETED_WITH_ERRORS" : "COMPLETED",
            processedRows,
            errorRows,
            completedAt: new Date(),
          },
        });
        await tx.auditLog.create({
          data: {
            ...context,
            action: "import.batch.processed",
            entityType: "ImportBatch",
            entityId: batch.id,
            after: completed,
          },
        });
        await tx.outboxEvent.create({
          data: {
            aggregateType: "ImportBatch",
            aggregateId: batch.id,
            eventType: "ImportBatchProcessed",
            payload: {
              supplierOrganizationId,
              batchId: batch.id,
              processedRows,
              errorRows,
            },
          },
        });
        return completed;
      },
      { maxWait: 15_000, timeout: 45_000 },
    );
  }

  async rollbackBatch(
    supplierOrganizationId: string,
    batchId: string,
    input: RollbackImportBatchInput,
    context: SupplierActorContext,
  ): Promise<SupplierImportRollbackResponse> {
    await this.access.assertCanManage(supplierOrganizationId, context);
    const initial = await this.prisma.importBatch.findFirst({
      where: { id: batchId, supplierOrganizationId },
      select: { status: true, updatedAt: true, rollbackEvidence: true },
    });
    if (!initial) throw new NotFoundException("Import batch not found");
    if (initial.status === "ROLLED_BACK") {
      await this.rebuildRollbackProducts(initial.rollbackEvidence);
      return this.rollbackResponse(initial.rollbackEvidence);
    }
    if (!(["COMPLETED", "COMPLETED_WITH_ERRORS"] as const).includes(initial.status as "COMPLETED" | "COMPLETED_WITH_ERRORS"))
      throw new ConflictException(`Import batch cannot be rolled back from ${initial.status}`);
    if (initial.updatedAt.toISOString() !== input.expectedUpdatedAt)
      throw new ConflictException("Import batch was changed by another request");

    try {
      const result = await this.prisma.$transaction(async (tx) => {
        const batch = await tx.importBatch.findFirst({
          where: { id: batchId, supplierOrganizationId },
          include: {
            rows: {
              orderBy: { rowNumber: "asc" },
              include: {
                externalItem: { include: { productCandidate: true } },
              },
            },
          },
        });
        if (!batch) throw new NotFoundException("Import batch not found");
        if (batch.status === "ROLLED_BACK") return { response: this.rollbackResponse(batch.rollbackEvidence), productIds: this.rollbackProductIds(batch.rollbackEvidence) };
        if (!(batch.status === "COMPLETED" || batch.status === "COMPLETED_WITH_ERRORS"))
          throw new ConflictException(`Import batch cannot be rolled back from ${batch.status}`);
        if (batch.updatedAt.toISOString() !== input.expectedUpdatedAt)
          throw new ConflictException("Import batch was changed by another request");
        if (batch.rows.some((row) => row.status !== "REJECTED" && !row.externalItem))
          throw new ConflictException("Import batch effects were superseded by a later import and require manual remediation");

        const claimed = await tx.importBatch.updateMany({
          where: { id: batchId, supplierOrganizationId, status: { in: ["COMPLETED", "COMPLETED_WITH_ERRORS"] }, updatedAt: batch.updatedAt },
          data: { status: "ROLLING_BACK" },
        });
        if (claimed.count !== 1) throw new ConflictException("Import batch was changed by another request");

        const externalItems = batch.rows.flatMap((row) => row.externalItem ? [row.externalItem] : []);
        const externalItemIds = [...new Set(externalItems.map(({ id }) => id))];
        const externalIds = [...new Set(externalItems.map(({ externalId }) => externalId))];
        const candidateIds = [...new Set(externalItems.flatMap(({ productCandidate }) => productCandidate ? [productCandidate.id] : []))];
        const candidateProductIds = [...new Set(externalItems.flatMap(({ productCandidate }) => productCandidate?.approvedProductId ? [productCandidate.approvedProductId] : []))];
        const candidateVariantIds = [...new Set(externalItems.flatMap(({ productCandidate }) => productCandidate?.approvedVariantId ? [productCandidate.approvedVariantId] : []))];
        const offers = externalIds.length === 0 ? [] : await tx.supplierOffer.findMany({
          where: { supplierOrganizationId, sourceId: batch.sourceId, sourceType: "IMPORT", externalId: { in: externalIds } },
          include: {
            publication: true,
            productVariant: { select: { productId: true } },
            prices: { where: { status: { in: ["ACTIVE", "SCHEDULED"] } }, select: { id: true, status: true, amountMinor: true, currency: true } },
            inventoryBalances: { include: { reservations: { where: { status: "ACTIVE" }, select: { id: true } } } },
            _count: { select: { supplierOrderItems: true } },
          },
        });
        const batchStartedAt = batch.startedAt ?? batch.createdAt;
        if (offers.some((offer) => offer.createdAt < batchStartedAt))
          throw new ConflictException("Rollback would overwrite a commercial offer that existed before this batch");
        if (offers.some((offer) => offer._count.supplierOrderItems > 0 || offer.inventoryBalances.some(({ reservations }) => reservations.length > 0)))
          throw new ConflictException("Rollback is blocked because batch offers are already used by orders or active reservations");

        const products = candidateProductIds.length === 0 ? [] : await tx.product.findMany({
          where: { id: { in: candidateProductIds } },
          select: { id: true, status: true, externalMetadata: true },
        });
        if (products.some((product) => {
          const metadata = product.externalMetadata;
          return !metadata || typeof metadata !== "object" || Array.isArray(metadata) || metadata.batchId !== batchId;
        })) throw new ConflictException("Rollback cannot archive a canonical product that is not owned by this batch");

        if (candidateProductIds.length > 0) {
          // Offer adoption touches the same parent row before creating its offer.
          // A stale Serializable rollback must conflict rather than miss that adoption.
          await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "Product" WHERE "id" IN (${Prisma.join(candidateProductIds.map((id) => Prisma.sql`${id}::uuid`))}) ORDER BY "id" FOR UPDATE`);
        }
        const offerIds = offers.map(({ id }) => id);
        if (candidateProductIds.length > 0 || candidateVariantIds.length > 0) {
          const foreignSupplier = { supplierOrganizationId: { not: supplierOrganizationId } };
          const dependentVariant = await tx.productVariant.findFirst({
            where: { AND: [
              { OR: [{ id: { in: candidateVariantIds } }, { productId: { in: candidateProductIds } }] },
              { OR: [
                { id: { notIn: candidateVariantIds } },
                { productId: { notIn: candidateProductIds } },
                { supplierOffers: { some: { id: { notIn: offerIds } } } },
                { inventoryBalances: { some: foreignSupplier } },
                { inventoryLots: { some: foreignSupplier } },
                { inventoryReservations: { some: foreignSupplier } },
                { supplierItems: { some: foreignSupplier } },
                { mappingMemories: { some: foreignSupplier } },
                { approvedCandidates: { some: { id: { notIn: candidateIds } } } },
                { contractPrices: { some: foreignSupplier } },
              ] },
            ] }, select: { id: true },
          });
          const dependentProduct = await tx.product.findFirst({
            where: { id: { in: candidateProductIds }, OR: [
              { approvedCandidates: { some: { id: { notIn: candidateIds } } } },
              { contentSources: { some: foreignSupplier } },
              { correctionRequests: { some: foreignSupplier } },
            ] }, select: { id: true },
          });
          if (dependentVariant || dependentProduct)
            throw new ConflictException("Rollback cannot archive catalog data used outside this import batch");
        }

        const mappings = externalIds.length === 0 ? [] : await tx.supplierMappingMemory.findMany({
          where: { supplierOrganizationId, sourceId: batch.sourceId, externalId: { in: externalIds }, status: "ACTIVE" },
          include: { supersedes: true },
          orderBy: { version: "asc" },
        });
        const hasUploadAsset = Boolean(await tx.uploadAsset.findFirst({
          where: { organizationId: supplierOrganizationId, metadata: { path: ["importBatchId"], equals: batchId } },
          select: { id: true },
        }));
        const now = new Date();
        const productIds = [...new Set([
          ...products.map(({ id }) => id),
          ...offers.map(({ productVariant }) => productVariant.productId),
        ])];

        if (offerIds.length > 0) {
          await tx.offerPublication.updateMany({ where: { offerId: { in: offerIds } }, data: { status: "HIDDEN", marketplaceVisible: false, blockedReason: `Import batch rolled back: ${input.reason}` } });
          await tx.supplierOffer.updateMany({ where: { id: { in: offerIds } }, data: { status: "ARCHIVED", version: { increment: 1 } } });
          await tx.offerPrice.updateMany({ where: { offerId: { in: offerIds }, status: { in: ["ACTIVE", "SCHEDULED"] } }, data: { status: "INACTIVE", validTo: now } });
          await tx.inventoryBalance.updateMany({ where: { offerId: { in: offerIds } }, data: { quantityAvailable: 0, availabilityStatus: "OUT_OF_STOCK", freshnessStatus: "STALE", freshnessExpiresAt: now, version: { increment: 1 } } });
        }
        for (const mapping of mappings) {
          await tx.supplierMappingMemory.update({ where: { id: mapping.id }, data: { status: "REVOKED" } });
          if (mapping.supersedes) {
            const previousReasons = Array.isArray(mapping.supersedes.reasons) ? mapping.supersedes.reasons.map(String) : [];
            await tx.supplierMappingMemory.create({
              data: {
                supplierOrganizationId,
                sourceId: mapping.supersedes.sourceId,
                externalKey: mapping.supersedes.externalKey,
                externalId: mapping.supersedes.externalId,
                supplierSku: mapping.supersedes.supplierSku,
                productVariantId: mapping.supersedes.productVariantId,
                version: mapping.version + 1,
                status: "ACTIVE",
                confidence: mapping.supersedes.confidence,
                reasons: [...previousReasons, "restored_after_import_batch_rollback"],
                createdById: context.actorId,
                supersedesId: mapping.id,
              },
            });
          }
        }
        if (externalItemIds.length > 0) {
          await tx.supplierItemMatchCandidate.updateMany({ where: { externalItemId: { in: externalItemIds }, status: { in: ["PROPOSED", "CONFIRMED"] } }, data: { status: "REJECTED" } });
          for (const item of externalItems) {
            const previousReasons = Array.isArray(item.complianceReasons) ? item.complianceReasons.map(String) : [];
            await tx.supplierExternalItem.update({ where: { id: item.id }, data: { matchedVariantId: null, complianceStatus: "ROLLED_BACK", complianceReasons: [...previousReasons, "IMPORT_BATCH_ROLLED_BACK", input.reason] } });
          }
        }
        if (candidateIds.length > 0) await tx.productCandidate.updateMany({ where: { id: { in: candidateIds }, supplierOrganizationId }, data: { status: "ROLLED_BACK", rejectionReason: input.reason, decidedById: context.actorId, decidedAt: now } });
        if (candidateVariantIds.length > 0) {
          await tx.productPackaging.updateMany({ where: { productVariantId: { in: candidateVariantIds } }, data: { status: "INACTIVE", version: { increment: 1 } } });
          await tx.productVariant.updateMany({ where: { id: { in: candidateVariantIds } }, data: { status: "ARCHIVED", version: { increment: 1 } } });
        }
        if (candidateProductIds.length > 0) await tx.product.updateMany({ where: { id: { in: candidateProductIds } }, data: { status: "ARCHIVED", version: { increment: 1 } } });
        await tx.importRow.updateMany({ where: { batchId }, data: { status: "ROLLED_BACK" } });

        const response: SupplierImportRollbackResponse = {
          batchId,
          status: "ROLLED_BACK",
          rolledBackAt: now.toISOString(),
          reason: input.reason,
          preserved: { checksum: batch.checksum, rawRows: batch.rows.length, uploadAsset: hasUploadAsset },
          effects: {
            rows: batch.rows.length,
            externalItems: externalItemIds.length,
            offers: offers.length,
            prices: offers.reduce((count, offer) => count + offer.prices.length, 0),
            inventoryBalances: offers.reduce((count, offer) => count + offer.inventoryBalances.length, 0),
            mappingMemories: mappings.length,
            productCandidates: candidateIds.length,
            products: products.length,
          },
        };
        const rollbackEvidence = {
          version: 1,
          response,
          previousBatch: { status: batch.status, updatedAt: batch.updatedAt.toISOString(), processedRows: batch.processedRows, errorRows: batch.errorRows },
          affected: { externalItemIds, offerIds, candidateIds, candidateProductIds, candidateVariantIds, productIds, mappingMemoryIds: mappings.map(({ id }) => id) },
          before: {
            rows: batch.rows.map(({ id, rowNumber, status, errorCode, errorMessage }) => ({ id, rowNumber, status, errorCode, errorMessage })),
            externalItems: externalItems.map(({ id, matchedVariantId, complianceStatus, complianceReasons }) => ({ id, matchedVariantId, complianceStatus, complianceReasons })),
            offers: offers.map(({ id, status, version, publication, prices, inventoryBalances }) => ({
              id,
              status,
              version,
              publication: publication ? { status: publication.status, marketplaceVisible: publication.marketplaceVisible, blockedReason: publication.blockedReason, publishedAt: publication.publishedAt?.toISOString() ?? null } : null,
              prices: prices.map(({ id: priceId, status: priceStatus, amountMinor, currency }) => ({ id: priceId, status: priceStatus, amountMinor: amountMinor.toString(), currency })),
              inventoryBalances: inventoryBalances.map(({ id: balanceId, quantityOnHand, quantityReserved, quantityAvailable, availabilityStatus, freshnessStatus, version: balanceVersion }) => ({ id: balanceId, quantityOnHand: quantityOnHand.toString(), quantityReserved: quantityReserved.toString(), quantityAvailable: quantityAvailable.toString(), availabilityStatus, freshnessStatus, version: balanceVersion })),
            })),
            mappings: mappings.map(({ id, externalKey, productVariantId, version, status, supersedesId }) => ({ id, externalKey, productVariantId, version, status, supersedesId })),
            candidates: externalItems.flatMap(({ productCandidate }) => productCandidate ? [{ id: productCandidate.id, status: productCandidate.status, approvedProductId: productCandidate.approvedProductId, approvedVariantId: productCandidate.approvedVariantId }] : []),
            products,
          },
        };
        await tx.importBatch.update({ where: { id: batchId }, data: { status: "ROLLED_BACK", rollbackReason: input.reason, rollbackEvidence, rolledBackAt: now, rolledBackById: context.actorId } });
        await tx.auditLog.create({ data: { ...context, action: "import.batch.rolled_back", entityType: "ImportBatch", entityId: batchId, before: rollbackEvidence.previousBatch, after: response } });
        await tx.outboxEvent.create({ data: { aggregateType: "ImportBatch", aggregateId: batchId, eventType: "ImportBatchRolledBack", payload: { supplierOrganizationId, ...response } } });
        return { response, productIds };
      }, { maxWait: 15_000, timeout: 60_000, isolationLevel: Prisma.TransactionIsolationLevel.Serializable });

      for (const productId of result.productIds) await this.searchProjection.rebuildProduct(productId);
      return result.response;
    } catch (error) {
      if (isCatalogSerializationConflict(error))
        throw new ConflictException("Import batch changed concurrently; retry with current data");
      throw error;
    }
  }

  async externalItems(
    supplierOrganizationId: string,
    context: SupplierActorContext,
  ) {
    await this.access.assertCanManage(supplierOrganizationId, context);
    return this.prisma.supplierExternalItem.findMany({
      where: { supplierOrganizationId },
      include: {
        importRow: true,
        productCandidate: true,
        matchedVariant: { include: { product: true } },
        matchCandidates: {
          include: {
            productVariant: {
              include: {
                product: { include: { brand: true, manufacturer: true } },
              },
            },
          },
          orderBy: { score: "desc" },
        },
      },
      orderBy: { updatedAt: "desc" },
      take: 100,
    });
  }

  async confirmMatch(
    supplierOrganizationId: string,
    externalItemId: string,
    input: ConfirmSupplierItemMatchInput,
    context: SupplierActorContext,
  ) {
    await this.access.assertCanManage(supplierOrganizationId, context);
    const [item, variant] = await Promise.all([
      this.prisma.supplierExternalItem.findFirst({
        where: { id: externalItemId, supplierOrganizationId },
      }),
      this.prisma.productVariant.findUnique({
        where: { id: input.productVariantId },
      }),
    ]);
    if (!item) throw new NotFoundException("Supplier external item not found");
    if (!variant) throw new NotFoundException("Product variant not found");
    return this.prisma.$transaction(async (tx) => {
      await lockCatalogVariantForAdoption(tx, input.productVariantId);
      await tx.supplierItemMatchCandidate.updateMany({
        where: { externalItemId },
        data: { status: "REJECTED" },
      });
      await tx.supplierItemMatchCandidate.upsert({
        where: {
          externalItemId_productVariantId: {
            externalItemId,
            productVariantId: input.productVariantId,
          },
        },
        update: { status: "CONFIRMED" },
        create: {
          externalItemId,
          productVariantId: input.productVariantId,
          score: 1,
          reasons: ["manual_confirmation"],
          status: "CONFIRMED",
        },
      });
      const matched = await tx.supplierExternalItem.update({
        where: { id: externalItemId },
        data: { matchedVariantId: input.productVariantId },
      });
      const key = item.supplierSku
        ? `SKU:${normalizeCatalogText(item.supplierSku)}`
        : item.gtin
          ? `GTIN:${normalizeCatalogText(item.gtin)}`
          : `NAME:${item.normalizedName}`;
      const currentMemory = await tx.supplierMappingMemory.findFirst({
        where: { supplierOrganizationId, externalKey: key, status: "ACTIVE" },
        orderBy: { version: "desc" },
      });
      if (
        !currentMemory ||
        currentMemory.productVariantId !== input.productVariantId
      ) {
        if (currentMemory)
          await tx.supplierMappingMemory.update({
            where: { id: currentMemory.id },
            data: { status: "REVOKED" },
          });
        await tx.supplierMappingMemory.create({
          data: {
            supplierOrganizationId,
            externalKey: key,
            externalId: item.externalId,
            supplierSku: item.supplierSku,
            productVariantId: input.productVariantId,
            version: (currentMemory?.version ?? 0) + 1,
            confidence: 1,
            reasons: ["manual_confirmation"],
            createdById: context.actorId,
          },
        });
      }
      await tx.productCandidate.updateMany({
        where: { externalItemId, status: "PENDING" },
        data: {
          status: "REJECTED",
          rejectionReason: "Matched to an existing product variant",
          decidedById: context.actorId,
          decidedAt: new Date(),
        },
      });
      if (item.importRowId)
        await tx.importRow.update({
          where: { id: item.importRowId },
          data: { status: "MATCHED" },
        });
      await tx.auditLog.create({
        data: {
          ...context,
          action: "matching.item.confirmed",
          entityType: "SupplierExternalItem",
          entityId: externalItemId,
          before: item,
          after: matched,
        },
      });
      await tx.outboxEvent.create({
        data: {
          aggregateType: "SupplierExternalItem",
          aggregateId: externalItemId,
          eventType: "SupplierItemMatched",
          payload: {
            supplierOrganizationId,
            externalItemId,
            productVariantId: input.productVariantId,
          },
        },
      });
      return matched;
    });
  }
}
