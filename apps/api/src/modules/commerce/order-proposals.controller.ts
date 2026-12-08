import { BadRequestException, Body, Controller, Get, Headers, Param, ParseUUIDPipe, Post } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { orderProposalCommandSchema } from "@marketplace/schemas";
import { ApiCoreBody, ApiCoreErrors, ApiCoreProtected, ApiCoreResponse, ApiUuidParam } from "../../platform/openapi/core-openapi";
import { OrderProposalsService } from "./order-proposals.service";

@ApiTags("commerce")
@ApiCoreProtected()
@ApiCoreErrors()
@Controller("supplier-orders/:orderId/proposals")
export class OrderProposalsController {
  constructor(private readonly proposals: OrderProposalsService) {}
  @Get()
  @ApiUuidParam("orderId", "Supplier order identifier")
  @ApiCoreResponse("OrderProposalsResponse")
  get(@Param("orderId", ParseUUIDPipe) id: string, @Headers("x-user-id") actorId: string, @Headers("x-organization-id") organizationId: string) {
    return this.proposals.get(id, { actorId, organizationId });
  }
  @Post()
  @ApiUuidParam("orderId", "Supplier order identifier")
  @ApiCoreBody("OrderProposalCommand")
  @ApiCoreResponse("OrderProposalResult", 201)
  execute(@Param("orderId", ParseUUIDPipe) id: string, @Body() body: unknown, @Headers("x-user-id") actorId: string, @Headers("x-organization-id") organizationId: string) {
    const parsed = orderProposalCommandSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.proposals.execute(id, parsed.data, { actorId, organizationId });
  }
}
