import { expect, it, vi } from "vitest";
import { PermissionsGuard } from "./permissions.guard";

vi.mock("../../platform/config/environment", () => ({ environment: () => ({ JWT_REQUIRE_MFA: true }) }));

function check(permission: string, methods: string, granted = true) {
  const headers: Record<string, string> = { "x-user-id": "user", "x-organization-id": "org", "x-authentication-methods": methods };
  const context = { getHandler: () => undefined, getClass: () => undefined,
    switchToHttp: () => ({ getRequest: () => ({ header: (name: string) => headers[name] }) }) };
  const guard = new PermissionsGuard({ getAllAndOverride: () => [permission] } as never, { hasAll: async () => granted } as never);
  return guard.canActivate(context as never);
}

it("allows ordinary workspace permissions with a primary session", async () => {
  await expect(check("order.create", "password")).resolves.toBe(true);
});

it.each(["document.sign", "payment.capture", "refund.approve"])("keeps MFA for %s", async permission => {
  await expect(check(permission, "password")).rejects.toMatchObject({ status: 403, message: expect.stringContaining("двухфакторную") });
  await expect(check(permission, "password,totp")).resolves.toBe(true);
  await expect(check(permission, "password,totp", false)).rejects.toThrow("Insufficient permissions");
});
