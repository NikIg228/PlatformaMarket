import assert from "node:assert/strict";
const verified = new WeakMap();

// Synthetic fixture only. Never fill real organization data to satisfy an application gate.
export async function completeFixtureOrganization(db, organizationId, loadDatabaseUrl = undefined) {
  const target = new URL(loadDatabaseUrl ?? process.env.POSTGRES_TEST_DATABASE_URL ?? process.env.DATABASE_URL);
  const name = target.pathname.slice(1);
  const approved = loadDatabaseUrl
    ? /^dentmarket_b46_\d{17}_\d+_[a-f0-9]{6}$/.test(name) && target.searchParams.get("schema") === "public"
    : name === (process.env.GITHUB_ACTIONS === "true" ? "marketplace" : "dentmarket_audit_20260914");
  assert(["postgresql:", "postgres:"].includes(target.protocol) && ["127.0.0.1", "localhost"].includes(target.hostname) && approved,
    "Organization fixtures require the approved isolated database");
  if (verified.get(db) !== name) {
    const [identity] = await db.$queryRaw`SELECT current_database() AS name`;
    assert.equal(identity.name, name);
    verified.set(db, name);
  }
  if (await db.organizationProfile.findUnique({ where: { organizationId } })) return;
  const city = await db.city.findFirstOrThrow({ include: { region: true }, orderBy: { id: "asc" } });
  const supplier = await db.organizationCapability.findUnique({ where: { organizationId_capability: { organizationId, capability: "SUPPLIER" } } });
  const additionalContacts = supplier ? [1, 2].map(index => ({ contactName: `Synthetic Reserve ${index}`, phone: `+7700000000${index}`, email: `reserve${index}@example.invalid` })) : [];
  await db.$transaction(async tx => {
    const legal = await tx.address.create({ data: { organizationId, cityId: city.id, regionId: city.regionId, countryId: city.region.countryId, line1: "Synthetic fixture street 1" } });
    const delivery = await tx.address.create({ data: { organizationId, cityId: city.id, regionId: city.regionId, countryId: city.region.countryId, line1: "Synthetic fixture delivery 2" } });
    await tx.organizationProfile.create({ data: { organizationId, contactName: "Synthetic Fixture", phone: "+77000000000", email: "organization-fixture@example.invalid", additionalContacts, legalAddressId: legal.id, deliveryAddressId: delivery.id } });
  });
}
