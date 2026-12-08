import { deepEqual, equal } from 'node:assert/strict';
import { test } from 'vitest';
import { formatPrice, loadPricing } from './pricing.js';
import { origin } from './site.js';

const plan = {
  code: 'starter',
  name: 'Starter',
  description: '',
  monthly: '5000.12',
  yearly: '50000.03',
  maxUsers: 5,
  storageGb: 5,
  trialDays: 0,
  features: ['sales', 'internalFlag'],
};

test('loads live public prices from the fixed CRM route and filters unrecognised data', async () => {
  const result = await loadPricing({
    apiOrigin: 'https://backend.example.test',
    async fetchFn(url, opts) {
      equal(url.href, 'https://backend.example.test/api/v1/public/pricing');
      equal(opts.cache, 'no-store');
      equal(opts.redirect, 'error');
      return Response.json({ currency: 'PKR', plans: [{ ...plan, internalLimit: 123 }] });
    },
  });
  deepEqual(result, { status: 'ok', plans: [{ ...plan, features: ['sales'] }] });
  equal(formatPrice(result.plans[0].monthly), '5,000.12');
  equal(formatPrice('1234567890.01'), '1,234,567,890.01');
  equal(formatPrice('0.00'), '0');
});

test('distinguishes an empty public catalogue from invalid prices or downtime', async () => {
  const read = (makeResponse) =>
    loadPricing({ apiOrigin: 'https://backend.example.test', fetchFn: async () => makeResponse() });
  deepEqual(await read(() => Response.json({ currency: 'PKR', plans: [] })), {
    status: 'ok',
    plans: [],
  });
  deepEqual(
    await read(() => Response.json({ currency: 'PKR', plans: [{ ...plan, monthly: 1 }] })),
    { status: 'unavailable', plans: [] },
  );
  deepEqual(await read(() => new Response(null, { status: 503 })), {
    status: 'unavailable',
    plans: [],
  });
  deepEqual(
    await read(() => {
      throw new Error('network error');
    }),
    { status: 'unavailable', plans: [] },
  );
});

test('accepts origins without credentials, path or query parameters', async () => {
  equal(origin('https://user:pass@backend.example.test'), undefined);
  equal(origin('https://backend.example.test/api'), undefined);
  equal(origin('https://backend.example.test?x=y'), undefined);
  equal(origin('file:///tmp/plans'), undefined);
  equal(origin('https://backend.example.test/'), 'https://backend.example.test');
  let called = false;
  deepEqual(
    await loadPricing({
      apiOrigin: 'file:///tmp/plans',
      fetchFn: async () => {
        called = true;
      },
    }),
    { status: 'unavailable', plans: [] },
  );
  equal(called, false);
});
