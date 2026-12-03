// Pure helpers for the Targets page (goal 16). Contract: docs/planning/goal-16-plan.md.
// Money stays exact text here: amounts are compared and formatted as strings, never as floats.
import { periodEnd } from '@salesnergy/shared';
import { formatAmount } from '../lib/money.js';

export const PERIOD_KIND_LABELS = Object.freeze({
  '3m': '3 months',
  '6m': '6 months',
  '12m': '12 months',
  custom: 'Custom',
});

/** @typedef {'3m' | '6m' | '12m' | 'custom'} PeriodKind */
/** @typedef {{ kind: PeriodKind, start: string, end: string }} Period */

const DATE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

/** @param {string} d YYYY-MM-DD */
const dayNumber = (d) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / 864e5;

/** True for a real calendar date written as YYYY-MM-DD (2026-02-30 is not one). */
export function isIsoDate(/** @type {unknown} */ value) {
  if (typeof value !== 'string' || !DATE.test(value)) return false;
  return new Date(dayNumber(value) * 864e5).toISOString().slice(0, 10) === value;
}

/** Today's date in Pakistan (the company's time zone) as YYYY-MM-DD. */
export function todayInKarachi(now = new Date()) {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

/**
 * First day of the calendar quarter that holds `today` ('2026-12-03' -> '2026-10-01').
 * @param {string} today YYYY-MM-DD
 */
export function quarterStart(today) {
  const month = +today.slice(5, 7);
  const first = Math.floor((month - 1) / 3) * 3 + 1;
  return `${today.slice(0, 4)}-${String(first).padStart(2, '0')}-01`;
}

/**
 * The default period: 3 months from the current quarter's first month.
 * @param {string} today YYYY-MM-DD
 * @returns {Period}
 */
export function defaultPeriod(today) {
  const start = quarterStart(isIsoDate(today) ? today : todayInKarachi());
  return { kind: '3m', start, end: periodEnd('3m', start) };
}

/**
 * Reads the period from the page address. Bad or missing values fall back to the current quarter.
 * A custom period keeps what was typed (even an end before the start) so the page can explain it.
 * @param {URLSearchParams} params
 * @param {string} today YYYY-MM-DD
 * @returns {Period}
 */
export function readPeriod(params, today) {
  const fallback = defaultPeriod(today);
  const kind = params.get('kind');
  const start = params.get('start') ?? '';
  if (kind === 'custom') {
    const end = params.get('end') ?? '';
    if (!isIsoDate(start) || !isIsoDate(end))
      return { kind: 'custom', start: fallback.start, end: fallback.end };
    return { kind: 'custom', start, end };
  }
  const k = kind === '6m' || kind === '12m' || kind === '3m' ? kind : '3m';
  // 3, 6 and 12 month periods start on a month's first day.
  const monthStart = isIsoDate(start) ? `${start.slice(0, 7)}-01` : fallback.start;
  return { kind: k, start: monthStart, end: periodEnd(k, monthStart) };
}

/**
 * The period as address parameters (the end is only written for a custom period).
 * @param {Period} p
 * @returns {Record<string, string>}
 */
export function periodToParams(p) {
  /** @type {Record<string, string>} */
  const out = { kind: p.kind, start: p.start };
  if (p.kind === 'custom') out.end = p.end;
  return out;
}

/**
 * Switches the period kind, keeping the start where it makes sense.
 * @param {Period} p
 * @param {PeriodKind} kind
 * @returns {Period}
 */
export function changeKind(p, kind) {
  if (kind === 'custom') return { kind, start: p.start, end: p.end };
  const start = `${p.start.slice(0, 7)}-01`;
  return { kind, start, end: periodEnd(kind, start) };
}

/**
 * Plain-language problem with the period, or '' when it can be shown.
 * @param {Period} p
 */
export function periodProblem(p) {
  if (!isIsoDate(p.start) || !isIsoDate(p.end)) return 'Choose a start and an end date.';
  if (p.end < p.start) return 'The end date is before the start date. Choose a later end date.';
  if (dayNumber(p.end) - dayNumber(p.start) > 366) return 'Choose a period of one year or less.';
  return '';
}

/**
 * @typedef {{
 *   userId: string,
 *   fullName: string,
 *   reportsToId: string | null,
 *   [key: string]: any,
 * }} Person
 * @typedef {{ person: Person, children: TreeNode[] }} TreeNode
 */

/**
 * Arranges people as a tree by `reportsToId`. People whose manager is not in the list are roots.
 * Names sort alphabetically at each level. A broken loop in the reporting lines never hides anyone:
 * the first person met in a loop becomes a root.
 * @param {Person[]} people
 * @returns {TreeNode[]}
 */
export function buildTree(people) {
  /** @type {Map<string, TreeNode>} */
  const nodes = new Map();
  for (const person of people ?? []) {
    if (person && !nodes.has(person.userId)) nodes.set(person.userId, { person, children: [] });
  }
  /** Does following managers up from `id` reach `target`? */
  const reaches = (/** @type {string} */ id, /** @type {string} */ target) => {
    const seen = new Set();
    let current = nodes.get(id)?.person.reportsToId ?? null;
    while (current && nodes.has(current) && !seen.has(current)) {
      if (current === target) return true;
      seen.add(current);
      current = nodes.get(current)?.person.reportsToId ?? null;
    }
    return false;
  };
  /** @type {TreeNode[]} */
  const roots = [];
  for (const node of nodes.values()) {
    const managerId = node.person.reportsToId;
    const manager =
      managerId && managerId !== node.person.userId ? nodes.get(managerId) : undefined;
    // Attaching would close a loop when the manager already reports (directly or not) to this person.
    if (manager && !reaches(manager.person.userId, node.person.userId)) {
      manager.children.push(node);
    } else {
      roots.push(node);
    }
  }
  const byName = (/** @type {TreeNode} */ a, /** @type {TreeNode} */ b) =>
    String(a.person.fullName ?? '').localeCompare(String(b.person.fullName ?? ''));
  const sortAll = (/** @type {TreeNode[]} */ list) => {
    list.sort(byName);
    for (const n of list) sortAll(n.children);
  };
  sortAll(roots);
  return roots;
}

/** Number of people below a node (all levels). */
export function countBelow(/** @type {TreeNode} */ node) {
  let total = 0;
  for (const child of node.children) total += 1 + countBelow(child);
  return total;
}

/**
 * Splits a decimal text into sign, whole and fraction parts, or null when it is not a number.
 * @param {unknown} value
 */
function parts(value) {
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(String(value ?? '').trim());
  if (!m) return null;
  const whole = m[2].replace(/^0+(?=\d)/, '');
  const frac = (m[3] ?? '').replace(/0+$/, '');
  const zero = /^0$/.test(whole) && frac === '';
  return { negative: m[1] === '-' && !zero, whole, frac };
}

/**
 * Compares two exact decimal texts: -1, 0 or 1 (null when either is not a number). No floats.
 * @param {unknown} a
 * @param {unknown} b
 */
export function compareDecimal(a, b) {
  const x = parts(a);
  const y = parts(b);
  if (!x || !y) return null;
  if (x.negative !== y.negative) return x.negative ? -1 : 1;
  const sign = x.negative ? -1 : 1;
  if (x.whole.length !== y.whole.length) return x.whole.length > y.whole.length ? sign : -sign;
  if (x.whole !== y.whole) return x.whole > y.whole ? sign : -sign;
  const len = Math.max(x.frac.length, y.frac.length);
  const fx = x.frac.padEnd(len, '0');
  const fy = y.frac.padEnd(len, '0');
  if (fx === fy) return 0;
  return fx > fy ? sign : -sign;
}

/** '-1500.5' -> '1500.5' (exact text). */
export function absDecimal(/** @type {unknown} */ value) {
  return String(value ?? '')
    .trim()
    .replace(/^-/, '');
}

/**
 * "PKR 1,500.00", or "" when there is no amount.
 * @param {string | null | undefined} amount
 * @param {string | null | undefined} currency
 */
export function money(amount, currency) {
  if (amount === null || amount === undefined || amount === '') return '';
  return `${currency ?? ''} ${formatAmount(amount)}`.trim();
}

/**
 * Words for a split warning under a manager. Accepts the API's `{ reportsTotal, difference }`
 * (difference = team total - this target) or a ready-made sentence.
 * @param {{ reportsTotal?: string, difference?: string } | string | null | undefined} warning
 * @param {string | null | undefined} targetAmount
 * @param {string | null | undefined} currency
 */
export function splitWarningText(warning, targetAmount, currency) {
  if (!warning) return '';
  if (typeof warning === 'string') return warning;
  const total = warning.reportsTotal;
  if (total === undefined || total === null) return '';
  // Direction from the two amounts when we have both, else from the sign of the difference.
  let direction = targetAmount ? compareDecimal(total, targetAmount) : null;
  if (direction === null && warning.difference !== undefined) {
    direction = compareDecimal(warning.difference, '0');
  }
  const head = `Team targets add up to ${money(total, currency)}`;
  if (direction === 0) return '';
  if (direction === null || warning.difference === undefined || warning.difference === null) {
    return `${head}, which does not match this target.`;
  }
  const gap = money(absDecimal(warning.difference), currency);
  return `${head}, which is ${gap} ${direction < 0 ? 'less' : 'more'} than this target.`;
}

/**
 * CSS width for a progress bar from the percent text ('47.50' -> '47.5%'), between 0% and 100%.
 * Only for the bar's width; amounts are never turned into numbers.
 * @param {string | null | undefined} percent
 */
export function barWidth(percent) {
  const n = Number(percent);
  if (percent === null || percent === undefined || percent === '' || !Number.isFinite(n))
    return '0%';
  return `${Math.min(100, Math.max(0, n))}%`;
}

/** '47.50' -> '47.50%', null -> '' */
export function percentText(/** @type {string | null | undefined} */ percent) {
  return percent === null || percent === undefined || percent === '' ? '' : `${percent}%`;
}

/**
 * Field messages from setTargetSchema issues: { amount, notes, general }.
 * @param {{ path: PropertyKey[], message: string }[]} issues
 */
export function targetIssues(issues) {
  /** @type {Record<string, string>} */
  const out = {};
  for (const issue of issues) {
    const field = issue.path[0];
    const key = field === 'amount' || field === 'notes' ? field : 'general';
    out[key] ??= issue.message;
  }
  return out;
}

/**
 * May the signed-in user try to set targets for this person? The server has the final word;
 * this only hides the button on the user's own row unless their access is company-wide.
 * @param {{ isOwner?: boolean, permissions: Record<string, string[] | null> } | undefined} access
 * @param {string} personId
 * @param {string | undefined} myId
 */
export function canEditTargetFor(access, personId, myId) {
  if (!access || !('sales.target.manage' in access.permissions)) return false;
  if (personId !== myId) return true;
  const scope = access.permissions['sales.target.manage'];
  return Boolean(access.isOwner || (scope && scope.includes('all')));
}
