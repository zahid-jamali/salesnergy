// @ts-check
// Quotations (goal 15): versions, sections (one per brand), lines, approvals and the customer's answer.
// Contract and decisions: docs/planning/goal-15-plan.md. Rules:
// - Data scope follows the quotation owner (the deal owner when it was made): 404 outside the view
//   scope, 403 inside view but outside the scope of the action.
// - Totals come only from the shared engine (computeQuotationTotals). The server recomputes and stores
//   them on every save and status change that can move them; totals sent by the browser are ignored.
// - Only the latest version, and only while it is a draft, can be changed. Every action locks the
//   quotation row first, so two actions on one quotation never interleave.
// - Cost and margin are shown only with sales.quotation.cost. Without it, line costs come from the product.
import { runInTenantContext, withTenant } from '@salesnergy/db';
import {
  QuotationTotalsError,
  REVISABLE_STATUSES,
  computeQuotationTotals,
  convertQuotationAmount,
  defaultDocumentTemplate,
  shownQuotationStatus,
} from '@salesnergy/shared';
import { AppError } from '../../lib/errors.js';
import { recordAudit } from '../audit/service.js';
import { createDealAccess } from '../deals/access.js';
import * as repo from './repository.js';

/** @typedef {{ userId: string, tenantId: string }} AuthContext */
/** @typedef {{ ip?: string, userAgent?: string, requestId?: string }} RequestMeta */
/** @typedef {Record<string, string[] | null>} Permissions */
/** @typedef {import('knex').Knex.Transaction} Trx */
/** @typedef {import('zod').infer<typeof import('@salesnergy/shared').saveQuotationVersionSchema>} SaveInput */
/** @typedef {import('zod').infer<typeof import('@salesnergy/shared').quotationSettingsSchema>} SettingsInput */
/** @typedef {import('zod').infer<typeof import('@salesnergy/shared').quotationListQuerySchema>} ListQuery */

const VIEW = 'sales.quotation.view';
const MANAGE = 'sales.quotation.manage';
const APPROVE = 'sales.quotation.approve';
const COST = 'sales.quotation.cost';
const TIME_ZONE = 'Asia/Karachi';

const DEFAULT_SETTINGS = Object.freeze({
  validity_days: 15,
  discount_approval_percent: '10.00',
  min_margin_percent: null,
  low_margin_action: 'approval',
  version: 1,
  updated_at: null,
});

const HIDDEN_MARGIN_REASON = 'Margin is below the company minimum.';
const MISSING_COST_REASON_START = 'Some lines have no cost price';
/** Statuses whose quotation may be printed for the customer. */
const PRINTABLE_STATUSES = ['approved', 'sent', 'accepted'];
/** The latest valid-until date allowed, in days from today. */
const MAX_VALIDITY_DAYS = 365;

const notFound = () => new AppError('NOT_FOUND', 404, 'This quotation was not found.');
const forbidden = (msg = 'You do not have permission to do this.') =>
  new AppError('FORBIDDEN', 403, msg);
const wrongStatus = (msg) => new AppError('INVALID_STATUS', 409, msg);
const expired = () =>
  new AppError(
    'QUOTATION_EXPIRED',
    409,
    'This quotation is past its valid-until date. Make a new version first.',
  );

/** @param {Date} date */
const dateIn = (date) => new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE }).format(date);
/** @param {string} ymd @param {number} days */
const addDays = (ymd, days) => {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};
/** @param {unknown} v */
const trimText = (v) => (typeof v === 'string' ? v.trim() : v);

/** Friendly answers for constraints a concurrent request hit first. @param {any} err */
function mapDbError(err) {
  if (err instanceof QuotationTotalsError) return new AppError(err.code, 400, err.message);
  if (err?.code === '23503') {
    if (err.constraint === 'quotation_lines_product_fkey') {
      return new AppError('NOT_FOUND', 404, 'A product on this quotation was not found.');
    }
    if (err.constraint === 'quotation_sections_brand_fkey') {
      return new AppError('NOT_FOUND', 404, 'A brand on this quotation was not found.');
    }
  }
  if (err?.code === '22003') {
    return new AppError('AMOUNT_TOO_LARGE', 400, 'An amount is too large.');
  }
  // Raised by the database guard when a version that is not a draft would change.
  if (err?.code === '55000') {
    return new AppError('NOT_EDITABLE', 409, 'This version can no longer be changed.');
  }
  if (err?.code === '23505') {
    return new AppError('CONFLICT', 409, 'Someone else changed this quotation. Reload it.');
  }
  return err;
}

/** @param {any} s */
const publicSettings = (s) => ({
  validityDays: s.validity_days,
  discountApprovalPercent: s.discount_approval_percent,
  minMarginPercent: s.min_margin_percent ?? null,
  lowMarginAction: s.low_margin_action,
  version: s.version,
  updatedAt: s.updated_at,
});

