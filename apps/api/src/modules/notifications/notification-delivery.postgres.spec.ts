import { randomInt, randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { expect, it, vi } from "vitest";
import type { BackgroundQueueService } from "../../platform/jobs/background-queue.service";
import type { OutboxHandlerRegistry } from "../../platform/outbox/outbox-handler.registry";
import type { PrismaService } from "../../platform/prisma/prisma.service";
import { OutboundRequestGateway } from "../../platform/security/outbound-request.gateway";
import { NotificationAdapterRegistry } from "./notification-adapter-registry.service";
import { InAppNotificationAdapter } from "./notification-adapters";
import { NotificationsService } from "./notifications.service";

it.skipIf(!process.env.POSTGRES_TEST_DATABASE_URL)("delays notification delivery, claims once, and preserves attempts across dead-letter replay", async () => {
  const target = new URL(process.env.POSTGRES_TEST_DATABASE_URL!);
  const hosted = process.env.GITHUB_ACTIONS === "true" && process.env.RUNNER_ENVIRONMENT === "github-hosted";
  expect(["localhost", "127.0.0.1"]).toContain(target.hostname);
  expect(target.port).toBe("5432");
  expect(target.search).toBe("?schema=public");
  expect(target.pathname).toBe(hosted ? "/marketplace" : "/dentmarket_audit_20260914");
  expect(process.env.DATABASE_URL).toBe(process.env.POSTGRES_TEST_DATABASE_URL);

  const first = new PrismaClient(), second = new PrismaClient();
  const organizationId = randomUUID(), notificationId = randomUUID(), actorId = randomUUID();
  const scope = (db: PrismaClient) => db.$extends({ query: { notification: {
    // The worker's scan is global in production. This run owns one notification.
    findMany: ({ args, query }) => query({ ...args, where: { AND: [args.where ?? {}, { id: notificationId }] } }),
  } } });
  const adapter = new InAppNotificationAdapter();
  const send = vi.spyOn(adapter, "send")
    .mockRejectedValueOnce(new Error("Synthetic provider rejected attempt 1"))
    .mockRejectedValueOnce(new Error("Synthetic provider rejected attempt 2"))
    .mockResolvedValue({ externalMessageId: "synthetic-message", provider: "synthetic", response: { stored: true } });
  const registry = new NotificationAdapterRegistry(new OutboundRequestGateway());
  vi.spyOn(registry, "resolve").mockReturnValue(adapter);
  const worker = (db: PrismaClient) => new NotificationsService(scope(db) as unknown as PrismaService, registry,
    {} as BackgroundQueueService, {} as OutboxHandlerRegistry);
  const workers = [worker(first), worker(second)];
  const notification = () => first.notification.findUniqueOrThrow({ where: { id: notificationId } });
  const attempts = () => first.notificationDeliveryAttempt.findMany({ where: { notificationId }, orderBy: { attempt: "asc" } });
  const deliver = () => Promise.all(workers.map(candidate => candidate.processPending()));
  const makeDue = () => first.notification.update({ where: { id: notificationId }, data: { scheduledAt: new Date(0) } });
  try {
    const [actual] = await first.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`;
    expect(actual.name).toBe(target.pathname.slice(1));
    await first.organization.create({ data: { id: organizationId, bin: randomInt(900_000_000_000, 1_000_000_000_000).toString(),
      legalName: "Notification fixture", displayName: "Notification fixture" } });
    await first.notification.create({ data: { id: notificationId, recipientOrganizationId: organizationId, eventType: "SupplierOrderCreated",
      channel: "IN_APP", subject: "Synthetic", body: "Synthetic", idempotencyKey: notificationId, maxAttempts: 2,
      scheduledAt: new Date("2099-01-01T00:00:00Z") } });
    await deliver();
    expect(send).not.toHaveBeenCalled();
    expect(await notification()).toMatchObject({ status: "PENDING", attempts: 0, sentAt: null });

    await makeDue();
    const before = Date.now();
    await deliver();
    expect(send).toHaveBeenCalledTimes(1);
    const failed = await notification();
    expect(failed).toMatchObject({ status: "FAILED", attempts: 1, sentAt: null });
    expect(failed.scheduledAt.getTime()).toBeGreaterThanOrEqual(before + 10_000);
    await makeDue();
    await deliver();
    expect(await notification()).toMatchObject({ status: "DEAD", attempts: 2, sentAt: null });
    await deliver();
    expect(send).toHaveBeenCalledTimes(2);

    const retries = await Promise.allSettled(workers.map(candidate => candidate.retry(notificationId, { organizationId, actorId })));
    expect(retries.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect(retries.find(result => result.status === "rejected")).toMatchObject({ reason: { status: 409 } });
    expect(await notification()).toMatchObject({ status: "PENDING", attempts: 2, maxAttempts: 7 });
    await deliver();
    await deliver();
    expect(send).toHaveBeenCalledTimes(3);
    expect(await notification()).toMatchObject({ status: "SENT", attempts: 3, lastError: null, sentAt: expect.any(Date) });
    expect(await attempts()).toMatchObject([{ attempt: 1, status: "FAILED" }, { attempt: 2, status: "DEAD" },
      { attempt: 3, status: "SENT", provider: "synthetic", externalMessageId: "synthetic-message" }]);
    expect(await first.auditLog.count({ where: { entityId: notificationId, action: "notification.retry.requested" } })).toBe(1);
  } finally {
    await first.auditLog.deleteMany({ where: { entityId: notificationId } });
    await first.organization.deleteMany({ where: { id: organizationId } });
    await Promise.all([first.$disconnect(), second.$disconnect()]);
  }
}, 30_000);
