import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException, ServiceUnavailableException, UnauthorizedException } from "@nestjs/common";
import { withWorkspaceReturn, type AuthEmailRegistration, type SocialExchangeInput, type WorkspaceContext } from "@marketplace/schemas";
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { passwordHash, passwordMatches } from "./password-codec";
import { redeemInvitation } from "./redeem-invitation";
import jwt from "jsonwebtoken";
import { Prisma } from "@prisma/client";
import { environment } from "../../platform/config/environment";
import { PrismaService } from "../../platform/prisma/prisma.service";
import { hasMfaAuthentication, MFA_REQUIRED_MESSAGE } from "../../platform/security/mfa-policy";
import { OidcVerifierService } from "./oidc-verifier.service";
import { OnboardingService } from "../onboarding/onboarding.service";
import { PlatformAuthorityPolicy } from "../access-control/platform-authority.policy";
import { authMailMode, deliverAuthMail, requireAuthMail } from "./auth-mail.delivery";
import { authMailTimeout } from "../../platform/config/auth-mail-relay";
import { setTimeout as delay } from "node:timers/promises";
import { verifyProfileEmailChange } from "./profile-email-verification";
import { lockSessionRows, logoutTargetSession } from "./session-logout";
import type { SessionLogoutRequest } from "@marketplace/schemas";
import { unlinkSocialIdentity } from "./social-unlink";
import { lockIdentityUser, requestRegistrationEmailCorrection, verifyRegistrationEmailCorrection } from "./registration-email";
import type { RegistrationEmailCorrection } from "@marketplace/schemas";

type RequestMetadata = { ipAddress?: string; userAgent?: string; correlationId?: string };
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const secureEqual = (left: string, right: string) => {
  const a = Buffer.from(left); const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
};

@Injectable()
export class AuthSessionsService {
  private readonly logger = new Logger(AuthSessionsService.name);
  clientOptions() { const config = environment(); return { localOperatorPasswordEnabled: config.LOCAL_OPERATOR_PASSWORD_LOGIN_ENABLED, emailDelivery: authMailMode(config) }; }
  constructor(
    private readonly prisma: PrismaService,
    private readonly oidc: OidcVerifierService,
    private readonly onboarding: OnboardingService,
    private readonly authority: PlatformAuthorityPolicy,
  ) {}

  private signingKey() {
    const config = environment();
    const key = (config.JWT_PRIVATE_KEY ?? config.JWT_SECRET)?.replaceAll("\\n", "\n");
    if (!key) throw new Error("JWT signing key is not configured");
    return { key, algorithm: config.JWT_PRIVATE_KEY ? "RS256" as const : "HS256" as const };
  }

  private issueAccessToken(userId: string, organizationIds: string[], activeOrganizationId: string | null, authMethods: string[], sessionId: string) {
    const config = environment();
    const signing = this.signingKey();
    return jwt.sign({ organization_ids: organizationIds, organization_id: activeOrganizationId ?? undefined, amr: authMethods }, signing.key, {
      algorithm: signing.algorithm,
      subject: userId,
      issuer: config.JWT_ISSUER ?? "dentmarket-kz",
      audience: config.JWT_AUDIENCE ?? "dentmarket-web",
      expiresIn: config.AUTH_ACCESS_TOKEN_TTL_SECONDS,
      jwtid: sessionId,
    });
  }

  private async memberships(userId: string) {
    return this.prisma.organizationMembership.findMany({ where: { userId, status: "ACTIVE", user: { status: "ACTIVE" }, organization: { status: "ACTIVE" } }, select: { organizationId: true, isPrimary: true }, orderBy: { acceptedAt: "asc" } });
  }

  async workspaceChoices(userId?: string): Promise<WorkspaceContext[]> {
    if (!userId) throw new UnauthorizedException("Войдите в аккаунт");
    const memberships = await this.prisma.organizationMembership.findMany({
      where: { userId, status: "ACTIVE", user: { status: "ACTIVE" }, organization: { status: "ACTIVE" } },
      select: { organization: { select: { id: true, displayName: true, capabilities: { select: { capability: true } } } } },
      orderBy: { acceptedAt: "asc" },
    });
    return memberships.map(({ organization }) => ({ organizationId: organization.id, organizationDisplayName: organization.displayName,
      capabilities: organization.capabilities.map(item => item.capability).filter((value): value is "BUYER" | "SUPPLIER" => value === "BUYER" || value === "SUPPLIER") })).filter(item => item.capabilities.length > 0);
  }

