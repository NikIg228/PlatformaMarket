import { BadRequestException, Body, Controller, Get, Header, Headers, Param, ParseUUIDPipe, Post, Query, StreamableFile } from "@nestjs/common";
import { ApiOkResponse, ApiProduces, ApiTags } from "@nestjs/swagger";
import {
  applyCommissionCreditSchema, commissionDocumentKindSchema, commissionDownloadQuerySchema, commissionPackageQuerySchema, correctCommissionPackageSchema,
  publishCommissionPackageSchema, reconcileCommissionPaymentSchema, uploadCommissionReceiptSchema,
} from "@marketplace/schemas";
import type { z } from "zod";
import { ApiCoreBody, ApiCoreErrors, ApiCoreProtected, ApiCoreQuery, ApiCoreResponse } from "../../platform/openapi/core-openapi";
import { CommissionPackagesService } from "./commission-packages.service";
import { commissionSettlementXlsxMime } from "./commission-settlement-xlsx";

function input<T>(schema: z.ZodType<T>, value: unknown) {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
  return parsed.data;
}

@ApiTags("commission-packages")
@ApiCoreProtected()
@ApiCoreErrors()
@Controller("commission-packages")
export class CommissionPackagesController {
  constructor(private readonly packages: CommissionPackagesService) {}

  @Get()
  @ApiCoreQuery("CommissionPackageQuery")
  @ApiCoreResponse("CommissionPackageList")
  list(@Query() query: unknown, @Headers("x-user-id") actorId: string, @Headers("x-organization-id") organizationId: string) {
    return this.packages.list(input(commissionPackageQuerySchema, query), { actorId, organizationId }, false);
  }

  @Get("operator")
  @ApiCoreQuery("CommissionPackageQuery")
  @ApiCoreResponse("CommissionPackageList")
  operatorList(@Query() query: unknown, @Headers("x-user-id") actorId: string, @Headers("x-organization-id") organizationId: string) {
    return this.packages.list(input(commissionPackageQuerySchema, query), { actorId, organizationId }, true);
  }

  @Post("operator/publish")
  @ApiCoreBody("PublishCommissionPackage")
  @ApiCoreResponse("CommissionPackageView", 201)
  publish(@Body() body: unknown, @Headers("x-user-id") actorId: string, @Headers("x-organization-id") organizationId: string) {
    return this.packages.publish(input(publishCommissionPackageSchema, body), { actorId, organizationId });
  }

  @Post("operator/:id/correct")
  @ApiCoreBody("CorrectCommissionPackage")
  @ApiCoreResponse("CommissionPackageView", 201)
  correct(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown, @Headers("x-user-id") actorId: string, @Headers("x-organization-id") organizationId: string) {
    return this.packages.correct(id, input(correctCommissionPackageSchema, body), { actorId, organizationId });
  }

  @Post(":id/receipts")
  @ApiCoreBody("UploadCommissionReceipt")
  @ApiCoreResponse("CommissionPackageView", 201)
  upload(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown, @Headers("x-user-id") actorId: string, @Headers("x-organization-id") organizationId: string) {
    return this.packages.upload(id, input(uploadCommissionReceiptSchema, body), { actorId, organizationId });
  }

  @Post("operator/:id/bank-receipts")
  @ApiCoreBody("ReconcileCommissionPayment")
  @ApiCoreResponse("CommissionPackageView", 201)
  reconcile(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown, @Headers("x-user-id") actorId: string, @Headers("x-organization-id") organizationId: string) {
    return this.packages.reconcile(id, input(reconcileCommissionPaymentSchema, body), { actorId, organizationId });
  }

  @Post("operator/:id/credit-applications")
  @ApiCoreBody("ApplyCommissionCredit")
  @ApiCoreResponse("CommissionCreditApplication", 201)
  applyCredit(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown, @Headers("x-user-id") actorId: string, @Headers("x-organization-id") organizationId: string) {
    return this.packages.applyCredit(id, input(applyCommissionCreditSchema, body), { actorId, organizationId });
  }

  @Get(":id/settlement.xlsx")
  @Header("Cache-Control", "private, no-store")
  @ApiCoreQuery("CommissionDownloadQuery")
  @ApiProduces(commissionSettlementXlsxMime)
  @ApiOkResponse({ schema: { type: "string", format: "binary" } })
  async settlement(@Param("id", ParseUUIDPipe) id: string, @Query() query: unknown, @Headers("x-user-id") actorId: string, @Headers("x-organization-id") organizationId: string) {
    const operator = input(commissionDownloadQuerySchema, query).scope === "operator";
    const { body, fileName } = await this.packages.exportSettlement(id, { actorId, organizationId }, operator);
    return new StreamableFile(body, { type: commissionSettlementXlsxMime, disposition: `attachment; filename="${fileName}"` });
  }

  @Get(":id/documents/:kind")
  @ApiCoreQuery("CommissionDownloadQuery")
  @ApiProduces("application/pdf")
  @ApiOkResponse({ schema: { type: "string", format: "binary" } })
  async document(@Param("id", ParseUUIDPipe) id: string, @Param("kind") kind: string, @Query() query: unknown, @Headers("x-user-id") actorId: string, @Headers("x-organization-id") organizationId: string) {
    const operator = input(commissionDownloadQuerySchema, query).scope === "operator";
    const file = await this.packages.download(id, input(commissionDocumentKindSchema, kind), { actorId, organizationId }, operator);
    return this.pdf(file);
  }

  @Get(":id/receipts/:receiptId")
  @ApiCoreQuery("CommissionDownloadQuery")
  @ApiProduces("application/pdf")
  @ApiOkResponse({ schema: { type: "string", format: "binary" } })
  async receipt(@Param("id", ParseUUIDPipe) id: string, @Param("receiptId", ParseUUIDPipe) receiptId: string, @Query() query: unknown, @Headers("x-user-id") actorId: string, @Headers("x-organization-id") organizationId: string) {
    const operator = input(commissionDownloadQuerySchema, query).scope === "operator";
    return this.pdf(await this.packages.downloadProof(id, receiptId, { actorId, organizationId }, operator));
  }

  private pdf(file: { body: Buffer; fileName: string }) {
    return new StreamableFile(file.body, { type: "application/pdf", disposition: `attachment; filename="${file.fileName}"` });
  }
}
