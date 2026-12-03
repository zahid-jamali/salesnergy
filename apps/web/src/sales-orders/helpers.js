// Pure helpers for the sales order screens (goal 16). Contract: docs/planning/goal-16-plan.md.
// Money and rates stay exact text end to end: nothing here turns them into JavaScript numbers.
import { SALES_ORDER_STATUS_LABELS, SALES_ORDER_STATUSES } from '@salesnergy/shared';

// ---------------------------------------------------------------------------------------------
// List filters (kept in the page address)

export const LIST_STATUSES = Object.freeze(['all', ...SALES_ORDER_STATUSES]);

/** @typedef {{ search: string, status: string, page: number }} OrderFilters */

/**
 * @param {URLSearchParams} params
 * @returns {OrderFilters}
 */
export function readListFilters(params) {
  const status = params.get('status') ?? '';
  const page = Number.parseInt(params.get('page') ?? '', 10);
  return {
    search: (params.get('search') ?? '').trim().slice(0, 100),
    status: LIST_STATUSES.includes(status) ? status : 'all',
    page: Number.isInteger(page) && page >= 1 && page <= 1000 ? page : 1,
  };
}

/**
 * Filters back to address parameters, leaving out defaults.
 * @param {OrderFilters} f
 * @returns {Record<string, string>}
 */
export function listFiltersToParams(f) {
  /** @type {Record<string, string>} */
  const out = {};
  if (f.search) out.search = f.search;
  if (f.status !== 'all') out.status = f.status;
  if (f.page > 1) out.page = String(f.page);
  return out;
}

/** Plain words for a status. @param {string} status */
export function statusLabel(status) {
  return (
    SALES_ORDER_STATUS_LABELS[/** @type {keyof typeof SALES_ORDER_STATUS_LABELS} */ (status)] ??
    status
  );
}

/** Words for the status filter: confirmed orders are the operations queue. @param {string} status */
export function filterLabel(status) {
  if (status === 'all') return 'All';
  if (status === 'confirmed') return 'Confirmed — waiting for operations';
  return statusLabel(status);
}

// ---------------------------------------------------------------------------------------------
// Dates

/**
 * The browser-local calendar day (YYYY-MM-DD) of a timestamp, or '' when missing or invalid.
 * @param {string | null | undefined} iso
 */
export function dayOf(iso) {
  if (!iso) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = (/** @type {number} */ n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// ---------------------------------------------------------------------------------------------
// Lines

/** @param {any} v */
export const has = (v) => v !== undefined && v !== null && v !== '';

/**
 * Line amounts: the plan names them `totalAmount`, `netAmount`, ...; `amounts.total` (the quotation
 * shape) is accepted too.
 * @param {any} line
 */
export function lineAmounts(line) {
  const a = line?.amounts ?? {};
  return {
    net: line?.netAmount ?? a.net ?? null,
    tax: line?.taxAmount ?? a.tax ?? null,
    total: line?.totalAmount ?? a.total ?? null,
    cost: line?.costAmount ?? a.cost ?? null,
  };
}

/**
 * Lines grouped by section title and brand, in their saved order (sorted by position when given).
 * @param {any[] | null | undefined} lines
 * @returns {{ key: string, title: string, brandName: string, lines: any[] }[]}
 */
export function groupLines(lines) {
  const sorted = [...(lines ?? [])].sort((a, b) =>
    Number.isInteger(a?.position) && Number.isInteger(b?.position) ? a.position - b.position : 0,
  );
  /** @type {{ key: string, title: string, brandName: string, lines: any[] }[]} */
  const groups = [];
  for (const line of sorted) {
    const title = String(line?.sectionTitle ?? '').trim();
    const brandName = String(line?.brandName ?? '').trim();
    const last = groups[groups.length - 1];
    if (last && last.title === title && last.brandName === brandName) {
      last.lines.push(line);
    } else {
      groups.push({ key: `g${groups.length}`, title, brandName, lines: [line] });
    }
  }
  return groups;
}

// ---------------------------------------------------------------------------------------------
// Team snapshot

/**
 * Who the order is credited to. `teamPath` may be ids only (plan) or objects with names.
 * @param {any[] | null | undefined} teamPath
 * @returns {{ names: string[], count: number }}
 */
export function teamSummary(teamPath) {
  const list = Array.isArray(teamPath) ? teamPath : [];
  const names = list
    .map((p) => (p && typeof p === 'object' ? String(p.name ?? p.fullName ?? '').trim() : ''))
    .filter(Boolean);
  return { names: names.length === list.length ? names : [], count: list.length };
}

/** "Credited to Ali Khan, Sara Ahmed" or "Credited to 3 people". @param {any[] | null | undefined} teamPath */
export function teamSentence(teamPath) {
  const { names, count } = teamSummary(teamPath);
  if (count === 0) return '';
  if (names.length) return `Credited to ${names.join(', ')}`;
  return `Credited to ${count} ${count === 1 ? 'person' : 'people'}`;
}

// ---------------------------------------------------------------------------------------------
// Draft edit form

/** @typedef {{ customerReference: string, expectedDeliveryDate: string, deliveryAddress: string, notes: string }} OrderForm */

export const FORM_FIELDS = /** @type {const} */ ([
  'customerReference',
  'expectedDeliveryDate',
  'deliveryAddress',
  'notes',
]);

/** @param {any} order @returns {OrderForm} */
export function formFromOrder(order) {
  const s = (/** @type {unknown} */ v) => (v === null || v === undefined ? '' : String(v));
  return {
    customerReference: s(order?.customerReference),
    expectedDeliveryDate: s(order?.expectedDeliveryDate).slice(0, 10),
    deliveryAddress: s(order?.deliveryAddress),
    notes: s(order?.notes),
  };
}

/**
 * Only the fields the user changed (empty becomes null), plus the version. Null when nothing changed.
 * @param {any} order @param {OrderForm} form
 * @returns {Record<string, string | number | null> | null}
 */
export function changedFields(order, form) {
  const before = formFromOrder(order);
  /** @type {Record<string, string | number | null>} */
  const out = {};
  for (const key of FORM_FIELDS) {
    const now = form[key].trim();
    if (now !== before[key].trim()) out[key] = now === '' ? null : now;
  }
  if (Object.keys(out).length === 0) return null;
  return { version: order.version, ...out };
}

// ---------------------------------------------------------------------------------------------
// Confirm and cancel

/** True when confirming needs an exchange rate to the company base currency. @param {any} order */
export function needsRate(order) {
  return Boolean(order?.baseCurrency && order?.currency && order.baseCurrency !== order.currency);
}

/** The status actions this person may take on an order. @param {string} status @param {boolean} canManage */
export function orderActions(status, canManage) {
  if (!canManage) return [];
  if (status === 'draft') return ['edit', 'confirm', 'cancel'];
  if (status === 'confirmed') return ['cancel'];
  return [];
}