  async currentSession(refreshToken: string | undefined, csrfToken: string | undefined, workspace?: "BUYER" | "SUPPLIER") {
    if (!refreshToken || !csrfToken || csrfToken.length < 24) return null;
    const session = await this.prisma.authSession.findFirst({ where: { refreshTokenHash: hash(refreshToken), status: "ACTIVE", expiresAt: { gt: new Date() } },
      include: { user: { select: { id: true, email: true, displayName: true, status: true } } } });
    if (!session || session.user.status !== "ACTIVE" || !session.activeOrganizationId || session.authMethods.includes("operator_password")) return null;
    const workspaces = await this.workspaceChoices(session.userId);
    const active = workspaces.find(item => item.organizationId === session.activeOrganizationId);
    // Losing membership never silently selects a different organization.
    if (!active || (workspace && !active.capabilities.includes(workspace))) return null;
    const { id, email, displayName } = session.user;
    return { user: { id, email, displayName }, workspaces,
      sessionId: session.id, activeOrganizationId: session.activeOrganizationId,
      organizationIds: workspaces.map(item => item.organizationId), csrfToken,
      accessToken: this.issueAccessToken(id, workspaces.map(item => item.organizationId), active.organizationId, session.authMethods, session.id),
      accessTokenExpiresIn: environment().AUTH_ACCESS_TOKEN_TTL_SECONDS,
      refreshTokenExpiresAt: session.expiresAt.toISOString() };
  }

  async agentAccount(refreshToken?: string) {
    return (await this.agentSession(refreshToken)).account;
  }

  async personalCartAccount(refreshToken?: string) {
    const { account, sessionId } = await this.accountSession(refreshToken, true);
    return { ...account, sessionId };
  }

  agentSession(refreshToken?: string) {
    return this.accountSession(refreshToken);
  }

  private async accountSession(refreshToken?: string, personalOnly = false) {
    if (!refreshToken) throw new UnauthorizedException("Войдите в личный аккаунт");
    const session = await this.prisma.authSession.findFirst({ where: {
      refreshTokenHash: hash(refreshToken), status: "ACTIVE", expiresAt: { gt: new Date() },
      user: { status: "ACTIVE", emailVerifiedAt: { not: null } },
      ...(personalOnly ? { activeOrganizationId: null, organizationIds: { isEmpty: true } } : {}),
    }, select: { id: true, originLoginSessionId: true, authMethods: true, user: { select: { id: true, displayName: true, mfaFactor: { select: { status: true } } } } } });
    if (!session || session.originLoginSessionId !== session.id || session.authMethods.includes("operator_password"))
      throw new UnauthorizedException("Войдите в личный аккаунт");
    if (session.user.mfaFactor?.status === "ACTIVE" && !hasMfaAuthentication(session.authMethods))
      throw new UnauthorizedException(MFA_REQUIRED_MESSAGE);
    return { account: { id: session.user.id, displayName: session.user.displayName }, sessionId: session.id };
  }

  async workspaceContext(userId?: string, organizationId?: string, client: Prisma.TransactionClient = this.prisma): Promise<WorkspaceContext> {
    if (!userId || !organizationId) throw new UnauthorizedException("Войдите в аккаунт с активной организацией");
    const membership = await client.organizationMembership.findFirst({
      where: { userId, organizationId, status: "ACTIVE", user: { status: "ACTIVE" }, organization: { status: "ACTIVE" } },
      select: { organization: { select: { id: true, displayName: true, capabilities: { select: { capability: true } } } } },
    });
    if (!membership) throw new ForbiddenException("Доступ к организации недоступен. Обратитесь к владельцу организации.");
    return {
      organizationId: membership.organization.id,
      organizationDisplayName: membership.organization.displayName,
      capabilities: membership.organization.capabilities.map(item => item.capability)
        .filter((value): value is "BUYER" | "SUPPLIER" => value === "BUYER" || value === "SUPPLIER"),
    };
  }

  private async createSession(userId: string, organizationIds: string[], activeOrganizationId: string | null, authMethods: string[], metadata: RequestMetadata, origin?: { client: Prisma.TransactionClient; loginSessionId: string | null }) {
    const refreshToken = randomBytes(48).toString("base64url");
    const config = environment();
    const id = randomUUID();
    const session = await (origin?.client ?? this.prisma).authSession.create({ data: { id, originLoginSessionId: origin ? origin.loginSessionId : id, userId, familyId: randomUUID(), refreshTokenHash: hash(refreshToken), organizationIds, activeOrganizationId, authMethods, ipAddress: metadata.ipAddress, userAgent: metadata.userAgent, lastUsedAt: new Date(), expiresAt: new Date(Date.now() + config.AUTH_REFRESH_TOKEN_TTL_DAYS * 86_400_000) } });
    return { ...this.sessionPayload(session, refreshToken), refreshToken };
  }

  private async email(to: string, subject: string, text: string) {
    return deliverAuthMail(environment(), { to, subject, text });
  }

  private async issueEmailToken(userId: string, type: "EMAIL_VERIFICATION" | "PASSWORD_RESET", metadata?: Record<string, unknown>) {
    const config = environment();
    const raw = randomBytes(48).toString("base64url");
    const expiresAt = new Date(Date.now() + (type === "EMAIL_VERIFICATION" ? config.AUTH_EMAIL_VERIFICATION_TTL_HOURS * 3_600_000 : config.AUTH_PASSWORD_RESET_TTL_MINUTES * 60_000));
    await this.prisma.emailAuthToken.deleteMany({ where: { userId, type, consumedAt: null } });
    await this.prisma.emailAuthToken.create({ data: { userId, type, tokenHash: hash(raw), expiresAt, metadata: metadata as Prisma.InputJsonValue | undefined } });
    return { raw, expiresAt };
  }

