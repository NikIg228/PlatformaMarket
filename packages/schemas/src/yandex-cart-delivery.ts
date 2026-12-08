import { z } from 'zod';

export const yandexCartInputSchema = z.object({
  expectedVersion: z.number().int().positive(),
  addressId: z.uuid(),
  addressVersion: z.number().int().positive(),
  offerIds: z.array(z.uuid()).min(1).max(1000).refine(ids => new Set(ids).size === ids.length),
  tariff: z.enum(['courier', 'express', 'cargo']),
  cargoType: z.enum(['van', 'lcv_m', 'lcv_l', 'lcv_xl']).optional(),
}).strict().superRefine((value, ctx) => {
  if ((value.tariff === 'cargo') !== Boolean(value.cargoType)) {
    ctx.addIssue({ code: 'custom', path: ['cargoType'], message: 'Тип кузова нужен только для грузовой доставки.' });
  }
});

export const yandexCartEstimateSchema = z.object({
  provider: z.literal('YANDEX'), kind: z.literal('estimate'), payable: z.literal(false),
  currency: z.literal('KZT'), amountMinor: z.string().regex(/^\d+$/),
  tariff: z.string(), calculatedAt: z.iso.datetime(),
  cartVersion: z.number().int().positive(), addressId: z.uuid(),
  addressVersion: z.number().int().positive(), warehouseId: z.uuid(),
  offerIds: z.array(z.uuid()), fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();
export type YandexCartInput = z.infer<typeof yandexCartInputSchema>;
export type YandexCartEstimate = z.infer<typeof yandexCartEstimateSchema>;
export const yandexCartContextSchema = z.object({
  enabled: z.boolean(), cartVersion: z.number().int().positive(),
  addresses: z.array(z.object({ id: z.uuid(), version: z.number().int().positive(), label: z.string(), ready: z.boolean() }).strict()),
  shipments: z.array(z.object({ supplierId: z.uuid(), warehouseId: z.uuid().nullable(), offerIds: z.array(z.uuid()), eligible: z.boolean(), reason: z.string().nullable() }).strict()),
}).strict();
export type YandexCartContext = z.infer<typeof yandexCartContextSchema>;
