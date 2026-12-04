import { createHash } from 'node:crypto';
import { runInTenantContext, withTenant } from '@salesnergy/db';
import { can } from '@salesnergy/permissions';
import { AppError } from '../../lib/errors.js';
import { recordAudit } from '../audit/service.js';
import { createCatalogService } from '../catalog/service.js';
import { createCustomerService } from '../customers/service.js';
import { createVendorService } from '../vendors/service.js';
import { SALES_REPORT_HEADERS, salesReportCells } from '../reports/sales-service.js';
import { DATASETS, lockRollbackRecords, previewRows } from './datasets.js';
import { MAX_UPLOAD_BYTES, readSpreadsheet, renderDataFile } from './spreadsheet.js';

export const EXPORT_TTL = 24 * 60 * 60 * 1000;
const duplicateCodes = new Set([
  'NTN_TAKEN',
  'POSSIBLE_DUPLICATE',
  'POSSIBLE_DUPLICATES',
  'DUPLICATE_WARNING',
  'SKU_TAKEN',
]);
const notFound = () => new AppError('NOT_FOUND', 404, 'This file job was not found.');
const conflict = (message) => new AppError('JOB_CONFLICT', 409, message);
const expires = () => new Date(Date.now() + EXPORT_TTL);
const keyOf = (row) => `${row.tenant_id}/exchange/${row.id}.${row.payload.format}`;
const accessStamp = (ids) =>
  createHash('sha256')
    .update(JSON.stringify(ids === null ? null : [...ids].sort()))
    .digest('hex');

function shape(row) {
  const { ready, count, errors, imported, skipped, format, error } = row.result;
  return {
    id: row.id,
    dataset: row.dataset,
    kind: row.kind,
    status: row.status,
    expiresAt: row.expires_at,
    result: { ready, count, errors, imported, skipped, format, error },
  };
}