  async registerEmail(input: AuthEmailRegistration, metadata: RequestMetadata) {
    requireAuthMail(environment());
    const existing = await this.prisma.user.findUnique({ where: { email: input.email } });
    if (existing) throw new ConflictException("Аккаунт с таким email уже существует. Войдите или восстановите пароль.");
    const user = await this.prisma.user.create({ data: { email: input.email, displayName: input.displayName, passwordHash: passwordHash(input.password) } });
    try {
      const token = await this.issueEmailToken(user.id, "EMAIL_VERIFICATION", input.registrationToken ? { registrationToken: input.registrationToken } : undefined);
      const link = withWorkspaceReturn(`${environment().AUTH_EMAIL_BASE_URL}/verify-email?token=${encodeURIComponent(token.raw)}`, input.returnTo);
      const delivery = await this.email(user.email, "Подтвердите email в PlatformaMarket", `Здравствуйте, ${user.displayName}!\n\nПодтвердите email по ссылке:\n${link}\n\nСсылка действует до ${token.expiresAt.toISOString()}.`);
      await this.prisma.securityEvent.create({ data: { type: "auth.email.registered", severity: "INFO", actorId: user.id, ipAddress: metadata.ipAddress, userAgent: metadata.userAgent } });
      return { ok: true as const, verificationRequired: true as const, email: user.email, delivery };
    } catch (error) {
      // Do not leave an unusable account behind when delivery is unavailable.
      // The user can retry registration immediately after the provider recovers.
      await this.prisma.$transaction([
        this.prisma.emailAuthToken.deleteMany({ where: { userId: user.id } }),
        this.prisma.user.delete({ where: { id: user.id } }),
      ]);
      throw error;
    }
  }

  async verifyEmail(rawToken: string, metadata: RequestMetadata) {
    const token = await this.prisma.emailAuthToken.findUnique({ where: { tokenHash: hash(rawToken) }, include: { user: true } });
    if (!token || token.user.status !== "ACTIVE" || token.type !== "EMAIL_VERIFICATION" || token.consumedAt || token.expiresAt <= new Date()) throw new UnauthorizedException("Ссылка подтверждения недействительна или истекла");
    const registrationToken = token.metadata && typeof token.metadata === "object" && !Array.isArray(token.metadata) && typeof (token.metadata as { registrationToken?: unknown }).registrationToken === "string" ? (token.metadata as { registrationToken: string }).registrationToken : undefined;
    let onboarding: { organizationId?: string; capability?: string; organizationDisplayName?: string } | null = null;
    let verifiedUser = token.user;
    await this.prisma.$transaction(async (tx) => {
      await lockIdentityUser(tx, token.userId);
      const currentUser = await tx.user.findUnique({ where: { id: token.userId } });
      if (!currentUser || currentUser.status !== "ACTIVE") throw new UnauthorizedException("Ссылка подтверждения недействительна или истекла");
      const claimed = await tx.emailAuthToken.updateMany({ where: { id: token.id, consumedAt: null, expiresAt: { gt: new Date() } }, data: { consumedAt: new Date() } });
      if (claimed.count !== 1) throw new UnauthorizedException("Ссылка подтверждения уже использована или истекла");
      if (token.metadata && typeof token.metadata === "object" && !Array.isArray(token.metadata) && token.metadata.purpose === "profile-email") {
        verifiedUser = await verifyProfileEmailChange(tx, token);
      } else if (token.metadata && typeof token.metadata === "object" && !Array.isArray(token.metadata) && token.metadata.purpose === "registration-email") {
        verifiedUser = await verifyRegistrationEmailCorrection(tx, token, currentUser);
      } else {
        verifiedUser = await tx.user.update({ where: { id: token.userId }, data: { emailVerifiedAt: new Date(), failedLoginAttempts: 0, lockedUntil: null } });
      }
      if (registrationToken) onboarding = await this.onboarding.claim(registrationToken, { id: verifiedUser.id, email: verifiedUser.email, displayName: verifiedUser.displayName }, tx);
    }, { maxWait: 15_000, timeout: 45_000 });
    const result = await this.passwordSession(verifiedUser, metadata);
    return { ...result, ...(onboarding ?? {}), verified: true };
  }

  correctRegistrationEmail(input: RegistrationEmailCorrection) {
    return requestRegistrationEmailCorrection(this.prisma, input);
  }

