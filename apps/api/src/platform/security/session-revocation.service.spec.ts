import { UnauthorizedException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import { SessionRevocationService } from "./session-revocation.service";

function createService(session: unknown) {
  const findUnique = vi.fn(async () => session);
  const findCapability = vi.fn().mockResolvedValue(null);
  const service = new SessionRevocationService({ authSession: { findUnique }, organizationCapability: { findUnique: findCapability } } as never);
  return { service, findUnique, findCapability };
}

const primaryPolicy = { authenticationMethods: ["password"], organizationId: "buyer", allowMfaBootstrap: false, protectPrivilegedActions: true, signingAction: false };
const liveSession = { userId: "user-1", status: "ACTIVE", expiresAt: new Date(Date.now() + 600_000), authMethods: ["password"] };

describe("SessionRevocationService", () => {
  it("accepts an active session belonging to the JWT subject", async () => {
    const { service, findUnique } = createService({ userId: "user-1", status: "ACTIVE", expiresAt: new Date(Date.now() + 60_000) });
    await expect(service.assertActive("session-1", "user-1")).resolves.toBeUndefined();
    expect(findUnique).toHaveBeenCalledWith({ where: { id: "session-1", user: { status: "ACTIVE" } }, select: { userId: true, status: true, expiresAt: true, authMethods: true, activeOrganizationId: true, user: { select: { mfaFactor: { select: { status: true } } } } } });
  });
  it.each([null, { status: "PENDING" }, { status: "REVOKED" }])("allows ordinary workspace access with inactive MFA %j", async mfaFactor => {
    const { service } = createService({ ...liveSession, user: { mfaFactor } });
    await expect(service.assertActive("session", "user-1", primaryPolicy)).resolves.toBeUndefined();
  });

  it("requires active MFA for old primary tokens even after the same session has been elevated", async () => {
    const { service, findUnique } = createService({ ...liveSession, user: { mfaFactor: null } });
    await expect(service.assertActive("session", "user-1", primaryPolicy)).resolves.toBeUndefined();
    findUnique.mockResolvedValue({ ...liveSession, authMethods: ["password", "totp"], user: { mfaFactor: { status: "ACTIVE" } } });
    await expect(service.assertActive("session", "user-1", { ...primaryPolicy, protectPrivilegedActions: false })).rejects.toThrow("Multi-factor authentication is required");
    await expect(service.assertActive("session", "user-1", { ...primaryPolicy, allowMfaBootstrap: true })).resolves.toBeUndefined();
    await expect(service.assertActive("session", "user-1", { ...primaryPolicy, authenticationMethods: ["password", "totp"] })).resolves.toBeUndefined();
  });

  it("keeps required MFA for signature writes and ordinary operator login", async () => {
    const { service, findCapability } = createService({ ...liveSession, user: { mfaFactor: null } });
    await expect(service.assertActive("session", "user-1", { ...primaryPolicy, signingAction: true })).rejects.toMatchObject({ status: 403 });
    findCapability.mockResolvedValue({ organizationId: "operator" });
    await expect(service.assertActive("session", "user-1", { ...primaryPolicy, organizationId: "operator" })).rejects.toThrow("Multi-factor authentication is required");
  });
  it("rechecks operator membership on every password-session request", async () => {
    const findFirst = vi.fn().mockResolvedValue({ id: "member" });
    const service = new SessionRevocationService({ authSession: { findUnique: async () => ({ userId: "staff", status: "ACTIVE", expiresAt: new Date(Date.now() + 60_000), authMethods: ["password", "operator_password"], activeOrganizationId: "operator" }) }, organizationMembership: { findFirst } } as never);
    await expect(service.assertActive("session", "staff")).resolves.toBeUndefined();
    findFirst.mockResolvedValue(null);
    await expect(service.assertActive("session", "staff")).rejects.toThrow("отозван");
    expect(findFirst).toHaveBeenCalledTimes(2);
    expect(findFirst).toHaveBeenLastCalledWith(expect.objectContaining({ where: expect.objectContaining({ userId: "staff", organizationId: "operator", status: "ACTIVE", organization: { status: "ACTIVE", capabilities: { some: { capability: "MARKETPLACE_OPERATOR" } } } }) }));
  });

  it("rejects revoked sessions and bounds repeated database reads with a deny cache", async () => {
    const { service, findUnique } = createService({ userId: "user-1", status: "REVOKED", expiresAt: new Date(Date.now() + 60_000) });
    await expect(service.assertActive("session-1", "user-1")).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(service.assertActive("session-1", "user-1")).rejects.toBeInstanceOf(UnauthorizedException);
    expect(findUnique).toHaveBeenCalledTimes(1);
  });

  it("rejects subject mismatch and expired sessions", async () => {
    const { service: mismatch } = createService({ userId: "user-2", status: "ACTIVE", expiresAt: new Date(Date.now() + 60_000) });
    await expect(mismatch.assertActive("session-1", "user-1")).rejects.toBeInstanceOf(UnauthorizedException);

    const { service: expired } = createService({ userId: "user-1", status: "ACTIVE", expiresAt: new Date(Date.now() - 1) });
    await expect(expired.assertActive("session-1", "user-1")).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it("invalidates a session without waiting for cache expiry", async () => {
    const { service, findUnique } = createService({ userId: "user-1", status: "ACTIVE", expiresAt: new Date(Date.now() + 60_000) });
    service.invalidate("session-1");
    await expect(service.assertActive("session-1", "user-1")).rejects.toBeInstanceOf(UnauthorizedException);
    expect(findUnique).not.toHaveBeenCalled();
  });
});
