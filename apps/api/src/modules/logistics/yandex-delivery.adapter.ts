import { BadRequestException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { OutboundRequestGateway } from '../../platform/security/outbound-request.gateway';
import { isLimitedTestStand } from '../../platform/config/limited-stand';
import {
  yandexAmountMinor, yandexEstimateInputSchema, yandexEstimateResponseSchema,
  yandexTariffInputSchema, yandexTariffsResponseSchema, type YandexEstimate,
} from './yandex-delivery.contract';

const host = 'b2b.taxi.yandex.net';

@Injectable()
export class YandexDeliveryAdapter {
  constructor(private readonly outbound: OutboundRequestGateway) {}

  enabled(): boolean {
    return process.env.YANDEX_DELIVERY_ESTIMATES_ENABLED === 'true'
      && process.env.NODE_ENV !== 'production' && !isLimitedTestStand()
      && Boolean(process.env.YANDEX_DELIVERY_TOKEN?.trim());
  }

  private unavailable(code = 'YANDEX_DELIVERY_UNAVAILABLE') {
    return new ServiceUnavailableException({ code, message: 'Не удалось получить расчёт Яндекс Доставки. Повторите попытку позже.' });
  }

  private async request(operation: 'tariffs' | 'check-price', body: object): Promise<unknown> {
    if (!this.enabled()) throw this.unavailable('YANDEX_DELIVERY_DISABLED');
    const token = process.env.YANDEX_DELIVERY_TOKEN!.trim();
    if (/\s/.test(token)) throw this.unavailable('YANDEX_DELIVERY_CONFIGURATION');
    let response;
    try {
      response = await this.outbound.request(`https://${host}/b2b/cargo/integration/v2/${operation}`, {
        method: 'POST', allowedHosts: [host], timeoutMs: 15000, maxResponseBytes: 512 * 1024,
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Accept-Language': 'ru' },
        body: JSON.stringify(body),
      });
    } catch { throw this.unavailable(); }
    if ([401, 403].includes(response.status)) throw this.unavailable('YANDEX_DELIVERY_ACCESS_DENIED');
    if (response.status === 429) throw this.unavailable('YANDEX_DELIVERY_RATE_LIMIT');
    if (!response.ok) throw this.unavailable();
    try { return JSON.parse(await response.text()); } catch { throw this.unavailable(); }
  }

  async tariffs(input: unknown): Promise<Array<{ name: string; title: string }>> {
    const parsed = yandexTariffInputSchema.safeParse(input);
    if (!parsed.success) throw new BadRequestException('Проверьте координаты отправления.');
    const result = await this.request('tariffs', { start_point: parsed.data.coordinates });
    const data = yandexTariffsResponseSchema.safeParse(result);
    if (!data.success) throw this.unavailable('YANDEX_DELIVERY_INVALID_RESPONSE');
    return data.data.available_tariffs;
  }

  async estimate(input: unknown): Promise<YandexEstimate> {
    const parsed = yandexEstimateInputSchema.safeParse(input);
    if (!parsed.success) throw new BadRequestException('Проверьте маршрут, тариф и упаковку.');
    const value = parsed.data;
    const result = await this.request('check-price', {
      route_points: [{ id: 1, coordinates: value.from }, { id: 2, coordinates: value.to }],
      items: value.packages.map(item => ({
        quantity: item.quantity, weight: item.weightGrams / 1000,
        size: { length: item.lengthCm / 100, width: item.widthCm / 100, height: item.heightCm / 100 },
        pickup_point: 1, dropoff_point: 2,
      })),
      requirements: { taxi_class: value.tariff, ...(value.cargoType ? { cargo_type: value.cargoType } : {}) },
      skip_door_to_door: false,
    });
    try {
      const data = yandexEstimateResponseSchema.parse(result);
      if (data.requirements.taxi_class !== value.tariff) throw new Error('Tariff changed');
      return { provider: 'YANDEX', kind: 'estimate', payable: false, currency: 'KZT',
        amountMinor: yandexAmountMinor(data.price), tariff: data.requirements.taxi_class,
        calculatedAt: new Date().toISOString() };
    } catch { throw this.unavailable('YANDEX_DELIVERY_INVALID_RESPONSE'); }
  }
}
