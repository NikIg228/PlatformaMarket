import { z } from 'zod';

export const yandexClaimStatusSchema = z.enum([
  'new', 'estimating', 'estimating_failed', 'ready_for_approval', 'accepted',
  'performer_lookup', 'performer_draft', 'performer_found', 'performer_not_found',
  'pickup_arrived', 'ready_for_pickup_confirmation', 'pickuped', 'delivery_arrived',
  'ready_for_delivery_confirmation', 'delivered', 'delivered_finish', 'returning',
  'return_arrived', 'ready_for_return_confirmation', 'returned', 'returned_finish',
  'failed', 'cancelled', 'cancelled_with_payment', 'cancelled_by_taxi', 'cancelled_with_items_on_hands',
]);

export const yandexClaimObservationSchema = z.object({
  id: z.string().min(32).max(64),
  version: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  status: yandexClaimStatusSchema,
  offer: z.object({
    amountMinor: z.string().regex(/^\d{1,16}$/),
    currency: z.literal('KZT'),
    validUntil: z.iso.datetime(),
  }).strict().nullable(),
}).strict();

export type ClaimObservation = z.infer<typeof yandexClaimObservationSchema>;
export type ClaimOperation = 'CREATE' | 'INFO' | 'ACCEPT' | 'CANCEL';
export type ClaimState = 'PREPARED' | 'PENDING' | 'SYNCED' | 'UNKNOWN';
export type ClaimActor = { organizationId: string; actorId: string };
export type ClaimRow = {
  id: string; orderId: string; warehouseId: string; organizationId: string;
  requestId: string; requestHash: string; conditionsHash: string; request: Record<string, unknown>;
  state: ClaimState; operation: ClaimOperation | null; observation: ClaimObservation | null;
  version: number; leaseUntil: Date | null; updatedAt: Date;
};

export const finishedClaimStatuses = new Set<ClaimObservation['status']>([
  'estimating_failed', 'performer_not_found', 'failed', 'delivered_finish',
  'returned_finish', 'cancelled', 'cancelled_with_payment', 'cancelled_by_taxi',
  'cancelled_with_items_on_hands',
]);

export interface YandexClaimProvider {
  create(requestId: string, request: Record<string, unknown>): Promise<ClaimObservation>;
  info(claimId: string): Promise<ClaimObservation>;
  accept(claimId: string, version: number): Promise<ClaimObservation>;
  cancellation(claimId: string): Promise<'free' | 'paid' | 'unavailable'>;
  cancel(claimId: string, version: number, state: 'free'): Promise<ClaimObservation>;
}

export interface YandexClaimStore {
  get(id: string, organizationId: string): Promise<ClaimRow | null>;
  claim(row: ClaimRow, operation: ClaimOperation, actor: ClaimActor, now: Date): Promise<ClaimRow | null>;
  finish(row: ClaimRow, observation: ClaimObservation | null, actor: ClaimActor): Promise<ClaimRow | null>;
}

// No environment flag can turn calculation credentials into dispatch credentials.
export class DisabledYandexClaimProvider implements YandexClaimProvider {
  private blocked(): never { throw new Error('YANDEX_CLAIMS_DISABLED'); }
  async create(): Promise<ClaimObservation> { return this.blocked(); }
  async info(): Promise<ClaimObservation> { return this.blocked(); }
  async accept(): Promise<ClaimObservation> { return this.blocked(); }
  async cancellation(): Promise<'free'> { return this.blocked(); }
  async cancel(): Promise<ClaimObservation> { return this.blocked(); }
}
