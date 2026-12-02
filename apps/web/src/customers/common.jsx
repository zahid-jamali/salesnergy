// Small helpers shared by the Customers screens (goal 13). Contract: docs/planning/goal-13-plan.md.
import { useId } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useAuth } from '../auth/AuthContext.jsx';
import { useUiConfig } from '../ui-config/UiConfigContext.jsx';
import { ApiError } from '../lib/api.js';

export const SELECT = 'min-h-[44px] w-full border border-line bg-page px-2 text-base text-ink';
export const REQUIRED_BY_COMPANY = 'This field is required by your company.';

/**
 * What the signed-in user may do. Only decides which controls to show; the server checks again.
 */
export function useCrmAccess() {
  const { api, user } = useAuth();
  const query = useQuery({
    queryKey: ['crm-access', user?.id],
    queryFn: () => api.getAccess(),
    staleTime: 60 * 1000,
  });
  const access =
    /** @type {{ isOwner: boolean, permissions: Record<string, string[] | null> } | undefined} */ (
      query.data
    );
  const can = (/** @type {string} */ key) => Boolean(access && key in access.permissions);
  return { ...query, access, can };
}

/**
 * Active people who can own a customer. Needs the team list (company.user.view); without it the
 * owner picker is not shown.
 * @param {boolean} enabled
 */
export function useOwnerChoices(enabled) {
  const { api, user } = useAuth();
  return useQuery({
    queryKey: ['crm-owner-choices', user?.id],
    queryFn: () =>
      api
        .getUsers()
        .then((/** @type {any} */ r) =>
          r.data
            .filter((/** @type {any} */ p) => p.status === 'active')
            .map((/** @type {any} */ p) => ({ id: p.id, name: p.fullName })),
        ),
    enabled,
    staleTime: 60 * 1000,
    retry: false,
  });
}

/** The company's words for customer and contact (Settings > UI can rename them). */
export function useWords() {
  const { labels } = useUiConfig().config;
  const customer = labels.customer ?? 'Customer';
  const contact = labels.contact ?? 'Contact';
  return {
    customer,
    customers: `${customer}s`,
    customerLc: customer.toLowerCase(),
    customersLc: `${customer.toLowerCase()}s`,
    contact,
    contacts: `${contact}s`,
    contactLc: contact.toLowerCase(),
  };
}

/**
 * Optional fields the company may hide or make required ('customer.ntn', 'contact.mobile', ...).
 * @param {'customer' | 'contact'} entity
 */
export function useFieldRules(entity) {
  const { hiddenFields = [], requiredFields = [] } = useUiConfig().config;
  return {
    /** @param {string} key */
    shown: (key) => !hiddenFields.includes(`${entity}.${key}`),
    /** @param {string} key */
    required: (key) => requiredFields.includes(`${entity}.${key}`),
  };
}

/**
 * Field errors from a Zod safeParse result.
 * @param {{ success: boolean, error?: { issues: { path: PropertyKey[], message: string }[] } }} result
 * @returns {Record<string, string>}
 */
export function zodFieldErrors(result) {
  /** @type {Record<string, string>} */
  const out = {};
  for (const issue of result.error?.issues ?? []) {
    const key = issue.path.map(String).join('.') || '_';
    out[key] ??= issue.message;
  }
  return out;
}

/**
 * Field errors from a 400 VALIDATION_FAILED answer (`details: [{ path, message }]`).
 * @param {unknown} err
 * @returns {Record<string, string>}
 */
export function apiFieldErrors(err) {
  if (!(err instanceof ApiError) || !Array.isArray(err.details)) return {};
  /** @type {Record<string, string>} */
  const out = {};
  for (const d of err.details) {
    if (d && typeof d.path === 'string' && typeof d.message === 'string') out[d.path] ??= d.message;
  }
  return out;
}

/**
 * Matches sent with 409 POSSIBLE_DUPLICATE. The plan says "with the matches" without the exact
 * shape, so both `details: [...]` and `details: { matches: [...] }` are accepted.
 * @param {unknown} err
 * @returns {{ id: string, name: string, ownerName?: string | null, reasons?: string[] }[]}
 */
export function duplicateMatches(err) {
  if (!(err instanceof ApiError)) return [];
  const d = /** @type {any} */ (err.details);
  if (Array.isArray(d)) return d;
  if (Array.isArray(d?.matches)) return d.matches;
  return [];
}

const REASONS = { name: 'same name', phone: 'same phone', email: 'same email', ntn: 'same NTN' };

/** "Falcon Tech (owned by Ali Khan), same phone" @param {{ name: string, ownerName?: string | null, reasons?: string[] }} m */
export function describeMatch(m) {
  const reasons = (m.reasons ?? [])
    .map((r) => REASONS[/** @type {keyof typeof REASONS} */ (r)])
    .filter(Boolean)
    .join(', ');
  return `${m.name}${m.ownerName ? ` (owned by ${m.ownerName})` : ''}${reasons ? `, ${reasons}` : ''}`;
}

/**
 * Multi-line text field in the same style as TextField.
 * @param {{ label: string, value: string, onChange: (e: any) => void, required?: boolean, error?: string, helper?: string, rows?: number, className?: string }} p
 */
export function TextArea({
  label,
  value,
  onChange,
  required,
  error,
  helper,
  rows = 3,
  className = '',
}) {
  const id = useId();
  return (
    <div className={`flex flex-col gap-1 ${className}`}>
      <label htmlFor={id} className="font-bold">
        {label}
        {required && (
          <span aria-hidden="true" className="ms-1">
            *
          </span>
        )}
        {required && <span className="sr-only"> (required)</span>}
      </label>
      <textarea
        id={id}
        rows={rows}
        value={value}
        onChange={onChange}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : helper ? `${id}-help` : undefined}
        className={`border bg-page p-2 text-base text-ink ${error ? 'border-2 border-error' : 'border-line'}`}
      />
      {helper && (
        <p id={`${id}-help`} className="text-sm text-ink-secondary">
          {helper}
        </p>
      )}
      {error && (
        <p id={`${id}-error`} className="text-sm font-bold text-error">
          {error}
        </p>
      )}
    </div>
  );
}
