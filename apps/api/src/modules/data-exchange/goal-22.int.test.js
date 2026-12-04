import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import { Worker } from 'bullmq';
import { Redis } from 'ioredis';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, hasAdminUrl } from '@salesnergy/db/testing';
import { runInTenantContext, withTenant } from '@salesnergy/db';
import { DASHBOARD_QUERY } from '@salesnergy/shared';
import { createApp } from '../../app.js';
import { loadConfig } from '../../lib/config.js';
import { createLogger } from '../../lib/logger.js';
import { createMemoryMailer } from '../../lib/mailer.js';
import { createMemorySmsProvider } from '../../lib/sms.js';
import { LocalDiskDriver } from '../../lib/storage/index.js';
import { hashPassword } from '../auth/password.js';
import { createAccessService } from '../access/service.js';
import { createEntitlementsService } from '../billing/service.js';
import { createSalesReportingService } from '../reports/sales-service.js';
import { createDataExchangeService } from './service.js';
import { renderDataFile } from './spreadsheet.js';
import { createDataExchangeQueue } from './queue.js';
import { createDataExchangeHandlers } from './worker.js';

const password = 'lantern-river-22-finch';
const year = new Intl.DateTimeFormat('en', { year: 'numeric', timeZone: 'Asia/Karachi' }).format(
  new Date(),
);
const range = { from: `${year}-01-01`, to: `${year}-12-31` };
const data = (response, status = 200) => {
  expect(response.status, JSON.stringify(response.body?.error ?? response.body?.errors)).toBe(
    status,
  );
  return response.body.data;
};

