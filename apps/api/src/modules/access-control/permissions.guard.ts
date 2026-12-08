import { CanActivate, ExecutionContext, ForbiddenException, Injectable, UnauthorizedException } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { Request } from "express";
import { AccessControlService } from "./access-control.service";
import { REQUIRED_PERMISSIONS } from "./require-permissions.decorator";
import { environment } from "../../platform/config/environment";
import { hasMfaAuthentication, MFA_PROTECTED_ACTION_MESSAGE } from "../../platform/security/mfa-policy";

const MFA_PROTECTED_PERMISSIONS = new Set([
  "document.sign", "payment.capture", "payment.merchant.manage", "payment.merchant.review",
  "payment.payout.manage", "payment.reconcile", "refund.approve",
]);

@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(private readonly reflector: Reflector, private readonly access: AccessControlService) {}

  async canActivate(context: ExecutionContext) {
    const required = this.reflector.getAllAndOverride<string[]>(REQUIRED_PERMISSIONS, [context.getHandler(), context.getClass()]) ?? [];
    if (required.length === 0) return true;
    const request = context.switchToHttp().getRequest<Request>();
    const userId = request.header("x-user-id");
    const organizationId = request.header("x-organization-id");
    if (!userId || !organizationId) throw new UnauthorizedException("Active user and organization context are required");
    if (!(await this.access.hasAll(userId, organizationId, required))) throw new ForbiddenException("Insufficient permissions");
    if (required.some(permission => MFA_PROTECTED_PERMISSIONS.has(permission)) && environment().JWT_REQUIRE_MFA) {
      const methods = request.header("x-authentication-methods")?.split(",") ?? [];
      if (!methods.includes("operator_password") && !hasMfaAuthentication(methods)) throw new ForbiddenException(MFA_PROTECTED_ACTION_MESSAGE);
    }
    return true;
  }
}
