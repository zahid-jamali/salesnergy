// Pure helpers for the deal page (goal 14): timeline wording, dates and times, changed fields.
// Contract: docs/planning/goal-14-plan.md.
import { formatDate } from '../lib/dates.js';

export const STATUS_LABELS = /** @type {const} */ ({ open: 'Open', won: 'Won', lost: 'Lost' });

export const ACTIVITY_TYPES = /** @type {const} */ ([
  { value: 'note', label: 'Note' },
  { value: 'call', label: 'Call' },
  { value: 'meeting', label: 'Meeting' },
  { value: 'task', label: 'Task' },
]);

export const SYSTEM_TYPES = Object.freeze(['created', 'stage_changed', 'owner_changed', 'file']);

/** @param {string | null | undefined} status */
export function statusLabel(status) {
  return STATUS_LABELS[/** @type {keyof typeof STATUS_LABELS} */ (status)] ?? 'Open';
}

/**
 * A name from activity meta. The plan does not fix the meta shape, so a few spellings are accepted:
 * `fromStageName`, `fromName`, `from: 'Qualified'` or `from: { name: 'Qualified' }`.
 * @param {any} meta @param {'from' | 'to'} side @param {string} kind e.g. 'Stage' or 'Owner'
 */
function metaName(meta, side, kind) {
  if (!meta || typeof meta !== 'object') return '';
  const candidates = [
    meta[`${side}${kind}Name`],
    meta[`${side}${kind}`],
    meta[`${side}Name`],
    meta[side],
  ];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim()) return c.trim();
    if (c && typeof c === 'object' && typeof c.name === 'string' && c.name.trim()) {
      return c.name.trim();
    }
  }
  return '';
}

/**
 * The file attached by a `file` activity, from `activity.file` or the meta.
 * @param {any} a
 * @returns {{ id: string, originalName: string } | null}
 */
export function activityFile(a) {
  const f = a?.file ?? null;
  if (f?.id) return { id: f.id, originalName: f.originalName || 'file' };
  const m = a?.meta;
  if (m?.fileId) return { id: m.fileId, originalName: m.originalName || m.fileName || 'file' };
  return null;
}

/**
 * The plain-words headline for a timeline entry.
 * @param {any} a activity
 * @param {string} [dealWord] the company's word for deal ('Deal', 'Opportunity', ...)
 */
export function describeActivity(a, dealWord = 'Deal') {
  switch (a?.type) {
    case 'created':
      return `${dealWord} created`;
    case 'stage_changed': {
      const from = metaName(a.meta, 'from', 'Stage');
      const to = metaName(a.meta, 'to', 'Stage');
      if (from && to) return `Moved from ${from} to ${to}`;
      if (to) return `Moved to ${to}`;
      return 'Stage changed';
    }
    case 'owner_changed': {
      const from = metaName(a.meta, 'from', 'Owner');
      const to = metaName(a.meta, 'to', 'Owner');
      if (from && to) return `Owner changed from ${from} to ${to}`;
      if (to) return `Owner changed to ${to}`;
      return 'Owner changed';
    }
    case 'file':
      return `File added: ${activityFile(a)?.originalName ?? 'file'}`;
    case 'note':
      return 'Note';
    case 'call':
      return 'Call';
    case 'meeting':
      return 'Meeting';
    case 'task':
      return a.doneAt ? 'Task (done)' : 'Task';
    default:
      return 'Update';
  }
}

/** @param {any} a */
export function isSystemActivity(a) {
  return SYSTEM_TYPES.includes(a?.type);
}

/** Lost reason from a stage move, when the meta carries it. @param {any} a */
export function activityLostReason(a) {
  const r = a?.meta?.lostReason;
  return typeof r === 'string' && r.trim() ? r.trim() : '';
}

const pad = (/** @type {number} */ n) => String(n).padStart(2, '0');

/**
 * A timestamp in the user's local time: '25/11/2026 14:05'. Unknown input comes back as it was.
 * @param {string | null | undefined} iso
 * @param {string} [dateFormat]
 */
export function formatDateTime(iso, dateFormat) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const day = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  return `${formatDate(day, dateFormat)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * A `datetime-local` value ('2026-12-05T10:30') as ISO with offset, or null when empty or invalid.
 * @param {string} local
 */
export function localToIso(local) {
  if (!local) return null;
  const d = new Date(local);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/**
 * Only the fields the user changed, plus the version the form started from. Empty text means
 * "not set" (null). Money stays text.
 * @param {any} deal the deal as loaded
 * @param {Record<string, any>} values parsed form values
 * @param {string[]} fields
 */
export function changedFields(deal, values, fields) {
  /** @type {Record<string, any>} */
  const out = { version: deal.version };
  for (const k of fields) {
    if (!(k in values)) continue;
    const next = values[k] === '' || values[k] === undefined ? null : values[k];
    const before = deal[k] === '' || deal[k] === undefined ? null : deal[k];
    if (k === 'value' && next !== null && before !== null && sameAmount(next, before)) continue;
    if (next !== before) out[k] = next;
  }
  return out;
}

/** '1500' and '1500.00' are the same amount; compared as text, never as floats. */
function sameAmount(/** @type {unknown} */ a, /** @type {unknown} */ b) {
  const norm = (/** @type {unknown} */ v) => {
    const m = /^(\d+)(?:\.(\d*))?$/.exec(String(v));
    if (!m) return String(v);
    const whole = m[1].replace(/^0+(?=\d)/, '');
    const frac = (m[2] ?? '').replace(/0+$/, '');
    return frac ? `${whole}.${frac}` : whole;
  };
  return norm(a) === norm(b);
}