/** @param {any} s */
const rulesOf = (s) => ({
  discountLimitPercent: s.discount_approval_percent,
  minMarginPercent: s.min_margin_percent ?? null,
  // With a minimum margin, lines without a cost would hide a low margin: they need approval.
  requireCostForMargin: s.min_margin_percent !== null && s.min_margin_percent !== undefined,
});

/** @param {any} q @param {string} today */
const publicRow = (q, today) => ({
  id: q.id,
  number: q.number,
  dealId: q.deal_id,
  dealTitle: q.deal_title,
  customerId: q.customer_id,
  customerName: q.customer_name,
  ownerId: q.owner_id,
  ownerName: q.owner_name,
  latestVersion: q.latest_version,
  status: shownQuotationStatus(q.status, q.valid_until, today),
  currency: trimText(q.currency),
  grandTotal: q.grand_total,
  validUntil: q.valid_until ?? null,
  createdAt: q.created_at,
  updatedAt: q.updated_at,
});

/**
 * @param {any} v version row @param {any[]} sections @param {any[]} lines
 * @param {{ canCost: boolean, today: string, forPrint?: boolean }} opts
 */
function publicVersion(v, sections, lines, { canCost, today, forPrint = false }) {
  const isMargin = (/** @type {string} */ r) => r.startsWith('Margin ');
  const reasons = /** @type {string[]} */ (v.approval_reasons ?? [])
    .filter((r) => !(forPrint && (isMargin(r) || r.startsWith(MISSING_COST_REASON_START))))
    .map((r) => (!canCost && isMargin(r) ? HIDDEN_MARGIN_REASON : r));
  /** @type {Record<string, unknown>} */
  const totals = {
    subtotal: v.subtotal,
    discount: v.discount_total,
    net: v.net_total,
    tax: v.tax_total,
    grandTotal: v.grand_total,
  };
  if (canCost) {
    totals.cost = v.cost_total;
    totals.margin = v.margin_percent ?? null;
    totals.lowestMargin = v.lowest_margin_percent ?? null;
  }
  return {
    versionNo: v.version_no,
    status: shownQuotationStatus(v.status, v.valid_until, today),
    currency: trimText(v.currency),
    exchangeRates: v.exchange_rates ?? {},
    validUntil: v.valid_until ?? null,
    notes: v.notes,
    terms: v.terms,
    totals,
    approval: {
      needed: v.approval_needed,
      reasons,
      decidedBy: v.approval_by,
      decidedByName: v.approval_by_name ?? null,
      decidedAt: v.approval_at,
      note: v.approval_note,
    },
    submittedAt: v.submitted_at,
    sentAt: v.sent_at,
    decidedAt: v.decided_at,
    decisionReason: v.decision_reason,
    sections: sections.map((s) => {
      /** @type {Record<string, unknown>} */
      const sectionTotals = {
        subtotal: s.subtotal,
        discount: s.discount_total,
        net: s.net_total,
        tax: s.tax_total,
        total: s.total,
      };
      if (canCost) sectionTotals.cost = s.cost_total;
      return {
        id: s.id,
        title: s.title,
        brandId: s.brand_id,
        brandName: s.brand_name ?? null,
        mode: s.mode,
        totals: sectionTotals,
        lines: lines
          .filter((l) => l.section_id === s.id)
          .map((l) => {
            /** @type {Record<string, unknown>} */
            const line = {
              id: l.id,
              productId: l.product_id,
              description: l.description,
              quantity: l.quantity,
              unit: l.unit,
              unitPrice: l.unit_price,
              currency: trimText(l.currency),
              discountPercent: l.discount_percent,
              taxRate: l.tax_rate,
            };
            if (canCost) line.costPrice = l.cost_price ?? null;
            line.amounts = {
              gross: l.gross_amount,
              discount: l.discount_amount,
              net: l.net_amount,
              tax: l.tax_amount,
              total: l.total_amount,
            };
            return line;
          }),
      };
    }),
    lockVersion: v.lock_version,
    createdAt: v.created_at,
    updatedAt: v.updated_at,
  };
}

/** Stored sections and lines in the engine's input shape. @param {any[]} sections @param {any[]} lines */
const toInputSections = (sections, lines) =>
  sections.map((s) => ({
    title: s.title,
    brandId: s.brand_id,
    mode: s.mode,
    lines: lines
      .filter((l) => l.section_id === s.id)
      .map((l) => ({
        productId: l.product_id,
        description: l.description,
        quantity: l.quantity,
        unit: l.unit,
        unitPrice: l.unit_price,
        currency: trimText(l.currency),
        discountPercent: l.discount_percent,
        taxRate: l.tax_rate,
        costPrice: l.cost_price,
      })),
  }));

