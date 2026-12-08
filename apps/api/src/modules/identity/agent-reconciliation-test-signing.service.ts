import { ConflictException, ForbiddenException, Injectable, NotFoundException, ServiceUnavailableException, UnauthorizedException, UnprocessableEntityException } from "@nestjs/common";
import { PILOT_SIGNING_CHALLENGE_TTL_MS, type AgentReconciliationTestReceipt, type VerifyAgentReconciliationSignature } from "@marketplace/schemas";
import { PrismaService } from "../../platform/prisma/prisma.service";
import { SecurityCryptoService } from "../../platform/security/security-crypto.service";
import { identityHash } from "../identity-signing/identity-signing.store";
import { NcaIdentityVerifierService } from "../identity-signing/nca-identity-verifier.service";
import { agentReconciliationTestEnabled } from "./agent-reconciliation-deadline";
import { AgentReconciliationService } from "./agent-reconciliation.service";
import { equal } from "./session-cookie-values";

type Actor = { userId: string; sessionId: string };
const receiptFields = { verifiedAt: true, originalSha256: true, cmsSha256: true } as const;

@Injectable()
export class AgentReconciliationTestSigningService {
  constructor(private readonly db: PrismaService, private readonly reconciliation: AgentReconciliationService,
    private readonly verifier: NcaIdentityVerifierService, private readonly crypto: SecurityCryptoService) {}

  async prepare(actor: Actor, month: string) {
    this.assertTestVerifier();
    const original = Buffer.from(await this.reconciliation.testSigningPdf(actor.userId, month));
    const originalSha256 = identityHash(original);
    const preparedAt = new Date().toISOString();
    return { preparedAt, originalSha256, pdfBase64: original.toString("base64"),
      proof: this.proof(actor, month, preparedAt, originalSha256) };
  }

  async verify(actor: Actor, month: string, input: VerifyAgentReconciliationSignature): Promise<AgentReconciliationTestReceipt> {
    this.assertTestVerifier();
    const { preparedAt, originalSha256, cmsBase64 } = input;
    if (!equal(input.proof, this.proof(actor, month, preparedAt, originalSha256)))
      throw new ConflictException("Подготовьте тестовый PDF к подписанию заново");
    const original = Buffer.from(await this.reconciliation.testSigningPdf(actor.userId, month));
    if (identityHash(original) !== originalSha256) throw new ConflictException("Тестовый PDF изменился. Откройте сохранённую сверку заново");
    const cms = Buffer.from(cmsBase64, "base64");
    if (cms.toString("base64") !== cmsBase64) throw new UnprocessableEntityException("Некорректный контейнер подписи");
    const key = { agentUserId: actor.userId, month };
    const where = { agentUserId_month: key };
    const cmsSha256 = identityHash(cms);
    const existing = await this.db.agentReconciliationTestSignature.findUnique({ where, select: receiptFields });
    if (existing) return this.receipt(existing, cmsSha256);
    const createdAt = new Date(preparedAt);
    const acceptedAt = new Date();
    const age = +acceptedAt - +createdAt;
    if (age < 0 || age >= PILOT_SIGNING_CHALLENGE_TTL_MS)
      throw new ConflictException("Срок пробного подписания истёк. Подготовьте PDF заново");
    const verification = await this.verifier.verify({ original, cms, createdAt, acceptedAt });
    if (verification.status !== "VERIFIED") {
      if (["VERIFIER_UNAVAILABLE", "TRUST_INDETERMINATE"].includes(verification.code))
        throw new ServiceUnavailableException("Проверка ЭЦП временно недоступна");
      throw new UnprocessableEntityException("Подпись не прошла проверку на исходном тестовом PDF");
    }
    if (verification.trustProfile !== "TEST" || verification.originalSha256 !== originalSha256 || verification.cmsSha256 !== cmsSha256)
      throw new UnprocessableEntityException("Проверка требует тестовую подпись на исходном PDF");

    return this.db.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${actor.userId}::uuid FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM "AuthSession" WHERE id = ${actor.sessionId}::uuid FOR SHARE`;
      const session = await tx.authSession.findFirst({ where: { id: actor.sessionId, userId: actor.userId,
        originLoginSessionId: actor.sessionId, status: "ACTIVE", revokedAt: null, expiresAt: { gt: new Date() },
        user: { status: "ACTIVE", emailVerifiedAt: { not: null } } }, select: { id: true } });
      if (!session) throw new UnauthorizedException("Войдите в личный аккаунт повторно");
      const profile = (await tx.$queryRaw<{ status: string; agreementSignerFingerprint: string | null }[]>`
        SELECT status, "agreementSignerFingerprint" FROM "SupplierAgentProfile" WHERE "userId" = ${actor.userId}::uuid FOR UPDATE
      `)[0];
      if (profile?.status !== "ACTIVE") throw new ForbiddenException("Агентская программа недоступна");
      if (profile.agreementSignerFingerprint && profile.agreementSignerFingerprint !== this.crypto.fingerprint(verification.iin, "signing-identity-iin"))
        throw new ForbiddenException("ЭЦП не соответствует личности агента");
      const concurrent = await tx.agentReconciliationTestSignature.findUnique({ where, select: receiptFields });
      if (concurrent) return this.receipt(concurrent, cmsSha256);
      const saved = await tx.agentReconciliationTestSignature.create({ data: { ...key, verifiedAt: new Date(),
        original, originalSha256, cmsSha256, cmsEncrypted: this.crypto.encrypt(cmsBase64), policySha256: verification.policySha256 }, select: receiptFields });
      await tx.auditLog.create({ data: { actorId: actor.userId, action: "agent.reconciliation.test_signature_verified",
        entityType: "AgentReconciliationTestSignature", entityId: month, after: { originalSha256, cmsSha256, policySha256: verification.policySha256 } } });
      return this.receipt(saved, cmsSha256);
    });
  }

  private receipt(row: { verifiedAt: Date; originalSha256: string; cmsSha256: string }, cmsSha256: string) {
    if (row.cmsSha256 !== cmsSha256) throw new ConflictException("Для этой сверки уже сохранена пробная подпись");
    return { verifiedAt: row.verifiedAt.toISOString(), originalSha256: row.originalSha256 };
  }

  private proof(actor: Actor, month: string, preparedAt: string, originalSha256: string) {
    return this.crypto.fingerprint(JSON.stringify([actor.userId, actor.sessionId, month, preparedAt, originalSha256]), "agent-reconciliation-test-signing");
  }

  private assertTestVerifier() {
    if (!agentReconciliationTestEnabled()) throw new NotFoundException("Пробная серверная проверка недоступна");
    if (!this.verifier.configured()) throw new ServiceUnavailableException("Проверка ЭЦП временно недоступна");
  }
}
