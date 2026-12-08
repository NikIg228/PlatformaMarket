import { describe, expect, it, vi } from 'vitest';
import { YandexClaimProtocol } from './yandex-claim-protocol';

const id = '741cedf82cd464fa6fa16d87155c636aa';
const response = { id, version: 1, status: 'ready_for_approval' };
describe('Yandex claim wire protocol (no network)', () => {
  it('replays the exact create identity/body and sends only documented POST commands', async () => {
    const transport = vi.fn().mockResolvedValue(response);
    const adapter = new YandexClaimProtocol(transport);
    const request = { items: [{ quantity: 2 }], route_points: [] };
    await adapter.create(id, request); await adapter.create(id, request);
    expect(transport.mock.calls[0]).toEqual(transport.mock.calls[1]);
    expect(transport.mock.calls[0][0]).toEqual({ method: 'POST', path: `/b2b/cargo/integration/v2/claims/create?request_id=${id}`, body: request });
    await adapter.info(id); await adapter.accept(id, 3); await adapter.cancel(id, 4, 'free');
    expect(transport.mock.calls.slice(2).map(call => call[0])).toEqual([
      { method: 'POST', path: `/b2b/cargo/integration/v2/claims/info?claim_id=${id}`, body: {} },
      { method: 'POST', path: `/b2b/cargo/integration/v2/claims/accept?claim_id=${id}`, body: { version: 3 } },
      { method: 'POST', path: `/b2b/cargo/integration/v2/claims/cancel?claim_id=${id}`, body: { version: 4, cancel_state: 'free' } },
    ]);
  });
  it('normalizes KZT including VAT without float arithmetic and timezone offsets', async () => {
    const adapter = new YandexClaimProtocol(vi.fn().mockResolvedValue({ ...response, pricing: { currency: 'KZT', offer: { price: '1000', price_with_vat: '1120.120000', valid_until: '2026-11-23T18:00:00+05:00' } } }));
    expect((await adapter.info(id)).offer).toEqual({ amountMinor: '112012', currency: 'KZT', validUntil: '2026-11-23T13:00:00.000Z' });
  });
  it('never treats final_price or an offer without expiry as a guarantee', async () => {
    const adapter = new YandexClaimProtocol(vi.fn().mockResolvedValue({ ...response, pricing: { currency: 'KZT', final_price: '100', offer: { price: '100' } } }));
    expect((await adapter.info(id)).offer).toBeNull();
  });
  it.each(['free', 'paid', 'unavailable'])('preserves %s cancellation classification', async state => {
    const adapter = new YandexClaimProtocol(vi.fn().mockResolvedValue({ cancel_state: state }));
    expect(await adapter.cancellation(id)).toBe(state);
  });
  it.each([
    { ...response, id: 'b'.repeat(32) }, { ...response, status: 'unknown' },
    { ...response, version: -1 }, { ...response, pricing: { currency: 'RUB' } },
    { ...response, pricing: { currency: 'KZT', offer: { price: '1.001', valid_until: '2026-12-01T00:00:00Z' } } },
  ])('rejects malformed or mismatched observations', async raw => {
    await expect(new YandexClaimProtocol(vi.fn().mockResolvedValue(raw)).info(id)).rejects.toThrow();
  });
  it('rejects path injection, invalid versions and paid cancellation before transport', async () => {
    const transport = vi.fn(); const adapter = new YandexClaimProtocol(transport);
    await expect(adapter.info('../x')).rejects.toThrow();
    await expect(adapter.accept(id, NaN)).rejects.toThrow();
    await expect(adapter.cancel(id, 1, 'paid' as 'free')).rejects.toThrow();
    expect(transport).not.toHaveBeenCalled();
  });
});
