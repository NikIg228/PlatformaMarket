import { verifyWave1Security } from "./lib/verify-wave1-security.mjs";
import { verifyPurchaseDraft } from "./lib/verify-purchase-draft.mjs";
import { verifyNineSecurity } from "./lib/verify-nine-security.mjs";
import { verifyOrderInvoices } from "./lib/verify-order-invoices.mjs";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { PrismaClient } from "@prisma/client";
import { completeFixtureOrganization } from "./lib/organization-profile-fixture.mjs";
import { verifyCheckoutSnapshot } from "./lib/verify-checkout-snapshot.mjs";
import { verifyLotEligibility } from "./lib/verify-lot-eligibility.mjs";
import { verifyOfferCommercial } from "./lib/verify-offer-commercial.mjs";
import { verifyCatalogAdmission } from "./lib/verify-catalog-admission.mjs";
import { verifyStockQuantities } from "./lib/verify-stock-quantities.mjs";
import { verifyCartRecovery } from "./lib/verify-cart-recovery.mjs";
import { verifyPersonalCartBoundary } from "./lib/verify-personal-cart.mjs";
import { verifySupplierStorefront, verifyStorefrontUpgrade } from "./lib/verify-supplier-storefront.mjs";
import { verifySupplierCalendar, verifySupplierCalendarUpgrade } from "./lib/verify-supplier-calendar.mjs";
import { verifyOrderResponse, verifyOrderResponseUpgrade } from "./lib/verify-order-response.mjs";
import { verifyReservationExpiry } from "./lib/verify-reservation-expiry.mjs";
import { verifyLocalPermissions } from "./lib/verify-local-permissions.mjs";
import { verifyContractLifecycle } from "./lib/verify-contract-lifecycle.mjs";
import { verifyManualPayments } from "./lib/verify-manual-payments.mjs";
import { verifyManualPaymentUpgrade } from "./lib/verify-manual-payment-upgrade.mjs";
import { verifyOfferPromotions } from "./lib/verify-offer-promotions.mjs";
import { verifyPromotionUpgrade } from "./lib/verify-promotion-upgrade.mjs";
import { verifyCommerceMetricUpgrade } from "./lib/verify-commerce-metric-upgrade.mjs";
import { verifyConversations } from "./lib/verify-conversations.mjs";
import { verifyOrganizationRequisites } from "./lib/verify-organization-requisites.mjs";
import { verifyOrganizationRequisitesUpgrade } from "./lib/verify-organization-requisites-upgrade.mjs";
import { verifySupplierVat } from "./lib/verify-supplier-vat.mjs";
import { postgresVerifyPort } from "./lib/postgres-verify-port.mjs";

const root = path.resolve(import.meta.dirname, "..");
const apiDirectory = path.join(root, "apps", "api");
const apiEntry = path.join(apiDirectory, "dist", "src", "main.js");
const databaseUrl =
  process.env.POSTGRES_TEST_DATABASE_URL ??
  process.env.DATABASE_URL ??
  "postgresql://marketplace:marketplace@127.0.0.1:5432/marketplace?schema=public";
const parsedDatabaseUrl = new URL(databaseUrl);
const databaseSchema = parsedDatabaseUrl.searchParams.get("schema") ?? "public";
const runId = `b04_${Date.now()}_${process.pid}`;
const triggerFunction = `b04_reject_${process.pid}`;
const storageRoot = path.join(root, ".tmp", "postgres-integration", runId);
const port = postgresVerifyPort(process.env.POSTGRES_VERIFY_API_PORT);
const apiBase = `http://127.0.0.1:${port}/api`;
const prisma = new PrismaClient({ datasourceUrl: databaseUrl });
const fixture = {
  buyerIds: [],
  userIds: [],
  cartIds: [],
  checkoutIds: [],
  reservationIds: [],
  offerIds: [],
  balanceIds: [],
  lotIds: [],
  packagingIds: [],
  variantIds: [],
  productId: undefined,
  supplierId: undefined,
  agreementId: undefined,
  agreementDocumentId: undefined,
};
const logLines = [];
let api;

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function runNpm(args, env) {
  const windows = process.platform === "win32";
  const executable = windows ? (process.env.ComSpec ?? "cmd.exe") : "npm";
  const commandArgs = windows
    ? ["/d", "/s", "/c", `npm ${args.join(" ")}`]
    : args;
  const result = spawnSync(executable, commandArgs, {
    cwd: root,
    env,
    stdio: "inherit",
  });
  if (result.status !== 0)
    throw new Error(
      `npm ${args.join(" ")} failed with exit code ${result.status}`,
    );
}

function rememberLog(chunk) {
  logLines.push(...String(chunk).split(/\r?\n/).filter(Boolean));
  if (logLines.length > 100) logLines.splice(0, logLines.length - 100);
}