export function createDataExchangeService({
  db,
  accessService,
  entitlementsService,
  driver,
  salesReports,
  enqueue,
  scheduleExpiry,
}) {
  const tenant = (auth, run) => runInTenantContext(auth, () => withTenant(db, run));
  const jobs = (trx, auth) => trx('data_exchange_jobs').where({ created_by: auth.userId });
  const audit = (trx, auth, row, outcome, counts = {}) =>
    recordAudit(trx, auth.tenantId, {
      action: `data_exchange.${outcome}`,
      actorUserId: auth.userId,
      entityType: 'data_exchange_job',
      entityId: row.id,
      newValues: { dataset: row.dataset, kind: row.kind, ...counts },
    });

  async function allowed(auth, dataset, kind, writing = false) {
    const spec = DATASETS[dataset];
    if (!spec || (kind === 'import' && !spec.manage)) throw notFound();
    const active = await tenant(auth, (trx) =>
      trx('users').where({ id: auth.userId, status: 'active' }).whereNull('deleted_at').first('id'),
    );
    if (!active) throw new AppError('FORBIDDEN', 403, 'This account cannot use file jobs.');
    const { permissions } = await accessService.getAccess(auth);
    if (
      !can(permissions, `data.batch.${kind}`) ||
      !can(permissions, spec.view) ||
      (kind === 'import' && !can(permissions, spec.manage))
    ) {
      throw new AppError('FORBIDDEN', 403, 'You do not have permission to use this dataset.');
    }
    const entitlements = await entitlementsService.getTenantEntitlements(
      auth.tenantId,
      auth.userId,
    );
    if (
      entitlements.features.importExport !== true ||
      entitlements.features[spec.feature] !== true ||
      (dataset === 'sales' && entitlements.features.advancedReports !== true)
    ) {
      throw new AppError(
        'FEATURE_NOT_IN_PACKAGE',
        403,
        'Your company plan does not include this file job.',
      );
    }
    if (writing && entitlements.subscription.isSuspended) {
      throw new AppError(
        'SUBSCRIPTION_SUSPENDED',
        403,
        'Your subscription is suspended. File jobs are read-only.',
      );
    }
    return { permissions, limits: entitlements.limits };
  }

  function visible(trx, auth, dataset, permissions) {
    const spec = DATASETS[dataset];
    return spec.scoped ? accessService.visibleUserIds(trx, auth, permissions[spec.view]) : null;
  }

  async function find(auth, id) {
    const row = await tenant(auth, (trx) => jobs(trx, auth).where({ id }).first());
    if (!row) throw notFound();
    return row;
  }

  async function queue(auth, row) {
    if (!enqueue)
      throw new AppError(
        'QUEUE_UNAVAILABLE',
        503,
        'The file worker is unavailable. Try again later.',
      );
    try {
      await enqueue({ tenantId: auth.tenantId, userId: auth.userId, id: row.id });
    } catch {
      throw new AppError(
        'QUEUE_UNAVAILABLE',
        503,
        'The file worker is unavailable. Try again later.',
      );
    }
    return shape(row);
  }

  function writers(trx, auth, perms, dataset) {
    const deps = { db, accessService, transaction: trx };
    const meta = {};
    if (dataset === 'customers') {
      const customers = createCustomerService(deps);
      return {
        create: (input) => customers.create(auth, perms, input, meta),
        archive: ({ id }) =>
          customers.setStatus(auth, perms, perms['crm.customer.manage'], id, 'archived', meta),
      };
    }
    if (dataset === 'products') {
      const products = createCatalogService(deps);
      return {
        create: (input) => products.createProduct(auth, perms, input, { costSent: false }, meta),
        archive: ({ id, version }) =>
          products.updateProduct(auth, perms, id, { version, isActive: false }, meta),
      };
    }
    const vendors = createVendorService(deps);
    return {
      create: (input) => vendors.create(auth, input, meta),
      archive: ({ id, version }) => vendors.setStatus(auth, id, 'archived', version, meta),
    };
  }

  async function exportRows(trx, row, auth, permissions) {
    if (row.dataset === 'sales') {
      const report = await salesReports.report(auth, permissions, row.payload.filters, {
        includeScope: true,
        transaction: trx,
      });
      return {
        headers: SALES_REPORT_HEADERS,
        rows: report.rows.map(salesReportCells),
        scope: report.ownerScope,
      };
    }
    const fields = DATASETS[row.dataset].fields;
    const scope = await visible(trx, auth, row.dataset, permissions);
    const column = (field) => field.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
    const data = await trx(row.dataset)
      .modify((q) => {
        if (scope !== null) q.whereIn('owner_id', scope);
      })
      .select(fields.map(column))
      .orderBy('id')
      .limit(10001);
    if (data.length > 10000)
      throw new AppError('EXPORT_TOO_LARGE', 422, 'This dataset has more than 10,000 export rows.');
    return { headers: fields, rows: data.map((r) => fields.map((f) => r[column(f)])), scope };
  }

  return {
    async options(auth) {
      const options = {};
      for (const [dataset, spec] of Object.entries(DATASETS)) {
        const check = async (kind) => {
          try {
            await allowed(auth, dataset, kind, true);
            return true;
          } catch (err) {
            if (err.status === 403 || err.status === 404) return false;
            throw err;
          }
        };
        const importAllowed = spec.manage ? await check('import') : false;
        const exportAllowed = await check('export');
        if (importAllowed || exportAllowed)
          options[dataset] = {
            importAllowed,
            exportAllowed,
            fields: spec.fields ?? [],
            required: spec.required ?? [],
          };
      }
      return options;
    },
    async template(auth, dataset, format) {
      await allowed(auth, dataset, 'import');
      return renderDataFile(format, DATASETS[dataset].fields, []);
    },
    async inspect(auth, dataset, bytes, filename, mapping) {
      const { limits } = await allowed(auth, dataset, 'import', true);
      const limit = Math.min(10000, Number(limits.importRowLimit ?? 0));
      if (
        !Buffer.isBuffer(bytes) ||
        bytes.length > Math.min(MAX_UPLOAD_BYTES, Number(limits.maxFileMb ?? 0) * 1024 ** 2)
      ) {
        throw new AppError(
          'FILE_TOO_LARGE',
          413,
          'This file is larger than your company can upload.',
        );
      }
      const { headers, rows } = await readSpreadsheet(bytes, filename, limit);
      if (!mapping) return { headers, count: rows.length };
      const def = DATASETS[dataset];
      if (
        !def.required.every((f) => Object.hasOwn(mapping, f)) ||
        Object.entries(mapping).some(
          ([f, index]) => !def.fields.includes(f) || index >= headers.length,
        ) ||
        new Set(Object.values(mapping)).size !== Object.keys(mapping).length
      ) {
        throw new AppError(
          'INVALID_MAPPING',
          400,
          'Match each required field to a different spreadsheet column.',
        );
      }
      const job = await tenant(auth, async (trx) => {
        await trx.raw('select pg_advisory_xact_lock(hashtext(?))', [
          `data-preview:${auth.tenantId}:${auth.userId}:${dataset}`,
        ]);
        const { validRows, errors } = await previewRows(trx, dataset, rows, mapping);
        const result = { ready: validRows.length, errors, count: rows.length };
        await jobs(trx, auth)
          .where({ dataset, status: 'preview' })
          .update({
            status: 'failed',
            payload: {},
            result: { error: 'A new preview replaced this one.' },
            updated_at: trx.fn.now(),
          });
        const [job] = await trx('data_exchange_jobs')
          .insert({
            tenant_id: auth.tenantId,
            created_by: auth.userId,
            dataset,
            kind: 'import',
            status: 'preview',
            payload: { rows: validRows },
            result,
            expires_at: expires(),
          })
          .returning('*');
        return job;
      });
      if (scheduleExpiry) {
        await scheduleExpiry(
          { tenantId: auth.tenantId, userId: auth.userId, id: job.id },
          job.expires_at,
        ).catch(() => {});
      }
      return shape(job);
    },
    async startImport(auth, id) {
      const existing = await find(auth, id);
      if (existing.kind !== 'import') throw notFound();
      await allowed(auth, existing.dataset, 'import', true);
      if (
        existing.expires_at <= new Date() ||
        !existing.payload.rows?.length ||
        existing.result.errors.some((e) => e.code === 'invalid')
      ) {
        throw conflict('Fix the highlighted rows and run the preview again.');
      }
      if (!enqueue) throw new AppError('QUEUE_UNAVAILABLE', 503, 'The file worker is unavailable.');
      const [queued] = await tenant(auth, (trx) =>
        jobs(trx, auth)
          .where({ id })
          .whereIn('status', ['preview', 'queued'])
          .update({ status: 'queued' })
          .returning('*'),
      );
      if (!queued) throw conflict('This batch has already been processed.');
      return queue(auth, queued);
    },
    async requestExport(auth, dataset, format, filters) {
      await allowed(auth, dataset, 'export', true);
      if (!enqueue) throw new AppError('QUEUE_UNAVAILABLE', 503, 'The file worker is unavailable.');
      const [row] = await tenant(auth, (trx) =>
        trx('data_exchange_jobs')
          .insert({
            tenant_id: auth.tenantId,
            created_by: auth.userId,
            dataset,
            kind: 'export',
            status: 'queued',
            payload: { format, filters },
            expires_at: expires(),
          })
          .returning('*'),
      );
      try {
        return await queue(auth, row);
      } catch (err) {
        await tenant(auth, (trx) =>
          jobs(trx, auth)
            .where({ id: row.id, status: 'queued' })
            .update({
              status: 'failed',
              payload: {},
              result: { error: 'The file worker is unavailable. Prepare the export again.' },
              updated_at: trx.fn.now(),
            }),
        );
        throw err;
      }
    },
    async status(auth, id) {
      const row = await find(auth, id);
      await allowed(auth, row.dataset, row.kind);
      return shape(row);
    },
    async list(auth) {
      const candidates = await tenant(auth, (trx) =>
        jobs(trx, auth).orderBy('created_at', 'desc').limit(30),
      );
      const permitted = new Map();
      const result = [];
      for (const row of candidates) {
        const key = `${row.dataset}:${row.kind}`;
        if (!permitted.has(key)) {
          try {
            await allowed(auth, row.dataset, row.kind);
            permitted.set(key, true);
          } catch (err) {
            if (err.status !== 403) throw err;
            permitted.set(key, false);
          }
        }
        if (permitted.get(key)) result.push(shape(row));
      }
      return result;
    },
    async download(auth, id) {
      const row = await find(auth, id);
      if (row.kind !== 'export' || row.status !== 'complete') throw notFound();
      const { permissions } = await allowed(auth, row.dataset, 'export');
      if (row.expires_at <= new Date())
        throw new AppError('EXPORT_EXPIRED', 410, 'This download has expired.');
      const current = await tenant(auth, (trx) => visible(trx, auth, row.dataset, permissions));
      if (accessStamp(current) !== row.result.scopeStamp || !(await driver.exists(keyOf(row))))
        throw notFound();
      return {
        stream: driver.createReadStream(keyOf(row)),
        format: row.payload.format,
        name: `${row.dataset}.${row.payload.format}`,
      };
    },
    async rollback(auth, id) {
      const existing = await find(auth, id);
      if (existing.kind !== 'import') throw notFound();
      const { permissions } = await allowed(auth, existing.dataset, 'import', true);
      return tenant(auth, async (trx) => {
        const row = await jobs(trx, auth).where({ id }).forUpdate().first();
        if (row.status !== 'complete' || !row.result.records?.length)
          throw conflict('This batch cannot be rolled back.');
        if (!(await lockRollbackRecords(trx, row.dataset, row.result.records)))
          throw conflict('These records have changed or are in use.');
        const { archive } = writers(trx, auth, permissions, row.dataset);
        for (const record of row.result.records) await archive(record);
        await audit(trx, auth, row, 'rolled_back', { archived: row.result.records.length });
        const [saved] = await jobs(trx, auth)
          .where({ id })
          .update({ status: 'rolled_back', updated_at: trx.fn.now() })
          .returning('*');
        return shape(saved);
      });
    },
    async run(auth, id) {
      const existing = await find(auth, id);
      if (existing.status !== 'queued')
        return existing.kind === 'export' && existing.status === 'complete'
          ? existing.expires_at
          : null;
      try {
        const { permissions, limits } = await allowed(auth, existing.dataset, existing.kind, true);
        return await tenant(auth, async (trx) => {
          const row = await jobs(trx, auth).where({ id }).forUpdate().first();
          if (row.status !== 'queued')
            return row.kind === 'export' && row.status === 'complete' ? row.expires_at : null;
          let result;
          if (row.kind === 'import') {
            if (
              row.expires_at <= new Date() ||
              row.payload.rows.length > Number(limits.importRowLimit ?? 0)
            )
              throw conflict('This preview expired or is over the current row limit.');
            const { create } = writers(trx, auth, permissions, row.dataset);
            const records = [];
            let skipped = row.result.errors.length;
            for (const { input } of row.payload.rows) {
              try {
                const saved = await create(input);
                records.push({ id: saved.id, version: saved.version });
              } catch (err) {
                if (duplicateCodes.has(err.code)) skipped += 1;
                else throw err;
              }
            }
            result = { records, imported: records.length, skipped };
          } else {
            const content = await exportRows(trx, row, auth, permissions);
            const bytes = await renderDataFile(
              row.payload.format,
              content.headers,
              content.rows,
              `${row.dataset} export`,
            );
            if (bytes.length > Math.min(25 * 1024 ** 2, Number(limits.maxFileMb ?? 0) * 1024 ** 2))
              throw conflict('The report is too large to export.');
            await trx.raw('select pg_advisory_xact_lock(hashtext(?))', [
              `data-storage:${auth.tenantId}`,
            ]);
            const files = await trx('tenant_files')
              .whereNull('deleted_at')
              .sum({ bytes: 'size_bytes' })
              .first();
            const exports = await trx('data_exchange_jobs')
              .where({ kind: 'export', status: 'complete' })
              .where('expires_at', '>', trx.fn.now())
              .first(trx.raw("sum((result->>'bytes')::bigint) as bytes"));
            const available =
              Number(limits.storageGb ?? 0) * 1024 ** 3 -
              Number(files.bytes ?? 0) -
              Number(exports.bytes ?? 0);
            if (bytes.length > available) throw conflict('Your company storage quota is full.');
            await driver.writeBuffer(keyOf(row), bytes);
            result = {
              count: content.rows.length,
              bytes: bytes.length,
              format: row.payload.format,
              scopeStamp: accessStamp(content.scope),
            };
          }
          const expiry = expires();
          await jobs(trx, auth)
            .where({ id })
            .update({
              status: 'complete',
              result,
              payload: row.kind === 'import' ? {} : { format: row.payload.format },
              expires_at: expiry,
              updated_at: trx.fn.now(),
            });
          await audit(trx, auth, row, 'completed', { count: result.count ?? result.imported });
          return row.kind === 'export' ? expiry : null;
        });
      } catch (err) {
        const updated = await tenant(auth, (trx) =>
          jobs(trx, auth)
            .where({ id, status: 'queued' })
            .update({
              status: 'failed',
              payload: {},
              result: {
                error:
                  err instanceof AppError && err.status < 500 && !duplicateCodes.has(err.code)
                    ? 'The file could not be processed. Check access and limits, then try again.'
                    : 'The worker could not process this file. Try again.',
              },
              updated_at: trx.fn.now(),
            }),
        );
        if (updated && existing.kind === 'export')
          await driver.delete(keyOf(existing)).catch(() => {});
        if (!(err instanceof AppError))
          throw new Error('Data exchange worker failed', { cause: err });
        return null;
      }
    },
    async expire(auth, id) {
      const row = await find(auth, id);
      if (row.expires_at > new Date()) return;
      if (row.kind === 'export' && row.status === 'complete') {
        await driver.delete(keyOf(row));
      }
      if (row.kind === 'import' && row.status === 'preview') {
        await tenant(auth, (trx) =>
          jobs(trx, auth)
            .where({ id, status: 'preview' })
            .update({
              status: 'failed',
              payload: {},
              result: { error: 'This preview expired.' },
              updated_at: trx.fn.now(),
            }),
        );
      }
    },
  };
}
