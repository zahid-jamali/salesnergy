// @ts-check
// Document templates (goal 11): per company and document type, plus sample data for the live preview.
// The real PDF comes with the first real document in goal 15 (owner decision 2026-11-24).
import { runInTenantContext, withTenant } from '@salesnergy/db';
import {
  DOCUMENT_TYPES,
  defaultDocumentTemplate,
  documentTemplateSchema,
  formatDocumentNumber,
} from '@salesnergy/shared';
import { AppError } from '../../lib/errors.js';
import { recordAudit } from '../audit/service.js';

/** @typedef {{ userId: string, tenantId: string }} AuthContext */
/** @typedef {{ ip?: string, userAgent?: string, requestId?: string }} RequestMeta */

const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
const DEFAULT_PREFIX = {
  quotation: 'QT',
  sales_order: 'SO',
  invoice: 'INV',
  delivery_note: 'DN',
  purchase_order: 'PO',
};

// ---- Exact money for the sample document (integer paisa, never floats) --------------------------

/** '1234.5' -> 123450n @param {string} amount */
const toPaisa = (amount) => {
  const [whole, frac = ''] = amount.split('.');
  return BigInt(whole) * 100n + BigInt((frac + '00').slice(0, 2));
};
/** 123450n -> '1234.50' @param {bigint} paisa */
const fromPaisa = (paisa) => `${paisa / 100n}.${String(paisa % 100n).padStart(2, '0')}`;
/** paisa * rate% rounded half up. rate like '18.00' @param {bigint} paisa @param {string} rate */
const percentOf = (paisa, rate) => {
  const [w, f = ''] = rate.split('.');
  const basisPoints = BigInt(w) * 100n + BigInt((f + '00').slice(0, 2)); // 18.00% -> 1800
  return (paisa * basisPoints + 5000n) / 10000n;
};

const SAMPLE_LINES = [
  { description: 'Dell Latitude 5450 laptop, Core i7, 16 GB', quantity: 5, unitPrice: '285000.00' },
  { description: 'HPE ProLiant DL380 Gen11 server', quantity: 1, unitPrice: '1450000.00' },
  { description: 'Installation and configuration', quantity: 1, unitPrice: '35000.00' },
];

/** @param {string} salesTaxRate */
function sampleTotals(salesTaxRate) {
  const lines = SAMPLE_LINES.map((l) => ({
    ...l,
    amount: fromPaisa(toPaisa(l.unitPrice) * BigInt(l.quantity)),
  }));
  const subtotal = lines.reduce((s, l) => s + toPaisa(l.amount), 0n);
  const tax = percentOf(subtotal, salesTaxRate);
  return {
    lines,
    subtotal: fromPaisa(subtotal),
    taxRate: salesTaxRate,
    tax: fromPaisa(tax),
    total: fromPaisa(subtotal + tax),
  };
}

