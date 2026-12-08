import { isLimitedTestStand } from "../../platform/config/limited-stand";
import { OutboundHttpResponse } from "../../platform/security/outbound-request.gateway";

export function cdekSandboxStandEnabled() {
  return process.env.NODE_ENV === "production" && isLimitedTestStand()
    && process.env.CDEK_SANDBOX_STAND_ENABLED === "true"
    && (process.env.CDEK_SANDBOX_PROXY_KEY?.length ?? 0) >= 32;
}

// The API keeps its isolated network; this proxy can reach only the educational host.
export async function cdekSandboxStandRequest(input: string, options: {
  method?: string; headers?: Record<string, string>; body?: string;
}) {
  if (!cdekSandboxStandEnabled()) throw new Error("Sandbox stand transport disabled");
  const url = new URL(input);
  if (url.origin !== "https://api.edu.cdek.ru" || url.username || url.password || !url.pathname.startsWith("/v2/")) {
    throw new Error("Sandbox destination rejected");
  }
  const response = await fetch(`http://cdek-sandbox-egress:4080${url.pathname}${url.search}`, {
    method: options.method ?? "GET", body: options.body, redirect: "error",
    headers: { ...options.headers, "x-market-sandbox-key": process.env.CDEK_SANDBOX_PROXY_KEY! },
    signal: AbortSignal.timeout(10000),
  });
  const reader = response.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (reader) {
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        size += chunk.value.length;
        if (size > 1024 * 1024) throw new Error("Sandbox response too large");
        chunks.push(chunk.value);
      }
    } finally { await reader.cancel(); }
  }
  return new OutboundHttpResponse(response.status, response.headers, Buffer.concat(chunks).toString("utf8"));
}
