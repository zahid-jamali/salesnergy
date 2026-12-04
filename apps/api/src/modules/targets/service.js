// @ts-check
// Sales targets and progress (goal 16). Contract: docs/planning/goal-16-plan.md.
// Rules:
// - People are seen under `sales.target.view` and changed under `sales.target.manage`, both by the target's
//   person. Outside the view scope a person answers 404 so ids cannot be probed; visible but outside the
//   manage scope answers 403.
// - Nobody sets their own target unless their access is company-wide (owner or every scope 'all').
// - Achievement comes from the team path snapshot on each sales order, so team changes never move old credit.
// - Money stays exact: sums in SQL as text, differences in integer cents.
import { runInTenantContext, withTenant } from '@salesnergy/db';
import { COUNTED_ORDER_STATUSES, targetProgress } from '@salesnergy/shared';
import { AppError } from '../../lib/errors.js';
import { recordAudit } from '../audit/service.js';
import * as repo from './repository.js';

/** @typedef {import('@salesnergy/permissions').Scope} Scope */
/** @typedef {{ userId: string, tenantId: string }} AuthContext */
/** @typedef {{ ip?: string, userAgent?: string, requestId?: string }} RequestMeta */
/** @typedef {{ permissions: Record<string, Scope[] | null | undefined>, isOwner: boolean }} Access */
/** @typedef {import('knex').Knex.Transaction} Trx */

const personNotFound = () => new AppError('NOT_FOUND', 404, 'This person was not found.');
const targetNotFound = () => new AppError('NOT_FOUND', 404, 'This target was not found.');
const forbidden = (msg = 'You do not have permission to do this.') =>
  new AppError('FORBIDDEN', 403, msg);
const versionConflict = () =>
  new AppError('VERSION_CONFLICT', 409, 'Someone else changed this target. Reload and try again.');

/** Amount text with 2 decimals (from numeric(18,2) or toFixed(2)) to integer cents. @param {string} v */
const cents = (v) => {
  const [whole, frac = ''] = v.split('.');
  const abs = BigInt(whole.replace('-', '') + frac.padEnd(2, '0').slice(0, 2));
  return whole.startsWith('-') ? -abs : abs;
};
/** @param {bigint} c */
const fromCents = (c) => {
  const neg = c < 0n;
  const s = (neg ? -c : c).toString().padStart(3, '0');
  return `${neg ? '-' : ''}${s.slice(0, -2)}.${s.slice(-2)}`;
};

/** Same as the access module: owner, or every scoped permission covers the whole company. @param {Access} a */
const hasCompanyWideAccess = (a) =>
  a.isOwner ||
  Object.values(a.permissions).every((v) => v === null || v === undefined || v.includes('all'));

/** @param {any} t */
const publicTarget = (t) => ({
  id: t.id,
  userId: t.user_id,
  amount: t.amount,
  currency: t.currency,
  periodKind: t.period_kind,
  periodStart: t.period_start,
  periodEnd: t.period_end,
  notes: t.notes,
  version: t.version,
  setBy: t.set_by,
  setByName: t.set_by_name ?? null,
});

/** Friendly answer when a concurrent request saved the same period first. @param {any} err */
function mapDbError(err) {
  if (err?.code === '23505' && err.constraint === 'sales_targets_one_per_period_key') {
    return versionConflict();
  }
  return err;
}