/** @param {{ db: import('knex').Knex, now?: () => Date }} deps */
export function createTemplatesService({ db, now = () => new Date() }) {
  /** @template T @param {AuthContext} auth @param {(trx: import('knex').Knex.Transaction) => Promise<T>} fn */
  const inTenant = (auth, fn) =>
    runInTenantContext({ tenantId: auth.tenantId, userId: auth.userId }, () => withTenant(db, fn));

  /** @param {import('knex').Knex.Transaction} trx @param {string} docType */
  async function current(trx, docType) {
    const row = await trx('document_templates')
      .where({ doc_type: docType })
      .first('template', 'version');
    if (row) return { template: row.template, version: row.version, isDefault: false };
    const profile = await trx('company_profiles').first('settings');
    const wizard = profile?.settings?.documentTemplates ?? {};
    return { template: defaultDocumentTemplate(docType, wizard), version: 0, isDefault: true };
  }

  /** @param {import('knex').Knex.Transaction} trx @param {string | null} fileId */
  async function checkSignature(trx, fileId) {
    if (!fileId) return;
    const file = await trx('tenant_files')
      .where({ id: fileId })
      .whereRaw('module is distinct from ?', ['chat_attachment'])
      .whereNull('deleted_at')
      .first('mime_type');
    if (!file)
      throw new AppError('NOT_FOUND', 404, 'The signature image was not found. Upload it again.');
    if (!IMAGE_TYPES.includes(file.mime_type)) {
      throw new AppError(
        'VALIDATION_FAILED',
        400,
        'The signature must be a PNG, JPG or WebP image.',
      );
    }
  }

  return {
    /** @param {AuthContext} auth */
    list: (auth) =>
      inTenant(auth, async (trx) =>
        Promise.all(
          DOCUMENT_TYPES.map(async (docType) => ({ docType, ...(await current(trx, docType)) })),
        ),
      ),

    /** @param {AuthContext} auth @param {string} docType */
    get: (auth, docType) =>
      inTenant(auth, async (trx) => ({ docType, ...(await current(trx, docType)) })),

    /**
     * Saves a template (null resets it to the starting template).
     * @param {AuthContext} auth @param {string} docType @param {unknown} template @param {number} version @param {RequestMeta} meta
     */
    save: (auth, docType, template, version, meta) =>
      inTenant(auth, async (trx) => {
        const row = await trx('document_templates')
          .where({ doc_type: docType })
          .forUpdate()
          .first();
        if ((row?.version ?? 0) !== version) {
          throw new AppError(
            'CONFLICT',
            409,
            'Someone else changed this template just now. Reload and try again.',
          );
        }
        const parsed = template === null ? null : documentTemplateSchema.parse(template);
        if (parsed) await checkSignature(trx, parsed.signatureFileId);
        if (parsed === null) {
          if (row) await trx('document_templates').where({ doc_type: docType }).del();
        } else if (row) {
          await trx('document_templates')
            .where({ doc_type: docType })
            .update({
              template: parsed,
              version: row.version + 1,
              updated_by: auth.userId,
              updated_at: trx.fn.now(),
            });
        } else {
          await trx('document_templates').insert({
            tenant_id: auth.tenantId,
            doc_type: docType,
            template: parsed,
            updated_by: auth.userId,
          });
        }
        await recordAudit(trx, auth.tenantId, {
          action:
            parsed === null
              ? 'settings.document_template_reset'
              : 'settings.document_template_updated',
          actorUserId: auth.userId,
          entityType: 'document_template',
          oldValues: { docType, template: row?.template ?? null },
          newValues: { docType, template: parsed },
          meta,
        });
        return { docType, ...(await current(trx, docType)) };
      }),

    /**
     * Everything the preview needs: template, company details and a sample document with exact totals.
     * A template being edited (not yet saved) can be previewed by passing it in.
     * @param {AuthContext} auth @param {string} docType @param {unknown} [draft]
     */
    preview: (auth, docType, draft) =>
      inTenant(auth, async (trx) => {
        const template = draft
          ? documentTemplateSchema.parse(draft)
          : (await current(trx, docType)).template;
        const p = await trx('company_profiles').first();
        if (!p) throw new AppError('NOT_FOUND', 404, 'Finish the company setup first.');
        const series = await trx('document_number_series')
          .where({ doc_type: docType })
          .first('prefix', 'padding');
        const logo = await trx('ui_configs').where({ scope: 'company' }).first('config');
        const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(now());
        const month = Number(date.slice(5, 7));
        const year = Number(date.slice(0, 4));
        const fiscalYear = month >= p.fiscal_year_start_month ? year : year - 1;
        return {
          docType,
          template,
          company: {
            name: p.brand_name || p.legal_name,
            legalName: p.legal_name,
            address: p.head_office_address,
            city: p.city,
            phone: p.contact_phone,
            email: p.contact_email,
            ntn: template.showCompanyTaxNumbers ? p.ntn : '',
            strn: template.showCompanyTaxNumbers ? p.strn : '',
            logoFileId: template.showLogo ? (logo?.config?.logoFileId ?? null) : null,
            dateFormat: p.date_format,
            currency: p.base_currency,
          },
          sample: {
            number: formatDocumentNumber(
              series?.prefix ?? DEFAULT_PREFIX[docType],
              series?.padding ?? 4,
              fiscalYear,
              1,
            ),
            date,
            party: { name: 'Sample Customer (Pvt) Ltd', address: 'Plot 12, Blue Area, Islamabad' },
            ...sampleTotals(String(p.sales_tax_rate)),
          },
        };
      }),
  };
}

/** @typedef {ReturnType<typeof createTemplatesService>} TemplatesService */
