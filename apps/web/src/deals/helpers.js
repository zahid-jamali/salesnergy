// Pure helpers for the Deals page (goal 14). Contract: docs/planning/goal-14-plan.md.
import { formatAmount } from '../lib/money.js';

export const VIEWS = /** @type {const} */ (['board', 'list']);
export const STATUSES = /** @type {const} */ (['open', 'won', 'lost', 'all']);

/**
 * @typedef {{
 *   view: 'board' | 'list',
 *   search: string,
 *   ownerId: string,
 *   status: 'open' | 'won' | 'lost' | 'all',
 *   stageId: string,
 *   page: number,
 * }} DealFilters
 */

/**
 * Reads the view and filters from the page address, falling back to safe defaults.
 * @param {URLSearchParams} params
 * @returns {DealFilters}
 */
export function readFilters(params) {
  const view = params.get('view');
  const status = params.get('status');
  const page = Number.parseInt(params.get('page') ?? '', 10);
  return {
    view: view === 'list' ? 'list' : 'board',
    search: (params.get('search') ?? '').slice(0, 100),
    ownerId: params.get('ownerId') ?? '',
    status: STATUSES.includes(/** @type {any} */ (status)) ? /** @type {any} */ (status) : 'open',
    stageId: params.get('stageId') ?? '',
    page: Number.isInteger(page) && page >= 1 && page <= 1000 ? page : 1,
  };
}

/**
 * Turns filters back into address parameters, leaving out defaults so links stay short.
 * @param {DealFilters} f
 * @returns {Record<string, string>}
 */
export function filtersToParams(f) {
  /** @type {Record<string, string>} */
  const out = {};
  if (f.view === 'list') out.view = 'list';
  if (f.search) out.search = f.search;
  if (f.ownerId) out.ownerId = f.ownerId;
  if (f.view === 'list') {
    if (f.status !== 'open') out.status = f.status;
    if (f.stageId) out.stageId = f.stageId;
    if (f.page > 1) out.page = String(f.page);
  }
  return out;
}

/**
 * "PKR 1,200.00 · USD 50.00", or '' when there is nothing. Amounts stay exact text.
 * @param {{ currency: string, amount: string | null }[] | undefined} totals
 */
export function formatTotals(totals) {
  return (totals ?? [])
    .filter((t) => t && t.amount !== null && t.amount !== undefined)
    .map((t) => `${t.currency} ${formatAmount(t.amount)}`)
    .join(' · ');
}

/**
 * Deal value for display: "PKR 1,500.00" or "No value".
 * @param {{ value?: string | null, currency?: string | null }} deal
 */
export function formatDealValue(deal) {
  if (deal.value === null || deal.value === undefined || deal.value === '') return 'No value';
  return `${deal.currency ?? ''} ${formatAmount(deal.value)}`.trim();
}

/**
 * Returns a copy of the list with item `index` moved by `delta` places (no change at the ends).
 * @template T
 * @param {T[]} list
 * @param {number} index
 * @param {number} delta
 * @returns {T[]}
 */
export function moveItem(list, index, delta) {
  const to = index + delta;
  if (index < 0 || index >= list.length || to < 0 || to >= list.length) return list;
  const copy = [...list];
  const [item] = copy.splice(index, 1);
  copy.splice(to, 0, item);
  return copy;
}

/**
 * First open stage (where a new deal starts), or undefined.
 * @param {{ id: string, kind: string }[] | undefined} stages
 */
export function firstOpenStage(stages) {
  return (stages ?? []).find((s) => s.kind === 'open');
}

/** @param {string} kind */
export function kindLabel(kind) {
  if (kind === 'won') return 'Won';
  if (kind === 'lost') return 'Lost';
  return 'Open';
}

/**
 * Splits Zod issues from pipelineStagesSchema into a message for the whole list and per-row field
 * messages (`rows[2].name`).
 * @param {{ path: PropertyKey[], message: string, code?: string }[]} issues
 */
export function stageIssues(issues) {
  /** @type {string[]} */
  const general = [];
  /** @type {Record<number, Record<string, string>>} */
  const rows = {};
  for (const issue of issues) {
    const [first, index, field] = issue.path;
    if (first === 'stages' && typeof index === 'number' && typeof field === 'string') {
      rows[index] ??= {};
      rows[index][field] ??= issue.message;
    } else if (!general.includes(issue.message)) {
      general.push(
        issue.code === 'too_small' || issue.code === 'too_big'
          ? 'Keep between 3 and 20 stages.'
          : issue.message,
      );
    }
  }
  return { general, rows };
}

/**
 * Probability typed as text -> whole number, or NaN when it is not one.
 * @param {string} text
 */
export function parseProbability(text) {
  const t = String(text ?? '').trim();
  return /^\d{1,3}$/.test(t) ? Number.parseInt(t, 10) : Number.NaN;
}