  private async passwordSession(user: { id: string; email: string; displayName: string }, metadata: RequestMetadata, preferredOrganizationId?: string, operatorPassword = false) {
    const memberships = await this.memberships(user.id);
    const organizationIds = memberships.map(({ organizationId }) => organizationId);
    if (preferredOrganizationId && !organizationIds.includes(preferredOrganizationId)) throw new UnauthorizedException("Активное членство недоступно");
    const activeOrganizationId = preferredOrganizationId ?? memberships.find(({ isPrimary }) => isPrimary)?.organizationId ?? organizationIds[0] ?? null;
    const session = await this.createSession(user.id, operatorPassword && preferredOrganizationId ? [preferredOrganizationId] : organizationIds, activeOrganizationId, operatorPassword ? ["password", "operator_password"] : ["password"], metadata);
    await this.prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
    return { user: { id: user.id, email: user.email, displayName: user.displayName }, ...session };
  }

  async loginLocalOperator(input: { email: string; password: string }, metadata: RequestMetadata) {
    if (!environment().LOCAL_OPERATOR_PASSWORD_LOGIN_ENABLED) throw new NotFoundException("Локальный вход отключён");
    return this.loginEmail(input, metadata, true);
  }

  async loginOperator(input: { email: string; password: string }, metadata: RequestMetadata) {
    return this.loginEmail(input, metadata, true, true);
  }

  async currentOperatorSession(refreshToken: string | undefined, csrfToken: string | undefined) {
    if (!refreshToken || !csrfToken || csrfToken.length < 24) return null;
    const session = await this.prisma.authSession.findFirst({ where: { refreshTokenHash: hash(refreshToken), status: "ACTIVE", expiresAt: { gt: new Date() }, authMethods: { has: "operator_password" } }, include: { user: { select: { id: true, email: true, displayName: true, status: true } } } });
    if (!session || session.user.status !== "ACTIVE" || !session.activeOrganizationId) return null;
    try { await this.authority.assertPlatformOperator({ actorId: session.userId, organizationId: session.activeOrganizationId }); }
    catch (error) { if (error instanceof ForbiddenException) return null; throw error; }
    const { id, email, displayName } = session.user;
    const { refreshToken: _refresh, ...payload } = this.sessionPayload({ ...session, organizationIds: [session.activeOrganizationId] }, refreshToken);
    return { ...payload, refreshTokenExpiresAt: session.expiresAt.toISOString(), user: { id, email, displayName }, csrfToken };
  }

  async loginEmail(input: { email: string; password: string }, metadata: RequestMetadata, operatorOnly = false, operatorPassword = false) {
    const user = await this.prisma.user.findUnique({ where: { email: input.email } });
    if (user?.lockedUntil && user.lockedUntil > new Date()) throw new UnauthorizedException("Слишком много попыток. Попробуйте позже");
    if (!user || !passwordMatches(input.password, user.passwordHash)) {
      if (user) {
        const nextFailures = user.failedLoginAttempts + 1;
        const recorded = await this.prisma.user.updateMany({
          where: { id: user.id, failedLoginAttempts: user.failedLoginAttempts, lockedUntil: user.lockedUntil },
          data: { failedLoginAttempts: { increment: 1 }, lockedUntil: nextFailures >= 5 ? new Date(Date.now() + 15 * 60_000) : user.lockedUntil },
        });
        if (recorded.count !== 1) throw new UnauthorizedException("Email или пароль указаны неверно");
      }
      throw new UnauthorizedException("Email или пароль указаны неверно");
    }
    if (user.status !== "ACTIVE") throw new UnauthorizedException("Доступ к аккаунту недоступен");
    if (!user.emailVerifiedAt) throw new UnauthorizedException("Сначала подтвердите email");
    let operatorOrganizationId: string | undefined;
    if (operatorOnly) {
      if (user.status !== "ACTIVE") throw new UnauthorizedException("Доступ оператора недоступен");
      const membership = await this.prisma.organizationMembership.findFirst({ where: { userId: user.id, status: "ACTIVE", organization: { status: "ACTIVE", capabilities: { some: { capability: "MARKETPLACE_OPERATOR" } } } }, select: { organizationId: true } });
      if (!membership) throw new UnauthorizedException("Этот раздел доступен только команде PlatformaMarket");
      await this.authority.assertPlatformOperator({ actorId: user.id, organizationId: membership.organizationId });
      operatorOrganizationId = membership.organizationId;
    }
    await this.prisma.user.update({ where: { id: user.id }, data: { failedLoginAttempts: 0, lockedUntil: null } });
    return this.passwordSession(user, metadata, operatorOrganizationId, operatorPassword);
  }

  async forgotPassword(email: string) {
    const delivery = requireAuthMail(environment());
    const started = performance.now();
    try {
      const user = await this.prisma.user.findUnique({ where: { email } });
      if (!user) throw new NotFoundException("Аккаунт не найден");
      {
        const token = await this.issueEmailToken(user.id, "PASSWORD_RESET");
        const link = `${environment().AUTH_EMAIL_BASE_URL}/reset-password?token=${encodeURIComponent(token.raw)}`;
        try { await this.email(user.email, "Восстановление пароля PlatformaMarket", `Сбросить пароль: ${link}\nСсылка действует до ${token.expiresAt.toISOString()}.`); }
        catch { await this.prisma.emailAuthToken.deleteMany({ where: { tokenHash: hash(token.raw), consumedAt: null } }); this.logger.warn("auth_password_reset_delivery_failed"); throw new ServiceUnavailableException("Не удалось отправить письмо. Попробуйте ещё раз позже."); }
      }
      return { ok: true as const, message: "Мы выслали письмо на указанный email.", delivery };
    } finally { await delay(Math.max(0, authMailTimeout(environment()) + 1_000 - (performance.now() - started))); }
  }

