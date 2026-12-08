import jwt from "jsonwebtoken";
import { describe, expect, it } from "vitest";
import type { MarketplaceEnvironment } from "../config/environment";
import { resolveJwtActor } from "./identity-context.middleware";

const config = { AUTH_MODE: "jwt", JWT_SECRET: "a-secure-test-secret-that-is-longer-than-32-bytes", JWT_REQUIRE_MFA: true } as MarketplaceEnvironment;

describe("JWT identity context", () => {
  it("rejects legacy personal purchase tokens even with a clinic claim", () => {
    const token = jwt.sign({ personal: true, organization_ids: ["clinic"], amr: ["mfa"] }, config.JWT_SECRET!, { subject: "owner", algorithm: "HS256", expiresIn: "5m" });
    expect(() => resolveJwtActor(token, "clinic", config)).toThrow("Personal purchase tokens are no longer supported");
  });
  it("accepts operator password only as a signed single-organization session", () => {
    const claims = { organization_id: "operator", organization_ids: ["operator"], amr: ["password", "operator_password"] };
    const sign = (payload: object) => jwt.sign(payload, config.JWT_SECRET!, { subject: "staff", jwtid: "session", algorithm: "HS256", expiresIn: "5m" });
    expect(resolveJwtActor(sign(claims), undefined, config).organizationId).toBe("operator");
    expect(() => resolveJwtActor(sign(claims), "buyer", config)).toThrow();
    expect(() => resolveJwtActor(sign({ ...claims, organization_ids: ["operator", "buyer"] }), undefined, config)).toThrow();
    expect(() => resolveJwtActor(sign({ ...claims, amr: ["operator_password"] }), undefined, config)).toThrow();
  });
  it("accepts a signed tenant-bound MFA token", () => {
    const token = jwt.sign({ organization_ids: ["org-a", "org-b"], amr: ["pwd", "mfa"] }, config.JWT_SECRET!, { subject: "user-a", algorithm: "HS256", expiresIn: "5m" });
    expect(resolveJwtActor(token, "org-b", config)).toEqual({ actorId: "user-a", organizationId: "org-b", authenticationMethods: ["pwd", "mfa"], sessionId: undefined });
  });

  it("rejects tenant switching before examining account MFA policy", () => {
    const token = jwt.sign({ organization_ids: ["org-a"], amr: ["pwd"] }, config.JWT_SECRET!, { subject: "user-a", algorithm: "HS256", expiresIn: "5m" });
    expect(() => resolveJwtActor(token, "org-b", config)).toThrow();
    expect(resolveJwtActor(token, "org-a", config).authenticationMethods).toEqual(["pwd"]);
  });

  it("extracts primary methods for session-level MFA enforcement", () => {
    const token = jwt.sign({ organization_ids: ["org-a"], amr: ["google"] }, config.JWT_SECRET!, { subject: "user-a", jwtid: "session-a", algorithm: "HS256", expiresIn: "5m" });
    expect(resolveJwtActor(token, "org-a", config)).toEqual({ actorId: "user-a", organizationId: "org-a", authenticationMethods: ["google"], sessionId: "session-a" });
  });
  it("can bootstrap MFA for an account token without granting organization access", () => {
    const token = jwt.sign({ organization_ids: [], amr: ["password"] }, config.JWT_SECRET!, { subject: "account", jwtid: "account-session", algorithm: "HS256", expiresIn: "5m" });
    expect(resolveJwtActor(token, undefined, config, true, true)).toMatchObject({ actorId: "account", sessionId: "account-session" });
    expect(() => resolveJwtActor(token, undefined, config, true)).toThrow();
    expect(() => resolveJwtActor(token, "foreign", config, true, true)).toThrow();
  });
});
