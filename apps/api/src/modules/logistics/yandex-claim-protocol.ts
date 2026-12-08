import { z } from 'zod';
import { yandexAmountMinor } from './yandex-delivery.contract';
import { yandexClaimObservationSchema, yandexClaimStatusSchema, type ClaimObservation, type YandexClaimProvider } from './yandex-claim-state';

export type YandexClaimOperation = 'create' | 'info' | 'accept' | 'cancel-info' | 'cancel';
export type ClaimProtocolRequest = {
  method: 'POST'; path: string; body: Record<string, unknown>;
};
// Runtime deliberately has no transport binding until dispatch credentials and price policy exist.
export type ClaimProtocolTransport = (request: ClaimProtocolRequest) => Promise<unknown>;

const identity = z.string().regex(/^[a-zA-Z0-9-]{32,64}$/);
const versionSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const responseSchema = z.object({
  id: identity, status: yandexClaimStatusSchema, version: versionSchema,
  pricing: z.object({
    currency: z.literal('KZT'),
    offer: z.object({
      price: z.string().nullable().optional(), price_with_vat: z.string().nullable().optional(),
      valid_until: z.iso.datetime({ offset: true }).optional(),
    }).nullable().optional(),
  }).optional(),
});

export class YandexClaimProtocol implements YandexClaimProvider {
  constructor(private readonly transport: ClaimProtocolTransport) {}

  private request(operation: YandexClaimOperation, id: string, body: Record<string, unknown>) {
    const key = operation === 'create' ? 'request_id' : 'claim_id';
    identity.parse(id);
    return this.transport({ method: 'POST', path: `/b2b/cargo/integration/v2/claims/${operation}?${key}=${encodeURIComponent(id)}`, body });
  }

  private observation(raw: unknown, expectedId?: string): ClaimObservation {
    const value = responseSchema.parse(raw);
    if (expectedId && value.id !== expectedId) throw new Error('YANDEX_CLAIM_ID_MISMATCH');
    const offer = value.pricing?.offer;
    const price = offer?.price_with_vat ?? offer?.price;
    return yandexClaimObservationSchema.parse({
      id: value.id, status: value.status, version: value.version,
      offer: price != null && offer?.valid_until ? {
        amountMinor: yandexAmountMinor(price), currency: 'KZT',
        validUntil: new Date(offer.valid_until).toISOString(),
      } : null,
    });
  }

  async create(requestId: string, request: Record<string, unknown>) {
    return this.observation(await this.request('create', requestId, request));
  }
  async info(claimId: string) {
    return this.observation(await this.request('info', claimId, {}), claimId);
  }
  async accept(claimId: string, version: number) {
    return this.observation(await this.request('accept', claimId, { version: versionSchema.parse(version) }), claimId);
  }
  async cancellation(claimId: string) {
    return z.object({ cancel_state: z.enum(['free', 'paid', 'unavailable']) })
      .parse(await this.request('cancel-info', claimId, {})).cancel_state;
  }
  async cancel(claimId: string, version: number, state: 'free') {
    z.literal('free').parse(state);
    return this.observation(await this.request('cancel', claimId, { version: versionSchema.parse(version), cancel_state: state }), claimId);
  }
}