async function request(route, { method = "GET", identity, body } = {}) {
  const headers = {};
  if (identity) {
    headers["x-user-id"] = identity.userId;
    headers["x-organization-id"] = identity.organizationId;
  }
  if (body !== undefined) headers["content-type"] = "application/json";
  const response = await fetch(`${apiBase}${route}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let payload = null;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = text;
    }
  }
  return { status: response.status, body: payload };
}

async function expectStatus(route, options, expectedStatus) {
  const response = await request(route, options);
  assert(
    response.status === expectedStatus,
    `${options?.method ?? "GET"} ${route} returned ${response.status}, expected ${expectedStatus}: ${JSON.stringify(response.body)}`,
  );
  return response.body;
}

async function waitUntilReady(timeoutMs = 60_000) {
  const startedAt = Date.now();
  let lastFailure = "No readiness response";
  while (Date.now() - startedAt < timeoutMs) {
    if (api.exitCode !== null)
      throw new Error(
        `API exited before readiness with code ${api.exitCode}:\n${logLines.join("\n")}`,
      );
    try {
      const response = await request("/health/ready");
      if (response.status === 200 && response.body?.status === "ready") return;
      lastFailure = `HTTP ${response.status}, status=${response.body?.status ?? "unknown"}, code=${response.body?.code ?? "none"}`;
    } catch (error) {
      lastFailure = `${error?.name ?? "Error"}: ${error?.cause?.code ?? error?.cause?.message ?? "readiness request failed"}`;
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  throw new Error(
    `API did not become ready within ${timeoutMs} ms at ${apiBase}/health/ready: ${lastFailure}\n${logLines.join("\n")}`,
  );
}

async function stopApi() {
  if (!api || api.exitCode !== null) return;
  api.kill("SIGTERM");
  await Promise.race([
    new Promise((resolve) => api.once("exit", resolve)),
    new Promise((resolve) => setTimeout(resolve, 5_000)),
  ]);
  if (api.exitCode === null) api.kill("SIGKILL");
}

async function createBuyer(index, complete = true) {
  const bin = `8${String(Date.now()).slice(-6)}${String(process.pid % 1000).padStart(3, "0")}${String(index).padStart(2, "0")}`;
  const user = await prisma.user.create({
    data: {
      email: `${runId}-${index}@marketplace.local`,
      displayName: `B0.4 Buyer ${index}`,
      emailVerifiedAt: new Date(),
    },
  });
  fixture.userIds.push(user.id);
  const organization = await prisma.organization.create({
    data: {
      legalName: `B0.4 Clinic ${runId} ${index}`,
      commerceDataset: "TEST",
      displayName: `B0.4 Clinic ${index}`,
      bin,
      capabilities: { create: { capability: "BUYER" } },
    },
  });
  fixture.buyerIds.push(organization.id);
  const role = await prisma.role.create({
    data: {
      organizationId: organization.id,
      code: "b04_buyer",
      name: "B0.4 buyer",
      isSystem: true,
      permissions: {
        create: ["order.create", "organization.view", "organization.members.manage"].map(code => ({ permission: { connect: { code } } })),
      },
    },
  });
  const membership = await prisma.organizationMembership.create({
    data: {
      userId: user.id,
      organizationId: organization.id,
      status: "ACTIVE",
      acceptedAt: new Date(),
      isPrimary: true,
    },
  });
  await prisma.membershipRole.create({
    data: { membershipId: membership.id, roleId: role.id },
  });
  if (complete) await completeFixtureOrganization(prisma, organization.id);
  return { userId: user.id, organizationId: organization.id };
}

async function createFixtureCatalog() {
  // Reference/test seeds intentionally contain no pilot suppliers or offers.
  // Own the complete commercial fixture; never reuse a live/pilot agreement.
  const [saleUnit, template, operator] = await Promise.all([
    prisma.unitOfMeasure.findUnique({ where: { code: "piece" } }),
    prisma.documentTemplate.findUnique({
      where: { code_version: { code: "MARKETPLACE_SUPPLIER_AGREEMENT_RU", version: 1 } },
    }),
    prisma.organizationCapability.findFirst({ where: { capability: "MARKETPLACE_OPERATOR" } }),
  ]);
  assert(
    saleUnit && template && operator,
    "Reference sale unit, agreement template or test operator is missing",
  );
  const { agreement, warehouse, document } = await prisma.$transaction(async (tx) => {
    const supplier = await tx.organization.create({
      data: {
        legalName: `B0.4 Test Supplier ${runId}`,
        commerceDataset: "TEST",
        displayName: `B0.4 Test Supplier ${runId}`,
        bin: `8${String(Date.now()).slice(-6)}${String(process.pid % 1000).padStart(3, "0")}99`,
        capabilities: { create: { capability: "SUPPLIER" } },
        supplierProfile: { create: { regulatoryDetails: { testFixture: runId } } },
      },
    });
    const warehouse = await tx.warehouse.create({
      data: { supplierOrganizationId: supplier.id, code: runId, name: `Test warehouse ${runId}`, addressLine: "Synthetic warehouse, building 10" },
    });
    const startsAt = new Date(Date.now() - 60_000);
    const endsAt = new Date(Date.now() + 24 * 60 * 60_000);
    const metadata = { testFixture: runId, notLegallyBinding: true };
    const document = await tx.document.create({
      data: {
        ownerOrganizationId: supplier.id,
        templateId: template.id,
        kind: "MARKETPLACE_SUPPLIER_AGREEMENT",
        format: "PDF", source: "GENERATED", status: "SIGNED",
        title: `Synthetic agreement ${runId}`, documentNumber: runId,
        generatedAt: startsAt, immutableAt: startsAt, expiresAt: endsAt, metadata,
      },
    });
    const agreement = await tx.marketplaceAgreement.create({
      data: {
        agreementNumber: runId, supplierOrganizationId: supplier.id,
        operatorOrganizationId: operator.organizationId,
        documentId: document.id, templateId: template.id, templateVersion: template.version,
        status: "ACTIVE", startsAt, endsAt, activatedAt: startsAt,
        autoRenew: false, metadata,
      },
    });
    return { agreement, warehouse, document };
  });
  fixture.supplierId = agreement.supplierOrganizationId;
  fixture.agreementId = agreement.id;
  fixture.agreementDocumentId = document.id;
  const product = await prisma.product.create({
    data: {
      canonicalName: `B0.4 PostgreSQL fixture ${runId}`,
      slug: `${runId}-postgres-fixture`,
      baseUnitId: saleUnit.id,
      productType: "MATERIAL",
      status: "ACTIVE",
    },
  });
  fixture.productId = product.id;
  const quantities = [10, 10, 5, 20, 10, 1, 1, 1, 1, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 100, 10, 100, 2, 100, 10, 10, 20, 10];
  const created = [];
  for (let index = 0; index < quantities.length; index += 1) {
    const quantity = quantities[index];
    const variant = await prisma.productVariant.create({
      data: {
        productId: product.id,
        sku: `${runId}-${index}`,
        saleUnitId: saleUnit.id,
        packageQuantity: 1,
        status: "ACTIVE",
      },
    });
    fixture.variantIds.push(variant.id);
    const packaging = await prisma.productPackaging.create({
      data: {
        productVariantId: variant.id,
        unitId: saleUnit.id,
        code: `${runId}-${index}`,
        name: `B0.4 unit ${index}`,
        level: "BASE",
        quantityInBaseUnit: 1,
      },
    });
    fixture.packagingIds.push(packaging.id);
    const offer = await prisma.supplierOffer.create({
      data: {
        supplierOrganizationId: agreement.supplierOrganizationId,
        productVariantId: variant.id,
        saleUnitId: saleUnit.id,
        packagingId: packaging.id,
        supplierSku: `${runId}-offer-${index}`,
        confirmationMode: "MANUAL",
        sourceType: "MANUAL",
        status: "ACTIVE",
      },
    });
    fixture.offerIds.push(offer.id);
    await prisma.offerDeliveryOption.createMany({data:[
      {offerId:offer.id,warehouseId:warehouse.id,method:'PICKUP',priceType:'FREE'},
      {offerId:offer.id,warehouseId:warehouse.id,method:'SUPPLIER_CITY',priceType:'PRICE_ON_REQUEST'},
    ]});
    await prisma.offerPublication.create({
      data: {
        offerId: offer.id,
        status: "PUBLISHED",
        marketplaceVisible: true,
        publishedAt: new Date(),
      },
    });
    await prisma.offerPrice.create({
      data: {
        offerId: offer.id,
        amountMinor: 100_000 + index * 10_000,
        currency: "KZT",
        status: "ACTIVE",
        validFrom: new Date(Date.now() - 60_000),
        lastConfirmedAt: new Date(),
        freshnessExpiresAt: new Date(Date.now() + 60 * 60_000),
      },
    });
    const balance = await prisma.inventoryBalance.create({
      data: {
        supplierOrganizationId: agreement.supplierOrganizationId,
        warehouseId: warehouse.id,
        productVariantId: variant.id,
        offerId: offer.id,
        quantityOnHand: quantity,
        quantityReserved: 0,
        safetyStock: 0,
        quantityAvailable: quantity,
        availabilityStatus: "IN_STOCK",
        freshnessStatus: "FRESH",
        source: "MANUAL",
        externalUpdatedAt: new Date(),
        lastSuccessfulSyncAt: new Date(),
        freshnessExpiresAt: new Date(Date.now() + 60 * 60_000),
      },
    });
    fixture.balanceIds.push(balance.id);
    const lot = await prisma.inventoryLot.create({
      data: {
        inventoryBalanceId: balance.id,
        supplierOrganizationId: agreement.supplierOrganizationId,
        warehouseId: warehouse.id,
        productVariantId: variant.id,
        offerId: offer.id,
        lotNumber: `${runId}-${index}`,
        quantityOnHand: quantity,
        quantityReserved: 0,
        quantityAvailable: quantity,
        status: "ACTIVE",
        expirationDate: new Date("2035-12-31"),
      },
    });
    fixture.lotIds.push(lot.id);
    created.push({ offerId: offer.id, balanceId: balance.id, lotId: lot.id });
  }
  return created;
}

async function createCartWithItem(identity, offerId, quantity) {
  const cart = await expectStatus(
    `/buyers/${identity.organizationId}/carts`,
    { method: "POST", identity, body: { currency: "KZT" } },
    201,
  );
  fixture.cartIds.push(cart.id);
  await expectStatus(
    `/carts/${cart.id}/items`,
    { method: "POST", identity, body: { offerId, quantity } },
    201,
  );
  return cart;
}

function checkout(cartId, identity, idempotencyKey) {
  return request(`/carts/${cartId}/checkout`, {
    method: "POST",
    identity,
    body: { idempotencyKey },
  });
}

async function cleanupFixtures() {
  const conversations = await prisma.businessConversation.findMany({ where: { buyerOrganizationId: { in: fixture.buyerIds } }, select: { id: true } });
  const conversationIds = conversations.map(item => item.id);
  await prisma.conversationRead.deleteMany({ where: { conversationId: { in: conversationIds } } });
  await prisma.conversationMessage.deleteMany({ where: { conversationId: { in: conversationIds } } });
  await prisma.businessConversation.deleteMany({ where: { id: { in: conversationIds } } });
  await prisma.outboxEvent.deleteMany({ where: { aggregateType: "BusinessConversation", aggregateId: { in: conversationIds } } });
  await prisma.operationAssignment.deleteMany({ where: { operatorOrganizationId: { in: fixture.buyerIds } } });
  await prisma.idempotencyRecord.deleteMany({ where: { OR: fixture.buyerIds.flatMap(id => ["support.update", "support.message", "operation.assign"].map(prefix => ({ scope: { startsWith: `${prefix}:${id}:` } }))) } });
  const ownedCartIds = (await prisma.cart.findMany({ where: { buyerOrganizationId: { in: fixture.buyerIds } }, select: { id: true } })).map(cart => cart.id);
  fixture.cartIds = [...new Set([...fixture.cartIds, ...ownedCartIds])];
  await prisma.outboxEvent.deleteMany({ where: { aggregateType: "Cart", aggregateId: { in: ownedCartIds } } });
  if (fixture.supplierId) await prisma.idempotencyRecord.deleteMany({ where: { OR: ["commercial", "stock", "price"].map(mode => ({ scope: { startsWith: `offer-${mode}:${fixture.supplierId}:` } })) } });
  if (fixture.supplierId) await prisma.idempotencyRecord.deleteMany({ where: { scope: `supplier-payment-policy:${fixture.supplierId}` } });
  const fixtureTickets = await prisma.supportTicket.findMany({ where: { OR: [
    { organizationId: { in: fixture.buyerIds }, category: { in: ["PAYMENT_REVIEW", "CONVERSATION", "MANUAL_REFUND_NOT_RECEIVED", "MANUAL_REFUND_OVERDUE"] } },
    ...(fixture.supplierId ? [{ organizationId: fixture.supplierId, category: { in: ["PICKUP_REPLACEMENT_EXPIRED", "MANUAL_REFUND_OVERDUE"] } }] : []),
  ] }, select: { id: true } });
  const fixtureTicketIds = fixtureTickets.map(ticket => ticket.id);
  await prisma.supportMessage.deleteMany({ where: { ticketId: { in: fixtureTicketIds } } });
  await prisma.supportLink.deleteMany({ where: { ticketId: { in: fixtureTicketIds } } });
  await prisma.supportTicket.deleteMany({ where: { id: { in: fixtureTicketIds } } });
  await prisma.outboxEvent.deleteMany({ where: { aggregateId: { in: fixtureTicketIds } } });
  await prisma.notification.deleteMany({ where: { recipientOrganizationId: { in: [...fixture.buyerIds, ...(fixture.supplierId ? [fixture.supplierId] : [])] } } });
  await prisma.uploadAsset.deleteMany({ where: { organizationId: { in: fixture.buyerIds } } });
  if (
    !/^[a-zA-Z0-9_]+$/.test(databaseSchema) ||
    !/^[a-zA-Z0-9_]+$/.test(triggerFunction)
  )
    return;
  await prisma
    .$executeRawUnsafe(
      `DROP TRIGGER IF EXISTS "${triggerFunction}" ON "${databaseSchema}"."SupplierOrder"`,
    )
    .catch(() => undefined);
  await prisma
    .$executeRawUnsafe(
      `DROP FUNCTION IF EXISTS "${databaseSchema}"."${triggerFunction}"()`,
    )
    .catch(() => undefined);
  const checkouts = fixture.buyerIds.length
    ? await prisma.checkout.findMany({
        where: { buyerOrganizationId: { in: fixture.buyerIds } },
        select: { id: true },
      })
    : [];
  const checkoutIds = [
    ...new Set([...fixture.checkoutIds, ...checkouts.map(({ id }) => id)]),
  ];
  const reservations = fixture.balanceIds.length
    ? await prisma.inventoryReservation.findMany({
        where: { inventoryBalanceId: { in: fixture.balanceIds } },
        select: { id: true },
      })
    : [];
  const reservationIds = [
    ...new Set([
      ...fixture.reservationIds,
      ...reservations.map(({ id }) => id),
    ]),
  ];
  if (reservationIds.length)
    await prisma.externalReservation
      .deleteMany({ where: { inventoryReservationId: { in: reservationIds } } })
      .catch(() => undefined);
  if (fixture.balanceIds.length)
    await prisma.inventoryReservation.deleteMany({
      where: { inventoryBalanceId: { in: fixture.balanceIds } },
    });
  if (checkoutIds.length) {
    const orderWhere = { supplierOrder: { checkoutId: { in: checkoutIds } } };
    const orders = await prisma.supplierOrder.findMany({ where: { checkoutId: { in: checkoutIds } }, select: { id: true } });
    await prisma.outboxEvent.deleteMany({ where: { aggregateId: { in: orders.map(item => item.id) } } });
    const shipments = await prisma.shipment.findMany({ where: orderWhere, select: { id: true } });
    const shipmentIds = shipments.map(item => item.id);
    await prisma.outboxEvent.deleteMany({ where: { aggregateId: { in: shipmentIds } } });
    await prisma.fulfillmentStep.deleteMany({ where: { shipmentId: { in: shipmentIds } } });
    await prisma.shipmentItem.deleteMany({ where: { shipmentId: { in: shipmentIds } } });
    await prisma.shipment.deleteMany({ where: orderWhere });
    await prisma.orderTransferClaim.deleteMany({ where: orderWhere });
    await prisma.orderPaymentReduction.deleteMany({ where: orderWhere });
    await prisma.orderManualReturn.deleteMany({ where: orderWhere });
    await prisma.orderInvoicePreparation.deleteMany({ where: { supplierOrder: { checkoutId: { in: checkoutIds } } } });
    await prisma.document.deleteMany({ where: { supplierOrder: { checkoutId: { in: checkoutIds } } } });
    await prisma.orderWorkflowEvent.deleteMany({ where: orderWhere });
    await prisma.commerceMetricEvent.deleteMany({ where: orderWhere });
    await prisma.supplierOrderItem.deleteMany({
      where: { supplierOrder: { checkoutId: { in: checkoutIds } } },
    });
    await prisma.supplierOrder.deleteMany({
      where: { checkoutId: { in: checkoutIds } },
    });
    await prisma.checkout.deleteMany({ where: { id: { in: checkoutIds } } });
  }
  if (fixture.cartIds.length)
    await prisma.cart.deleteMany({ where: { id: { in: fixture.cartIds } } });
  if (fixture.offerIds.length || fixture.buyerIds.length)
    await prisma.complianceCheck.deleteMany({
      where: {
        OR: [
          { offerId: { in: fixture.offerIds } },
          { buyerOrganizationId: { in: fixture.buyerIds } },
        ],
      },
    });
  if (fixture.userIds.length || fixture.buyerIds.length)
    await prisma.auditLog.deleteMany({
      where: {
        OR: [
          { actorId: { in: fixture.userIds } },
          { organizationId: { in: fixture.buyerIds } },
        ],
      },
    });
  if (fixture.buyerIds.length)
    await prisma.organization.deleteMany({
      where: { id: { in: fixture.buyerIds } },
    });
  if (fixture.userIds.length)
    await prisma.user.deleteMany({ where: { id: { in: fixture.userIds } } });
  await prisma.lotRecall.deleteMany({ where: { inventoryLotId: { in: fixture.lotIds } } });
  if (fixture.lotIds.length)
    await prisma.inventoryLot.deleteMany({
      where: { id: { in: fixture.lotIds } },
    });
  if (fixture.balanceIds.length)
    await prisma.inventoryBalance.deleteMany({
      where: { id: { in: fixture.balanceIds } },
    });
  if (fixture.offerIds.length) {
    await prisma.offerPrice.deleteMany({
      where: { offerId: { in: fixture.offerIds } },
    });
    await prisma.offerPublication.deleteMany({
      where: { offerId: { in: fixture.offerIds } },
    });
    await prisma.supplierOffer.deleteMany({
      where: { id: { in: fixture.offerIds } },
    });
  }
  if (fixture.packagingIds.length)
    await prisma.productPackaging.deleteMany({
      where: { id: { in: fixture.packagingIds } },
    });
  if (fixture.variantIds.length)
    await prisma.productVariant.deleteMany({
      where: { id: { in: fixture.variantIds } },
    });
  if (fixture.productId)
    await prisma.product.delete({ where: { id: fixture.productId } });
  if (fixture.agreementId)
    await prisma.marketplaceAgreement.delete({ where: { id: fixture.agreementId } });
  if (fixture.agreementDocumentId)
    await prisma.document.delete({ where: { id: fixture.agreementDocumentId } });
  if (fixture.supplierId)
    await prisma.organization.delete({ where: { id: fixture.supplierId } });
  const aggregateIds = [
    ...(fixture.supplierId ? [fixture.supplierId] : []),
    ...checkoutIds,
    ...reservationIds,
    ...fixture.balanceIds,
    ...fixture.lotIds,
    ...fixture.offerIds,
  ];
  if (aggregateIds.length)
    await prisma.outboxEvent.deleteMany({
      where: { aggregateId: { in: aggregateIds } },
    });
  const [productsLeft, buyersLeft, cartsLeft, triggersLeft, suppliersLeft, agreementsLeft, documentsLeft] = await Promise.all(
    [
      prisma.product.count({ where: { slug: `${runId}-postgres-fixture` } }),
      prisma.organization.count({ where: { id: { in: fixture.buyerIds } } }),
      prisma.cart.count({ where: { id: { in: fixture.cartIds } } }),
      prisma.$queryRawUnsafe(
        `SELECT count(*)::int AS count FROM pg_trigger WHERE tgname = '${triggerFunction}' AND NOT tgisinternal`,
      ),
      prisma.organization.count({ where: { id: { in: fixture.supplierId ? [fixture.supplierId] : [] } } }),
      prisma.marketplaceAgreement.count({ where: { agreementNumber: runId } }),
      prisma.document.count({ where: { documentNumber: runId } }),
    ],
  );
  const triggerCount = Number(triggersLeft[0]?.count ?? 0);
  assert(
    productsLeft === 0 &&
      buyersLeft === 0 &&
      cartsLeft === 0 &&
      triggerCount === 0 && suppliersLeft === 0 && agreementsLeft === 0 && documentsLeft === 0,
    `Fixture cleanup left product/buyer/cart/trigger/supplier/agreement/document counts ${productsLeft}/${buyersLeft}/${cartsLeft}/${triggerCount}/${suppliersLeft}/${agreementsLeft}/${documentsLeft}`,
  );
}

try {
  assert(
    ["127.0.0.1", "localhost", "::1"].includes(parsedDatabaseUrl.hostname) ||
      process.env.POSTGRES_VERIFY_ALLOW_REMOTE === "true",
    "PostgreSQL integration verification is local-only unless POSTGRES_VERIFY_ALLOW_REMOTE=true",
  );
  assert(
    /^[a-zA-Z0-9_]+$/.test(databaseSchema),
    "Unsafe PostgreSQL schema name",
  );
  await mkdir(storageRoot, { recursive: true });
  const testEnvironment = {
    ...process.env,
    NODE_ENV: "test",
    DEPLOYMENT_PROFILE: "pilot",
    PROCESS_ROLE: "api",
    DATABASE_URL: databaseUrl,
    AUTH_MODE: "development",
    JWT_SECRET: process.env.JWT_SECRET ?? "synthetic-postgres-personal-cart-session-secret",
    BACKGROUND_QUEUE_ENABLED: "false",
    OBJECT_STORAGE_DRIVER: "local",
    LOCAL_STORAGE_PATH: storageRoot,
    AV_SCAN_MODE: "disabled",
    LOG_LEVEL: "warn",
  };
  runNpm(
    ["exec", "--workspace=@marketplace/api", "--", "prisma", "migrate", "deploy"],
    testEnvironment,
  );
  runNpm(["run", "db:seed:test"], testEnvironment);
  await prisma.$connect();
  await verifyNineSecurity(prisma);
  const wave1SecurityOnly = process.argv.includes("--wave1-security-only");
  const storefrontPreview = process.argv.includes("--storefront-preview");
  const storefrontOnly = process.argv.includes("--storefront-only") || storefrontPreview;
  const responseOnly = process.argv.includes("--response-only");
  const calendarOnly = process.argv.includes("--calendar-only");
  const commercialOnly = process.argv.includes("--commercial-only");
  const catalogAdmissionOnly = process.argv.includes("--catalog-admission-only");
  const stockOnly = process.argv.includes("--stock-quantities-only");
  const requisitesOnly = process.argv.includes("--requisites-only");
  const waybillOnly = process.argv.includes("--waybill-only");
  const discrepanciesOnly = process.argv.includes("--discrepancy-only");
  const resupplyOnly = process.argv.includes("--resupply-only");
  const invoiceOnly = process.argv.includes("--invoice-only") || waybillOnly || discrepanciesOnly || resupplyOnly;
  const vatOnly = process.argv.includes("--vat-only");
  if (!responseOnly && !calendarOnly && !storefrontOnly && !wave1SecurityOnly && !commercialOnly && !catalogAdmissionOnly && !stockOnly && !requisitesOnly && !vatOnly && !invoiceOnly) {
    await verifyManualPaymentUpgrade(prisma, assert);
    await verifyPromotionUpgrade(prisma, assert);
    await verifyCommerceMetricUpgrade(prisma, assert);
  }
  if (!responseOnly && !calendarOnly && !storefrontOnly && !wave1SecurityOnly && !commercialOnly && !catalogAdmissionOnly && !stockOnly && !vatOnly && !invoiceOnly) await verifyOrganizationRequisitesUpgrade(prisma, assert);
  const [rollbackOffer, idempotencyOffer, concurrencyOffer, correctionOffer, snapshotOffer, ...lotOffers] =
    (requisitesOnly || wave1SecurityOnly) ? [] : await createFixtureCatalog();
  const [
    tenantOwner,
    foreignTenant,
    idempotencyBuyer,
    concurrencyBuyerA,
    concurrencyBuyerB,
  ] = await Promise.all([1, 2, 3, 4, 5].map(index => createBuyer(index)));

  // Public catalog requests must resolve to an owned disposable buyer, never a
  // missing default organization or the developer's working catalog identity.
  testEnvironment.PUBLIC_CATALOG_ORGANIZATION_ID = tenantOwner.organizationId;

  api = spawn(process.execPath, [apiEntry], {
    cwd: apiDirectory,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...testEnvironment, API_HOST: "127.0.0.1", API_PORT: String(port) },
  });
  api.stdout.on("data", rememberLog);
  api.stderr.on("data", rememberLog);
  await waitUntilReady();

  if (stockOnly) {
    await verifyStockQuantities({ prisma, offer: rollbackOffer, supplierId: fixture.supplierId, createBuyer, request, runId, assert });
  } else if (catalogAdmissionOnly) {
    await verifyCatalogAdmission({ prisma, offer: rollbackOffer, publicBuyer: tenantOwner, foreignBuyer: foreignTenant, supplierId: fixture.supplierId, request, runId, assert });
  } else if (responseOnly) {
    await verifyOrderResponseUpgrade(prisma, assert);
    await verifyOrderResponse({ prisma, fixture, request, runId, assert, createBuyer, createCartWithItem, offerId: snapshotOffer.offerId });
  } else if (calendarOnly) {
    await verifySupplierCalendarUpgrade(prisma, assert);
    await verifySupplierCalendar({ prisma, fixture, request, runId, assert, createBuyer, createCartWithItem, offerId: snapshotOffer.offerId });
  } else if (storefrontOnly) {
    await verifyStorefrontUpgrade(prisma, assert);
    await verifySupplierStorefront({ prisma, fixture, request, runId, assert });
    if (storefrontPreview) {
      const { storefrontBrowserPreview } = await import("./lib/storefront-browser-preview.mjs");
      await storefrontBrowserPreview({ prisma, fixture, runId, apiBase, jwtSecret: testEnvironment.JWT_SECRET });
    }
  } else if (wave1SecurityOnly) {
    await verifyWave1Security({ prisma, createBuyer, request, runId });
  } else if (invoiceOnly) {
    await verifyOrderInvoices({ prisma, createBuyer, createCartWithItem, request, runId, assert, supplierId: fixture.supplierId, offers: [rollbackOffer, idempotencyOffer], paidPartOffer: lotOffers[20], storageRoot, waybills: !invoiceOnly || waybillOnly, discrepancies: discrepanciesOnly, resupply: resupplyOnly });
    console.log(resupplyOnly ? "Focused PostgreSQL resupply verification PASS" : discrepanciesOnly ? "Focused PostgreSQL discrepancy verification PASS" : "Focused PostgreSQL invoice verification PASS");
  } else if (vatOnly) {
    await verifySupplierVat({ prisma, createBuyer, createCartWithItem, request, runId, assert, supplierId: fixture.supplierId, offers: [rollbackOffer, idempotencyOffer] });
    console.log("Focused PostgreSQL VAT verification PASS");
  } else if (requisitesOnly) {
    await verifyOrganizationRequisites({ prisma, createBuyer, request, runId, assert });
    console.log("Focused PostgreSQL requisites verification PASS");
  } else if (commercialOnly) {
    await verifyOfferCommercial({ prisma, offer: lotOffers[4], supplierId: fixture.supplierId, fixture,
      createBuyer, request, runId, assert });
    console.log("Focused PostgreSQL commercial verification PASS");
  } else {
  await verifyPurchaseDraft({prisma,createBuyer,createCartWithItem,request,offerId:rollbackOffer.offerId,runId,assert});
  await verifyStockQuantities({ prisma, offer: rollbackOffer, supplierId: fixture.supplierId, createBuyer, request, runId, assert });
  await verifyCatalogAdmission({ prisma, offer: rollbackOffer, publicBuyer: tenantOwner, foreignBuyer: foreignTenant, supplierId: fixture.supplierId, request, runId, assert });
  await verifySupplierCalendarUpgrade(prisma, assert);
  await verifySupplierCalendar({ prisma, fixture, request, runId, assert, createBuyer, createCartWithItem, offerId: snapshotOffer.offerId });
  await verifyOrderResponseUpgrade(prisma, assert);
  await verifyOrderResponse({ prisma, fixture, request, runId, assert, createBuyer, createCartWithItem, offerId: snapshotOffer.offerId });
  await verifyStorefrontUpgrade(prisma, assert);
  await verifySupplierStorefront({ prisma, fixture, request, runId, assert });
  await verifyPersonalCartBoundary({ apiBase, assert });
  await verifyCheckoutSnapshot({ prisma, databaseUrl, offerId: snapshotOffer.offerId,
    createBuyer, createCartWithItem, runId, assert });
  await verifyContractLifecycle({ prisma, createBuyer, runId });
  await verifyLotEligibility({ prisma, offers: lotOffers.slice(0, 4), supplierId: fixture.supplierId,
    createBuyer, createCartWithItem, runId, assert });
  await verifyOfferCommercial({ prisma, offer: lotOffers[4], supplierId: fixture.supplierId, fixture,
    createBuyer, request, runId, assert });
  await verifyCartRecovery({ prisma, offers: lotOffers.slice(5, 7), createBuyer, createCartWithItem, request, runId, assert });
  await verifyReservationExpiry({ prisma, offers: lotOffers.slice(7, 14), supplierId: fixture.supplierId, createBuyer, createCartWithItem, runId, assert });
  await verifyManualPayments({ prisma, offers: lotOffers.slice(14, 20), replacementOffers: lotOffers.slice(27, 29),
    supplierId: fixture.supplierId, createBuyer, createCartWithItem, runId, assert, request });
  await verifyOfferPromotions({ prisma, offers: lotOffers.slice(20, 26), supplierId: fixture.supplierId, createBuyer, runId, assert, request });
  await verifyLocalPermissions({ prisma, supplierId: fixture.supplierId, offerId: lotOffers[4].offerId, createBuyer, request, runId, assert });
  await verifyConversations({ prisma, offer: lotOffers[26], supplierId: fixture.supplierId, createBuyer, createCartWithItem, runId, assert, request });
  await verifyOrganizationRequisites({ prisma, createBuyer, request, runId, assert });

  const onboardingBuyer = await createBuyer(90, false);
  const profileRoute = "/organizations/current/profile";
  const incomplete = await expectStatus(profileRoute, { identity: onboardingBuyer }, 200);
  assert(incomplete.complete === false && incomplete.canEdit === true, "New clinic requires its questionnaire");
  await expectStatus(`/buyers/${onboardingBuyer.organizationId}/carts`, { method: "POST", identity: onboardingBuyer, body: { currency: "KZT" } }, 409);
  const profileCity = await prisma.city.findFirstOrThrow({ orderBy: { id: "asc" } });
  const profileInput = { expectedVersion: incomplete.version, idempotencyKey: `${runId}-profile`, contactName: "Synthetic owner", phone: "+77000000000", email: "profile@example.invalid", legalAddress: { cityId: profileCity.id, line1: "Synthetic legal street 1", postalCode: null }, deliveryAddress: { cityId: profileCity.id, line1: "Synthetic delivery street 2", postalCode: null } };
  await expectStatus(profileRoute, { method: "POST", identity: onboardingBuyer, body: { ...profileInput, organizationId: foreignTenant.organizationId } }, 400);
  await expectStatus(profileRoute, { identity: { ...onboardingBuyer, organizationId: foreignTenant.organizationId } }, 403);
  const savedProfile = await expectStatus(profileRoute, { method: "POST", identity: onboardingBuyer, body: profileInput }, 201);
  assert(savedProfile.complete && savedProfile.version === incomplete.version + 1, "Profile completion increments organization revision");
  const replayedProfile = await expectStatus(profileRoute, { method: "POST", identity: onboardingBuyer, body: profileInput }, 201);
  assert(replayedProfile.version === savedProfile.version, "Profile replay must not increment revision");
  assert(await prisma.address.count({ where: { organizationId: onboardingBuyer.organizationId } }) === 2, "Replay must not duplicate either address");
  assert(await prisma.outboxEvent.count({ where: { aggregateId: onboardingBuyer.organizationId, eventType: "OrganizationProfileUpdated" } }) === 1, "Profile and outbox are committed once");
  const profileRace = await Promise.all(["A", "B"].map(suffix => request(profileRoute, { method: "POST", identity: onboardingBuyer, body: { ...profileInput, expectedVersion: savedProfile.version, idempotencyKey: `${runId}-race-${suffix}`, contactName: `Synthetic owner ${suffix}` } })));
  assert(profileRace.map(value => value.status).sort().join(",") === "201,409", "Concurrent profile writes require one winner and one conflict");
  await prisma.idempotencyRecord.deleteMany({ where: { scope: `organization-profile:${onboardingBuyer.organizationId}` } });
  await prisma.outboxEvent.deleteMany({ where: { aggregateId: onboardingBuyer.organizationId, eventType: "OrganizationProfileUpdated" } });

  // The test fixture must satisfy, not bypass, the mandatory supplier agreement.
  const agreementCart = await expectStatus(
    `/buyers/${tenantOwner.organizationId}/carts`,
    { method: "POST", identity: tenantOwner, body: { currency: "KZT" } },
    201,
  );
  fixture.cartIds.push(agreementCart.id);
  await prisma.marketplaceAgreement.update({
    where: { id: fixture.agreementId }, data: { status: "AWAITING_SIGNATURE" },
  });
  await expectStatus(
    `/carts/${agreementCart.id}/items`,
    { method: "POST", identity: tenantOwner, body: { offerId: rollbackOffer.offerId, quantity: 1 } },
    403,
  );
  await prisma.marketplaceAgreement.update({
    where: { id: fixture.agreementId }, data: { status: "ACTIVE" },
  });

  // AUD-FIX-04: owned disposable fixtures; no edits to the seeded pilot offers.
  const correctionBuyer = await createBuyer(6);
  const correctionCart = await createCartWithItem(correctionBuyer, correctionOffer.offerId, 4);
  const currentCart = async () => (await expectStatus(`/buyers/${correctionBuyer.organizationId}/carts`, { identity: correctionBuyer }, 200)).find(cart => cart.id === correctionCart.id);
  let edited = await currentCart();
  const correctionItemId = edited.items[0].id;
  const correctionPath = `/carts/${edited.id}/items/${correctionItemId}`;
  for (const method of ['PATCH', 'DELETE']) await expectStatus(correctionPath, { method, identity: foreignTenant, body: { expectedVersion: edited.version, ...(method === 'PATCH' ? { quantity: 2 } : {}) } }, 403);
  await expectStatus(correctionPath, { method: 'PATCH', identity: correctionBuyer, body: { quantity: 0, expectedVersion: edited.version } }, 400);
  const oldVersion = edited.version;
  edited = await expectStatus(correctionPath, { method: 'PATCH', identity: correctionBuyer, body: { quantity: 100, expectedVersion: oldVersion } }, 200);
  assert(edited.items[0].quantity === '100', 'Explicit quantity must not be silently clamped');
  const insufficient = await expectStatus(`/carts/${edited.id}/validate`, { method: 'POST', identity: correctionBuyer }, 200);
  assert(!insufficient.canCheckout && insufficient.items[0].current.fulfillmentStatus === 'INSUFFICIENT_STOCK', 'Insufficient stock must remain blocked');
  await expectStatus(correctionPath, { method: 'PATCH', identity: correctionBuyer, body: { quantity: 2, expectedVersion: oldVersion } }, 409);
  await prisma.offerPrice.updateMany({ where: { offerId: correctionOffer.offerId }, data: { amountMinor: 210000 } });
  edited = await expectStatus(correctionPath, { method: 'PATCH', identity: correctionBuyer, body: { quantity: 2, expectedVersion: edited.version } }, 200);
  assert(edited.items[0].unitPriceMinor === '130000' && edited.items[0].totalPriceMinor === '260000', 'Quantity edit must retain the old price for explicit reprice');
  const priceDiff = await expectStatus(`/carts/${edited.id}/validate`, { method: 'POST', identity: correctionBuyer }, 200);
  assert(priceDiff.requiresAcceptance && !priceDiff.canCheckout, 'Editing must not auto-accept changed prices');
  await expectStatus(`/carts/${edited.id}/checkout`, { method: 'POST', identity: correctionBuyer, body: { idempotencyKey: `${runId}-stale`, expectedVersion: oldVersion } }, 409);
  await expectStatus(`/carts/${edited.id}/reprice`, { method: 'POST', identity: correctionBuyer, body: { expectedVersion: oldVersion } }, 409);
  edited = await expectStatus(`/carts/${edited.id}/reprice`, { method: 'POST', identity: correctionBuyer, body: { expectedVersion: edited.version, acceptedItems: priceDiff.items.filter(item => item.current).map(item => ({ cartItemId: item.cartItemId, snapshot: item.current })) } }, 201);
  const noOp = await expectStatus(correctionPath, { method: 'PATCH', identity: correctionBuyer, body: { quantity: 2, expectedVersion: edited.version } }, 200);
  assert(noOp.version === edited.version, 'Same quantity retry must not increment version');
  assert(noOp.items[0].offer.productVariant.product.canonicalName.includes(runId), 'No-op response must retain display metadata');
  await prisma.supplierOffer.update({ where: { id: correctionOffer.offerId }, data: { status: 'INACTIVE' } });
  const unavailable = await expectStatus(`/carts/${edited.id}/validate`, { method: 'POST', identity: correctionBuyer }, 200);
  assert(unavailable.items[0].status === 'UNAVAILABLE', 'Unpublished offer must be unavailable');
  const removedVersion = edited.version;
  edited = await expectStatus(correctionPath, { method: 'DELETE', identity: correctionBuyer, body: { expectedVersion: removedVersion } }, 200);
  assert(edited.items.length === 0 && edited.status === 'ACTIVE', 'Removing unavailable last line must leave an empty active cart');
  await expectStatus(correctionPath, { method: 'DELETE', identity: correctionBuyer, body: { expectedVersion: removedVersion } }, 409);
  const repeatDelete = await expectStatus(correctionPath, { method: 'DELETE', identity: correctionBuyer, body: { expectedVersion: edited.version } }, 200);
  assert(repeatDelete.version === edited.version, 'Current-version repeated delete must be a no-op');
  const empty = await expectStatus(`/carts/${edited.id}/validate`, { method: 'POST', identity: correctionBuyer }, 200);
  assert(!empty.canCheckout, 'Empty cart is not checkout-ready');
  await prisma.supplierOffer.update({ where: { id: correctionOffer.offerId }, data: { status: 'ACTIVE' } });
  await createCartWithItem(correctionBuyer, correctionOffer.offerId, 1);
  edited = await currentCart();
  const raceItemId = edited.items[0].id, raceKey = `${runId}-edit-checkout`;
  const [editRace, checkoutRace] = await Promise.all([
    request(`/carts/${edited.id}/items/${raceItemId}`, { method: 'PATCH', identity: correctionBuyer, body: { quantity: 2, expectedVersion: edited.version } }),
    request(`/carts/${edited.id}/checkout`, { method: 'POST', identity: correctionBuyer, body: { idempotencyKey: raceKey, expectedVersion: edited.version } }),
  ]);
  assert((editRace.status === 200 && checkoutRace.status === 409) || (editRace.status === 409 && checkoutRace.status === 201), `Edit/checkout race outcomes ${editRace.status}/${checkoutRace.status}`);
  if (checkoutRace.status === 409) await expectStatus(`/carts/${edited.id}/checkout`, { method: 'POST', identity: correctionBuyer, body: { idempotencyKey: raceKey, expectedVersion: editRace.body.version } }, 201);
  const historical = await prisma.supplierOrderItem.findFirstOrThrow({ where: { cartItemId: raceItemId } });
  assert(historical.quantity.toString() === (editRace.status === 200 ? '2' : '1'), 'Checkout history must equal the winning cart version');
  const completedCorrection = await currentCart();
  await expectStatus(`/carts/${edited.id}/items/${raceItemId}`, { method: 'DELETE', identity: correctionBuyer, body: { expectedVersion: completedCorrection.version } }, 409);
  assert(await prisma.auditLog.count({ where: { entityId: edited.id, action: 'cart.item.removed' } }) === 1, 'Repeated delete must not duplicate audit');

  const tenantCart = await createCartWithItem(
    tenantOwner,
    rollbackOffer.offerId,
    1,
  );
  await expectStatus(
    `/buyers/${tenantOwner.organizationId}/carts`,
    { identity: foreignTenant },
    403,
  );
  await expectStatus(
    `/carts/${tenantCart.id}/items`,
    {
      method: "POST",
      identity: foreignTenant,
      body: { offerId: rollbackOffer.offerId, quantity: 2 },
    },
    403,
  );

  await prisma.$executeRawUnsafe(
    `CREATE FUNCTION "${databaseSchema}"."${triggerFunction}"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW."buyerOrganizationId" = '${tenantOwner.organizationId}'::uuid THEN RAISE EXCEPTION 'B0.4 forced rollback'; END IF; RETURN NEW; END; $$`,
  );
  await prisma.$executeRawUnsafe(
    `CREATE TRIGGER "${triggerFunction}" BEFORE INSERT ON "${databaseSchema}"."SupplierOrder" FOR EACH ROW EXECUTE FUNCTION "${databaseSchema}"."${triggerFunction}"()`,
  );
  try {
    const rollbackResponse = await checkout(
      tenantCart.id,
      tenantOwner,
      `b04-rollback-${randomUUID()}`,
    );
    assert(
      rollbackResponse.status === 500,
      `Forced checkout failure returned ${rollbackResponse.status}, expected 500`,
    );
    const [checkoutCount, persistedCart] = await Promise.all([
      prisma.checkout.count({ where: { cartId: tenantCart.id } }),
      prisma.cart.findUniqueOrThrow({ where: { id: tenantCart.id } }),
    ]);
    assert(
      checkoutCount === 0,
      "Checkout transaction left a Checkout row after rollback",
    );
    assert(
      persistedCart.status === "ACTIVE",
      `Rollback changed cart status to ${persistedCart.status}`,
    );
  } finally {
    await prisma.$executeRawUnsafe(
      `DROP TRIGGER IF EXISTS "${triggerFunction}" ON "${databaseSchema}"."SupplierOrder"`,
    );
    await prisma.$executeRawUnsafe(
      `DROP FUNCTION IF EXISTS "${databaseSchema}"."${triggerFunction}"()`,
    );
  }

  const idempotencyCart = await createCartWithItem(
    idempotencyBuyer,
    idempotencyOffer.offerId,
    2,
  );
  const idempotencyKey = `b04-idempotency-${randomUUID()}`;
  const repeated = await Promise.all([
    checkout(idempotencyCart.id, idempotencyBuyer, idempotencyKey),
    checkout(idempotencyCart.id, idempotencyBuyer, idempotencyKey),
  ]);
  assert(
    repeated.every(({ status }) => status === 201),
    `Concurrent idempotent checkout statuses were ${repeated.map(({ status }) => status).join(", ")}`,
  );
  assert(
    repeated[0].body.id === repeated[1].body.id,
    "Concurrent idempotent requests returned different checkouts",
  );
  const idempotentCheckoutId = repeated[0].body.id;
  fixture.checkoutIds.push(idempotentCheckoutId);
  const [
    idempotentCheckoutCount,
    idempotentOrderCount,
    idempotentReservationCount,
  ] = await Promise.all([
    prisma.checkout.count({ where: { cartId: idempotencyCart.id } }),
    prisma.supplierOrder.count({ where: { checkoutId: idempotentCheckoutId } }),
    prisma.inventoryReservation.count({
      where: {
        supplierOrderItem: {
          supplierOrder: { checkoutId: idempotentCheckoutId },
        },
      },
    }),
  ]);
  assert(
    idempotentCheckoutCount === 1 &&
      idempotentOrderCount === 1 &&
      idempotentReservationCount === 1,
    `Idempotency persisted checkout/order/reservation counts ${idempotentCheckoutCount}/${idempotentOrderCount}/${idempotentReservationCount}`,
  );

  const [scarceCartA, scarceCartB] = await Promise.all([
    createCartWithItem(concurrencyBuyerA, concurrencyOffer.offerId, 4),
    createCartWithItem(concurrencyBuyerB, concurrencyOffer.offerId, 4),
  ]);
  const scarceResponses = await Promise.all([
    checkout(scarceCartA.id, concurrencyBuyerA, `b04-stock-a-${randomUUID()}`),
    checkout(scarceCartB.id, concurrencyBuyerB, `b04-stock-b-${randomUUID()}`),
  ]);
  assert(
    scarceResponses
      .map(({ status }) => status)
      .sort()
      .join(",") === "201,409",
    `Scarce-stock checkout statuses were ${scarceResponses.map(({ status }) => status).join(", ")}`,
  );
  const [balance, lot, scarceCheckouts, activeReservations] = await Promise.all(
    [
      prisma.inventoryBalance.findUniqueOrThrow({
        where: { id: concurrencyOffer.balanceId },
      }),
      prisma.inventoryLot.findUniqueOrThrow({
        where: { id: concurrencyOffer.lotId },
      }),
      prisma.checkout.findMany({
        where: { cartId: { in: [scarceCartA.id, scarceCartB.id] } },
        include: { supplierOrders: { include: { items: true } } },
      }),
      prisma.inventoryReservation.findMany({
        where: {
          inventoryBalanceId: concurrencyOffer.balanceId,
          status: "ACTIVE",
        },
      }),
    ],
  );
  fixture.checkoutIds.push(...scarceCheckouts.map(({ id }) => id));
  fixture.reservationIds.push(...activeReservations.map(({ id }) => id));
  assert(
    Number(balance.quantityAvailable) === 1 &&
      Number(balance.quantityReserved) === 4,
    `Balance ended at available/reserved ${balance.quantityAvailable}/${balance.quantityReserved}`,
  );
  assert(
    Number(lot.quantityAvailable) === 1 && Number(lot.quantityReserved) === 4,
    `Lot ended at available/reserved ${lot.quantityAvailable}/${lot.quantityReserved}`,
  );
  const completedCheckouts = scarceCheckouts.filter(
    ({ status }) => status === "COMPLETED",
  );
  const failedCheckout = scarceCheckouts.find(
    ({ status }) => status === "FAILED",
  );
  assert(
    completedCheckouts.length === 1 && scarceCheckouts.length <= 2,
    `Scarce-stock checkout states were ${scarceCheckouts.map(({ status }) => status).join(", ")}`,
  );
  assert(
    activeReservations.length === 1 &&
      Number(activeReservations[0].quantity) === 4,
    "Scarce stock created an invalid active reservation set",
  );
  if (failedCheckout)
    assert(
      failedCheckout.supplierOrders.every(
        (order) =>
          order.status === "CANCELLED" &&
          order.items.every((item) => item.status === "CANCELLED"),
      ),
      "Failed checkout was not fully compensated",
    );

  await verifyOrderInvoices({ prisma, createBuyer, createCartWithItem, request, runId, assert, supplierId: fixture.supplierId, offers: [rollbackOffer, idempotencyOffer], paidPartOffer: lotOffers[20], storageRoot, waybills: !invoiceOnly || waybillOnly, discrepancies: discrepanciesOnly });
  await verifyOrderInvoices({ prisma, createBuyer: index => createBuyer(index + 4), createCartWithItem, request, runId: `${runId}-resupply`, assert,
    supplierId: fixture.supplierId, offers: [rollbackOffer, idempotencyOffer], storageRoot, resupply: true });
  await verifySupplierVat({ prisma, createBuyer, createCartWithItem, request, runId, assert, supplierId: fixture.supplierId, offers: [rollbackOffer, idempotencyOffer] });
  console.log(
    JSON.stringify(
      {
        status: "passed",
        database: parsedDatabaseUrl.pathname.slice(1),
        scenarios: {
          supplierAgreementRequired: "passed",
          tenantIsolation: "passed",
          transactionRollback: "passed",
          concurrentIdempotency: "passed",
          scarceStockConcurrency: "passed",
          cartCorrectionAndCheckoutRace: "passed",
        },
        persisted: {
          idempotentCheckoutCount,
          idempotentOrderCount,
          idempotentReservationCount,
          scarceCheckoutStates: scarceCheckouts
            .map(({ status }) => status)
            .sort(),
          finalAvailable: Number(balance.quantityAvailable),
          finalReserved: Number(balance.quantityReserved),
        },
      },
      null,
      2,
    ),
  );
  }
} catch (error) {
  console.error(error instanceof Error ? error.stack : error);
  if (logLines.length) console.error(`API log tail:\n${logLines.join("\n")}`);
  process.exitCode = 1;
} finally {
  await stopApi();
  await cleanupFixtures().catch((error) => {
    console.error(
      `PostgreSQL fixture cleanup failed: ${error instanceof Error ? error.stack : error}`,
    );
    process.exitCode = 1;
  });
  await prisma.$disconnect();
  await rm(storageRoot, { recursive: true, force: true });
}
