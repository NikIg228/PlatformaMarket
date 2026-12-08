// Retirement regression: legacy URLs must not issue tokens or mutate carts.
export async function verifyRetiredPersonalCart({ apiBase, assert }) {
  for (const [path, method] of [["/auth/personal-current", "GET"], ["/personal/carts/current", "GET"], ["/personal/carts", "POST"]]) {
    const response = await fetch(apiBase + path, { method, ...(method === "POST" ? { headers: { "content-type": "application/json" }, body: "{}" } : {}) });
    assert(response.status === 404, "Retired personal purchase endpoint remains available: " + method + " " + path);
  }
  console.log("Personal purchase endpoints retired PASS");
}
