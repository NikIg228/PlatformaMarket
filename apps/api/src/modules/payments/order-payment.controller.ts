import { BadRequestException, Body, Controller, Get, Headers, Param, ParseUUIDPipe, Post, UseGuards } from "@nestjs/common";
import { orderCardPaymentSchema } from "@marketplace/schemas";
import { PermissionsGuard } from "../access-control/permissions.guard";
import { RequirePermissions } from "../access-control/require-permissions.decorator";
import { ApiCoreBody, ApiCoreErrors, ApiCoreProtected, ApiCoreResponse, ApiUuidParam } from "../../platform/openapi/core-openapi";
import { OrderPaymentService } from "./order-payment.service";

@Controller("supplier-orders/:orderId")
@UseGuards(PermissionsGuard)
@ApiCoreProtected()
@ApiCoreErrors()
export class OrderPaymentController {
  constructor(private readonly payments: OrderPaymentService) {}

  @Get("payment-options")
  @RequirePermissions("order.approve", "payment.view")
  @ApiUuidParam("orderId", "Clinic order identifier")
  @ApiCoreResponse("OrderPaymentOptionsResponse")
  options(@Param("orderId", ParseUUIDPipe) id: string, @Headers("x-user-id") actorId: string, @Headers("x-organization-id") organizationId: string) {
    return this.payments.options(id, { actorId, organizationId });
  }

  @Post("card-payment")
  @RequirePermissions("order.approve", "payment.view")
  @ApiUuidParam("orderId", "Clinic order identifier")
  @ApiCoreBody("OrderCardPaymentRequest")
  @ApiCoreResponse("OrderCardPaymentResponse", 201)
  start(@Param("orderId", ParseUUIDPipe) id: string, @Body() body: unknown, @Headers("x-user-id") actorId: string, @Headers("x-organization-id") organizationId: string) {
    const parsed = orderCardPaymentSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.payments.start(id, parsed.data, { actorId, organizationId });
  }
}