  async resetPassword(rawToken: string, password: string) {
    const token = await this.prisma.emailAuthToken.findUnique({ where: { tokenHash: hash(rawToken) }, include: { user: true } });
    if (!token || token.user.status !== "ACTIVE" || token.type !== "PASSWORD_RESET" || token.consumedAt || token.expiresAt <= new Date()) throw new UnauthorizedException("Ссылка восстановления недействительна или истекла");
    const nextHash = passwordHash(password);
    await this.prisma.$transaction(async tx => {
      const claimed = await tx.emailAuthToken.updateMany({ where: { id: token.id, consumedAt: null, expiresAt: { gt: new Date() } }, data: { consumedAt: new Date() } });
      if (claimed.count !== 1) throw new UnauthorizedException("Ссылка восстановления уже использована или истекла");
      await tx.user.update({ where: { id: token.userId }, data: { passwordHash: nextHash, failedLoginAttempts: 0, lockedUntil: null } });
      await tx.authSession.updateMany({ where: { userId: token.userId, status: "ACTIVE" }, data: { status: "REVOKED", revokedAt: new Date(), revokeReason: "password_reset" } });
      await tx.securityEvent.create({ data: { type: "auth.password.reset", severity: "INFO", actorId: token.userId } });
    });
    return { ok: true };
  }

  async demo(capability: "BUYER" | "SUPPLIER", metadata: RequestMetadata) {
    const email = capability === "BUYER" ? "buyer@marketplace.local" : "supplier@marketplace.local";
    const user = await this.prisma.user.findUnique({ where: { email }, include: { memberships: { where: { status: "ACTIVE", organization: { status: "ACTIVE", capabilities: { some: { capability } } } }, include: { organization: true }, orderBy: { acceptedAt: "asc" } } } });
    const membership = user?.memberships[0];
    if (!user || !membership) throw new NotFoundException("Демонстрационный аккаунт не подготовлен");
    const organizationIds = user.memberships.map(({ organizationId }) => organizationId);
    const session = await this.createSession(user.id, organizationIds, membership.organizationId, ["demo"], metadata);
    await this.prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
    return { user: { id: user.id, email: user.email, displayName: user.displayName }, capability, organizationId: membership.organizationId, organizationDisplayName: membership.organization.displayName, ...session };
  }

  private sessionPayload(session: { id: string; userId: string; organizationIds: string[]; activeOrganizationId: string | null; authMethods: string[]; expiresAt: Date }, refreshToken: string) {
    const config = environment();
    return {
      accessToken: this.issueAccessToken(session.userId, session.organizationIds, session.activeOrganizationId, session.authMethods, session.id),
      accessTokenExpiresIn: config.AUTH_ACCESS_TOKEN_TTL_SECONDS,
      refreshToken,
      refreshTokenExpiresAt: session.expiresAt,
      sessionId: session.id,
      activeOrganizationId: session.activeOrganizationId,
      organizationIds: session.organizationIds,
    };
  }

  private async acceptInvitation(token: string, userId: string, email: string) {
    const invitation = await this.prisma.membershipInvitation.findUnique({ where: { tokenHash: hash(token) }, include: { roles: true } });
    if (!invitation || invitation.email.toLowerCase() !== email || invitation.status !== "PENDING") throw new BadRequestException("Invitation is invalid for this account");
    if (invitation.expiresAt <= new Date()) throw new BadRequestException("Invitation has expired");
    await this.authority.assertRolesBelongToOrganization(
      invitation.organizationId,
      invitation.roles.map(({ roleId }) => roleId),
    );
    await redeemInvitation(this.prisma, token, { userId, email });
  }

