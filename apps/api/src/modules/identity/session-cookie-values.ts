import { timingSafeEqual } from "node:crypto";

export function cookies(header: string | undefined) {
  const values: Record<string, string> = Object.create(null);
  for (const part of (header ?? "").split(";")) {
    const separator = part.indexOf("=");
    if (separator <= 0) continue;
    try { values[part.slice(0, separator).trim()] = decodeURIComponent(part.slice(separator + 1)); }
    catch { continue; }
  }
  return values;
}

export function equal(left: string, right: string) {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}
