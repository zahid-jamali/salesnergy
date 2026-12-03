// Pure helpers for the quotations list and editor (goal 15). Contract: docs/planning/goal-15-plan.md.
// Money, quantities, rates and percentages stay exact text end to end: nothing here turns them into
// JavaScript numbers. Live totals come from the shared engine (the same one the server uses).
import {
  QUOTATION_STATUS_LABELS,
  QuotationTotalsError,
  computeQuotationTotals,
  shownQuotationStatus,
} from '@salesnergy/shared';

// ---------------------------------------------------------------------------------------------
// List filters (kept in the page address)

export const LIST_STATUSES = /** @type {const} */ ([
  'all',
  'draft',
  'pending_approval',
  'approved',
  'sent',
  'accepted',
  'rejected',
  'revised',
  'expired',
]);

/** @typedef {{ search: string, status: string, page: number }} QuotationFilters */

/**
 * @param {URLSearchParams} params
 * @returns {QuotationFilters}
 */
export function readListFilters(params) {
  const status = params.get('status') ?? '';
  const page = Number.parseInt(params.get('page') ?? '', 10);
  return {
    search: (params.get('search') ?? '').slice(0, 100),
    status: LIST_STATUSES.includes(/** @type {any} */ (status)) ? status : 'all',
    page: Number.isInteger(page) && page >= 1 && page <= 1000 ? page : 1,
  };
}

/**
 * Filters back to address parameters, leaving out defaults. Other parameters (dealId) are kept.
 * @param {QuotationFilters} f @param {URLSearchParams} [prev]
 * @returns {Record<string, string>}
 */
export function listFiltersToParams(f, prev) {
  /** @type {Record<string, string>} */
  const out = {};
  const dealId = prev?.get('dealId');
  if (dealId) out.dealId = dealId;
  if (f.search) out.search = f.search;
  if (f.status !== 'all') out.status = f.status;
  if (f.page > 1) out.page = String(f.page);
  return out;
}

/** Plain words for a status ('expired' included). @param {string} status */
export function statusLabel(status) {
  return (
    QUOTATION_STATUS_LABELS[/** @type {keyof typeof QUOTATION_STATUS_LABELS} */ (status)] ?? status
  );
}