  async exchange(input: SocialExchangeInput, metadata: RequestMetadata) {
    const verified = await this.oidc.verify(input.provider, input.idToken);
    const identity = await this.prisma.externalIdentity.findUnique({ where: { provider_subject: { provider: input.provider, subject: verified.subject } }, include: { user: true } });
    let user = identity?.user;
    if (!user) {
      user = await this.prisma.$transaction(async (tx) => {
        const existing = await tx.user.findUnique({ where: { email: verified.email } });
        const resolved = existing ?? await tx.user.create({ data: { email: verified.email, displayName: verified.displayName, emailVerifiedAt: new Date() } });
        try {
          await tx.externalIdentity.create({ data: { userId: resolved.id, provider: input.provider, subject: verified.subject, email: verified.email, emailVerified: true, profile: verified.profile as Prisma.InputJsonValue, lastLoginAt: new Date() } });
        } catch (error) {
          if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") throw new ConflictException("This social account is already linked");
          throw error;
        }
        await tx.auditLog.create({ data: { actorId: resolved.id, action: existing ? "identity.social.linked" : "identity.social.registered", entityType: "User", entityId: resolved.id, after: { provider: input.provider, email: verified.email } } });
        return resolved;
      });
    } else if (identity?.email.toLowerCase() !== verified.email) {
      throw new UnauthorizedException("Social account email changed; relinking is required");
    }
    if (user.status !== "ACTIVE") throw new UnauthorizedException("Доступ к аккаунту недоступен");
    if (input.invitationToken) await this.acceptInvitation(input.invitationToken, user.id, verified.email);
    const onboarding = input.registrationToken ? await this.onboarding.claim(input.registrationToken, { id: user.id, email: user.email, displayName: user.displayName }) : null;
    const memberships = await this.memberships(user.id);
    const organizationIds = memberships.map(({ organizationId }) => organizationId);
    const requested = input.organizationId;
    if (requested && !organizationIds.includes(requested)) throw new UnauthorizedException("Requested organization is not available to this account");
    const activeOrganizationId = requested ?? memberships.find(({ isPrimary }) => isPrimary)?.organizationId ?? organizationIds[0] ?? null;
    const refreshToken = randomBytes(48).toString("base64url");
    const config = environment();
    const session = await this.prisma.$transaction(async (tx) => {
      const id = randomUUID();
      const created = await tx.authSession.create({ data: { id, originLoginSessionId: id, userId: user!.id, familyId: randomUUID(), refreshTokenHash: hash(refreshToken), organizationIds, activeOrganizationId, authMethods: [input.provider.toLowerCase()], ipAddress: metadata.ipAddress, userAgent: metadata.userAgent, lastUsedAt: new Date(), expiresAt: new Date(Date.now() + config.AUTH_REFRESH_TOKEN_TTL_DAYS * 86_400_000) } });
      await tx.user.update({ where: { id: user!.id }, data: { lastLoginAt: new Date(), emailVerifiedAt: user!.emailVerifiedAt ?? new Date() } });
      await tx.externalIdentity.update({ where: { provider_subject: { provider: input.provider, subject: verified.subject } }, data: { lastLoginAt: new Date(), profile: verified.profile as Prisma.InputJsonValue } });
      return created;
    });
    return { user: { id: user.id, email: user.email, displayName: user.displayName }, ...(onboarding ? { capability: onboarding.capability, organizationId: onboarding.organizationId, organizationDisplayName: onboarding.organizationDisplayName } : {}), ...this.sessionPayload(session, refreshToken) };
  }

  async rotate(refreshToken: string, metadata: RequestMetadata, expectedSessionId?: string) {
    const tokenHash = hash(refreshToken);
    const session = await this.prisma.authSession.findFirst({ where: { OR: [{ refreshTokenHash: tokenHash }, { previousTokenHash: tokenHash }] } });
    if (!session) throw new UnauthorizedException("Refresh session is invalid");
    if (expectedSessionId && session.id !== expectedSessionId) throw new UnauthorizedException("Refresh cookie belongs to another session");
    if (session.previousTokenHash && secureEqual(session.previousTokenHash, tokenHash)) {
      await this.prisma.$transaction([this.prisma.authSession.updateMany({ where: { familyId: session.familyId, status: "ACTIVE" }, data: { status: "REVOKED", revokedAt: new Date(), revokeReason: "refresh_replay" } }), this.prisma.securityEvent.create({ data: { severity: "CRITICAL", type: "auth.refresh_replay", actorId: session.userId, sessionId: session.id, ipAddress: metadata.ipAddress, userAgent: metadata.userAgent, correlationId: metadata.correlationId } })]);
      throw new UnauthorizedException("Refresh token replay detected; session family revoked");
    }
    const now = new Date();
    if (session.status !== "ACTIVE" || session.expiresAt <= now) throw new UnauthorizedException("Refresh session is revoked or expired");
    const memberships = await this.memberships(session.userId);
    const organizationIds = memberships.map(({ organizationId }) => organizationId).filter(id => !session.authMethods.includes("operator_password") || id === session.activeOrganizationId);
    const activeOrganizationId = session.activeOrganizationId;
    if (!activeOrganizationId || !organizationIds.includes(activeOrganizationId)) throw new UnauthorizedException("Активное членство недоступно. Войдите заново.");
    if (session.authMethods.includes("operator_password")) await this.authority.assertPlatformOperator({ actorId: session.userId, organizationId: activeOrganizationId });
    const next = randomBytes(48).toString("base64url");
    const claimed = await this.prisma.authSession.updateMany({
      where: {
        id: session.id,
        status: "ACTIVE",
        refreshTokenHash: tokenHash,
        expiresAt: { gt: now },
      },
      data: {
        previousTokenHash: tokenHash,
        refreshTokenHash: hash(next),
        organizationIds,
        activeOrganizationId,
        lastUsedAt: now,
        ipAddress: metadata.ipAddress,
        userAgent: metadata.userAgent,
      },
    });
    if (claimed.count !== 1) {
      const raced = await this.prisma.authSession.findUnique({ where: { id: session.id } });
      if (raced?.previousTokenHash && secureEqual(raced.previousTokenHash, tokenHash)) {
        await this.prisma.$transaction([
          this.prisma.authSession.updateMany({ where: { familyId: session.familyId, status: "ACTIVE" }, data: { status: "REVOKED", revokedAt: new Date(), revokeReason: "refresh_replay" } }),
          this.prisma.securityEvent.create({ data: { severity: "CRITICAL", type: "auth.refresh_replay", actorId: session.userId, sessionId: session.id, ipAddress: metadata.ipAddress, userAgent: metadata.userAgent, correlationId: metadata.correlationId } }),
        ]);
        throw new UnauthorizedException("Refresh token replay detected; session family revoked");
      }
      throw new UnauthorizedException("Refresh session is no longer active");
    }
    const updated = await this.prisma.authSession.findUniqueOrThrow({ where: { id: session.id } });
    return this.sessionPayload(updated, next);
  }

