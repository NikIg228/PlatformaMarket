import { BadRequestException, ConflictException, Injectable, UnauthorizedException } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../../platform/prisma/prisma.service";
import { PaymentSettlementService } from "./payment-settlement.service";
import { isLimitedTestStand, requireExternalIntegrations } from "../../platform/config/limited-stand";

export function paymentWebhookSecret(providerCode: string) {
  if (providerCode !== "MOCK" && process.env.PAYMENT_PROVIDER_MODE === "external") return process.env.PAYMENT_WEBHOOK_SECRET_EXTERNAL;
  return process.env[`PAYMENT_WEBHOOK_SECRET_${providerCode}`];
}

@Injectable()
export class PaymentWebhooksService {
  private running = false;
  private readonly claimTimeoutMs = 5 * 60_000;
  constructor(private readonly prisma: PrismaService, private readonly settlement: PaymentSettlementService) {}

  async receive(providerCode: string, rawBody: Buffer, headers: Record<string, string | string[] | undefined>) {
    requireExternalIntegrations();
    if (!rawBody || rawBody.length > 1_048_576) throw new BadRequestException("Payment webhook body is missing or exceeds 1 MB");
    const provider = await this.prisma.paymentProvider.findUnique({ where: { code: providerCode.toUpperCase() } });
    if (!provider || provider.status !== "ACTIVE") throw new UnauthorizedException("Unknown payment provider");
    const payload = this.parse(rawBody);
    const signature = this.header(headers, "x-payment-signature");
    const timestamp = this.header(headers, "x-payment-timestamp");
    const secret = paymentWebhookSecret(provider.code);
    const verified = secret ? this.verify(rawBody, signature, secret, timestamp) : provider.code === "MOCK" && process.env.NODE_ENV !== "production";
    if (!verified) throw new UnauthorizedException("Invalid payment webhook signature");
    const externalEventId = typeof payload.id === "string" && payload.id.length > 0 ? payload.id : createHash("sha256").update(rawBody).digest("hex");
    const eventType = typeof payload.type === "string" ? payload.type : "unknown";
    const key = { providerId: provider.id, externalEventId };
    const received = { eventType, signatureStatus: "VERIFIED" as const, status: "RECEIVED" as const,
      payload: payload as Prisma.InputJsonValue, headers: this.safeHeaders(headers) };
    const select = { id: true, status: true } as const;
    const inbox = this.prisma.paymentWebhookEvent;
    let [event] = await inbox.createManyAndReturn({ data: { ...key, ...received }, skipDuplicates: true, select });
    if (!event) {
      const where = { providerId_externalEventId: key };
      let existing = await inbox.findUniqueOrThrow({ where });
      if (existing.signatureStatus !== "VERIFIED") {
        [event] = await inbox.updateManyAndReturn({ where: { id: existing.id, signatureStatus: { not: "VERIFIED" } },
          data: { ...received, attempt: 0, processedAt: null, lastError: null }, select });
        if (!event) existing = await inbox.findUniqueOrThrow({ where });
      }
      if (!event) {
        // PostgreSQL JSONB does not preserve the order of object keys.
        if (!isDeepStrictEqual(existing.payload, payload)) throw new ConflictException("Payment event ID was already used with a different payload");
        return { duplicate: true, eventId: existing.id, status: existing.status };
      }
    }
    const processed = await this.process(event.id);
    return { duplicate: false, eventId: event.id, status: processed?.status ?? event.status };
  }

  @Cron("*/10 * * * * *")
  async retryInbox() {
    if (isLimitedTestStand()) return;
    if (this.running) return;
    this.running = true;
    try {
      const events = await this.prisma.paymentWebhookEvent.findMany({ where: this.retryable(), orderBy: { createdAt: "asc" }, take: 20 });
      for (const event of events) await this.process(event.id).catch(() => undefined);
    } finally { this.running = false; }
  }

  private retryable(): Prisma.PaymentWebhookEventWhereInput {
    return { signatureStatus: "VERIFIED", OR: [
      { status: { in: ["RECEIVED", "FAILED"] }, attempt: { lt: 10 } },
      { status: "PROCESSING", updatedAt: { lte: new Date(Date.now() - this.claimTimeoutMs) } },
    ] };
  }

