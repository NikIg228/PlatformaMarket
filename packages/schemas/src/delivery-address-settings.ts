import { z } from 'zod';

const text = (max: number) => z.string().trim().max(max);
export const deliveryAddressFieldsSchema = z.object({
  name: text(160).min(1), cityId: z.uuid(), street: text(160).min(1), house: text(40).min(1),
  building: text(40), entrance: text(40), floor: text(20), office: text(40), intercom: text(40), postalCode: text(20),
  contactName: text(160).min(1), phone: z.string().trim().regex(/^\+[1-9]\d{7,14}$/, 'Телефон в международном формате, например +77001234567'),
  hours: text(500), instructions: text(1000),
}).strict();
export const saveDeliveryAddressSchema = z.object({
  id: z.uuid(), kind: z.enum(['ADDRESS', 'WAREHOUSE']), expectedVersion: z.number().int().min(0),
  fields: deliveryAddressFieldsSchema, makeDefault: z.boolean().default(false),
}).strict();
export const deliveryAddressSettingsItemSchema = z.object({
  id: z.uuid(), kind: z.enum(['ADDRESS', 'WAREHOUSE']), version: z.number().int().positive(),
  label: z.string(), cityId: z.uuid().nullable(), city: z.string(), country: z.string(),
  address: z.string(), code: z.string().nullable(), isDefault: z.boolean(),
  fields: deliveryAddressFieldsSchema.nullable(),
  routingReady: z.boolean(),
});
export const deliveryAddressSettingsSchema = z.array(deliveryAddressSettingsItemSchema);
export type DeliveryAddressFields = z.infer<typeof deliveryAddressFieldsSchema>;
export type SaveDeliveryAddress = z.infer<typeof saveDeliveryAddressSchema>;
export type DeliveryAddressSettingsItem = z.infer<typeof deliveryAddressSettingsItemSchema>;

export function deliveryStreetAddress(fields: DeliveryAddressFields): string {
  return [fields.street, fields.house, fields.building ? `корпус ${fields.building}` : ''].filter(Boolean).join(', ');
}
export function deliveryAccessAddress(fields: DeliveryAddressFields): string {
  return [fields.entrance && `подъезд ${fields.entrance}`, fields.floor && `этаж ${fields.floor}`,
    fields.office && `офис ${fields.office}`, fields.intercom && `домофон ${fields.intercom}`].filter(Boolean).join(', ');
}
