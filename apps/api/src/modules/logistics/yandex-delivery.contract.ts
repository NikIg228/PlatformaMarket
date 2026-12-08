import { z } from 'zod';

const coordinates = z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)]);
export const yandexTariffInputSchema = z.object({ coordinates }).strict();
export const yandexEstimateInputSchema = z.object({
  from: coordinates,
  to: coordinates,
  tariff: z.enum(['courier', 'express', 'cargo']),
  cargoType: z.enum(['van', 'lcv_m', 'lcv_l', 'lcv_xl']).optional(),
  packages: z.array(z.object({
    weightGrams: z.number().int().positive().max(1_400_000),
    lengthCm: z.number().positive().max(500),
    widthCm: z.number().positive().max(500),
    heightCm: z.number().positive().max(500),
    quantity: z.number().int().positive().max(100),
  }).strict()).min(1).max(100),
}).strict().superRefine((value, context) => {
  if (value.tariff === 'cargo' && !value.cargoType) context.addIssue({ code: 'custom', path: ['cargoType'], message: 'Укажите тип кузова.' });
  if (value.tariff !== 'cargo' && value.cargoType) context.addIssue({ code: 'custom', path: ['cargoType'], message: 'Тип кузова доступен только для грузовой доставки.' });
});
export type YandexEstimateInput = z.infer<typeof yandexEstimateInputSchema>;

export const yandexTariffsResponseSchema = z.object({
  available_tariffs: z.array(z.object({ name: z.string().min(1), title: z.string().min(1) })).max(100),
});
export const yandexEstimateResponseSchema = z.object({
  price: z.string().regex(/^\d{1,14}(\.\d{1,6})?$/),
  currency_rules: z.object({ code: z.literal('KZT') }),
  requirements: z.object({ taxi_class: z.string().min(1) }),
  eta: z.number().finite().nonnegative().optional(),
});

export type YandexEstimate = {
  provider: 'YANDEX';
  kind: 'estimate';
  payable: false;
  currency: 'KZT';
  amountMinor: string;
  tariff: string;
  calculatedAt: string;
};

export function yandexAmountMinor(price: string): string {
  if (!/^\d{1,14}(\.\d{1,6})?$/.test(price)) throw new Error('Invalid amount');
  const [whole, fraction = ''] = price.split('.');
  // Sub-tiyin values require a provider rounding rule; never round silently.
  if (/[1-9]/.test(fraction.slice(2))) throw new Error('Unsupported precision');
  return (BigInt(whole) * 100n + BigInt(fraction.slice(0, 2).padEnd(2, '0'))).toString();
}
