import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OutboundRequestGateway } from '../../platform/security/outbound-request.gateway';
import { YandexDeliveryAdapter } from './yandex-delivery.adapter';
import { yandexAmountMinor } from './yandex-delivery.contract';

const input = { from: [76.945, 43.238], to: [76.95, 43.25], tariff: 'express',
  packages: [{ weightGrams: 1250, lengthCm: 20, widthCm: 15, heightCm: 10, quantity: 2 }] };
const result = { price: '1234.560000', currency_rules: { code: 'KZT' }, requirements: { taxi_class: 'express' } };
const response = (body: unknown, status = 200) => ({ status, ok: status >= 200 && status < 300, text: async () => JSON.stringify(body) });

describe('Yandex delivery estimate boundary', () => {
  const request = vi.fn();
  const adapter = () => new YandexDeliveryAdapter({ request } as unknown as OutboundRequestGateway);
  beforeEach(() => {
    request.mockReset();
    vi.stubEnv('NODE_ENV', 'test'); vi.stubEnv('LIMITED_TEST_STAND', 'false');
    vi.stubEnv('YANDEX_DELIVERY_ESTIMATES_ENABLED', 'true'); vi.stubEnv('YANDEX_DELIVERY_TOKEN', 'synthetic-token');
  });
  afterEach(() => vi.unstubAllEnvs());

  it.each(['disabled', 'production', 'limited', 'missing-token'])('rejects %s without external calls', async mode => {
    if (mode === 'disabled') vi.stubEnv('YANDEX_DELIVERY_ESTIMATES_ENABLED', 'false');
    if (mode === 'production') vi.stubEnv('NODE_ENV', 'production');
    if (mode === 'limited') vi.stubEnv('LIMITED_TEST_STAND', 'true');
    if (mode === 'missing-token') vi.stubEnv('YANDEX_DELIVERY_TOKEN', '');
    await expect(adapter().estimate(input)).rejects.toThrow(); expect(request).not.toHaveBeenCalled();
  });

  it('normalizes tariffs without exposing provider fields or credentials', async () => {
    request.mockResolvedValue(response({ available_tariffs: [{ name: 'express', title: 'Доставка', extra: 'private' }] }));
    expect(await adapter().tariffs({ coordinates: input.from })).toEqual([{ name: 'express', title: 'Доставка' }]);
    expect(request.mock.calls[0][0]).toBe('https://b2b.taxi.yandex.net/b2b/cargo/integration/v2/tariffs');
    expect(request.mock.calls[0][1]).toMatchObject({ allowedHosts: ['b2b.taxi.yandex.net'], timeoutMs: 15000 });
  });

  it('converts units, keeps exact money and cannot return a payable quote', async () => {
    request.mockResolvedValue(response(result));
    expect(await adapter().estimate(input)).toMatchObject({ amountMinor: '123456', currency: 'KZT', payable: false, kind: 'estimate' });
    expect(JSON.parse(request.mock.calls[0][1].body)).toMatchObject({
      route_points: [{ id: 1, coordinates: input.from }, { id: 2, coordinates: input.to }],
      items: [{ weight: 1.25, quantity: 2, size: { length: 0.2, width: 0.15, height: 0.1 }, pickup_point: 1, dropoff_point: 2 }],
    });
    expect(yandexAmountMinor('99999999999999.99')).toBe('9999999999999999');
  });

  it.each(['-1', 'NaN', '1.0001', '1.000001', '1e3'])('rejects unsupported monetary value %s', async price => {
    request.mockResolvedValue(response({ ...result, price }));
    await expect(adapter().estimate(input)).rejects.toThrow();
  });

  it.each([
    { ...result, currency_rules: { code: 'RUB' } },
    { ...result, requirements: { taxi_class: 'cargo' } },
    { price: '100' },
  ])('fails closed on a changed currency, tariff or missing contract', async body => {
    request.mockResolvedValue(response(body)); await expect(adapter().estimate(input)).rejects.toThrow();
  });

  it.each([401, 403, 429, 500])('masks HTTP %s and does not repeat calls', async status => {
    request.mockResolvedValue(response({ message: 'synthetic-token private-address' }, status));
    await expect(adapter().estimate(input)).rejects.toThrow('Не удалось получить расчёт Яндекс Доставки. Повторите попытку позже.');
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('masks network exceptions', async () => {
    request.mockRejectedValue(new Error('synthetic-token'));
    await expect(adapter().estimate(input)).rejects.toThrow('Не удалось получить расчёт');
    expect(request).toHaveBeenCalledTimes(1);
  });

  it.each([
    { ...input, from: [181, 43] }, { ...input, tariff: 'cargo' },
    { ...input, cargoType: 'van' }, { ...input, packages: [] },
    { ...input, packages: [{ ...input.packages[0], quantity: 0 }] },
    { ...input, packages: [{ ...input.packages[0], weightGrams: 0 }] },
  ])('rejects invalid inputs before transmitting data', async value => {
    await expect(adapter().estimate(value)).rejects.toThrow(); expect(request).not.toHaveBeenCalled();
  });
});
