import { UnauthorizedException } from "@nestjs/common";
import type { NextFunction, Request, Response } from "express";
import jwt, { type JwtPayload } from "jsonwebtoken";
import { environment, type MarketplaceEnvironment } from "../config/environment";
import type { SessionMfaPolicy } from "./session-revocation.service";

type MarketplaceClaims = JwtPayload & { organization_id?: string; organization_ids?: string[]; amr?: string[] | string; personal?: boolean };
type SessionVerifier = { assertActive(sessionId: string, userId: string, policy: SessionMfaPolicy): Promise<void> };

export function resolveJwtActor(token: string, requestedOrganizationId: string | undefined, config: MarketplaceEnvironment, allowMfaBootstrap = false, allowAccountMfa = false) {
  const key = (config.JWT_PUBLIC_KEY ?? config.JWT_SECRET)?.replaceAll("\\n", "\n");
  if (!key) throw new UnauthorizedException("JWT verification key is not configured");
  let claims: MarketplaceClaims;
  try {
    const verified = jwt.verify(token, key, { issuer: config.JWT_ISSUER, audience: config.JWT_AUDIENCE, algorithms: config.JWT_PUBLIC_KEY ? ["RS256", "ES256"] : ["HS256"] });
    if (typeof verified === "string") throw new Error("JWT payload is not an object");
    claims = verified as MarketplaceClaims;
  } catch {
    throw new UnauthorizedException("Bearer token is invalid or expired");
  }
  if (!claims.sub) throw new UnauthorizedException("Bearer token has no subject");
  if (claims.personal === true) throw new UnauthorizedException("Personal purchase tokens are no longer supported");
  const allowedOrganizations = claims.organization_ids ?? (claims.organization_id ? [claims.organization_id] : []);
  const organizationId = requestedOrganizationId ?? claims.organization_id ?? (allowedOrganizations.length === 1 ? allowedOrganizations[0] : undefined);
  const methods = Array.isArray(claims.amr) ? claims.amr : claims.amr ? [claims.amr] : [];
  if (allowAccountMfa && allowMfaBootstrap && !organizationId && allowedOrganizations.length === 0 && !methods.includes("operator_password"))
    return { actorId: claims.sub, organizationId: undefined, authenticationMethods: methods, sessionId: typeof claims.jti === "string" ? claims.jti : undefined };
  if (!organizationId || !allowedOrganizations.includes(organizationId)) throw new UnauthorizedException("Active organization is not allowed by the bearer token");
  if (methods.includes("operator_password") && (!methods.includes("password") || allowedOrganizations.length !== 1 || claims.organization_id !== organizationId || typeof claims.jti !== "string"))
    throw new UnauthorizedException("Operator password session is invalid");
  return { actorId: claims.sub, organizationId, authenticationMethods: methods, sessionId: typeof claims.jti === "string" ? claims.jti : undefined };
}

export function identityContextMiddleware(sessionVerifier?: SessionVerifier) {
  const config = environment();
  return (request: Request, _response: Response, next: NextFunction) => {
    const authorization = request.header("authorization");
    const connectorRequest = request.method === "POST" && /^\/api\/connector-agents\/[^/]+\/(?:enroll|heartbeat|jobs\/claim|jobs\/[^/]+\/(?:complete|fail))\/?$/.test(request.originalUrl.split("?")[0] ?? "");
    const metricsRequest = ["GET", "HEAD"].includes(request.method) && /^\/api\/metrics\/?(?:\?|$)/.test(request.originalUrl);
    if (config.AUTH_MODE === "development" && !authorization && !metricsRequest && !connectorRequest) return next();
    const requestedOrganizationId = request.header("x-organization-id");
    delete request.headers["x-user-id"];
    delete request.headers["x-organization-id"];
    delete request.headers["x-session-id"];
    delete request.headers["x-authentication-methods"];
    // Scraper and connector controllers verify their own credentials, not user JWTs.
    if (metricsRequest || connectorRequest) return next();
    const token = authorization?.match(/^Bearer\s+(.+)$/i)?.[1];
    if (!token) return next();
    void (async () => {
      try {
      const path = request.originalUrl.split("?")[0] ?? "";
      const allowMfaBootstrap = /^\/api\/identity\/mfa(?:\/|$)/.test(path);
      const allowAccountMfa = (request.method === "GET" && /^\/api\/identity\/mfa\/?$/.test(path)) ||
        (request.method === "POST" && /^\/api\/identity\/mfa\/(?:totp\/(?:enroll|verify)|challenge)\/?$/.test(path));
      const actor = resolveJwtActor(token, requestedOrganizationId, config, allowMfaBootstrap, allowAccountMfa);
      if (!sessionVerifier || !actor.sessionId) throw new UnauthorizedException("Bearer token is not bound to an active session");
      await sessionVerifier.assertActive(actor.sessionId, actor.actorId, {
        allowMfaBootstrap,
        authenticationMethods: actor.authenticationMethods,
        organizationId: actor.organizationId,
        protectPrivilegedActions: config.JWT_REQUIRE_MFA,
        signingAction: !["GET", "HEAD"].includes(request.method) && /^\/api\/(?:identity\/signing-binding|signing\/sessions)(?:\/|$)/.test(path),
      });
      request.headers["x-user-id"] = actor.actorId;
      if (actor.organizationId) request.headers["x-organization-id"] = actor.organizationId;
      request.headers["x-authentication-methods"] = actor.authenticationMethods.join(",");
      if (actor.sessionId) request.headers["x-session-id"] = actor.sessionId;
      next();
      } catch (error) { next(error); }
    })();
  };
}