  async list(userId: string) {
    return this.prisma.authSession.findMany({ where: { userId, status: "ACTIVE", expiresAt: { gt: new Date() } }, select: { id: true, activeOrganizationId: true, authMethods: true, ipAddress: true, userAgent: true, lastUsedAt: true, expiresAt: true, createdAt: true }, orderBy: { lastUsedAt: "desc" } });
  }

  async createHandoff(userId: string, organizationId: string, capability: "BUYER" | "SUPPLIER", sessionId: string | undefined, browserProof: string) {
    if (!/^[A-Za-z0-9_-]{43}$/.test(browserProof)) throw new UnauthorizedException("Browser handoff proof is required");
    const now = new Date();
    const session = sessionId
      ? await this.prisma.authSession.findFirst({ where: { id: sessionId, userId, status: "ACTIVE", expiresAt: { gt: now }, organizationIds: { has: organizationId } } })
      : await this.prisma.authSession.findFirst({ where: { userId, status: "ACTIVE", expiresAt: { gt: now }, organizationIds: { has: organizationId } }, orderBy: { lastUsedAt: "desc" } });
    if (!session) throw new UnauthorizedException("Authentication session is not available for handoff");
    if (session.authMethods.includes("operator_password")) throw new UnauthorizedException("Для кабинета участника войдите отдельно.");
    const membership = await this.prisma.organizationMembership.findFirst({ where: { userId, organizationId, status: "ACTIVE", organization: { status: "ACTIVE", capabilities: { some: { capability } } } }, include: { organization: true } });
    if (!membership) throw new UnauthorizedException("Organization capability is not available for handoff");
    const code = randomBytes(32).toString("base64url");
    const expiresAt = new Date(Date.now() + 120_000);
    await this.prisma.idempotencyRecord.create({ data: { scope: "session-handoff", key: hash(code), requestHash: hash(`${userId}:${organizationId}:${capability}`), responseCode: 200, responseBody: { sessionId: session.id, userId, organizationId, capability, browserProofHash: hash(browserProof) } as Prisma.InputJsonValue, expiresAt } });
    return { handoffCode: code, expiresAt, organizationId, organizationDisplayName: membership.organization.displayName, capability };
  }

  async exchangeHandoff(code: string, browserProofs: Partial<Record<"BUYER" | "SUPPLIER", string>>, metadata: RequestMetadata = {}) {
    return this.prisma.$transaction(async tx => {
    const record = await tx.idempotencyRecord.findUnique({ where: { scope_key: { scope: "session-handoff", key: hash(code) } } });
    if (!record || record.expiresAt <= new Date() || record.responseCode !== 200) throw new UnauthorizedException("Session handoff is invalid or expired");
    const payload = record.responseBody && typeof record.responseBody === "object" && !Array.isArray(record.responseBody) ? record.responseBody as { sessionId?: string; userId?: string; organizationId?: string; capability?: "BUYER" | "SUPPLIER"; browserProofHash?: string } : {};
    if (!payload.sessionId || !payload.userId || !payload.organizationId || !payload.capability) throw new UnauthorizedException("Session handoff payload is invalid");
    const proof = browserProofs[payload.capability];
    if (!proof || !/^[A-Za-z0-9_-]{43}$/.test(proof) || !payload.browserProofHash || !secureEqual(hash(proof), payload.browserProofHash))
      throw new UnauthorizedException("Session handoff belongs to another browser");
    const consumed = await tx.idempotencyRecord.updateMany({ where: { id: record.id, responseCode: 200, expiresAt: { gt: new Date() } }, data: { responseCode: 410 } });
    if (consumed.count !== 1) throw new UnauthorizedException("Session handoff has already been used");
    const source = await tx.authSession.findUnique({ where: { id: payload.sessionId } });
    if (!source || source.userId !== payload.userId) throw new UnauthorizedException("Authentication session is revoked or expired");
    await lockSessionRows(tx, [source.id, ...(source.originLoginSessionId ? [source.originLoginSessionId] : [])]);
    const session = await tx.authSession.findFirst({ where: { id: payload.sessionId, userId: payload.userId, status: "ACTIVE", expiresAt: { gt: new Date() }, organizationIds: { has: payload.organizationId } } });
    if (!session) throw new UnauthorizedException("Authentication session is revoked or expired");
    if (session.originLoginSessionId && session.originLoginSessionId !== session.id) {
      const root = await tx.authSession.findFirst({ where: { id: session.originLoginSessionId, userId: session.userId, status: "ACTIVE", expiresAt: { gt: new Date() } } });
      if (!root || root.originLoginSessionId !== root.id) throw new UnauthorizedException("Authentication session is revoked or expired");
    }
    const workspace = await this.workspaceContext(payload.userId, payload.organizationId, tx);
    if (!workspace.capabilities.includes(payload.capability)) throw new UnauthorizedException("Organization capability is no longer available");
    const user = await tx.user.findUniqueOrThrow({ where: { id: payload.userId }, select: { id: true, email: true, displayName: true } });
    // The destination owns its refresh cookie; no access/refresh token travels in the URL.
    const destination = await this.createSession(user.id, [workspace.organizationId], workspace.organizationId, session.authMethods, metadata, { client: tx, loginSessionId: session.originLoginSessionId ?? null });
    return { ...destination, user, capability: payload.capability, organizationId: workspace.organizationId, organizationDisplayName: workspace.organizationDisplayName };
    });
  }

