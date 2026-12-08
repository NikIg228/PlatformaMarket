import { ForbiddenException, Injectable, UnauthorizedException } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { hasMfaAuthentication, MFA_PROTECTED_ACTION_MESSAGE, MFA_REQUIRED_MESSAGE } from "./mfa-policy";

type RevokedCacheEntry = { expiresAt: number };

const DENY_CACHE_TTL_MS = 5_000;
const MAX_DENY_CACHE_ENTRIES = 10_000;

export type SessionMfaPolicy = {
  allowMfaBootstrap: boolean;
  authenticationMethods: readonly string[];
  organizationId?: string;
  protectPrivilegedActions: boolean;
  signingAction: boolean;
};

@Injectable()
export class SessionRevocationService {
  private readonly revoked = new Map<string, RevokedCacheEntry>();

  constructor(private readonly prisma: PrismaService) {}

  async assertActive(sessionId: string, userId: string, policy?: SessionMfaPolicy) {
    const now = Date.now();
    const cached = this.revoked.get(sessionId);
    if (cached) {
      if (cached.expiresAt > now) throw new UnauthorizedException("Authentication session is revoked or expired");
      this.revoked.delete(sessionId);
    }

    const session = await this.prisma.authSession.findUnique({
      where: { id: sessionId, user: { status: "ACTIVE" } },
      select: { userId: true, status: true, expiresAt: true, authMethods: true, activeOrganizationId: true,
        user: { select: { mfaFactor: { select: { status: true } } } } },
    });
    if (!session || session.userId !== userId || session.status !== "ACTIVE" || session.expiresAt.getTime() <= now) {
      this.rememberRevoked(sessionId, now);
      throw new UnauthorizedException("Authentication session is revoked or expired");
    }
    if (session.authMethods?.includes("operator_password")) {
      const membership = session.activeOrganizationId && await this.prisma.organizationMembership.findFirst({
        where: { userId, organizationId: session.activeOrganizationId, status: "ACTIVE", organization: { status: "ACTIVE", capabilities: { some: { capability: "MARKETPLACE_OPERATOR" } } } }, select: { id: true },
      });
      if (!membership) throw new UnauthorizedException("Доступ оператора отозван. Войдите заново.");
      if (policy?.authenticationMethods.includes("operator_password")) return;
    }
    if (!policy || policy.allowMfaBootstrap || (hasMfaAuthentication(policy.authenticationMethods) && hasMfaAuthentication(session.authMethods))) return;
    if (session.user?.mfaFactor?.status === "ACTIVE")
      throw new UnauthorizedException(MFA_REQUIRED_MESSAGE);
    if (policy.protectPrivilegedActions && policy.signingAction) throw new ForbiddenException(MFA_PROTECTED_ACTION_MESSAGE);
    if (policy.protectPrivilegedActions && policy.organizationId && await this.prisma.organizationCapability.findUnique({
      where: { organizationId_capability: { organizationId: policy.organizationId, capability: "MARKETPLACE_OPERATOR" } }, select: { organizationId: true },
    })) throw new UnauthorizedException(MFA_REQUIRED_MESSAGE);
  }

  invalidate(sessionId: string) {
    this.rememberRevoked(sessionId, Date.now());
  }

  private rememberRevoked(sessionId: string, now: number) {
    if (this.revoked.size >= MAX_DENY_CACHE_ENTRIES && !this.revoked.has(sessionId)) {
      const oldest = this.revoked.keys().next().value;
      if (oldest) this.revoked.delete(oldest);
    }
    this.revoked.set(sessionId, { expiresAt: now + DENY_CACHE_TTL_MS });
  }
}
