import { BadRequestException, Body, Controller, Get, Header, Headers, Param, ParseUUIDPipe, Post, Res, StreamableFile } from "@nestjs/common";
import { ApiProduces, ApiResponse, ApiTags } from "@nestjs/swagger";
import type { Response } from "express";
import { prepareResupplyDocumentSchema } from "@marketplace/schemas";
import { ApiCoreBody, ApiCoreErrors, ApiCoreProtected, ApiCoreResponse, ApiUuidParam } from "../../platform/openapi/core-openapi";
import { ResupplyDocumentService } from "./resupply-document.service";

@ApiTags("documents")
@ApiCoreProtected()
@ApiCoreErrors()
@ApiUuidParam("orderId", "Supplier order identifier")
@ApiUuidParam("discrepancyId", "Discrepancy identifier")
@Controller("supplier-orders/:orderId/discrepancies/:discrepancyId/documents")
export class ResupplyDocumentController {
  constructor(private readonly service: ResupplyDocumentService) {}
  @Get()
  @ApiCoreResponse("ResupplyDocumentsResponse")
  list(@Param("orderId", ParseUUIDPipe) orderId: string, @Param("discrepancyId", ParseUUIDPipe) claimId: string,
    @Headers("x-user-id") actorId: string, @Headers("x-organization-id") organizationId: string) {
    return this.service.list(orderId, claimId, { actorId, organizationId });
  }
  @Post("prepare")
  @ApiCoreBody("PrepareResupplyDocumentRequest")
  @ApiCoreResponse("ResupplyDocumentView", 201)
  prepare(@Param("orderId", ParseUUIDPipe) orderId: string, @Param("discrepancyId", ParseUUIDPipe) claimId: string,
    @Body() body: unknown, @Headers("x-user-id") actorId: string, @Headers("x-organization-id") organizationId: string) {
    const parsed = prepareResupplyDocumentSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.service.prepare(orderId, claimId, parsed.data, { actorId, organizationId });
  }
  @Get("archive")
  @Header("Cache-Control", "private, no-store")
  @ApiProduces("application/zip")
  @ApiResponse({ status: 200, schema: { type: "string", format: "binary" } })
  async archive(@Param("orderId", ParseUUIDPipe) orderId: string, @Param("discrepancyId", ParseUUIDPipe) claimId: string,
    @Headers("x-user-id") actorId: string, @Headers("x-organization-id") organizationId: string, @Res({ passthrough: true }) response: Response) {
    const { body, fileName, checksum } = await this.service.downloadArchive(orderId, claimId, { actorId, organizationId });
    response.setHeader("ETag", `"${checksum}"`);
    return new StreamableFile(body, { type: "application/zip", disposition: `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`, length: body.length });
  }
  @Get(":documentId/download")
  @ApiUuidParam("documentId", "Working draft identifier")
  @ApiCoreResponse("DiscrepancyDownload")
  download(@Param("orderId", ParseUUIDPipe) orderId: string, @Param("discrepancyId", ParseUUIDPipe) claimId: string,
    @Param("documentId", ParseUUIDPipe) documentId: string, @Headers("x-user-id") actorId: string, @Headers("x-organization-id") organizationId: string) {
    return this.service.download(orderId, claimId, documentId, { actorId, organizationId });
  }
}