/** Version columns for the stored totals. @param {ReturnType<typeof computeQuotationTotals>} result */
const totalsColumns = (result) => ({
  subtotal: result.totals.subtotal,
  discount_total: result.totals.discount,
  net_total: result.totals.net,
  tax_total: result.totals.tax,
  grand_total: result.totals.grandTotal,
  cost_total: result.totals.cost,
  margin_percent: result.totals.margin,
  lowest_margin_percent: result.totals.lowestMargin,
});

/** Approval columns from a calculation. @param {ReturnType<typeof computeQuotationTotals>} result */
const approvalColumns = (result) => ({
  approval_needed: result.approval.needed,
  approval_reasons: JSON.stringify(result.approval.reasons),
});

/**
 * True when the deal has a quotation the customer accepted (the deals module needs it to win a deal).
 * Runs inside the caller's tenant transaction.
 * @param {Trx} trx @param {string} dealId
 */
export const dealHasAcceptedQuotation = (trx, dealId) => repo.dealHasAcceptedVersion(trx, dealId);

/**
 * @param {{
 *   db: import('knex').Knex,
 *   accessService: import('../access/service.js').AccessService,
 *   now?: () => Date,
 * }} deps
 */
export function createQuotationService({ db, accessService, now = () => new Date() }) {
  const dealAccess = createDealAccess({ accessService });
  const today = () => dateIn(now());

  /**
   * @template T
   * @param {AuthContext} auth @param {(trx: Trx) => Promise<T>} fn
   */
  const inTenant = async (auth, fn) => {
    try {
      return await runInTenantContext({ tenantId: auth.tenantId, userId: auth.userId }, () =>
        withTenant(db, fn),
      );
    } catch (err) {
      throw mapDbError(err);
    }
  };

  /** @param {Trx} trx */
  const settingsOf = async (trx) => (await repo.getSettings(trx)) ?? DEFAULT_SETTINGS;

  /**
   * A quotation the user may see; 404 otherwise.
   * @param {Trx} trx @param {AuthContext} auth @param {Permissions} perms @param {string} id
   */
  async function visibleQuotation(trx, auth, perms, id) {
    const q = await repo.getQuotation(trx, id);
    if (!q || !(await dealAccess.covers(trx, auth, perms[VIEW], q.owner_id))) throw notFound();
    return q;
  }

  /**
   * A quotation the user may act on with `key`, locked for this transaction. 404 when the user cannot
   * even see it, 403 when they can see it but the action's scope does not cover its owner.
   * @param {Trx} trx @param {AuthContext} auth @param {Permissions} perms @param {string} id @param {string} key
   */
  async function lockedQuotation(trx, auth, perms, id, key) {
    const q = await repo.lockQuotation(trx, id);
    if (!q || !(await dealAccess.covers(trx, auth, perms[VIEW], q.owner_id))) throw notFound();
    if (!(await dealAccess.covers(trx, auth, perms[key], q.owner_id))) throw forbidden();
    const latest = await repo.getVersion(trx, q.id, q.latest_version);
    return { q, latest };
  }

  /** Changes and customer answers need the deal to be still open. @param {Trx} trx @param {any} q */
  async function requireOpenDeal(trx, q) {
    if ((await repo.getDealStatus(trx, q.deal_id)) !== 'open') {
      throw new AppError(
        'DEAL_CLOSED',
        409,
        'The deal of this quotation is closed. Reopen the deal first.',
      );
    }
  }

  /** valid-until must be from today up to a year ahead (Asia/Karachi). @param {string} validUntil */
  function checkValidUntil(validUntil) {
    const day = today();
    if (validUntil < day || validUntil > addDays(day, MAX_VALIDITY_DAYS)) {
      throw new AppError(
        'INVALID_VALID_UNTIL',
        400,
        'Choose a valid-until date from today up to ' + MAX_VALIDITY_DAYS + ' days ahead.',
      );
    }
  }

  /** @param {Trx} trx @param {any} v */
  async function contentOf(trx, v) {
    const sections = await repo.getSections(trx, v.id);
    const lines = await repo.getLines(
      trx,
      sections.map((s) => s.id),
    );
    return { sections, lines };
  }

  /** @param {Trx} trx @param {any} v @param {Permissions} perms */
  async function loadVersion(trx, v, perms) {
    const { sections, lines } = await contentOf(trx, v);
    return publicVersion(v, sections, lines, {
      canCost: Object.hasOwn(perms, COST),
      today: today(),
    });
  }

  /**
   * The Quotation object with `current` = the latest version (or `versionNo`). For print, every cost
   * and margin field is left out whatever the user's permissions.
   * @param {Trx} trx @param {string} id @param {Permissions} perms
   * @param {{ versionNo?: number, forPrint?: boolean }} [opts]
   */
  async function loadQuotation(trx, id, perms, opts = {}) {
    const q = await repo.getQuotation(trx, id);
    const current = await repo.getVersion(trx, id, opts.versionNo ?? q.latest_version);
    if (!current) throw new AppError('NOT_FOUND', 404, 'This version was not found.');
    const day = today();
    return {
      ...publicRow(q, day),
      versions: (await repo.listVersions(trx, id)).map((v) => ({
        versionNo: v.version_no,
        status:
          v.version_no === q.latest_version
            ? shownQuotationStatus(v.status, q.valid_until, day)
            : v.status,
        grandTotal: v.grand_total,
        createdAt: v.created_at,
      })),
      current: opts.forPrint
        ? await (async () => {
            const { sections, lines } = await contentOf(trx, current);
            return publicVersion(current, sections, lines, {
              canCost: false,
              today: day,
              forPrint: true,
            });
          })()
        : await loadVersion(trx, current, perms),
    };
  }

  /**
   * Calculates the sections with the engine, then stores sections and lines with their amounts.
   * @param {Trx} trx @param {AuthContext} auth @param {string} versionId
   * @param {{ currency: string, exchangeRates: Record<string, string>, sections: ReturnType<typeof toInputSections> }} content
   * @param {any} settings
   */
  async function storeContent(trx, auth, versionId, content, settings) {
    const result = computeQuotationTotals(content, rulesOf(settings));
    for (const [si, section] of content.sections.entries()) {
      const totals = result.sections[si].totals;
      const sectionId = await repo.insertSection(trx, {
        tenant_id: auth.tenantId,
        version_id: versionId,
        position: si + 1,
        title: section.title,
        brand_id: section.brandId ?? null,
        mode: section.mode,
        subtotal: totals.subtotal,
        discount_total: totals.discount,
        net_total: totals.net,
        tax_total: totals.tax,
        total: totals.total,
        cost_total: totals.cost,
      });
      await repo.insertLines(
        trx,
        section.lines.map((line, li) => {
          const calc = result.sections[si].lines[li];
          return {
            tenant_id: auth.tenantId,
            section_id: sectionId,
            position: li + 1,
            product_id: line.productId ?? null,
            description: line.description,
            quantity: line.quantity,
            unit: line.unit,
            unit_price: line.unitPrice,
            currency: line.currency,
            discount_percent: line.discountPercent ?? '0',
            tax_rate: line.taxRate ?? '0',
            cost_price: line.costPrice ?? null,
            gross_amount: calc.amounts.gross,
            discount_amount: calc.amounts.discount,
            net_amount: calc.amounts.net,
            tax_amount: calc.amounts.tax,
            total_amount: calc.amounts.total,
            cost_amount: calc.cost,
          };
        }),
      );
    }
    return result;
  }

  /**
   * Brands and products must exist in this company (RLS hides other companies' rows, so they look
   * missing). Returns the products by id.
   * @param {Trx} trx @param {SaveInput['sections']} sections
   */
  async function checkReferences(trx, sections) {
    const brandIds = [...new Set(sections.map((s) => s.brandId).filter(Boolean))];
    if ((await repo.countBrands(trx, /** @type {string[]} */ (brandIds))) !== brandIds.length) {
      throw new AppError('NOT_FOUND', 404, 'A brand on this quotation was not found.');
    }
    const productIds = [
      ...new Set(sections.flatMap((s) => s.lines.map((l) => l.productId)).filter(Boolean)),
    ];
    const products = await repo.getProducts(trx, /** @type {string[]} */ (productIds));
    if (products.length !== productIds.length) {
      throw new AppError('NOT_FOUND', 404, 'A product on this quotation was not found.');
    }
    return new Map(products.map((p) => [p.id, p]));
  }

  /** @param {Trx} trx @param {AuthContext} auth @param {any} q @param {string} action @param {Record<string, unknown>} values @param {RequestMeta} meta */
  const audit = (trx, auth, q, action, values, meta) =>
    recordAudit(trx, auth.tenantId, {
      action,
      actorUserId: auth.userId,
      entityType: 'quotation',
      entityId: q.id,
      newValues: { number: q.number, ...values },
      meta,
    });

  return {
    /** @param {AuthContext} auth @param {Permissions} perms @param {ListQuery} q */
    list: (auth, perms, q) =>
      inTenant(auth, async (trx) => {
        const ownerIds = await dealAccess.visibleOwnerIds(
          trx,
          auth,
          /** @type {string[]} */ (perms[VIEW]),
        );
        const day = today();
        const { rows, total } = await repo.listQuotations(trx, { ...q, ownerIds, today: day });
        return {
          data: rows.map((r) => publicRow(r, day)),
          page: { page: q.page, pageSize: q.pageSize, total },
        };
      }),

    /** @param {AuthContext} auth @param {Permissions} perms @param {string} id */
    get: (auth, perms, id) =>
      inTenant(auth, async (trx) => {
        await visibleQuotation(trx, auth, perms, id);
        return loadQuotation(trx, id, perms);
      }),

    /** @param {AuthContext} auth @param {Permissions} perms @param {string} id @param {number} versionNo */
    getVersion: (auth, perms, id, versionNo) =>
      inTenant(auth, async (trx) => {
        const q = await visibleQuotation(trx, auth, perms, id);
        const v = await repo.getVersion(trx, q.id, versionNo);
        if (!v) throw new AppError('NOT_FOUND', 404, 'This version was not found.');
        return loadVersion(trx, v, perms);
      }),

    /**
     * The quotation for the print page: one version (latest by default), never with cost or margin.
     * @param {AuthContext} auth @param {Permissions} perms @param {string} id @param {number} [versionNo]
     */
    printable: (auth, perms, id, versionNo) =>
      inTenant(auth, async (trx) => {
        const q = await visibleQuotation(trx, auth, perms, id);
        const v = await repo.getVersion(trx, q.id, versionNo ?? q.latest_version);
        if (!v) throw new AppError('NOT_FOUND', 404, 'This version was not found.');
        if (!PRINTABLE_STATUSES.includes(v.status)) {
          throw new AppError(
            'NOT_PRINTABLE',
            409,
            'Only approved quotations can be printed for the customer.',
          );
        }
        return loadQuotation(trx, id, perms, { versionNo: v.version_no, forPrint: true });
      }),

    /**
     * Makes a quotation for a visible, open deal: V1 draft with one empty included section.
     * @param {AuthContext} auth @param {Permissions} perms
     * @param {{ dealId: string, currency?: string }} input @param {RequestMeta} meta
     */
    create: (auth, perms, input, meta) =>
      inTenant(auth, async (trx) => {
        const deal = await dealAccess.visibleDeal(trx, auth, perms, input.dealId);
        if (!(await dealAccess.covers(trx, auth, perms[MANAGE], deal.owner_id))) {
          throw forbidden('You can only make quotations for deals of people in your team.');
        }
        if (deal.status !== 'open') {
          throw new AppError(
            'DEAL_CLOSED',
            409,
            'This deal is closed. Reopen it to make a quotation.',
          );
        }
        const settings = await settingsOf(trx);
        const profile = await repo.getProfile(trx);
        const template = await repo.getQuotationTemplate(trx);
        const terms =
          template?.template?.terms ??
          defaultDocumentTemplate('quotation', profile?.settings?.documentTemplates ?? {}).terms;
        const currency = input.currency ?? (trimText(profile?.base_currency) || 'PKR');
        const number = await repo.nextNumber(trx);
        const id = await repo.insertQuotation(trx, {
          tenant_id: auth.tenantId,
          number,
          deal_id: deal.id,
          customer_id: deal.customer_id,
          owner_id: deal.owner_id,
          created_by: auth.userId,
        });
        const versionId = await repo.insertVersion(trx, {
          tenant_id: auth.tenantId,
          quotation_id: id,
          version_no: 1,
          status: 'draft',
          currency,
          valid_until: addDays(today(), settings.validity_days),
          terms: terms ? String(terms).slice(0, 8000) : null,
          created_by: auth.userId,
        });
        await repo.insertSection(trx, {
          tenant_id: auth.tenantId,
          version_id: versionId,
          position: 1,
          title: 'Items',
          mode: 'included',
        });
        await audit(
          trx,
          auth,
          { id, number },
          'quotation.created',
          { dealId: deal.id, ownerId: deal.owner_id, currency },
          meta,
        );
        return loadQuotation(trx, id, perms);
      }),

    /**
     * Full save of the latest draft version. Totals are always recalculated here.
     * @param {AuthContext} auth @param {Permissions} perms @param {string} id @param {number} versionNo
     * @param {SaveInput} input @param {{ multiBrand: boolean }} opts @param {RequestMeta} meta
     */
    save: (auth, perms, id, versionNo, input, opts, meta) =>
      inTenant(auth, async (trx) => {
        const { q, latest } = await lockedQuotation(trx, auth, perms, id, MANAGE);
        if (versionNo > q.latest_version) {
          throw new AppError('NOT_FOUND', 404, 'This version was not found.');
        }
        if (versionNo !== q.latest_version || latest.status !== 'draft') {
          throw new AppError(
            'NOT_EDITABLE',
            409,
            'Only the newest version can be changed, and only while it is a draft.',
          );
        }
        if (input.lockVersion !== latest.lock_version) {
          throw new AppError(
            'VERSION_CONFLICT',
            409,
            'Someone else changed this quotation. Reload it and try again.',
          );
        }
        await requireOpenDeal(trx, q);
        checkValidUntil(input.validUntil);
        if (
          !opts.multiBrand &&
          (input.sections.length !== 1 || input.sections[0].mode !== 'included')
        ) {
          throw new AppError(
            'MULTI_BRAND_NOT_IN_PACKAGE',
            400,
            'Your package allows one section with all items included. Upgrade to offer several brands or optional items.',
          );
        }
        const products = await checkReferences(trx, input.sections);
        const canCost = Object.hasOwn(perms, COST);
        const rated = {
          currency: input.currency,
          exchangeRates: /** @type {Record<string, string>} */ (input.exchangeRates),
        };
        /** The product's cost in the line currency (via the saved rates), or null. @param {{ productId: string | null, currency: string }} line */
        const productCost = (line) => {
          const p = line.productId ? products.get(line.productId) : null;
          if (!p || p.cost_price === null) return null;
          return convertQuotationAmount(p.cost_price, trimText(p.currency), line.currency, rated);
        };
        // Without the cost permission, a line keeps the cost already stored for it (same section,
        // same position, same product and currency); otherwise its cost comes from the product.
        const before = canCost ? null : await contentOf(trx, latest);
        /** @param {number} si @param {number} li @param {{ productId: string | null, currency: string }} line */
        const storedCost = (si, li, line) => {
          const section = before?.sections[si];
          const old = section
            ? before?.lines.filter((x) => x.section_id === section.id)[li]
            : undefined;
          if (
            !old ||
            old.product_id !== line.productId ||
            trimText(old.currency) !== line.currency
          ) {
            return undefined;
          }
          return old.cost_price ?? null;
        };
        const sections = input.sections.map((s, si) => ({
          ...s,
          lines: s.lines.map((l, li) => {
            let costPrice;
            if (canCost && l.costPrice !== undefined) costPrice = l.costPrice;
            else if (!canCost) costPrice = storedCost(si, li, l);
            return { ...l, costPrice: costPrice === undefined ? productCost(l) : costPrice };
          }),
        }));
        const settings = await settingsOf(trx);
        await repo.deleteSections(trx, latest.id);
        const result = await storeContent(
          trx,
          auth,
          latest.id,
          {
            currency: input.currency,
            exchangeRates: /** @type {Record<string, string>} */ (input.exchangeRates),
            sections,
          },
          settings,
        );
        await repo.updateVersion(trx, latest.id, {
          currency: input.currency,
          exchange_rates: JSON.stringify(input.exchangeRates),
          valid_until: input.validUntil,
          notes: input.notes,
          terms: input.terms,
          ...totalsColumns(result),
          ...approvalColumns(result),
          last_saved_by: auth.userId,
          lock_version: latest.lock_version + 1,
        });
        await repo.touchQuotation(trx, q.id);
        await audit(
          trx,
          auth,
          q,
          'quotation.saved',
          {
            versionNo,
            currency: input.currency,
            grandTotal: result.totals.grandTotal,
            sections: sections.length,
          },
          meta,
        );
        return loadQuotation(trx, q.id, perms);
      }),

    /**
     * Draft -> pending approval (when a rule needs it) or approved. Rules use today's settings.
     * @param {AuthContext} auth @param {Permissions} perms @param {string} id @param {RequestMeta} meta
     */
    submit: (auth, perms, id, meta) =>
      inTenant(auth, async (trx) => {
        const { q, latest } = await lockedQuotation(trx, auth, perms, id, MANAGE);
        if (latest.status !== 'draft') throw wrongStatus('Only a draft can be submitted.');
        await requireOpenDeal(trx, q);
        if (latest.valid_until && latest.valid_until < today()) throw expired();
        const { sections, lines } = await contentOf(trx, latest);
        if (lines.length === 0) {
          throw new AppError('EMPTY_QUOTATION', 400, 'Add at least one item before submitting.');
        }
        const settings = await settingsOf(trx);
        const result = computeQuotationTotals(
          {
            currency: trimText(latest.currency),
            exchangeRates: latest.exchange_rates ?? {},
            sections: toInputSections(sections, lines),
          },
          rulesOf(settings),
        );
        if (result.approval.marginTooLow && settings.low_margin_action === 'block') {
          throw new AppError(
            'MARGIN_TOO_LOW',
            409,
            'The margin is below the company minimum. Change the prices or discounts first.',
          );
        }
        const status = result.approval.needed ? 'pending_approval' : 'approved';
        await repo.updateVersion(trx, latest.id, {
          status,
          submitted_at: trx.fn.now(),
          submitted_by: auth.userId,
          ...totalsColumns(result),
          ...approvalColumns(result),
          approval_by: null,
          approval_at: null,
          approval_note: null,
          lock_version: latest.lock_version + 1,
        });
        await repo.touchQuotation(trx, q.id);
        await audit(
          trx,
          auth,
          q,
          'quotation.submitted',
          { versionNo: latest.version_no, status },
          meta,
        );
        return loadQuotation(trx, q.id, perms);
      }),

    /**
     * Approver answers a pending quotation: approve (with an optional note) or return it to draft.
     * @param {AuthContext} auth @param {Permissions} perms @param {string} id
     * @param {'approve' | 'return'} decision @param {string | null} note @param {RequestMeta} meta
     */
    decide: (auth, perms, id, decision, note, meta) =>
      inTenant(auth, async (trx) => {
        const { q, latest } = await lockedQuotation(trx, auth, perms, id, APPROVE);
        const involved = [
          q.created_by,
          q.owner_id,
          latest.created_by,
          latest.submitted_by,
          latest.last_saved_by,
        ];
        if (involved.includes(auth.userId)) {
          throw forbidden('You cannot approve or return your own quotation.');
        }
        if (latest.status !== 'pending_approval') {
          throw wrongStatus('This quotation is not waiting for approval.');
        }
        const status = decision === 'approve' ? 'approved' : 'draft';
        await repo.updateVersion(trx, latest.id, {
          status,
          approval_by: auth.userId,
          approval_at: trx.fn.now(),
          approval_note: note,
          lock_version: latest.lock_version + 1,
        });
        await repo.touchQuotation(trx, q.id);
        await audit(
          trx,
          auth,
          q,
          decision === 'approve' ? 'quotation.approved' : 'quotation.returned',
          { versionNo: latest.version_no, note },
          meta,
        );
        return loadQuotation(trx, q.id, perms);
      }),

    /** Approved -> sent. @param {AuthContext} auth @param {Permissions} perms @param {string} id @param {RequestMeta} meta */
    send: (auth, perms, id, meta) =>
      inTenant(auth, async (trx) => {
        const { q, latest } = await lockedQuotation(trx, auth, perms, id, MANAGE);
        if (latest.status !== 'approved') {
          throw wrongStatus('Only an approved quotation can be marked as sent.');
        }
        await requireOpenDeal(trx, q);
        if (shownQuotationStatus(latest.status, latest.valid_until, today()) === 'expired') {
          throw expired();
        }
        await repo.updateVersion(trx, latest.id, {
          status: 'sent',
          sent_at: trx.fn.now(),
          lock_version: latest.lock_version + 1,
        });
        await repo.touchQuotation(trx, q.id);
        await audit(trx, auth, q, 'quotation.sent', { versionNo: latest.version_no }, meta);
        return loadQuotation(trx, q.id, perms);
      }),

    /**
     * The customer accepted: chosen optional sections become 'selected', the others 'declined', and the
     * totals are recalculated. The version is final after this.
     * @param {AuthContext} auth @param {Permissions} perms @param {string} id
     * @param {string[]} selectedSectionIds @param {RequestMeta} meta
     */
    accept: (auth, perms, id, selectedSectionIds, meta) =>
      inTenant(auth, async (trx) => {
        const { q, latest } = await lockedQuotation(trx, auth, perms, id, MANAGE);
        if (latest.status !== 'sent') {
          throw wrongStatus('Only a sent quotation can be accepted.');
        }
        await requireOpenDeal(trx, q);
        if (shownQuotationStatus(latest.status, latest.valid_until, today()) === 'expired') {
          throw expired();
        }
        const { sections, lines } = await contentOf(trx, latest);
        const optionalIds = sections.filter((s) => s.mode === 'optional').map((s) => s.id);
        const chosen = new Set(selectedSectionIds);
        if ([...chosen].some((sid) => !optionalIds.includes(sid))) {
          throw new AppError(
            'INVALID_SECTION',
            400,
            'Choose only optional sections of this quotation.',
          );
        }
        const decided = sections.map((s) =>
          s.mode === 'optional' ? { ...s, mode: chosen.has(s.id) ? 'selected' : 'declined' } : s,
        );
        const settings = await settingsOf(trx);
        const result = computeQuotationTotals(
          {
            currency: trimText(latest.currency),
            exchangeRates: latest.exchange_rates ?? {},
            sections: toInputSections(decided, lines),
          },
          rulesOf(settings),
        );
        for (const s of decided) {
          if (optionalIds.includes(s.id)) await repo.setSectionMode(trx, s.id, s.mode);
        }
        await repo.updateVersion(trx, latest.id, {
          status: 'accepted',
          decided_at: trx.fn.now(),
          ...totalsColumns(result),
          lock_version: latest.lock_version + 1,
        });
        await repo.touchQuotation(trx, q.id);
        await audit(
          trx,
          auth,
          q,
          'quotation.accepted',
          {
            versionNo: latest.version_no,
            selectedSectionIds: [...chosen],
            grandTotal: result.totals.grandTotal,
          },
          meta,
        );
        return loadQuotation(trx, q.id, perms);
      }),

    /** Sent -> rejected. @param {AuthContext} auth @param {Permissions} perms @param {string} id @param {string} reason @param {RequestMeta} meta */
    reject: (auth, perms, id, reason, meta) =>
      inTenant(auth, async (trx) => {
        const { q, latest } = await lockedQuotation(trx, auth, perms, id, MANAGE);
        if (latest.status !== 'sent') {
          throw wrongStatus('Only a sent quotation can be marked as rejected.');
        }
        await repo.updateVersion(trx, latest.id, {
          status: 'rejected',
          decided_at: trx.fn.now(),
          decision_reason: reason,
          lock_version: latest.lock_version + 1,
        });
        await repo.touchQuotation(trx, q.id);
        await audit(
          trx,
          auth,
          q,
          'quotation.rejected',
          { versionNo: latest.version_no, reason },
          meta,
        );
        return loadQuotation(trx, q.id, perms);
      }),

    /**
     * Copies the latest version into a new draft and marks the old one 'revised'. Customer choices are
     * cleared: selected and declined sections become optional again.
     * @param {AuthContext} auth @param {Permissions} perms @param {string} id @param {RequestMeta} meta
     */
    revise: (auth, perms, id, meta) =>
      inTenant(auth, async (trx) => {
        const { q, latest } = await lockedQuotation(trx, auth, perms, id, MANAGE);
        if (!REVISABLE_STATUSES.includes(latest.status)) {
          throw wrongStatus(
            latest.status === 'draft'
              ? 'This version is still a draft. Change it directly.'
              : 'This quotation cannot be revised.',
          );
        }
        const settings = await settingsOf(trx);
        const { sections, lines } = await contentOf(trx, latest);
        const versionNo = latest.version_no + 1;
        const versionId = await repo.insertVersion(trx, {
          tenant_id: auth.tenantId,
          quotation_id: q.id,
          version_no: versionNo,
          status: 'draft',
          currency: trimText(latest.currency),
          exchange_rates: JSON.stringify(latest.exchange_rates ?? {}),
          valid_until: addDays(today(), settings.validity_days),
          notes: latest.notes,
          terms: latest.terms,
          created_by: auth.userId,
          last_saved_by: auth.userId,
        });
        const reset = sections.map((s) => ({
          ...s,
          mode: s.mode === 'selected' || s.mode === 'declined' ? 'optional' : s.mode,
        }));
        const result = await storeContent(
          trx,
          auth,
          versionId,
          {
            currency: trimText(latest.currency),
            exchangeRates: latest.exchange_rates ?? {},
            sections: toInputSections(reset, lines),
          },
          settings,
        );
        await repo.updateVersion(trx, versionId, {
          ...totalsColumns(result),
          ...approvalColumns(result),
        });
        await repo.updateVersion(trx, latest.id, { status: 'revised' });
        await repo.setLatestVersion(trx, q.id, versionNo);
        await audit(
          trx,
          auth,
          q,
          'quotation.revised',
          { fromVersionNo: latest.version_no, versionNo },
          meta,
        );
        return loadQuotation(trx, q.id, perms);
      }),

    // ---- Settings ----------------------------------------------------------------------------------

    /** @param {AuthContext} auth */
    getSettings: (auth) => inTenant(auth, async (trx) => publicSettings(await settingsOf(trx))),

    /** @param {AuthContext} auth @param {SettingsInput} input @param {RequestMeta} meta */
    updateSettings: (auth, input, meta) =>
      inTenant(auth, async (trx) => {
        let current = await repo.getSettings(trx);
        if (!current) {
          await repo.insertDefaultSettings(trx, auth.tenantId);
          current = await repo.getSettings(trx);
        }
        const conflict = () =>
          new AppError(
            'VERSION_CONFLICT',
            409,
            'Someone else changed these settings. Reload them and try again.',
          );
        if (current.version !== input.version) throw conflict();
        const patch = {
          validity_days: input.validityDays,
          discount_approval_percent: input.discountApprovalPercent,
          min_margin_percent: input.minMarginPercent,
          low_margin_action: input.lowMarginAction,
        };
        if (!(await repo.updateSettings(trx, input.version, patch))) throw conflict();
        const updated = await repo.getSettings(trx);
        const before = publicSettings(current);
        const after = publicSettings(updated);
        await recordAudit(trx, auth.tenantId, {
          action: 'quotation_settings.updated',
          actorUserId: auth.userId,
          entityType: 'quotation_settings',
          entityId: auth.tenantId,
          oldValues: {
            validityDays: before.validityDays,
            discountApprovalPercent: before.discountApprovalPercent,
            minMarginPercent: before.minMarginPercent,
            lowMarginAction: before.lowMarginAction,
          },
          newValues: {
            validityDays: after.validityDays,
            discountApprovalPercent: after.discountApprovalPercent,
            minMarginPercent: after.minMarginPercent,
            lowMarginAction: after.lowMarginAction,
          },
          meta,
        });
        return after;
      }),
  };
}

/** @typedef {ReturnType<typeof createQuotationService>} QuotationService */
