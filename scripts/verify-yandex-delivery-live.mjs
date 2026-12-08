import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

// Explicit operator invocation only: two calculation endpoints, no shipment writes.
const tokenFile = process.argv[2];
if (!tokenFile) throw new Error('Usage: node scripts/verify-yandex-delivery-live.mjs <token-file>');
const require = createRequire(import.meta.url);
const { YandexDeliveryAdapter } = require('../apps/api/dist/src/modules/logistics/yandex-delivery.adapter.js');
const { OutboundRequestGateway } = require('../apps/api/dist/src/platform/security/outbound-request.gateway.js');
if (process.env.NODE_ENV === 'production' || /^(1|true|yes|on)$/i.test(process.env.LIMITED_TEST_STAND ?? '')) {
  throw new Error('Run only in an unrestricted local development profile.');
}

try {
  const value = (await readFile(tokenFile, 'utf8')).replace(/^\uFEFF/, '').trim().replace(/^Bearer\s+/i, '');
  if (!value || /\s/.test(value)) throw new Error('Token file must contain one token.');
  process.env.YANDEX_DELIVERY_TOKEN = value;
  process.env.YANDEX_DELIVERY_ESTIMATES_ENABLED = 'true';
  const adapter = new YandexDeliveryAdapter(new OutboundRequestGateway());
  const from = [76.945, 43.238];
  const tariffs = await adapter.tariffs({ coordinates: from });
  console.log(JSON.stringify({ operation: 'tariffs', tariffs }));
  if (!tariffs.some(tariff => tariff.name === 'express')) throw new Error('Express unavailable at the probe point.');
  const estimate = await adapter.estimate({
    from, to: [76.95, 43.25], tariff: 'express',
    packages: [{ weightGrams: 1000, lengthCm: 20, widthCm: 15, heightCm: 10, quantity: 1 }],
  });
  console.log(JSON.stringify({ operation: 'check-price', ...estimate, shipmentCreated: false }));
} catch (error) {
  const code = typeof error?.getResponse === 'function' ? error.getResponse()?.code : undefined;
  console.error(JSON.stringify({ result: 'FAIL', code: code ?? 'LOCAL_OR_PROVIDER_FAILURE', shipmentCreated: false }));
  process.exitCode = 1;
} finally {
  delete process.env.YANDEX_DELIVERY_TOKEN;
  delete process.env.YANDEX_DELIVERY_ESTIMATES_ENABLED;
}
