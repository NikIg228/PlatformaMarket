import { createServer } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { pathToFileURL } from "node:url";

export function allowedRequest(method, target) {
  if (!target.startsWith("/v2/") || target.split("?")[0].includes("%") || target.includes("\\")) return false;
  let url;
  try { url = new URL(target, "https://api.edu.cdek.ru"); } catch { return false; }
  if (url.origin !== "https://api.edu.cdek.ru") return false;
  const path = url.pathname;
  if (method === "GET") return ["/v2/location/cities", "/v2/deliverypoints", "/v2/orders"].includes(path) || /^\/v2\/orders\/[a-f0-9-]{36}$/.test(path);
  if (method === "POST") return ["/v2/oauth/token", "/v2/calculator/tarifflist", "/v2/orders"].includes(path);
  return method === "DELETE" && /^\/v2\/orders\/[a-f0-9-]{36}$/.test(path);
}

async function sandboxUpstream(input, options) {
  const { OutboundRequestGateway } = await import("/workspace/apps/api/dist/src/platform/security/outbound-request.gateway.js");
  return new OutboundRequestGateway().request(input, options);
}

export function sandboxProxy(key, upstream = sandboxUpstream) {
  if (typeof key !== "string" || key.length < 32) throw new Error("Sandbox proxy key required");
  const expected = Buffer.from(key);
  return createServer((incoming, outgoing) => {
    const supplied = Buffer.from(String(incoming.headers["x-market-sandbox-key"] ?? ""));
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
      outgoing.writeHead(403).end(); incoming.resume(); return;
    }
    if (!allowedRequest(incoming.method, incoming.url)) {
      outgoing.writeHead(403).end(); incoming.resume(); return;
    }
    const chunks = []; let size = 0;
    incoming.on("data", chunk => {
      size += chunk.length;
      if (size <= 1024 * 1024) chunks.push(chunk);
      else if (!outgoing.writableEnded) outgoing.writeHead(413).end();
    });
    incoming.on("end", async () => {
      if (outgoing.writableEnded) return;
      const headers = { "content-type": incoming.headers["content-type"] ?? "application/json" };
      if (incoming.headers.authorization) headers.authorization = incoming.headers.authorization;
      try {
        const response = await upstream(`https://api.edu.cdek.ru${incoming.url}`, {
          method: incoming.method, headers, body: chunks.length ? Buffer.concat(chunks).toString("utf8") : undefined,
          allowedHosts: ["api.edu.cdek.ru"], timeoutMs: 9000, maxResponseBytes: 1024 * 1024,
        });
        const body = await response.text();
        if (Buffer.byteLength(body) > 1024 * 1024) throw new Error("Response limit");
        if (!outgoing.destroyed) outgoing.writeHead(response.status, {"content-type":"application/json"}).end(body);
      } catch { if (!outgoing.destroyed) outgoing.writeHead(502).end(); }
    });
    incoming.on("error", () => outgoing.destroy());
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = sandboxProxy(process.env.CDEK_SANDBOX_PROXY_KEY);
  server.requestTimeout = 12000; server.headersTimeout = 10000;
  server.listen(4080, "0.0.0.0");
}
