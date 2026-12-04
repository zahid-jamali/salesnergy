// @ts-check
// Company settings after the setup wizard (goal 11): profile, regional and tax, and document number
// prefixes. Every change is audited with old and new values; edits use optimistic locking (version).
import { runInTenantContext, withTenant } from '@salesnergy/db';
import { DOCUMENT_TYPES, formatDocumentNumber } from '@salesnergy/shared';
import { AppError } from '../../lib/errors.js';
import { recordAudit } from '../audit/service.js';

/** @typedef {{ userId: string, tenantId: string }} AuthContext */
/** @typedef {{ ip?: string, userAgent?: string, requestId?: string }} RequestMeta */

/** settings field -> company_profiles column */
const COLUMNS = Object.freeze({
  legalName: 'legal_name',
  brandName: 'brand_name',
  businessType: 'business_type',
  industry: 'industry',
  companySize: 'company_size',
  ntn: 'ntn',
  strn: 'strn',
  registrationNumber: 'registration_number',
  website: 'website',
  headOfficeAddress: 'head_office_address',
  city: 'city',
  country: 'country',
  contactPhone: 'contact_phone',
  contactEmail: 'contact_email',
  billingAddress: 'billing_address',
  shippingAddress: 'shipping_address',
  baseCurrency: 'base_currency',
  extraCurrencies: 'extra_currencies',
  fiscalYearStartMonth: 'fiscal_year_start_month',
  timezone: 'timezone',
  dateFormat: 'date_format',
  salesTaxRate: 'sales_tax_rate',
  withholdingTaxRate: 'withholding_tax_rate',
});

const DEFAULT_PREFIX = {
  quotation: 'QT',
  sales_order: 'SO',
  invoice: 'INV',
  delivery_note: 'DN',
  purchase_order: 'PO',
};

/** @param {any} row */
function toSettings(row) {
  /** @type {Record<string, unknown>} */
  const out = { version: row.version };
  for (const [field, column] of Object.entries(COLUMNS)) {
    const v = row[column];
    // numeric comes back as text from PostgreSQL: keep it exact.
    out[field] = field.endsWith('Rate')
      ? String(v)
      : (v ?? (field === 'extraCurrencies' ? [] : ''));
  }
  return out;
}

/** @param {Date} date @param {number} startMonth */
function fiscalYearOf(date, startMonth) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Karachi',
    year: 'numeric',
    month: 'numeric',
  }).formatToParts(date);
  const year = Number(parts.find((p) => p.type === 'year')?.value);
  const month = Number(parts.find((p) => p.type === 'month')?.value);
  return month >= startMonth ? year : year - 1;
}