describe.skipIf(!hasAdminUrl)(
  'Goal 22 reports, dashboard and private file jobs (PostgreSQL)',
  () => {
    let db, app, worker, folder;
    const users = {};
    const tenants = {};
    const queued = [];
    const requestAs = (who, method, url) => {
      const call = request(app)[method](url);
      return who ? call.set('Authorization', `Bearer ${users[who]}`) : call;
    };
    const api = (who, method, url) => requestAs(who, method, `/api/v1${url}`);
    const fileApi = (who, method, url) => api(who, method, `/data-exchange${url}`);
    const graph = (who, query = DASHBOARD_QUERY, variables = range) =>
      requestAs(who, 'post', '/graphql').send({ query, variables });

    async function newCompany(who, number, features) {
      const email = `goal22-${who}@example.com`;
      const signup = await api(null, 'post', '/auth/signup').send({
        fullName: `Report ${who} Owner`,
        email,
        phone: `+92300002200${number}`,
        password,
        acceptTerms: true,
      });
      expect(signup.status, JSON.stringify(signup.body.error)).toBe(201);
      users[who] = signup.body.accessToken;
      await api(who, 'put', '/onboarding/step/1')
        .send({ legalName: `Report ${who} Company` })
        .expect(200);
      await api(who, 'put', '/onboarding/step/2')
        .send({ headOfficeAddress: 'Main Boulevard', city: 'Lahore' })
        .expect(200);
      await api(who, 'post', '/onboarding/finish').expect(200);
      const user = await db.ownerDb('users').where({ email }).first();
      tenants[who] = user.tenant_id;
      if (features)
        await db
          .ownerDb('tenant_subscriptions')
          .where({ tenant_id: user.tenant_id })
          .update({
            custom_features: { advancedReports: true, importExport: true, operations: true },
          });
    }

    async function member(who, templateKey) {
      const tenant_id = tenants.a;
      const email = `goal22-${who}@example.com`;
      const role = await db
        .ownerDb('roles')
        .where({ tenant_id, template_key: templateKey })
        .first();
      const [user] = await db
        .ownerDb('users')
        .insert({
          tenant_id,
          email,
          full_name: who,
          password_hash: await hashPassword(password),
          email_verified_at: new Date(),
          phone_verified_at: new Date(),
        })
        .returning('id');
      await db.ownerDb('user_roles').insert({ tenant_id, user_id: user.id, role_id: role.id });
      const tenant = await db.ownerDb('tenants').where({ id: tenant_id }).first();
      const res = await api(null, 'post', '/auth/login').send({
        companyCode: tenant.code,
        identifier: email,
        password,
      });
      expect(res.body.accessToken).toBeTruthy();
      users[who] = res.body.accessToken;
    }

    async function sale(who) {
      const brand = data(await api(who, 'post', '/brands').send({ name: 'Goal 22 Brand' }), 201);
      const customer = data(
        await api(who, 'post', '/customers').send({ name: `Report ${who} Customer` }),
        201,
      );
      const deal = data(
        await api(who, 'post', '/deals').send({
          title: 'Report sample deal',
          customerId: customer.id,
        }),
        201,
      );
      const quote = data(
        await api(who, 'post', '/quotations').send({ dealId: deal.id, currency: 'PKR' }),
        201,
      );
      await api(who, 'put', `/quotations/${quote.id}/versions/${quote.latestVersion}`)
        .send({
          lockVersion: quote.current.lockVersion,
          currency: 'PKR',
          exchangeRates: {},
          validUntil: quote.current.validUntil,
          sections: [
            {
              title: 'Cart',
              mode: 'included',
              brandId: brand.id,
              lines: [
                {
                  description: 'Example',
                  quantity: '1',
                  unitPrice: '100.25',
                  taxRate: '18',
                  currency: 'PKR',
                },
              ],
            },
          ],
        })
        .expect(200);
      for (const action of ['submit', 'send'])
        await api(who, 'post', `/quotations/${quote.id}/${action}`).send({}).expect(200);
      await api(who, 'post', `/quotations/${quote.id}/accept`)
        .send({ selectedSectionIds: [] })
        .expect(200);
      const order = data(
        await api(who, 'post', '/sales-orders').send({ quotationId: quote.id }),
        201,
      );
      await api(who, 'post', `/sales-orders/${order.id}/confirm`)
        .send({ version: order.version })
        .expect(200);
      return { customer, brand };
    }

    const preview = (who, dataset, file, mapping, filename = 'table.csv') =>
      fileApi(who, 'post', `/preview/${dataset}`)
        .query({
          format: filename.split('.').at(-1),
          ...(mapping ? { mapping: JSON.stringify(mapping) } : {}),
        })
        .set('Content-Type', 'application/octet-stream')
        .send(file);
    async function runJob(id) {
      const job = queued.find((r) => r.id === id);
      expect(job).toBeDefined();
      return worker.run({ tenantId: job.tenantId, userId: job.userId }, job.id);
    }

    beforeAll(async () => {
      db = await createTestDatabase();
      folder = await mkdtemp(join(tmpdir(), 'sn-g22-'));
      const config = loadConfig({
        NODE_ENV: 'test',
        DATABASE_URL: db.appUrl,
        STORAGE_PATH: folder,
        JWT_ACCESS_SECRET: 'example-access-goal22-fixture',
        JWT_REFRESH_SECRET: 'example-refresh-goal22-fixture',
      });
      const entitlementsService = createEntitlementsService({ db: db.appDb });
      const accessService = createAccessService({ db: db.appDb, entitlementsService });
      worker = createDataExchangeService({
        db: db.appDb,
        accessService,
        entitlementsService,
        driver: new LocalDiskDriver(folder),
        salesReports: createSalesReportingService({ db: db.appDb, accessService }),
      });
      app = createApp({
        config,
        db: db.appDb,
        logger: createLogger(config),
        mailer: createMemoryMailer(),
        sms: createMemorySmsProvider(),
        enqueueDataJob: async (job) => queued.push(job),
      });
      await newCompany('a', 1, true);
      await newCompany('b', 2, true);
      await newCompany('free', 3, false);
      await member('sales', 'sales_executive');
      await member('manager', 'company_manager');
    }, 120000);

    afterAll(async () => {
      await db?.cleanup();
      if (folder) await rm(folder, { recursive: true, force: true });
    });

    it('shares exact confirmed amounts across REST and GraphQL and honors hierarchy and tenant scope', async () => {
      const { customer, brand } = await sale('a');
      const owner = await db
        .ownerDb('users')
        .where({ tenant_id: tenants.a, email: 'goal22-a@example.com' })
        .first('id');
      await api('a', 'put', '/targets')
        .send({
          userId: owner.id,
          periodKind: 'custom',
          periodStart: range.from,
          periodEnd: range.to,
          amount: '500.00',
        })
        .expect(200);
      const own = data(await api('a', 'get', '/reports/sales').query(range));
      expect(own).toMatchObject({ total: 1, totals: [{ currency: 'PKR', amount: '100.25' }] });
      expect(own.rows[0]).not.toHaveProperty('cost');
      expect(
        data(
          await api('a', 'get', '/reports/sales').query({
            ...range,
            brandId: brand.id,
            teamId: owner.id,
            ownerId: owner.id,
            customerId: customer.id,
          }),
        ).total,
      ).toBe(1);
      expect(
        data(await api('a', 'get', '/reports/sales').query({ ...range, customerId: randomUUID() }))
          .total,
      ).toBe(0);
      expect(data(await api('sales', 'get', '/reports/sales').query(range)).total).toBe(0);
      expect(
        data(await api('b', 'get', '/reports/sales').query({ ...range, customerId: customer.id }))
          .total,
      ).toBe(0);
      await api('free', 'get', '/reports/sales').query(range).expect(403);
      const dashboard = data(await graph('a')).dashboard;
      expect(dashboard.sales).toEqual([{ currency: 'PKR', amount: '100.25', count: 1 }]);
      expect(dashboard.targets).toMatchObject([
        { amount: '500.00', achieved: '100.25', currency: 'PKR' },
      ]);
      expect(data(await graph('sales')).dashboard.sales).toEqual([]);
      expect(data(await graph('b')).dashboard.pipeline).toEqual([]);
      await graph(null).expect(401);
      await graph('a', '{ __schema { types { name } } }').expect(400);
      await graph('a', 'mutation { anything }').expect(400);
      await api('a', 'get', '/reports/sales').query({ from: range.to, to: range.from }).expect(400);
    });

    it('maps CSV columns, skips duplicates and rolls back only the new records', async () => {
      const bytes = Buffer.from('Company,City\nImported Sample,Lahore\nImported Sample,Karachi\n');
      expect(data(await preview('manager', 'customers', bytes))).toMatchObject({
        headers: ['Company', 'City'],
        count: 2,
      });
      const plan = data(await preview('manager', 'customers', bytes, { name: 0, city: 1 }), 201);
      expect(plan.result).toMatchObject({ ready: 1, errors: [{ row: 3, code: 'duplicate' }] });
      await fileApi('a', 'get', `/jobs/${plan.id}`).expect(404);
      await fileApi('b', 'get', `/jobs/${plan.id}`).expect(404);
      await fileApi('b', 'post', `/jobs/${plan.id}/commit`).expect(404);
      await fileApi('manager', 'post', `/jobs/${plan.id}/commit`).expect(202);
      await runJob(plan.id);
      await runJob(plan.id);
      expect(data(await fileApi('manager', 'get', `/jobs/${plan.id}`))).toMatchObject({
        status: 'complete',
        result: { imported: 1, skipped: 1 },
      });
      expect(
        (await db.ownerDb('customers').where({ name: 'Imported Sample', tenant_id: tenants.a }))
          .length,
      ).toBe(1);
      await fileApi('manager', 'post', `/jobs/${plan.id}/rollback`).expect(200);
      expect(
        (
          await db
            .ownerDb('customers')
            .where({ name: 'Imported Sample', tenant_id: tenants.a })
            .first()
        ).status,
      ).toBe('archived');
      await fileApi('manager', 'post', `/jobs/${plan.id}/rollback`).expect(409);
      expect(await db.appDb('data_exchange_jobs')).toEqual([]);
      expect(
        await runInTenantContext({ tenantId: tenants.b }, () =>
          withTenant(db.appDb, (trx) => trx('data_exchange_jobs').where({ id: plan.id })),
        ),
      ).toEqual([]);
      await expect(
        runInTenantContext({ tenantId: tenants.b }, () =>
          withTenant(db.appDb, async (trx) => {
            const owner = await db
              .ownerDb('users')
              .where({ email: 'goal22-a@example.com' })
              .first('id');
            await trx('data_exchange_jobs').insert({
              tenant_id: tenants.a,
              created_by: owner.id,
              kind: 'import',
              dataset: 'products',
              status: 'preview',
              expires_at: new Date(),
            });
          }),
        ),
      ).rejects.toThrow(/row-level security/i);
    });

    it('validates XLSX and required fields, checks job access again and protects changed records', async () => {
      const bytes = await renderDataFile(
        'xlsx',
        ['SKU', 'Name', 'SalePrice'],
        [['Goal22-SKU', 'Fixture switch', '122.05']],
      );
      const invalid = data(
        await preview('a', 'products', Buffer.from('name,salePrice\nBad,wrong\n'), {
          name: 0,
          salePrice: 1,
        }),
        201,
      );
      expect(invalid.result.errors).toMatchObject([{ row: 2, code: 'invalid' }]);
      await fileApi('a', 'post', `/jobs/${invalid.id}/commit`).expect(409);
      await preview('free', 'products', bytes, null, 'products.xlsx').expect(403);
      await preview('sales', 'products', bytes, null, 'products.xlsx').expect(403);
      await preview('a', 'products', Buffer.from('broken'), null, 'products.xlsx').expect(400);
      const valid = data(
        await preview('a', 'products', bytes, { sku: 0, name: 1, salePrice: 2 }, 'products.xlsx'),
        201,
      );
      await fileApi('a', 'post', `/jobs/${valid.id}/commit`).expect(202);
      await runJob(valid.id);
      const product = await db
        .ownerDb('products')
        .where({ tenant_id: tenants.a, sku: 'Goal22-SKU' })
        .first();
      expect(product.sale_price).toBe('122.05');
      await api('a', 'patch', `/products/${product.id}`)
        .send({ version: product.version, name: 'Changed fixture switch' })
        .expect(200);
      await fileApi('a', 'post', `/jobs/${valid.id}/rollback`).expect(409);
      const vendor = data(
        await preview('a', 'vendors', Buffer.from('name\nVendor batch fixture\n'), { name: 0 }),
        201,
      );
      await fileApi('a', 'post', `/jobs/${vendor.id}/commit`).expect(202);
      const sub = db.ownerDb('tenant_subscriptions').where({ tenant_id: tenants.a });
      await sub.clone().update({
        custom_features: { advancedReports: true, importExport: true, operations: false },
      });
      try {
        await runJob(vendor.id);
      } finally {
        await sub.clone().update({
          custom_features: { advancedReports: true, importExport: true, operations: true },
        });
      }
      expect(data(await fileApi('a', 'get', `/jobs/${vendor.id}`)).status).toBe('failed');
      expect(await db.ownerDb('vendors').where({ name: 'Vendor batch fixture' })).toEqual([]);
    });

    it('exports all three formats through private jobs and denies expired or unauthorized downloads', async () => {
      for (const format of ['csv', 'xlsx', 'pdf']) {
        const job = data(
          await fileApi('a', 'post', '/exports').send({ dataset: 'sales', format, filters: range }),
          202,
        );
        await fileApi('b', 'get', `/jobs/${job.id}/download`).expect(404);
        await runJob(job.id);
        const download = await fileApi('a', 'get', `/jobs/${job.id}/download`).expect(200);
        expect(download.headers['content-disposition']).toContain(`sales.${format}`);
        expect(download.headers['cache-control']).toBe('no-store');
        if (format === 'csv') expect(download.text).toContain('100.25');
        await db
          .ownerDb('data_exchange_jobs')
          .where({ id: job.id })
          .update({ expires_at: new Date('2000-01-01') });
        await fileApi('a', 'get', `/jobs/${job.id}/download`).expect(410);
      }
    });

    it.skipIf(!process.env.GOAL22_TEST_REDIS_URL)(
      'processes an export through the real BullMQ queue',
      async () => {
        const redisUrl = process.env.GOAL22_TEST_REDIS_URL;
        const logger = createLogger({ NODE_ENV: 'test', LOG_LEVEL: 'info' });
        const connection = new Redis(redisUrl, { maxRetriesPerRequest: null });
        const queue = createDataExchangeQueue(redisUrl, logger);
        const exchange = createDataExchangeHandlers(
          { DATABASE_URL: db.appUrl, REDIS_URL: redisUrl, STORAGE_PATH: folder },
          logger,
        );
        const runner = new Worker('default', (job) => exchange.handlers[job.name](job), {
          connection,
        });
        const failures = [];
        runner.on('error', (error) => failures.push(error.message));
        runner.on('failed', (_job, error) => failures.push(error.message));
        try {
          await runner.waitUntilReady();
          const job = data(
            await fileApi('a', 'post', '/exports').send({ dataset: 'customers', format: 'csv' }),
            202,
          );
          const payload = queued.find((entry) => entry.id === job.id);
          await queue.enqueue(payload);
          let status = 'queued';
          for (let n = 0; n < 35 && status === 'queued' && !failures.length; n += 1) {
            await pause(100);
            status = data(await fileApi('a', 'get', `/jobs/${job.id}`)).status;
          }
          expect(failures).toEqual([]);
          expect(status).toBe('complete');
          await fileApi('a', 'get', `/jobs/${job.id}/download`).expect(200);
        } finally {
          await runner.close();
          await queue.close();
          await exchange.close();
          connection.disconnect();
        }
      },
      20000,
    );
  },
);
