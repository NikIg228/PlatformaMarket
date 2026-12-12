import { expect, test } from "@playwright/test";
import { createRequire } from "node:module";
import { offerPromotionFixture } from "../fixtures/offer-promotion";

test("correction decisions notify only the submitting supplier and concurrent moderation commits once", async ({ page, request }) => {
  const fixture = await offerPromotionFixture();
  const { db, supplier, buyer, operator, main } = fixture;
  const path = "/api/moderation/product-corrections";
  const auth = ({ accessToken }: { accessToken: string }) => ({ authorization: `Bearer ${accessToken}` });
  const submit = async (field: string, proposedValue: string) => {
    const reply = await request.post(path, { headers: auth(supplier), data: { productId: main.productId, field, proposedValue, reason: "Сверено с учебной карточкой" } });
    expect(reply.status()).toBe(201);
    return (await reply.json()).id as string;
  };
  const makeDecision = (id: string, decision: "approve" | "reject") => request.post(`${path}/${id}/${decision}`, {
    headers: auth(operator), data: { moderatorComment: "Ручная проверка учебной карточки" },
  });
  const ids: string[] = [];
  try {
    for (const [actor, codes] of [[supplier, ["catalog.offer.edit", "notification.view"]], [operator, ["catalog.candidate.moderate"]], [buyer, ["notification.view"]]] as const) {
      const role = await db.role.findFirstOrThrow({ where: { organizationId: actor.organizationId } });
      const permissions = await db.permission.findMany({ where: { code: { in: [...codes] } } });
      await db.rolePermission.createMany({ data: permissions.map(permission => ({ roleId: role.id, permissionId: permission.id })) });
    }
    ids.push(await submit("DESCRIPTION", "Учебное описание товара"), await submit("MANUFACTURER_SKU", "SYNTHETIC-PART"));
    const [approved, rejected] = ids as [string, string];
    expect((await request.post(`${path}/${approved}/approve`, { headers: auth(supplier), data: { moderatorComment: "Нет права на решение" } })).status()).toBe(403);
    expect((await makeDecision(approved, "approve")).status()).toBe(201);
    expect((await makeDecision(rejected, "reject")).status()).toBe(201);
    const require = createRequire(__filename);
    const { NotificationsService } = require("../../api/dist/src/modules/notifications/notifications.service.js") as {
      NotificationsService: new (db: typeof fixture.db, registry: object, queue: object, outbox: object) => {
        projectOutboxEvent(event: { id: string; aggregateId: string; aggregateType: string; eventType: string; payload: unknown }): Promise<number>;
      };
    };
    const projector = new NotificationsService(db, {}, {}, {});
    const project = async (id: string, eventType: string) => {
      const list = await db.outboxEvent.findMany({ where: { aggregateId: id, eventType } });
      expect(list).toHaveLength(1);
      const deliveries = await Promise.all([projector.projectOutboxEvent(list[0]!), projector.projectOutboxEvent(list[0]!)]);
      expect(deliveries.sort()).toEqual([0, 1]);
      expect(await db.notification.findMany({ where: { aggregateId: id }, select: { recipientOrganizationId: true } }))
        .toEqual([{ recipientOrganizationId: supplier.organizationId }]);
    };
    const contested = await submit("GTIN", "00000000123456");
    ids.push(contested);
    const before = await db.product.findUniqueOrThrow({ where: { id: main.productId }, select: { gtin: true, version: true } });
    let decisions: ReturnType<typeof makeDecision>[] = [];
    try {
      await db.$transaction(async tx => {
        await tx.$queryRaw`SELECT id FROM "ProductCorrectionRequest" WHERE id = ${contested}::uuid FOR UPDATE`;
        decisions = [makeDecision(contested, "approve"), makeDecision(contested, "reject")];
        await expect.poll(async () => {
          const [row] = await db.$queryRaw<{ count: number }[]>`SELECT count(*)::int AS count FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock'
            AND (query LIKE '%UPDATE%"ProductCorrectionRequest"%' OR query LIKE '%"ProductCorrectionRequest"%FOR UPDATE%')`;
          return row!.count;
        }, { timeout: 6000 }).toBe(2);
      }, { timeout: 9000 });
      expect((await Promise.all(decisions)).map(reply => reply.status()).sort()).toEqual([201, 409]);
    } finally {
      await Promise.allSettled(decisions);
    }
    await project(approved, "ProductCorrectionApproved");
    await project(rejected, "ProductCorrectionRejected");
    const [decision] = await db.outboxEvent.findMany({ where: { aggregateId: contested, eventType: { in: ["ProductCorrectionApproved", "ProductCorrectionRejected"] } } });
    expect(decision).toBeDefined();
    await project(contested, decision!.eventType);
    const changed = decision!.eventType === "ProductCorrectionApproved";
    expect(await db.product.findUniqueOrThrow({ where: { id: main.productId }, select: { gtin: true, version: true } }))
      .toEqual(changed ? { gtin: "00000000123456", version: before.version + 1 } : before);
    expect(await db.auditLog.count({ where: { entityId: contested, action: { in: ["catalog.product_correction.approved", "catalog.product_correction.rejected"] } } })).toBe(1);
    const foreign = await request.get(`/api/notifications/organizations/${supplier.organizationId}/inbox`, { headers: auth(buyer) });
    expect(foreign.status()).toBe(403);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript(session => sessionStorage.setItem("dentmarket:supplier-session", JSON.stringify(session)), supplier);
    await page.goto("/supplier/notifications");
    const history = page.getByRole("region", { name: "История уведомлений" });
    await expect(history.getByRole("article")).toHaveCount(3);
    await expect(history.getByText("Исправление карточки одобрено", { exact: true }).first()).toBeVisible();
    await expect(history.getByText("Исправление карточки отклонено", { exact: true }).first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  } finally {
    await db.notification.deleteMany({ where: { aggregateId: { in: ids } } });
    await db.outboxEvent.deleteMany({ where: { aggregateId: { in: ids } } });
    await fixture.dispose();
  }
});