  logoutSession(input: SessionLogoutRequest) { return logoutTargetSession(this.prisma, input); }

  async revoke(sessionId: string, userId: string, reason: string) {
    if (!userId) throw new UnauthorizedException("Войдите в аккаунт");
    const session = await this.prisma.authSession.findFirst({ where: { id: sessionId, userId } });
    if (!session) throw new NotFoundException("Session not found");
    await this.prisma.authSession.update({ where: { id: session.id }, data: { status: "REVOKED", revokedAt: new Date(), revokeReason: reason } });
    return { id: session.id, status: "REVOKED" as const };
  }

  async revokeByRefreshToken(refreshToken: string, userId: string | undefined, reason: string) {
    const session = await this.prisma.authSession.findFirst({ where: { refreshTokenHash: hash(refreshToken), ...(userId ? { userId } : {}) } });
    if (!session) return { revoked: false };
    await this.prisma.authSession.update({ where: { id: session.id }, data: { status: "REVOKED", revokedAt: new Date(), revokeReason: reason } });
    return { revoked: true };
  }

  async switchOrganization(sessionId: string, userId: string | undefined, organizationId: string) {
    if (typeof userId !== "string" || !userId.trim()) throw new UnauthorizedException("Войдите в аккаунт");
    const session = await this.prisma.authSession.findFirst({ where: { id: sessionId, userId, status: "ACTIVE", expiresAt: { gt: new Date() } } });
    if (!session) throw new NotFoundException("Session not found");
    const membership = await this.prisma.organizationMembership.findFirst({ where: { userId, organizationId, status: "ACTIVE", user: { status: "ACTIVE" }, organization: { status: "ACTIVE" } } });
    if (!membership || !session.organizationIds.includes(organizationId)) throw new UnauthorizedException("Organization membership is not active");
    const accessToken = this.issueAccessToken(session.userId, session.organizationIds, organizationId, session.authMethods, session.id);
    const now = new Date();
    const updated = await this.prisma.authSession.updateMany({ where: { id: session.id, userId, status: "ACTIVE", expiresAt: { gt: now } }, data: { activeOrganizationId: organizationId, lastUsedAt: now } });
    if (updated.count !== 1) throw new NotFoundException("Session not found");
    return { activeOrganizationId: organizationId, accessToken, accessTokenExpiresIn: environment().AUTH_ACCESS_TOKEN_TTL_SECONDS };
  }

  async elevateMfa(sessionId: string, userId: string, organizationId?: string) {
    const scope = organizationId ? { organizationIds: { has: organizationId } }
      : { organizationIds: { equals: [] }, activeOrganizationId: null, originLoginSessionId: sessionId };
    const session = await this.prisma.authSession.findFirst({ where: { id: sessionId, userId, status: "ACTIVE", expiresAt: { gt: new Date() }, ...scope } });
    if (!session) throw new UnauthorizedException("Authentication session is not available for MFA elevation");
    const authMethods = Array.from(new Set([...session.authMethods, "totp"]));
    const updated = await this.prisma.authSession.update({ where: { id: session.id }, data: { authMethods, activeOrganizationId: organizationId, lastUsedAt: new Date() } });
    return { accessToken: this.issueAccessToken(userId, updated.organizationIds, organizationId ?? null, authMethods, updated.id), accessTokenExpiresIn: environment().AUTH_ACCESS_TOKEN_TTL_SECONDS, activeOrganizationId: organizationId ?? null, authenticationMethods: authMethods };
  }

  async unlink(userId: string | undefined, provider: "GOOGLE" | "APPLE") {
    return unlinkSocialIdentity(this.prisma, userId, provider);
  }
}
