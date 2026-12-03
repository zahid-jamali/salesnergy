// Pure helpers for the quotation page, print page and deal panel (goal 15).
// Contract: docs/planning/goal-15-plan.md. Money stays exact text; totals come from the shared engine.
import {
  DEFAULT_TIMEZONE,
  QUOTATION_STATUS_LABELS,
  REVISABLE_STATUSES,
  computeQuotationTotals,
  shownQuotationStatus,
} from '@salesnergy/shared';

/** Words for section modes, as shown on the screen. */
export const SECTION_MODE_LABELS = Object.freeze({
  included: 'Included',
  optional: 'Optional – not added to the total',
  selected: 'Selected by the customer',
  declined: 'Declined by the customer',
});

/** Words for section modes on the printed quotation (the customer reads these). */
export const PRINT_MODE_LABELS = Object.freeze({
  included: '',
  optional: 'Optional — not included in the total',
  selected: 'Selected',
  declined: 'Declined — not included in the total',
});

/** @param {string | null | undefined} mode */
export function sectionModeLabel(mode) {
  return SECTION_MODE_LABELS[/** @type {keyof typeof SECTION_MODE_LABELS} */ (mode)] ?? 'Included';
}

/** @param {string | null | undefined} status */
export function statusLabel(status) {
  return (
    QUOTATION_STATUS_LABELS[/** @type {keyof typeof QUOTATION_STATUS_LABELS} */ (status)] ??
    status ??
    ''
  );
}

/**
 * Today's date (YYYY-MM-DD) in the company's time zone.
 * @param {Date} [now] @param {string} [timeZone]
 */
export function todayIn(now = new Date(), timeZone = DEFAULT_TIMEZONE) {
  return new Intl.DateTimeFormat('en-CA', { timeZone }).format(now);
}

/**
 * The status to show for a version: approved or sent past the valid-until date reads "Expired".
 * @param {{ status: string, validUntil?: string | null }} version @param {string} today
 */
export function shownStatus(version, today) {
  if (version.status === 'expired') return 'expired';
  return shownQuotationStatus(version.status, version.validUntil ?? null, today);
}

/**
 * Which status actions to offer. Only decides which buttons show; the server checks again
 * (scope over the owner, approving your own quotation, expiry).
 * @param {{ status: string, isLatest: boolean, canManage: boolean, canApprove: boolean }} p
 *   status is the shown status (may be 'expired').
 * @returns {('edit' | 'submit' | 'approve' | 'return' | 'send' | 'accept' | 'reject' | 'revise')[]}
 */
export function availableActions({ status, isLatest, canManage, canApprove }) {
  if (!isLatest) return [];
  /** @type {('edit' | 'submit' | 'approve' | 'return' | 'send' | 'accept' | 'reject' | 'revise')[]} */
  const out = [];
  if (status === 'draft' && canManage) out.push('edit', 'submit');
  if (status === 'pending_approval' && canApprove) out.push('approve', 'return');
  if (status === 'approved' && canManage) out.push('send');
  if (status === 'sent' && canManage) out.push('accept', 'reject');
  if (canManage && (REVISABLE_STATUSES.includes(status) || status === 'expired')) {
    out.push('revise');
  }
  return out;
}

/**
 * The grand total if the customer chooses these optional sections. Null when it cannot be worked out
 * (for example a rate is missing), so the screen shows nothing rather than a wrong number.
 * @param {any} version @param {string[]} selectedIds ids of the optional sections the customer chose
 * @returns {string | null}
 */
export function acceptedGrandTotal(version, selectedIds) {
  try {
    const result = computeQuotationTotals({
      currency: version.currency,
      exchangeRates: version.exchangeRates ?? {},
      sections: (version.sections ?? []).map((/** @type {any} */ s) => ({
        mode:
          s.mode === 'optional' ? (selectedIds.includes(s.id) ? 'selected' : 'declined') : s.mode,
        lines: (s.lines ?? []).map((/** @type {any} */ l) => ({
          quantity: l.quantity,
          unitPrice: l.unitPrice,
          currency: l.currency,
          discountPercent: l.discountPercent,
          taxRate: l.taxRate,
        })),
      })),
    });
    return result.totals.grandTotal;
  } catch {
    return null;
  }
}

/**
 * Exchange rates as plain sentences: "1 USD = 280.50 PKR".
 * @param {Record<string, string> | null | undefined} rates @param {string} currency
 */
export function rateSentences(rates, currency) {
  return Object.entries(rates ?? {}).map(([from, rate]) => `1 ${from} = ${rate} ${currency}`);
}

/** True when the value is a non-zero amount or percentage given as text ('0', '0.00' are zero). */
export function isNonZero(/** @type {unknown} */ value) {
  const text = String(value ?? '').trim();
  return text !== '' && !/^-?0*(\.0*)?$/.test(text);
}

/**
 * The quotation as the print layout needs it. Cost and margin are never passed on.
 * Declined sections are left out: the customer already said no to them.
 * @param {any} quotation @param {any} version
 */
export function toPrintDoc(quotation, version) {
  const sections = (version.sections ?? [])
    .filter((/** @type {any} */ s) => s.mode !== 'declined')
    .map((/** @type {any} */ s) => ({
      title: [s.title, s.brandName].filter(Boolean).join(' — '),
      modeLabel: PRINT_MODE_LABELS[/** @type {keyof typeof PRINT_MODE_LABELS} */ (s.mode)] ?? '',
      counted: s.mode !== 'optional',
      lines: (s.lines ?? []).map((/** @type {any} */ l) => ({
        description: l.description,
        quantity: l.quantity,
        unit: l.unit ?? '',
        unitPrice: l.unitPrice,
        currency: l.currency && l.currency !== version.currency ? l.currency : '',
        discountPercent: isNonZero(l.discountPercent) ? l.discountPercent : '',
        amount: l.amounts?.gross ?? '',
      })),
      totals: {
        subtotal: s.totals?.subtotal ?? '',
        discount: s.totals?.discount ?? '',
        tax: s.totals?.tax ?? '',
        total: s.totals?.total ?? '',
      },
    }));
  return {
    number:
      version.versionNo > 1 ? `${quotation.number} (V${version.versionNo})` : quotation.number,
    date: String(version.createdAt ?? '').slice(0, 10),
    validUntil: version.validUntil ?? null,
    currency: version.currency,
    party: { name: quotation.customerName ?? '' },
    sections,
    rates: rateSentences(version.exchangeRates, version.currency),
    totals: {
      subtotal: version.totals?.subtotal ?? '',
      discount: version.totals?.discount ?? '',
      tax: version.totals?.tax ?? '',
      grandTotal: version.totals?.grandTotal ?? '',
    },
    notes: version.notes ?? '',
    terms: version.terms ?? '',
  };
}
