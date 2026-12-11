import { randomUUID } from "node:crypto";

export async function verifyPersonalCartBoundary({ apiBase, assert }) {
  for (const path of ["/auth/personal-current", "/personal/carts/current"]) {
    const legacy = await fetch(`${apiBase}${path}`);
    assert(legacy.status === 404, "Retired personal bearer route remains available");
  }
  const spoofed = { "x-user-id": randomUUID(), "x-organization-id": randomUUID(), "x-session-id": randomUUID() };
  for (const path of ["account", "current"]) {
    const response = await fetch(`${apiBase}/auth/personal-cart/${path}`, { headers: spoofed });
    assert(response.status === 401, `Personal cart ${path} accepted identity headers without a session cookie`);
  }
  const create = await fetch(`${apiBase}/auth/personal-cart`, { method: "POST", headers: { ...spoofed, "content-type": "application/json" },
    body: JSON.stringify({ expectedAccountId: spoofed["x-user-id"] }) });
  assert(create.status === 401, "Personal cart creation accepted missing session cookies and CSRF");
  console.log("Personal cart boundary PASS: no personal bearer bootstrap or development-header authority");
}
