import { describe, expect, it, vi } from 'vitest';
import { yandexCartInputSchema } from '@marketplace/schemas';
import { YandexCartDeliveryController } from './yandex-cart-delivery.controller';
const id = '11111111-1111-4111-8111-111111111111';
const body = { expectedVersion: 1, addressId: id, addressVersion: 1, offerIds: [id], tariff: 'express' };
describe('Yandex estimate HTTP contract', () => {
  it('does not accept a client price, origin or coordinates', () => {
    for (const injected of [{ amountMinor: '1' }, { from: [76, 43] }, { to: [76, 43] }, { organizationId: id }]) {
      expect(yandexCartInputSchema.safeParse({ ...body, ...injected }).success).toBe(false);
    }
  });
  it('validates cargo and duplicate scopes', () => {
    expect(yandexCartInputSchema.safeParse({ ...body, tariff: 'cargo' }).success).toBe(false);
    expect(yandexCartInputSchema.safeParse({ ...body, cargoType: 'van' }).success).toBe(false);
    expect(yandexCartInputSchema.safeParse({ ...body, tariff: 'cargo', cargoType: 'van' }).success).toBe(true);
    expect(yandexCartInputSchema.safeParse({ ...body, offerIds: [id, id] }).success).toBe(false);
  });
  it('passes only validated input and authenticated context to the service', () => {
    const estimate = vi.fn(); const controller = new YandexCartDeliveryController({ estimate } as never);
    controller.estimate(id, 'organization', 'actor', body);
    expect(estimate).toHaveBeenCalledWith(id, body, { organizationId: 'organization', actorId: 'actor' });
    expect(() => controller.estimate(id, 'organization', 'actor', { ...body, amountMinor: '1' })).toThrow();
    expect(estimate).toHaveBeenCalledTimes(1);
  });
});
