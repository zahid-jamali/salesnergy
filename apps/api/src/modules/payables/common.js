// @ts-check
// Shared pieces of the payables module (goal 20 part 2): tenant transactions, audit, friendly database
// errors, exact line amounts, line account rules and the approval rule (decision 9).
import Decimal from 'decimal.js';
import { runInTenantContext, withTenant } from '@salesnergy/db';
import { AppError } from '../../lib/errors.js';
import { recordAudit } from '../audit/service.js';
import * as repo from './repository.js';

/** @typedef {{ userId: string, tenantId: string }} AuthContext */
/** @typedef {{ ip?: string, userAgent?: string, requestId?: string }} RequestMeta */
/** @typedef {import('knex').Knex.Transaction} Trx */

export const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });

/** @param {Decimal.Value} v */
export const money = (v) => new D(v).toDecimalPlaces(2, D.ROUND_HALF_UP).toFixed(2);
/** @param {Decimal.Value} v */
export const qty = (v) => new D(v).toFixed(3);
/** @param {unknown} v */
export const trimText = (v) => (typeof v === 'string' ? v.trim() : v);
/** The later of two YYYY-MM-DD dates. @param {string} a @param {string} b */
export const later = (a, b) => (a > b ? a : b);

export const conflict = (/** @type {string} */ what) =>
  new AppError(
    'VERSION_CONFLICT',
    409,
    `Someone else changed this ${what}. Reload it and try again.`,
  );
export const invalidStatus = (/** @type {string} */ message) =>
  new AppError('INVALID_STATUS', 409, message);

/** Friendly answers for constraints a concurrent request (or a bad id) hit. @param {any} err */
export function mapDbError(err) {
  if (err?.code === '22003')
    return new AppError('AMOUNT_TOO_LARGE', 400, 'An amount is too large.');
  if (err?.code === '23505' && err.constraint === 'bills_vendor_bill_number_key') {
    return new AppError(
      'DUPLICATE_VENDOR_BILL',
      409,
      'This vendor bill number is already entered for this vendor.',
    );
  }
  if (err?.code === '23505' && err.constraint === 'expenses_receipt_file_key') {
    return new AppError(
      'FILE_BELONGS_ELSEWHERE',
      409,
      'This file belongs to something else. Upload it again for this expense.',
    );
  }
  if (err?.code === '23514') {
    if (err.constraint?.startsWith('fiscal_periods_')) {
      return new AppError(
        'DATE_OUT_OF_RANGE',
        400,
        'Choose a date in a financial year from 2000 to 2100.',
      );
    }
    if (err.constraint === 'journal_period_locked') {
      return new AppError(
        'PERIOD_LOCKED',
        409,
        'This fiscal period is locked. Choose a date in an open period.',
      );
    }
    if (
      err.constraint === 'bills_no_self_approval' ||
      err.constraint === 'expenses_no_self_approval'
    ) {
      return selfApproval();
    }
  }
  if (err?.code === '23505' || err?.code === '23514') {
    return new AppError('CONFLICT', 409, 'Someone else changed this document. Reload it.');
  }
  return err;
}

export const selfApproval = () =>
  new AppError(
    'SELF_APPROVAL',
    403,
    'You cannot approve something you made, changed or submitted. Ask someone else to approve it.',
  );

/** @param {import('knex').Knex} db */
export function createContext(db) {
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

  /**
   * @param {Trx} trx @param {AuthContext} auth @param {string} action @param {string} entityType
   * @param {string} entityId @param {Record<string, unknown>} newValues @param {RequestMeta} meta
   * @param {Record<string, unknown>} [oldValues]
   */
  const audit = (trx, auth, action, entityType, entityId, newValues, meta, oldValues) =>
    recordAudit(trx, auth.tenantId, {
      action,
      actorUserId: auth.userId,
      entityType,
      entityId,
      oldValues,
      newValues,
      meta,
    });

  return { inTenant, audit };
}

/** @param {Trx} trx */
export async function baseCurrency(trx) {
  const base = await repo.getBaseCurrency(trx);
  if (!base) throw new AppError('NO_COMPANY_PROFILE', 400, 'Finish the company setup first.');
  return base;
}

/** @param {Trx} trx @param {string[]} keys */
export async function postingAccounts(trx, keys) {
  const acc = await repo.systemAccounts(trx, keys);
  const missing = keys.find((k) => !acc[k]);
  if (missing) {
    throw new AppError('ACCOUNT_NOT_FOUND', 400, `The ${missing} system account is missing.`);
  }
  return acc;
}

/**
 * Net, tax and total of a line, each rounded half up to 2 decimals (the database checks the same).
 * @param {string} quantity @param {string} unitPrice @param {string} taxRate
 */
export function lineAmounts(quantity, unitPrice, taxRate) {
  const net = new D(quantity).mul(unitPrice).toDecimalPlaces(2, D.ROUND_HALF_UP);
  const tax = net.mul(taxRate).div(100).toDecimalPlaces(2, D.ROUND_HALF_UP);
  return { net: net.toFixed(2), tax: tax.toFixed(2), total: net.plus(tax).toFixed(2) };
}

/** @param {Array<{ net: string, tax: string }>} lines */
export function sumLines(lines) {
  const subtotal = lines.reduce((a, l) => a.plus(l.net), new D(0));
  const tax = lines.reduce((a, l) => a.plus(l.tax), new D(0));
  return {
    subtotal: subtotal.toFixed(2),
    tax: tax.toFixed(2),
    grandTotal: subtotal.plus(tax).toFixed(2),
  };
}

/**
 * Lines go to an active expense account, or an asset account that is not a money account and not a
 * system control account (Inventory is allowed on bills).
 * @param {Trx} trx @param {string[]} accountIds @param {{ inventory: boolean }} opts
 */
export async function checkLineAccounts(trx, accountIds, opts) {
  const rows = await repo.getAccounts(trx, accountIds);
  const byId = new Map(rows.map((a) => [a.id, a]));
  for (const accountId of new Set(accountIds)) {
    const a = byId.get(accountId);
    if (!a || !a.is_active) {
      throw new AppError('ACCOUNT_NOT_FOUND', 400, 'Choose an active account for every line.');
    }
    const ok =
      a.type === 'expense'
        ? a.system_key === null
        : a.type === 'asset' &&
          !a.is_money_account &&
          (a.system_key === null || (opts.inventory && a.system_key === 'inventory'));
    if (!ok) {
      throw new AppError(
        'ACCOUNT_NOT_ALLOWED',
        400,
        `${a.code} ${a.name} cannot be used here. Choose an expense${opts.inventory ? ', inventory' : ''} or other asset account.`,
      );
    }
  }
}

/** True when the company limit says this total needs someone else's approval. @param {string | null} limit @param {string} total */
export const needsApproval = (limit, total) => limit !== null && new D(total).gt(limit);

/**
 * Debit lines by account (net amounts added up per account), in the order first seen.
 * @param {Array<{ accountId: string, net: string }>} lines
 */
export function debitsByAccount(lines) {
  /** @type {Map<string, Decimal>} */
  const m = new Map();
  for (const l of lines) m.set(l.accountId, (m.get(l.accountId) ?? new D(0)).plus(l.net));
  return [...m.entries()]
    .filter(([, v]) => v.gt(0))
    .map(([accountId, v]) => ({ accountId, debit: v.toFixed(2) }));
}