  async process(eventId: string) {
    requireExternalIntegrations();
    const event = await this.prisma.paymentWebhookEvent.findUnique({ where: { id: eventId }, include: { provider: true } });
    if (!event || event.status === "PROCESSED" || event.signatureStatus !== "VERIFIED") return event;
    if (event.attempt >= 10) {
      await this.prisma.paymentWebhookEvent.updateMany({ where: { ...this.retryable(), id: event.id, attempt: event.attempt }, data: { status: "DEAD_LETTER", lastError: "Payment webhook retry limit reached" } });
      return this.prisma.paymentWebhookEvent.findUnique({ where: { id: event.id } });
    }
    const claimed = await this.prisma.paymentWebhookEvent.updateMany({ where: { ...this.retryable(), id: event.id, attempt: event.attempt }, data: { status: "PROCESSING", attempt: { increment: 1 }, lastError: null } });
    if (claimed.count !== 1) return event;
    const ownership = { id: event.id, status: "PROCESSING" as const, attempt: event.attempt + 1 };
    try {
      return await this.prisma.$transaction(async (tx) => {
        // Hold the inbox row through settlement and acknowledgement. A replaced claim
        // cannot apply effects, and a crash rolls back effects with the acknowledgement.
        const locked = await tx.paymentWebhookEvent.updateMany({ where: ownership, data: { status: "PROCESSING" } });
        if (locked.count !== 1) return tx.paymentWebhookEvent.findUnique({ where: { id: event.id } });
        const payload = event.payload && typeof event.payload === "object" && !Array.isArray(event.payload) ? event.payload as Record<string, unknown> : {};
        const externalTransactionId = typeof payload.externalTransactionId === "string" ? payload.externalTransactionId : typeof payload.transactionId === "string" ? payload.transactionId : undefined;
        if (externalTransactionId) {
          const transaction = await tx.paymentTransaction.findFirst({ where: { providerId: event.providerId, externalTransactionId } });
          if (transaction) {
            const status = payload.status === "SUCCEEDED" ? "SUCCEEDED" : payload.status === "FAILED" ? "FAILED" : payload.status === "CANCELLED" ? "CANCELLED" : "PROCESSING";
            await this.settlement.applyProviderWebhook(transaction.id, status, payload, tx);
            await tx.paymentReconciliationEntry.updateMany({ where: { providerId: event.providerId, externalRef: externalTransactionId, status: "MISSING_INTERNAL", actual: { path: ["webhookEventId"], equals: event.id } }, data: { status: "RESOLVED", resolvedAt: new Date(), resolution: "Webhook applied after internal transaction became available" } });
          } else {
            const missing = await tx.paymentReconciliationEntry.findFirst({ where: { providerId: event.providerId, externalRef: externalTransactionId, actual: { path: ["webhookEventId"], equals: event.id } } });
            if (!missing) await tx.paymentReconciliationEntry.create({ data: { providerId: event.providerId, externalRef: externalTransactionId, status: "MISSING_INTERNAL", expected: payload as Prisma.InputJsonValue, actual: { webhookEventId: event.id } } });
            return tx.paymentWebhookEvent.update({ where: { id: event.id }, data: { status: ownership.attempt >= 10 ? "DEAD_LETTER" : "FAILED", lastError: "Payment transaction is not available yet; retry the webhook" } });
          }
        }
        return tx.paymentWebhookEvent.update({ where: { id: event.id }, data: { status: "PROCESSED", processedAt: new Date(), lastError: null } });
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Payment webhook processing failed";
      const nextStatus = event.attempt + 1 >= 10 ? "DEAD_LETTER" : "FAILED";
      await this.prisma.paymentWebhookEvent.updateMany({ where: ownership, data: { status: nextStatus, lastError: message.slice(0, 4_000) } });
      throw error;
    }
  }

  verify(rawBody: Buffer, signature: string | undefined, secret: string, timestamp?: string, now = Date.now()) {
    if (!signature || !timestamp || !/^\d{10,13}$/.test(timestamp)) return false;
    const timestampMs = timestamp.length === 10 ? Number(timestamp) * 1_000 : Number(timestamp);
    const toleranceMs = Number(process.env.WEBHOOK_TIMESTAMP_TOLERANCE_SECONDS ?? 300) * 1_000;
    if (!Number.isFinite(timestampMs) || Math.abs(now - timestampMs) > toleranceMs) return false;
    const normalized = signature.startsWith("sha256=") ? signature.slice(7) : signature;
    const expected = createHmac("sha256", secret).update(timestamp).update(".").update(rawBody).digest("hex");
    const actualBuffer = Buffer.from(normalized, "hex");
    const expectedBuffer = Buffer.from(expected, "hex");
    return actualBuffer.length === expectedBuffer.length && timingSafeEqual(actualBuffer, expectedBuffer);
  }

  private parse(rawBody: Buffer) {
    try {
      const value: unknown = JSON.parse(rawBody.toString("utf8"));
      return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
    } catch { return {}; }
  }

  private header(headers: Record<string, string | string[] | undefined>, name: string) {
    const value = headers[name];
    return Array.isArray(value) ? value[0] : value;
  }

  private safeHeaders(headers: Record<string, string | string[] | undefined>) {
    return Object.fromEntries(Object.entries(headers).filter(([key]) => ["content-type", "user-agent", "x-payment-event-id", "x-payment-timestamp", "x-request-id"].includes(key)).map(([key, value]) => [key, Array.isArray(value) ? value.join(",") : value ?? ""]));
  }
}
