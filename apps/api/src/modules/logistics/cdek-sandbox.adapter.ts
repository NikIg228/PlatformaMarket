import { Injectable, ServiceUnavailableException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { cdekCitiesSchema, cdekPointsSchema, cdekSandboxQuoteSchema, type CdekSandboxQuoteInput, type CdekSandboxBookingInput } from "@marketplace/schemas";
import { OutboundRequestGateway } from "../../platform/security/outbound-request.gateway";
import { isLimitedTestStand } from "../../platform/config/limited-stand";
import { cdekSandboxStandEnabled, cdekSandboxStandRequest } from "./cdek-sandbox-stand-transport";

const origin = "https://api.edu.cdek.ru/v2";
const tokenSchema = z.object({ access_token: z.string().min(1), expires_in: z.number().positive() });
const citiesSchema = z.array(z.object({ code: z.number().int().positive(), city: z.string(), region: z.string().optional() }));
const tariffsSchema = z.object({ tariff_codes: z.array(z.object({
  tariff_code: z.number().int().positive(), tariff_name: z.string(),
  delivery_mode: z.number().int(), delivery_sum: z.union([z.string(), z.number()]),
  period_min: z.number().int().nonnegative(), period_max: z.number().int().nonnegative(),
})) });

@Injectable()
export class CdekSandboxAdapter {
  private token?: { value: string; until: number };
  private authorizing?: Promise<string>;
  constructor(private readonly outbound: OutboundRequestGateway) {}

  enabled() {
    return process.env.CDEK_SANDBOX_ENABLED === "true"
      && ((process.env.NODE_ENV !== "production" && !isLimitedTestStand()) || cdekSandboxStandEnabled())
      && Boolean(process.env.CDEK_SANDBOX_CLIENT_ID && process.env.CDEK_SANDBOX_CLIENT_SECRET);
  }

  private send(input: string, options: Parameters<OutboundRequestGateway["request"]>[1]) {
    return isLimitedTestStand() ? cdekSandboxStandRequest(input, options ?? {}) : this.outbound.request(input, options);
  }

  private unavailable() {
    return new ServiceUnavailableException({ code: "CDEK_SANDBOX_UNAVAILABLE", message: "Учебный сервис СДЭК недоступен. Повторите попытку позже." });
  }

  private async authorize(): Promise<string> {
    if (this.token && this.token.until > Date.now()) return this.token.value;
    if (this.authorizing) return this.authorizing;
    this.authorizing = (async () => {
      const response = await this.send(`${origin}/oauth/token`, {
        method: "POST", allowedHosts: ["api.edu.cdek.ru"], timeoutMs: 10000,
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ grant_type: "client_credentials", client_id: process.env.CDEK_SANDBOX_CLIENT_ID!, client_secret: process.env.CDEK_SANDBOX_CLIENT_SECRET! }).toString(),
      });
      if (!response.ok) throw this.unavailable();
      const token = tokenSchema.parse(JSON.parse(await response.text()));
      this.token = { value: token.access_token, until: Date.now() + Math.max(0, Math.min(token.expires_in, 3600) - 30) * 1000 };
      return token.access_token;
    })();
    try { return await this.authorizing; } finally { this.authorizing = undefined; }
  }

  private async request(path: string, body?: object, method: "GET" | "POST" | "DELETE" = body ? "POST" : "GET", allowMissing = false): Promise<unknown> {
    if (!this.enabled()) throw this.unavailable();
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        const response = await this.send(`${origin}${path}`, {
          method, allowedHosts: ["api.edu.cdek.ru"], timeoutMs: 10000,
          maxResponseBytes: 1024 * 1024,
          headers: { Authorization: `Bearer ${await this.authorize()}`, "content-type": "application/json" },
          body: body ? JSON.stringify(body) : undefined,
        });
        if (response.status === 401 && attempt === 0) { this.token = undefined; continue; }
        if (!response.ok) {
          if (allowMissing && method === "GET" && [400, 404].includes(response.status)) {
            const missing = z.object({ requests: z.array(z.object({ type: z.literal("GET"), state: z.literal("INVALID"), errors: z.array(z.object({ code: z.enum(["v2_entity_not_found", "v2_order_not_found"]) })).min(1) })).min(1) }).safeParse(JSON.parse(await response.text()));
            if (missing.success) return { notFound: true };
          }
          throw this.unavailable();
        }
        return JSON.parse(await response.text());
      }
    } catch { throw this.unavailable(); }
    throw this.unavailable();
  }

  async cities(city: string) {
    try {
      const rows = citiesSchema.parse(await this.request(`/location/cities?${new URLSearchParams({ country_codes: "KZ", city, size: "30" })}`));
      return cdekCitiesSchema.parse(rows.map(row => ({ code: row.code, city: row.city, region: row.region ?? "" })));
    } catch { throw this.unavailable(); }
  }

  async quote(input: CdekSandboxQuoteInput) {
    try {
      const result = tariffsSchema.parse(await this.request("/calculator/tarifflist", {
        type: 1, currency: 2, lang: "rus", from_location: { code: input.fromCityCode, ...(input.fromAddress ? {address:input.fromAddress}: {}) },
        to_location: { code: input.toCityCode, ...(input.toAddress ? {address:input.toAddress}: {}) }, packages: input.packages,
      }));
      return cdekSandboxQuoteSchema.parse({ mode: "sandbox", payable: false, currency: "KZT", calculatedAt: new Date().toISOString(),
        tariffs: result.tariff_codes.filter(row => row.delivery_mode >= 1 && row.delivery_mode <= 4).map(row => {
          const amount = new Prisma.Decimal(String(row.delivery_sum)).mul(100);
          if (!amount.isFinite() || amount.isNegative() || !amount.isInteger() || amount.gt("999999999999")) throw this.unavailable();
          if (row.period_max < row.period_min) throw this.unavailable();
          return { code: row.tariff_code, name: row.tariff_name, deliveryMode: row.delivery_mode, amountMinor: amount.toFixed(0), minDays: row.period_min, maxDays: row.period_max };
        }),
      });
    } catch { throw this.unavailable(); }
  }

  async points(cityCode: number, purpose: "send" | "receive") {
    try {
      const rows = z.array(z.object({ code: z.string(), name: z.string().optional(), work_time: z.string().optional(),
        is_reception: z.boolean().optional(), is_handout: z.boolean().optional(),
        location: z.object({ city_code: z.number(), country_code: z.string(), address: z.string() }),
      })).parse(await this.request(`/deliverypoints?${new URLSearchParams({ city_code: String(cityCode), country_code: "KZ", type: "PVZ", [purpose === "send" ? "is_reception" : "is_handout"]: "true" })}`));
      return cdekPointsSchema.parse(rows.filter(row => row.location.city_code === cityCode && row.location.country_code.toUpperCase() === "KZ" && row[purpose === "send" ? "is_reception" : "is_handout"] === true)
        .map(row => ({ code: row.code, name: row.name ?? row.code, address: row.location.address, cityCode, workTime: row.work_time ?? "" })));
    } catch { throw this.unavailable(); }
  }

  async createShipment(number: string, input: CdekSandboxBookingInput) {
    return this.orderResult(await this.request("/orders", {
      type: 1, number, tariff_code: input.tariffCode, shipment_point: input.shipmentPoint, delivery_point: input.deliveryPoint,
      sender: { name: "Market sandbox sender", phones: [{ number: "+77000000000" }] },
      recipient: { name: "Market sandbox recipient", phones: [{ number: "+77000000000" }] },
      packages: input.packages.map((parcel, index) => ({ ...parcel, number: String(index + 1), items: [{ name: "Sandbox test item", ware_key: "sandbox", payment: { value: 0 }, cost: 1, weight: parcel.weight, amount: 1 }] })),
    }));
  }

  async shipment(number: string, providerId: string | null, trackingNumber: string | null = null, cancelling = false) {
    // Registration UUIDs can remain INVALID while im_number resolves the actual waybill.
    const path = providerId && trackingNumber ? `/orders/${encodeURIComponent(providerId)}` : `/orders?${new URLSearchParams({ im_number: number })}`;
    const result = this.orderResult(await this.request(path, undefined, "GET", true));
    if (cancelling && providerId && trackingNumber && result.notFound) {
      const byTracking = this.orderResult(await this.request(`/orders?${new URLSearchParams({ cdek_number: trackingNumber })}`, undefined, "GET", true));
      if (byTracking.notFound) return { ...result, cancelled: true };
      return byTracking;
    }
    return result;
  }

  async cancelShipment(providerId: string) {
    return this.orderResult(await this.request(`/orders/${encodeURIComponent(providerId)}`, undefined, "DELETE"));
  }

  private orderResult(value: unknown) {
    try {
      const result = z.object({ entity: z.object({ uuid: z.uuid(), number: z.string().optional(), cdek_number: z.union([z.string(), z.number()]).optional(),
        statuses: z.array(z.object({ code: z.string(), date_time: z.string().optional() })).optional(),
      }).optional(), notFound: z.literal(true).optional(), requests: z.array(z.object({ type: z.string(), state: z.string(), errors: z.array(z.unknown()).optional() })).optional() }).parse(value);
      const requests = result.requests ?? [];
      const statuses = result.entity?.statuses ?? [];
      const latest = [...statuses].sort((a, b) => (Date.parse(b.date_time ?? "") || 0) - (Date.parse(a.date_time ?? "") || 0))[0];
      return { providerId: result.entity?.uuid ?? null, number: result.entity?.number ?? null,
        notFound: result.notFound === true,
        trackingNumber: result.entity?.cdek_number == null ? null : String(result.entity.cdek_number),
        status: latest?.code ?? null,
        rejected: requests.some(row => row.type === "CREATE" && (row.state === "INVALID" || Boolean(row.errors?.length))),
        cancelled: requests.some(row => row.type === "DELETE" && row.state === "SUCCESSFUL") || statuses.some(row => row.code === "DELETED"),
      };
    } catch { throw this.unavailable(); }
  }
}
