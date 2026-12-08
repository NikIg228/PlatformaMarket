import { ConflictException, ForbiddenException, Injectable, NotFoundException, ServiceUnavailableException, UnauthorizedException, UnprocessableEntityException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PILOT_SIGNING_CHALLENGE_TTL_MS, type AgentAgreementView, type SignAgentAgreement } from "@marketplace/schemas";
import { PDFDocument } from "pdf-lib";
import { randomUUID } from "node:crypto";
import { environment } from "../../platform/config/environment";
import { PrismaService } from "../../platform/prisma/prisma.service";
import { SecurityCryptoService } from "../../platform/security/security-crypto.service";
import { identityHash } from "../identity-signing/identity-signing.store";
import { NcaIdentityVerifierService } from "../identity-signing/nca-identity-verifier.service";

export type AgentAgreementActor = { userId: string; sessionId: string };
const versionFields = { version: true, title: true, effectiveFrom: true } as const;
const acceptanceFields = { id: true, signedAt: true, originalSha256: true, authSessionId: true, expiresAt: true } as const;

@Injectable()
export class AgentAgreementService {
  constructor(private readonly db: PrismaService, private readonly verifier: NcaIdentityVerifierService, private readonly crypto: SecurityCryptoService) {}

  private current(db: Prisma.TransactionClient) {
    return db.agentAgreementVersion.findFirst({ where: { effectiveFrom: { lte: new Date() } }, orderBy: { version: "desc" }, select: versionFields });
  }

  private key(actor: AgentAgreementActor, version: number) {
    return { agentUserId_version: { agentUserId: actor.userId, version } };
  }

  private async active(actor: AgentAgreementActor, db: Prisma.TransactionClient) {
    const profile = await db.supplierAgentProfile.findUnique({ where: { userId: actor.userId }, select: { status: true, agreementSignerFingerprint: true } });
    if (profile?.status !== "ACTIVE") throw new ForbiddenException("Подключитесь к агентской программе");
    return profile;
  }