/** @param {{ db: import('knex').Knex, accessService: import('../access/service.js').AccessService }} deps */
export function createTargetService({ db, accessService }) {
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

  /** @param {Trx} trx @param {AuthContext} auth @param {Scope[] | null | undefined} scopes @param {string} userId */
  const covers = async (trx, auth, scopes, userId) => {
    if (!scopes?.length) return false;
    const ids = await accessService.visibleUserIds(trx, auth, scopes);
    return ids === null || ids.includes(userId);
  };

  /**
   * The person whose target the user wants to change: visible (404), inside the manage scope (403), not
   * the user themselves unless their access is company-wide (403).
   * @param {Trx} trx @param {AuthContext} auth @param {Access} access @param {string} userId
   */
  async function manageablePerson(trx, auth, access, userId) {
    const person = await repo.getUser(trx, userId);
    if (!person || !(await covers(trx, auth, access.permissions['sales.target.view'], userId))) {
      throw personNotFound();
    }
    if (!(await covers(trx, auth, access.permissions['sales.target.manage'], userId))) {
      throw forbidden('You can only set targets for people in your team.');
    }
    if (userId === auth.userId && !hasCompanyWideAccess(access)) {
      throw forbidden('You cannot set your own target. Ask your manager.');
    }
    return person;
  }

  /**
   * Visible active people with their target for exactly this period, achievement and progress.
   * @param {Trx} trx @param {AuthContext} auth @param {Scope[]} scopes
   * @param {{ periodStart: string, periodEnd: string }} q
   */
  async function board(trx, auth, scopes, q) {
    const visible = await accessService.visibleUserIds(trx, auth, scopes);
    const people = await repo.listActivePeople(trx, visible);
    const ids = people.map((p) => p.id);
    // One connection per transaction, so the queries run one after another.
    const targets = ids.length ? await repo.listTargets(trx, ids, q.periodStart, q.periodEnd) : [];
    const currency = await repo.getBaseCurrency(trx);
    const achieved = await repo.achievedByPerson(
      trx,
      ids,
      COUNTED_ORDER_STATUSES,
      q.periodStart,
      q.periodEnd,
      currency ?? 'PKR',
    );
    const today = await repo.todayInKarachi(trx);
    const targetOf = new Map(targets.map((t) => [t.user_id, t]));
    // Sum of the direct reports' targets (only people the user can see).
    /** @type {Map<string, bigint>} */
    const reportsTotal = new Map();
    for (const p of people) {
      const t = targetOf.get(p.id);
      if (!t || !p.reports_to) continue;
      reportsTotal.set(p.reports_to, (reportsTotal.get(p.reports_to) ?? 0n) + cents(t.amount));
    }
    const rows = people.map((p) => {
      const t = targetOf.get(p.id);
      const got = achieved.get(p.id) ?? '0.00';
      const split = reportsTotal.get(p.id);
      // A person without a target of their own counts as 0, so an unsplit gap still shows.
      const own = t ? cents(t.amount) : 0n;
      const splitWarning =
        split !== undefined && split !== own
          ? { reportsTotal: fromCents(split), difference: fromCents(split - own) }
          : null;
      return {
        userId: p.id,
        fullName: p.full_name,
        reportsToId: p.reports_to,
        levelName: p.level_name ?? null,
        target: t ? publicTarget(t) : null,
        achieved: got,
        progress: t
          ? targetProgress({
              target: t.amount,
              achieved: got,
              periodStart: q.periodStart,
              periodEnd: q.periodEnd,
              today,
            })
          : null,
        splitWarning,
      };
    });
    return { currency: currency ?? 'PKR', today, people: rows };
  }

  return {
    /**
     * @param {AuthContext} auth @param {Scope[]} scopes
     * @param {{ periodStart: string, periodEnd: string }} q
     */
    list: (auth, scopes, q) => inTenant(auth, (trx) => board(trx, auth, scopes, q)),

    dashboard: (auth, scopes, asOf) =>
      inTenant(auth, async (trx) =>
        repo.activeDashboardTargets(
          trx,
          await accessService.visibleUserIds(trx, auth, scopes),
          asOf,
          COUNTED_ORDER_STATUSES,
        ),
      ),

    /**
     * Visible people with a target for the period, best percent first (no percent last), then achieved.
     * @param {AuthContext} auth @param {Scope[]} scopes
     * @param {{ periodStart: string, periodEnd: string }} q
     */
    leaderboard: (auth, scopes, q) =>
      inTenant(auth, async (trx) => {
        const { currency, today, people } = await board(trx, auth, scopes, q);
        const withTarget = people.filter((p) => p.target && p.progress);
        const percentCents = (/** @type {(typeof people)[number]} */ p) =>
          (p.progress?.percent ?? null) === null ? null : cents(p.progress.percent);
        withTarget.sort((a, b) => {
          const pa = percentCents(a);
          const pb = percentCents(b);
          if (pa !== pb) {
            if (pa === null) return 1;
            if (pb === null) return -1;
            return pb > pa ? 1 : -1;
          }
          const aa = cents(a.achieved);
          const ab = cents(b.achieved);
          if (aa !== ab) return ab > aa ? 1 : -1;
          return a.fullName.localeCompare(b.fullName);
        });
        return {
          currency,
          today,
          people: withTarget.map((p, i) => ({
            rank: i + 1,
            userId: p.userId,
            fullName: p.fullName,
            levelName: p.levelName,
            target: p.target?.amount,
            achieved: p.achieved,
            percent: p.progress?.percent ?? null,
          })),
        };
      }),

    /**
     * Creates the person's target for this exact period, or updates it.
     * @param {AuthContext} auth @param {Access} access
     * @param {import('zod').infer<typeof import('@salesnergy/shared').setTargetSchema>} input
     * @param {RequestMeta} meta
     */
    set: (auth, access, input, meta) =>
      inTenant(auth, async (trx) => {
        const person = await manageablePerson(trx, auth, access, input.userId);
        if (person.status !== 'active') {
          throw new AppError('INVALID_PERSON', 400, 'Targets can only be set for active people.');
        }
        const existing = await repo.lockTargetForPeriod(
          trx,
          input.userId,
          input.periodStart,
          input.periodEnd,
        );
        let id;
        if (existing) {
          if (input.version !== undefined && input.version !== existing.version) {
            throw versionConflict();
          }
          const changed = await repo.updateTarget(trx, existing.id, existing.version, {
            period_kind: input.periodKind,
            amount: input.amount,
            notes: input.notes,
            set_by: auth.userId,
          });
          if (!changed) throw versionConflict();
          id = existing.id;
        } else {
          // A version means the client edited a target that has since been removed.
          if (input.version !== undefined) throw versionConflict();
          const currency = (await repo.getBaseCurrency(trx)) ?? 'PKR';
          id = await repo.insertTarget(trx, {
            tenant_id: auth.tenantId,
            user_id: input.userId,
            period_kind: input.periodKind,
            period_start: input.periodStart,
            period_end: input.periodEnd,
            amount: input.amount,
            currency,
            notes: input.notes,
            set_by: auth.userId,
          });
        }
        const saved = await repo.getTarget(trx, id);
        await recordAudit(trx, auth.tenantId, {
          action: 'target.set',
          actorUserId: auth.userId,
          entityType: 'sales_target',
          entityId: id,
          oldValues: existing ? { amount: existing.amount } : undefined,
          newValues: {
            userId: input.userId,
            periodKind: input.periodKind,
            periodStart: input.periodStart,
            periodEnd: input.periodEnd,
            amount: saved.amount,
          },
          meta,
        });
        return publicTarget(saved);
      }),

    /** @param {AuthContext} auth @param {Access} access @param {string} id @param {RequestMeta} meta */
    remove: (auth, access, id, meta) =>
      inTenant(auth, async (trx) => {
        const locked = await repo.lockTarget(trx, id);
        if (!locked) throw targetNotFound();
        try {
          await manageablePerson(trx, auth, access, locked.user_id);
        } catch (err) {
          if (err instanceof AppError && err.status === 404) throw targetNotFound();
          throw err;
        }
        await repo.deleteTarget(trx, id);
        await recordAudit(trx, auth.tenantId, {
          action: 'target.deleted',
          actorUserId: auth.userId,
          entityType: 'sales_target',
          entityId: id,
          oldValues: {
            userId: locked.user_id,
            periodStart: locked.period_start,
            periodEnd: locked.period_end,
            amount: locked.amount,
          },
          meta,
        });
      }),
  };
}