/** Today as YYYY-MM-DD in the browser's time zone. @param {Date} [now] */
export function todayText(now = new Date()) {
  const p = (/** @type {number} */ n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

/** The status to show for a list row (approved or sent past valid-until shows as expired). */
export function rowStatus(
  /** @type {{ status: string, validUntil?: string | null }} */ row,
  today = todayText(),
) {
  return shownQuotationStatus(row.status, row.validUntil ?? null, today);
}

// ---------------------------------------------------------------------------------------------
// Editor form state

/**
 * @typedef {{
 *   key: string, productId: string | null, description: string, quantity: string, unit: string,
 *   unitPrice: string, currency: string, discountPercent: string, taxRate: string, costPrice: string,
 * }} FormLine
 * @typedef {{
 *   key: string, title: string, titleTouched: boolean, brandId: string, mode: string, lines: FormLine[],
 * }} FormSection
 * @typedef {{
 *   currency: string, exchangeRates: Record<string, string>, validUntil: string, notes: string,
 *   terms: string, sections: FormSection[],
 * }} QuotationForm
 */

let keySeq = 0;
/** A local key for React lists (never sent to the server). */
export function newKey(prefix = 'k') {
  keySeq += 1;
  return `${prefix}${keySeq}`;
}

/** @param {unknown} v */
const str = (v) => (v === null || v === undefined ? '' : String(v));

/**
 * Blank line in the given currency.
 * @param {string} currency
 * @returns {FormLine}
 */
export function emptyLine(currency) {
  return {
    key: newKey('l'),
    productId: null,
    description: '',
    quantity: '1',
    unit: 'pcs',
    unitPrice: '',
    currency,
    discountPercent: '0',
    taxRate: '0',
    costPrice: '',
  };
}

/** @param {number} position 1-based @returns {FormSection} */
export function emptySection(position, currency) {
  return {
    key: newKey('s'),
    title: `Section ${position}`,
    titleTouched: false,
    brandId: '',
    mode: 'included',
    lines: [emptyLine(currency)],
  };
}

/**
 * Turns the API version object into editable form state.
 * @param {any} version the `current` version from GET /quotations/:id
 * @returns {QuotationForm}
 */
export function versionToForm(version) {
  const currency = str(version.currency) || 'PKR';
  /** @type {Record<string, string>} */
  const rates = {};
  for (const [c, r] of Object.entries(version.exchangeRates ?? {})) rates[c] = str(r);
  return {
    currency,
    exchangeRates: rates,
    validUntil: str(version.validUntil).slice(0, 10),
    notes: str(version.notes),
    terms: str(version.terms),
    sections: (version.sections ?? []).map((/** @type {any} */ s) => ({
      key: newKey('s'),
      title: str(s.title),
      // A fresh section (no brand, no lines) may get its title from the brand picked later.
      titleTouched: Boolean(s.brandId) || (s.lines ?? []).length > 0,
      brandId: str(s.brandId),
      // Only the customer's answer (accept) sets Selected or Declined; a draft is Included or Optional.
      mode: s.mode === 'optional' ? 'optional' : 'included',
      lines: (s.lines ?? []).map((/** @type {any} */ l) => ({
        key: newKey('l'),
        productId: l.productId ?? null,
        description: str(l.description),
        quantity: str(l.quantity),
        unit: str(l.unit) || 'pcs',
        unitPrice: str(l.unitPrice),
        currency: str(l.currency) || currency,
        discountPercent: str(l.discountPercent) || '0',
        taxRate: str(l.taxRate) || '0',
        costPrice: str(l.costPrice),
      })),
    })),
  };
}

/**
 * Line fields filled from a catalogue product. Cost only for people who may see it.
 * @param {any} product @param {{ canCost: boolean, currency: string }} options
 * @returns {Omit<FormLine, 'key'>}
 */
export function productToLine(product, { canCost, currency }) {
  return {
    productId: product.id,
    description: str(product.name) + (product.description ? ` - ${product.description}` : ''),
    quantity: '1',
    unit: str(product.unit) || 'pcs',
    unitPrice: str(product.salePrice) || '0',
    currency: str(product.currency) || currency,
    discountPercent: '0',
    taxRate: str(product.taxRate) || '0',
    costPrice: canCost ? str(product.costPrice) : '',
  };
}

/** "HP Solution". @param {string} brandName */
export function brandTitle(brandName) {
  return `${brandName} Solution`;
}

/**
 * Moves one item up (-1) or down (+1); out-of-range moves return the same array.
 * @template T @param {T[]} list @param {number} index @param {number} delta
 */
export function moveItem(list, index, delta) {
  const to = index + delta;
  if (index < 0 || index >= list.length || to < 0 || to >= list.length) return list;
  const copy = list.slice();
  const [item] = copy.splice(index, 1);
  copy.splice(to, 0, item);
  return copy;
}

/**
 * Currencies used by lines that differ from the quotation currency, in first-use order.
 * @param {Pick<QuotationForm, 'currency' | 'sections'>} form
 */
export function foreignCurrencies(form) {
  /** @type {string[]} */
  const out = [];
  for (const s of form.sections) {
    for (const l of s.lines) {
      if (l.currency && l.currency !== form.currency && !out.includes(l.currency))
        out.push(l.currency);
    }
  }
  return out;
}

/** "1,500.50" -> "1500.50" (same as the shared moneyText rule); other text is only trimmed. */
export function cleanNumber(/** @type {string} */ v) {
  const t = str(v).trim();
  return /^\d{1,3}(,\d{3})+(\.\d+)?$/.test(t) ? t.replace(/,/g, '') : t;
}

/** Exchange rates for the currencies in use only (empty ones left out). @param {QuotationForm} form */
function usedRates(form) {
  /** @type {Record<string, string>} */
  const out = {};
  for (const c of foreignCurrencies(form)) {
    const r = cleanNumber(form.exchangeRates[c] ?? '');
    if (r) out[c] = r;
  }
  return out;
}

/**
 * The body for PUT /quotations/:id/versions/:versionNo. costPrice is sent only with the cost
 * permission (otherwise the server takes it from the product).
 * @param {QuotationForm} form @param {{ lockVersion: number, canCost: boolean }} options
 */
export function buildSavePayload(form, { lockVersion, canCost }) {
  return {
    lockVersion,
    currency: form.currency,
    exchangeRates: usedRates(form),
    validUntil: form.validUntil.trim() || null,
    notes: form.notes.trim() || null,
    terms: form.terms.trim() || null,
    sections: form.sections.map((s) => ({
      title: s.title.trim(),
      brandId: s.brandId || null,
      mode: s.mode,
      lines: s.lines.map((l) => ({
        productId: l.productId || null,
        description: l.description.trim(),
        quantity: cleanNumber(l.quantity),
        unit: l.unit.trim() || 'pcs',
        unitPrice: cleanNumber(l.unitPrice),
        currency: l.currency,
        discountPercent: cleanNumber(l.discountPercent) || '0',
        taxRate: cleanNumber(l.taxRate) || '0',
        ...(canCost ? { costPrice: cleanNumber(l.costPrice) || null } : {}),
      })),
    })),
  };
}

/**
 * One line as engine input. @param {FormLine} l @param {boolean} canCost
 * @returns {import('@salesnergy/shared').LineInput}
 */
function engineLine(l, canCost) {
  return {
    quantity: cleanNumber(l.quantity),
    unitPrice: cleanNumber(l.unitPrice),
    currency: l.currency,
    discountPercent: cleanNumber(l.discountPercent) || '0',
    taxRate: cleanNumber(l.taxRate) || '0',
    costPrice: canCost ? cleanNumber(l.costPrice) || null : null,
  };
}

/**
 * Form state to the shared totals engine input.
 * @param {QuotationForm} form @param {{ canCost: boolean }} options
 * @returns {import('@salesnergy/shared').QuotationInput}
 */
export function formToEngineInput(form, { canCost }) {
  return {
    currency: form.currency,
    exchangeRates: usedRates(form),
    sections: form.sections.map((s) => ({
      mode: s.mode,
      lines: s.lines.map((l) => engineLine(l, canCost)),
    })),
  };
}

/**
 * Approval rules for the engine from GET /quotation-settings (null when they cannot be read).
 * @param {any} settings
 * @returns {import('@salesnergy/shared').ApprovalRules | null}
 */
export function rulesFromSettings(settings) {
  if (!settings) return null;
  return {
    discountLimitPercent: settings.discountApprovalPercent ?? null,
    minMarginPercent: settings.minMarginPercent ?? null,
  };
}

const LINE_PREFIX = /^Line \d+ of section \d+: /;

/**
 * Live totals while typing. When every line is valid, returns the engine result as it is. When some
 * lines have problems, each problem is kept by line key, and the totals add up only the valid lines
 * (approval checks are then skipped, because they would number the lines wrongly).
 * @param {QuotationForm} form
 * @param {{ canCost: boolean, rules?: import('@salesnergy/shared').ApprovalRules | null }} options
 * @returns {{
 *   result: ReturnType<typeof computeQuotationTotals> | null,
 *   lineProblems: Record<string, string>,
 *   lineResults: Record<string, { total: string, net: string, cost: string | null }>,
 *   partial: boolean,
 *   problem: string,
 * }}
 */
export function computeLive(form, { canCost, rules }) {
  /** @type {Record<string, string>} */
  const lineProblems = {};
  /** @type {Record<string, { total: string, net: string, cost: string | null }>} */
  const lineResults = {};
  const input = formToEngineInput(form, { canCost });

  /** @param {ReturnType<typeof computeQuotationTotals>} result @param {QuotationForm['sections']} sections */
  const keep = (result, sections) => {
    result.sections.forEach((s, si) =>
      s.lines.forEach((l, li) => {
        lineResults[sections[si].lines[li].key] = {
          total: l.amounts.total,
          net: l.amounts.net,
          cost: l.cost,
        };
      }),
    );
  };

  try {
    const result = computeQuotationTotals(input, rules ?? {});
    keep(result, form.sections);
    return { result, lineProblems, lineResults, partial: false, problem: '' };
  } catch (err) {
    if (!(err instanceof QuotationTotalsError)) throw err;
    // Rules themselves broken (bad settings): show totals without approval checks.
    if (!/^Line \d+ of section \d+/.test(err.message) && err.code !== 'EXCHANGE_RATE_MISSING') {
      try {
        const result = computeQuotationTotals(input, {});
        keep(result, form.sections);
        return { result, lineProblems, lineResults, partial: false, problem: '' };
      } catch {
        // Fall through to the per-line check below.
      }
    }
  }

  // Find the lines with problems one by one.
  const goodSections = form.sections.map((s) => ({
    ...s,
    lines: s.lines.filter((l) => {
      try {
        computeQuotationTotals({
          currency: form.currency,
          exchangeRates: input.exchangeRates,
          sections: [{ mode: 'included', lines: [engineLine(l, canCost)] }],
        });
        return true;
      } catch (err) {
        if (!(err instanceof QuotationTotalsError)) throw err;
        lineProblems[l.key] = err.message.replace(LINE_PREFIX, '');
        return false;
      }
    }),
  }));
  try {
    const result = computeQuotationTotals(
      {
        currency: form.currency,
        exchangeRates: input.exchangeRates,
        sections: goodSections.map((s) => ({
          mode: s.mode,
          lines: s.lines.map((l) => engineLine(l, canCost)),
        })),
      },
      {},
    );
    keep(result, goodSections);
    const count = Object.keys(lineProblems).length;
    return {
      result,
      lineProblems,
      lineResults,
      partial: count > 0,
      problem:
        count > 0
          ? `${count === 1 ? 'One line has' : `${count} lines have`} a problem. The totals leave ${count === 1 ? 'it' : 'them'} out until fixed.`
          : '',
    };
  } catch (err) {
    if (!(err instanceof QuotationTotalsError)) throw err;
    return { result: null, lineProblems, lineResults, partial: true, problem: err.message };
  }
}

/**
 * Error keys from the server or Zod ("sections.0.lines.2.quantity") that belong to one line or section,
 * keyed by field name. @param {Record<string, string>} errors @param {string} prefix "sections.0."
 */
export function errorsUnder(errors, prefix) {
  /** @type {Record<string, string>} */
  const out = {};
  for (const [k, v] of Object.entries(errors)) {
    if (k.startsWith(prefix)) {
      const rest = k.slice(prefix.length);
      if (!rest.includes('.')) out[rest] = v;
    }
  }
  return out;
}

/**
 * Field errors from an API error (`details: [{ path, message }]`, path as "a.0.b" text or an array).
 * @param {unknown} err
 * @returns {Record<string, string>}
 */
export function fieldErrorsFrom(err) {
  const details = /** @type {any} */ (err)?.details;
  /** @type {Record<string, string>} */
  const out = {};
  if (!Array.isArray(details)) return out;
  for (const d of details) {
    if (!d || typeof d.message !== 'string') continue;
    const path = Array.isArray(d.path) ? d.path.map(String).join('.') : d.path;
    if (typeof path === 'string' && path) out[path] ??= d.message;
  }
  return out;
}