  private async lock(actor: AgentAgreementActor, tx: Prisma.TransactionClient, version: number) {
    await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${actor.userId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "AuthSession" WHERE id = ${actor.sessionId}::uuid FOR SHARE`;
    const session = await tx.authSession.findFirst({ where: { id: actor.sessionId, userId: actor.userId, originLoginSessionId: actor.sessionId,
      status: "ACTIVE", revokedAt: null, expiresAt: { gt: new Date() }, user: { status: "ACTIVE", emailVerifiedAt: { not: null } } }, select: { authMethods: true } });
    if (!session || session.authMethods.includes("operator_password") || (environment().JWT_REQUIRE_MFA && !session.authMethods.some(method => /^(mfa|otp|totp)$/i.test(method))))
      throw new UnauthorizedException("Войдите в личный аккаунт повторно");
    await tx.$queryRaw`SELECT "userId" FROM "SupplierAgentProfile" WHERE "userId" = ${actor.userId}::uuid FOR UPDATE`;
    const profile = await this.active(actor, tx);
    // Publication takes a write lock. Verify the current edition again before committing evidence.
    await tx.$executeRaw`LOCK TABLE "AgentAgreementVersion" IN SHARE MODE`;
    const agreement = await this.current(tx);
    if (agreement?.version !== version) throw new ConflictException("Редакция договора изменилась. Откройте актуальную версию.");
    return { agreement, profile };
  }

  private async view(actor: AgentAgreementActor, agreement: Prisma.AgentAgreementVersionGetPayload<{ select: typeof versionFields }>, db: Prisma.TransactionClient): Promise<AgentAgreementView> {
    const acceptance = await db.agentAgreementAcceptance.findUnique({ where: this.key(actor, agreement.version), select: acceptanceFields });
    const base = { ...agreement, effectiveFrom: agreement.effectiveFrom.toISOString() };
    if (acceptance?.signedAt) return { ...base, status: "SIGNED", signatureId: acceptance.id, signedAt: acceptance.signedAt.toISOString() };
    const preparation = acceptance?.authSessionId === actor.sessionId && acceptance.expiresAt > new Date()
      ? { id: acceptance.id, checksumSha256: acceptance.originalSha256, expiresAt: acceptance.expiresAt.toISOString() } : null;
    return { ...base, status: "AWAITING_SIGNATURE", preparation, signingAvailable: this.verifier.configured() };
  }

  async read(actor: AgentAgreementActor): Promise<AgentAgreementView> {
    await this.active(actor, this.db);
    const agreement = await this.current(this.db);
    return agreement ? this.view(actor, agreement, this.db) : { status: "UNAVAILABLE" };
  }

  async editionPdf(actor: AgentAgreementActor, version: number) {
    await this.active(actor, this.db);
    const edition = await this.current(this.db);
    if (edition?.version !== version) throw new NotFoundException("Редакция договора недоступна");
    return (await this.db.agentAgreementVersion.findUniqueOrThrow({ where: { version }, select: { pdf: true } })).pdf;
  }

  async originalPdf(actor: AgentAgreementActor, id: string) {
    await this.active(actor, this.db);
    const prepared = await this.db.agentAgreementAcceptance.findFirst({ where: { id, agentUserId: actor.userId, OR: [
      { signedAt: { not: null } }, { authSessionId: actor.sessionId, expiresAt: { gt: new Date() } },
    ] }, select: { version: true, original: true, signedAt: true } });
    if (!prepared || (!prepared.signedAt && (await this.current(this.db))?.version !== prepared.version))
      throw new NotFoundException("Оригинал договора недоступен");
    return prepared.original;
  }

  async prepare(actor: AgentAgreementActor, version: number): Promise<AgentAgreementView> {
    return this.db.$transaction(async tx => {
      const { agreement } = await this.lock(actor, tx, version);
      const previous = await this.view(actor, agreement, tx);
      if (previous.status !== "AWAITING_SIGNATURE" || previous.preparation) return previous;
      if (!previous.signingAvailable) throw new ServiceUnavailableException("Проверка ЭЦП временно недоступна");
      const id = randomUUID();
      const { pdf } = await tx.agentAgreementVersion.findUniqueOrThrow({ where: { version }, select: { pdf: true } });
      const original = Buffer.from(await prepareAgreementPdf(pdf, id));
      const createdAt = new Date();
      const data = { id, authSessionId: actor.sessionId, original, originalSha256: identityHash(original), createdAt,
        expiresAt: new Date(+createdAt + PILOT_SIGNING_CHALLENGE_TTL_MS) };
      await tx.agentAgreementAcceptance.upsert({ where: this.key(actor, version), create: { ...data, agentUserId: actor.userId, version }, update: data });
      return this.view(actor, agreement, tx);
    });
  }

  async sign(actor: AgentAgreementActor, input: SignAgentAgreement): Promise<AgentAgreementView> {
    const cms = Buffer.from(input.cmsBase64, "base64");
    if (cms.toString("base64") !== input.cmsBase64) throw new UnprocessableEntityException("Некорректный контейнер подписи");
    const cmsSha256 = identityHash(cms);
    const existing = await this.read(actor);
    if (existing.status === "UNAVAILABLE" || existing.version !== input.version) throw new ConflictException("Редакция договора изменилась. Откройте актуальную версию.");
    const attempt = await this.db.agentAgreementAcceptance.findUnique({ where: this.key(actor, input.version) });
    if (!attempt || attempt.id !== input.preparationId || attempt.authSessionId !== actor.sessionId) throw new ConflictException("Подготовьте документ к подписанию заново");
    if (attempt.signedAt) {
      if (attempt.cmsSha256 !== cmsSha256) throw new ConflictException("Эта редакция уже подписана");
      return { status: "SIGNED", version: existing.version, title: existing.title, effectiveFrom: existing.effectiveFrom,
        signatureId: attempt.id, signedAt: attempt.signedAt.toISOString() };
    }
    const acceptedAt = new Date();
    if (attempt.expiresAt <= acceptedAt) throw new ConflictException("Время подписания истекло. Подготовьте документ заново.");
    const verified = await this.verifier.verify({ original: Buffer.from(attempt.original), cms, createdAt: attempt.createdAt, acceptedAt });
    if (verified.status !== "VERIFIED") {
      if (["VERIFIER_UNAVAILABLE", "TRUST_INDETERMINATE"].includes(verified.code)) throw new ServiceUnavailableException("Проверка ЭЦП временно недоступна. Повторите отправку подписи.");
      throw new UnprocessableEntityException("Подпись не прошла проверку. Используйте действующую ЭЦП физического лица.");
    }
    if (verified.originalSha256 !== attempt.originalSha256 || verified.cmsSha256 !== cmsSha256) throw new UnprocessableEntityException("Подпись не соответствует оригиналу договора");
    const fingerprint = this.crypto.fingerprint(verified.iin, "signing-identity-iin");
    try {
      return await this.db.$transaction(async tx => {
        const { agreement, profile } = await this.lock(actor, tx, input.version);
        const current = await tx.agentAgreementAcceptance.findUnique({ where: this.key(actor, input.version), select: { ...acceptanceFields, cmsSha256: true } });
        if (!current || current.id !== attempt.id) throw new ConflictException("Документ был подготовлен заново");
        if (current.signedAt) {
          if (current.cmsSha256 !== cmsSha256) throw new ConflictException("Эта редакция уже подписана");
          return this.view(actor, agreement, tx);
        }
        const identities = await tx.signingIdentityBinding.findMany({ where: { status: "ACTIVE", OR: [{ userId: actor.userId }, { iinFingerprint: fingerprint }] }, select: { userId: true, iinFingerprint: true } });
        if ((profile.agreementSignerFingerprint && profile.agreementSignerFingerprint !== fingerprint) || identities.some(identity => identity.userId !== actor.userId || identity.iinFingerprint !== fingerprint))
          throw new ForbiddenException("ЭЦП не соответствует личности агента");
        if (!profile.agreementSignerFingerprint) await tx.supplierAgentProfile.update({ where: { userId: actor.userId }, data: { agreementSignerFingerprint: fingerprint } });
        await tx.agentAgreementAcceptance.update({ where: { id: current.id }, data: { signedAt: new Date(), cmsSha256,
          cmsEncrypted: this.crypto.encrypt(input.cmsBase64), verificationEncrypted: this.crypto.encrypt(JSON.stringify(verified)) } });
        await tx.auditLog.create({ data: { actorId: actor.userId, action: "agent.agreement.signed", entityType: "AgentAgreementAcceptance", entityId: current.id,
          after: { version: agreement.version, originalSha256: current.originalSha256, cmsSha256, policySha256: verified.policySha256 } } });
        return this.view(actor, agreement, tx);
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") throw new ForbiddenException("ЭЦП уже связана с другим агентом");
      throw error;
    }
  }
}

export async function prepareAgreementPdf(source: Uint8Array, id: string) {
  try {
    const pdf = await PDFDocument.load(source, { updateMetadata: false });
    const keywords = pdf.getKeywords();
    pdf.setKeywords([...(keywords ? [keywords] : []), `Platforma Market acceptance ${id}`]);
    const result = await pdf.save();
    if (result.length <= 98_304) return result;
  } catch { /* Publication errors are reported without PDF parser internals. */ }
  throw new ServiceUnavailableException("Не удалось подготовить PDF договора");
}