/** @param {{ db: import('knex').Knex, now?: () => Date }} deps */
export function createSettingsService({ db, now = () => new Date() }) {
  /** @template T @param {AuthContext} auth @param {(trx: import('knex').Knex.Transaction) => Promise<T>} fn */
  const inTenant = (auth, fn) =>
    runInTenantContext({ tenantId: auth.tenantId, userId: auth.userId }, () => withTenant(db, fn));

  /** @param {import('knex').Knex.Transaction} trx */
  const profileFor = async (trx) => {
    const row = await trx('company_profiles').first();
    if (!row) throw new AppError('NOT_FOUND', 404, 'Finish the company setup first.');
    return row;
  };

  return {
    /** @param {AuthContext} auth */
    getCompany: (auth) => inTenant(auth, async (trx) => toSettings(await profileFor(trx))),

    /**
     * @param {AuthContext} auth
     * @param {Record<string, any> & { version: number }} input validated by updateCompanySettingsSchema
     * @param {RequestMeta} meta
     */
    updateCompany: (auth, input, meta) =>
      inTenant(auth, async (trx) => {
        const current = await trx('company_profiles').forUpdate().first();
        if (!current) throw new AppError('NOT_FOUND', 404, 'Finish the company setup first.');
        if (current.version !== input.version) {
          throw new AppError(
            'CONFLICT',
            409,
            'Someone else changed these settings just now. Reload and try again.',
          );
        }
        // Once anything is posted to the books, the base currency and the financial year are fixed:
        // every journal, invoice and period was made with them. (Posting share-locks this row.)
        const currencyChanged =
          input.baseCurrency !== undefined &&
          input.baseCurrency !== String(current.base_currency).trim();
        const yearChanged =
          input.fiscalYearStartMonth !== undefined &&
          Number(input.fiscalYearStartMonth) !== current.fiscal_year_start_month;
        if ((currencyChanged || yearChanged) && (await trx('journal_entries').first('id'))) {
          throw new AppError(
            'ACCOUNTING_STARTED',
            409,
            'The base currency and the financial year start cannot change after the first posting to the books.',
          );
        }
        /** @type {Record<string, unknown>} */
        const update = { version: current.version + 1, updated_at: trx.fn.now() };
        for (const [field, column] of Object.entries(COLUMNS)) update[column] = input[field];
        // Optional text left empty is stored as "not set" (the database refuses empty names).
        if (!update.brand_name) update.brand_name = null;
        await trx('company_profiles').update(update);
        // Keep the company name used across the app in step with the profile.
        await trx('tenants').update({
          name: input.brandName || input.legalName,
          updated_at: trx.fn.now(),
        });

        const before = toSettings(current);
        const after = toSettings(await trx('company_profiles').first());
        const changed = Object.keys(COLUMNS).filter(
          (f) => JSON.stringify(before[f]) !== JSON.stringify(after[f]),
        );
        await recordAudit(trx, auth.tenantId, {
          action: 'settings.company_updated',
          actorUserId: auth.userId,
          entityType: 'company_profile',
          entityId: auth.tenantId,
          oldValues: Object.fromEntries(changed.map((f) => [f, before[f]])),
          newValues: Object.fromEntries(changed.map((f) => [f, after[f]])),
          meta,
        });
        return after;
      }),

    /** Prefix, padding and the next number of every document type. @param {AuthContext} auth */
    listNumberSeries: (auth) =>
      inTenant(auth, async (trx) => {
        const profile = await profileFor(trx);
        const year = fiscalYearOf(now(), profile.fiscal_year_start_month);
        const rows = await trx('document_number_series').select(
          'doc_type',
          'prefix',
          'padding',
          'fiscal_year',
          'next_number',
        );
        return DOCUMENT_TYPES.map((docType) => {
          const r = rows.find((x) => x.doc_type === docType);
          const prefix = r?.prefix ?? DEFAULT_PREFIX[docType];
          const padding = r?.padding ?? 4;
          const next = r && r.fiscal_year === year ? r.next_number : 1;
          return {
            docType,
            prefix,
            padding,
            fiscalYear: year,
            nextNumber: formatDocumentNumber(prefix, padding, year, next),
          };
        });
      }),

    /**
     * Changes prefixes and padding. The counter itself only moves when a document is saved.
     * @param {AuthContext} auth @param {{ docType: string, prefix: string, padding: number }[]} series @param {RequestMeta} meta
     */
    updateNumberSeries: (auth, series, meta) =>
      inTenant(auth, async (trx) => {
        const profile = await profileFor(trx);
        const year = fiscalYearOf(now(), profile.fiscal_year_start_month);
        const before = await trx('document_number_series').select('doc_type', 'prefix', 'padding');
        for (const s of series) {
          await trx('document_number_series')
            .insert({
              tenant_id: auth.tenantId,
              doc_type: s.docType,
              prefix: s.prefix,
              padding: s.padding,
              fiscal_year: year,
            })
            .onConflict(['tenant_id', 'doc_type'])
            .merge({ prefix: s.prefix, padding: s.padding, updated_at: trx.fn.now() });
        }
        await recordAudit(trx, auth.tenantId, {
          action: 'settings.number_series_updated',
          actorUserId: auth.userId,
          entityType: 'document_number_series',
          oldValues: { series: before },
          newValues: { series },
          meta,
        });
      }),
  };
}

/** @typedef {ReturnType<typeof createSettingsService>} SettingsService */
