import { ConflictException } from "@nestjs/common";
import type { AgentInvitationSource, Prisma } from "@prisma/client";
import type { SecurityCryptoService } from "../../platform/security/security-crypto.service";

export const activeAgent = { status: "ACTIVE", user: { status: "ACTIVE", emailVerifiedAt: { not: null } } } satisfies Prisma.SupplierAgentProfileWhereInput;

type Claim = { id: string; bin: string; agentCode: string | null; agentCodeSource: AgentInvitationSource | null };

export async function attributeNewSupplier(tx: Prisma.TransactionClient, registration: Claim, supplierId: string, ownerId: string, at: Date, crypto: SecurityCryptoService) {
  if (!registration.agentCode || !registration.agentCodeSource) return;
  // Serialize the final check with changes to the agent profile.
  const [agent] = await tx.$queryRaw<Array<{ userId: string }>>`
    SELECT p."userId" FROM "SupplierAgentProfile" p JOIN "User" u ON u.id = p."userId"
    WHERE p.code = ${registration.agentCode} AND p.status = 'ACTIVE' AND u.status = 'ACTIVE' AND u."emailVerifiedAt" IS NOT NULL
    FOR SHARE OF p
  `;
  if (!agent || agent.userId === ownerId) return;
  const identity = await tx.signingIdentityBinding.findFirst({ where: { userId: agent.userId, status: "ACTIVE" }, select: { iinFingerprint: true } });
  if (identity && identity.iinFingerprint === crypto.fingerprint(registration.bin, "signing-identity-iin")) return;
  await tx.supplierAgentAttribution.create({ data: {
    supplierOrganizationId: supplierId, agentUserId: agent.userId, registrationId: registration.id,
    attributedAt: at, source: registration.agentCodeSource,
  } });
  await tx.auditLog.create({ data: {
    actorId: ownerId, organizationId: supplierId, action: "agent.supplier.attributed", entityType: "SupplierAgentAttribution", entityId: supplierId,
    after: { agentUserId: agent.userId, registrationId: registration.id, source: registration.agentCodeSource },
  } });
}

export function requireSupplierInvitation(capability: string, code: string | undefined, source: AgentInvitationSource | undefined) {
  if ((code || source) && (capability !== "SUPPLIER" || !code))
    throw new ConflictException("Код агента доступен при регистрации поставщика.");
  return { agentCode: code ?? null, agentCodeSource: code ? source ?? "MANUAL" : null };
}
