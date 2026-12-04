// @ts-check
// Deals (goal 14): list, board, add, change, give to another person and move between stages.
// Contract: docs/planning/goal-14-plan.md. Rules:
// - Data scope follows the deal's owner (access.js decides every case: 404 outside view, 403 outside manage).
// - A deal is only made for a customer the user can see and that is not archived; the contact must be theirs.
// - Status follows the stage kind. Lost needs a reason. Every change bumps the version, writes the audit
//   log and, for creation, owner and stage changes, a timeline entry.
// - Money stays text from the request to the database and back.
import { runInTenantContext, withTenant } from '@salesnergy/db';
import { AppError } from '../../lib/errors.js';
import { recordAudit } from '../audit/service.js';
import { dealHasAcceptedQuotation } from '../quotations/service.js';
import { createDealAccess, forbidden } from './access.js';
import * as repo from './repository.js';

/** @typedef {{ userId: string, tenantId: string }} AuthContext */
/** @typedef {{ ip?: string, userAgent?: string, requestId?: string }} RequestMeta */
/** @typedef {Record<string, string[] | null>} Permissions */
/** @typedef {import('knex').Knex.Transaction} Trx */
/** @typedef {import('zod').infer<typeof import('@salesnergy/shared').createDealSchema>} CreateDealInput */
/** @typedef {import('zod').infer<typeof import('@salesnergy/shared').updateDealSchema>} UpdateDealInput */
/** @typedef {import('zod').infer<typeof import('@salesnergy/shared').moveDealStageSchema>} MoveStageInput */

const versionConflict = () =>
  new AppError('VERSION_CONFLICT', 409, 'Someone else changed this deal. Reload it and try again.');
const invalidOwner = () =>
  new AppError('INVALID_OWNER', 400, 'Choose an active person as the owner.');
const invalidStage = (msg = 'Choose an active stage of your pipeline.') =>
  new AppError('INVALID_STAGE', 400, msg);

/** Deal fields the edit form may change, mapped to columns. */
const FIELD_COLUMNS = /** @type {const} */ ({
  title: 'title',
  contactId: 'contact_id',
  value: 'value',
  currency: 'currency',
  expectedCloseDate: 'expected_close_date',
  probability: 'probability',
  source: 'source',
  notes: 'notes',
});

/** Same amount written differently ("100" and "100.00")? Compared as text, never as floats. @param {unknown} v */
const moneyKey = (v) => {
  if (v === null || v === undefined) return null;
  const [int, frac = ''] = String(v).split('.');
  return `${int.replace(/^0+(?=\d)/, '')}.${frac.replace(/0+$/, '')}`;
};

/** @param {any} d */
const publicDeal = (d) => ({
  id: d.id,
  title: d.title,
  customerId: d.customer_id,
  customerName: d.customer_name,
  contactId: d.contact_id,
  contactName: d.contact_name ?? null,
  ownerId: d.owner_id,
  ownerName: d.owner_name,
  stageId: d.stage_id,
  stageName: d.stage_name,
  status: d.status,
  value: d.value ?? null,
  currency: typeof d.currency === 'string' ? d.currency.trim() : d.currency,
  expectedCloseDate: d.expected_close_date ?? null,
  probability: d.probability,
  source: d.source,
  notes: d.notes,
  lostReason: d.lost_reason,
  closedAt: d.closed_at,
  stageChangedAt: d.stage_changed_at,
  createdAt: d.created_at,
  updatedAt: d.updated_at,
  version: d.version,
});

/** @param {any} s @param {number} dealCount */
const publicStage = (s, dealCount) => ({
  id: s.id,
  name: s.name,
  position: s.position,
  kind: s.kind,
  probability: s.probability,
  isActive: s.is_active,
  dealCount,
});

/** Friendly answers for constraints a concurrent request hit first. @param {any} err */
function mapDbError(err) {
  if (err?.code === '23503') {
    if (err.constraint === 'deals_owner_fkey') return invalidOwner();
    if (err.constraint === 'deals_stage_fkey') return invalidStage();
    if (err.constraint === 'deals_customer_fkey') {
      return new AppError('NOT_FOUND', 404, 'This customer was not found.');
    }
  }
  if (err?.code === '23505') return new AppError('CONFLICT', 409, 'This record already exists.');
  return err;
}

/**
 * @param {{
 *   db: import('knex').Knex,
 *   accessService: import('../access/service.js').AccessService,
 * }} deps
 */
export function createDealService({ db, accessService }) {
  const access = createDealAccess({ accessService });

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
   * The person a deal may be given to: an active member of the company inside the assign scope.
   * @param {Trx} trx @param {AuthContext} auth @param {Permissions} perms @param {string} ownerId
   */
  async function assignableOwner(trx, auth, perms, ownerId) {
    const assign = perms['crm.deal.assign'];
    if (!assign?.length) throw forbidden('You cannot give deals to other people.');
    const user = await repo.getActiveUser(trx, ownerId);
    if (!user) throw invalidOwner();
    if (!(await access.covers(trx, auth, assign, ownerId))) {
      throw forbidden('You can only give deals to people in your team.');
    }
    return user;
  }

  /** @param {Trx} trx @param {AuthContext} auth @param {Permissions} perms @param {string} customerId */
  async function usableCustomer(trx, auth, perms, customerId) {
    const customer = await access.visibleCustomer(trx, auth, perms, customerId);
    if (customer.status === 'archived') {
      throw new AppError('CUSTOMER_ARCHIVED', 409, 'This customer is archived. Restore it first.');
    }
    return customer;
  }

  /** @param {Trx} trx @param {string} id */
  const loadPublic = async (trx, id) => publicDeal(await repo.getDeal(trx, id));

  return {
    deskDeals: (auth, perms, filters) =>
      inTenant(auth, async (trx) => {
        const scopes = perms['crm.deal.view'];
        if (!scopes?.length) return [];
        const ownerIds = await access.visibleOwnerIds(trx, auth, scopes);
        return repo.deskDeals(trx, ownerIds, filters);
      }),

    /**
     * @param {AuthContext} auth @param {Permissions} perms
     * @param {import('zod').infer<typeof import('@salesnergy/shared').dealListQuerySchema>} q
     */
    list: (auth, perms, q) =>
      inTenant(auth, async (trx) => {
        const ownerIds = await access.visibleOwnerIds(
          trx,
          auth,
          /** @type {string[]} */ (perms['crm.deal.view']),
        );
        const { rows, total } = await repo.listDeals(trx, { ...q, ownerIds });
        return {
          data: rows.map(publicDeal),
          page: { page: q.page, pageSize: q.pageSize, total },
        };
      }),

    /**
     * One column per active stage: open deals in open stages, deals closed in the last 30 days in Won/Lost.
     * @param {AuthContext} auth @param {Permissions} perms
     * @param {import('zod').infer<typeof import('@salesnergy/shared').dealBoardQuerySchema>} q
     */
    board: (auth, perms, q) =>
      inTenant(auth, async (trx) => {
        const ownerIds = await access.visibleOwnerIds(
          trx,
          auth,
          /** @type {string[]} */ (perms['crm.deal.view']),
        );
        const stages = await repo.listActiveStages(trx);
        const { deals, counts, totals } = await repo.boardData(trx, { ...q, ownerIds });
        return stages.map((s) => {
          const count = Number(counts.find((c) => c.stage_id === s.id)?.n ?? 0);
          return {
            stage: publicStage(s, count),
            deals: deals.filter((d) => d.stage_id === s.id).map(publicDeal),
            count,
            totals: totals
              .filter((x) => x.stage_id === s.id)
              .map((x) => ({ currency: String(x.currency).trim(), amount: x.amount })),
          };
        });
      }),

    /** @param {AuthContext} auth @param {Permissions} perms @param {string} id */
    get: (auth, perms, id) =>
      inTenant(auth, async (trx) => {
        await access.visibleDeal(trx, auth, perms, id);
        return loadPublic(trx, id);
      }),

    /**
     * @param {AuthContext} auth @param {Permissions} perms @param {CreateDealInput} input
     * @param {RequestMeta} meta
     */
    create: (auth, perms, input, meta) =>
      inTenant(auth, async (trx) => {
        await usableCustomer(trx, auth, perms, input.customerId);
        await access.checkContact(trx, input.customerId, input.contactId);
        const ownerId = input.ownerId ?? auth.userId;
        if (ownerId !== auth.userId) await assignableOwner(trx, auth, perms, ownerId);
        const stage = input.stageId
          ? await repo.getActiveStage(trx, input.stageId)
          : await repo.firstOpenStage(trx);
        if (!stage) throw invalidStage();
        // Won and Lost are reached by moving a deal, so the reason and closing date are recorded there.
        if (stage.kind !== 'open') {
          throw invalidStage('New deals start in an open stage. Move them to Won or Lost later.');
        }
        const id = await repo.insertDeal(trx, {
          tenant_id: auth.tenantId,
          title: input.title,
          customer_id: input.customerId,
          contact_id: input.contactId ?? null,
          owner_id: ownerId,
          stage_id: stage.id,
          status: 'open',
          value: input.value ?? null,
          currency: input.currency,
          expected_close_date: input.expectedCloseDate ?? null,
          probability: input.probability ?? stage.probability,
          source: input.source ?? null,
          notes: input.notes ?? null,
          created_by: auth.userId,
        });
        await repo.insertActivity(trx, {
          tenantId: auth.tenantId,
          dealId: id,
          type: 'created',
          meta: { stageId: stage.id, stageName: stage.name },
          createdBy: auth.userId,
        });
        await recordAudit(trx, auth.tenantId, {
          action: 'deal.created',
          actorUserId: auth.userId,
          entityType: 'deal',
          entityId: id,
          newValues: {
            title: input.title,
            customerId: input.customerId,
            ownerId,
            stageId: stage.id,
            value: input.value ?? null,
            currency: input.currency,
          },
          meta,
        });
        return loadPublic(trx, id);
      }),

    /**
     * @param {AuthContext} auth @param {Permissions} perms @param {string} id
     * @param {UpdateDealInput} input @param {RequestMeta} meta
     */
    update: (auth, perms, id, input, meta) =>
      inTenant(auth, async (trx) => {
        const locked = await access.writableDeal(trx, auth, perms, id);
        if (locked.version !== input.version) throw versionConflict();
        const current = await repo.getDeal(trx, id);
        /** @type {Record<string, unknown>} */
        const patch = {};
        /** @type {Record<string, unknown>} */
        const oldValues = {};
        /** @type {Record<string, unknown>} */
        const newValues = {};
        for (const [field, col] of Object.entries(FIELD_COLUMNS)) {
          const value = /** @type {any} */ (input)[field];
          if (value === undefined) continue;
          const old = field === 'currency' ? String(current[col]).trim() : current[col];
          const same = field === 'value' ? moneyKey(value) === moneyKey(old) : value === old;
          if (same) continue;
          patch[col] = value;
          oldValues[field] = old;
          newValues[field] = value;
        }
        if (Object.keys(patch).length === 0) return publicDeal(current);
        if ('contact_id' in patch) {
          await access.checkContact(trx, locked.customer_id, /** @type {any} */ (patch.contact_id));
        }
        if (!(await repo.updateDeal(trx, id, input.version, patch))) throw versionConflict();
        await recordAudit(trx, auth.tenantId, {
          action: 'deal.updated',
          actorUserId: auth.userId,
          entityType: 'deal',
          entityId: id,
          oldValues,
          newValues,
          meta,
        });
        return loadPublic(trx, id);
      }),

    /**
     * Gives the deal to another person. The deal and the new owner must both be in the assign scope.
     * @param {AuthContext} auth @param {Permissions} perms @param {string} id @param {string} ownerId
     * @param {RequestMeta} meta
     */
    changeOwner: (auth, perms, id, ownerId, meta) =>
      inTenant(auth, async (trx) => {
        await access.visibleDeal(trx, auth, perms, id);
        const locked = await repo.lockDeal(trx, id);
        if (!(await access.covers(trx, auth, perms['crm.deal.assign'], locked.owner_id))) {
          throw forbidden('You can only give away deals of people in your team.');
        }
        const newOwner = await assignableOwner(trx, auth, perms, ownerId);
        if (locked.owner_id === ownerId) return loadPublic(trx, id);
        const before = await repo.getDeal(trx, id);
        await repo.updateDeal(trx, id, locked.version, { owner_id: ownerId });
        await repo.insertActivity(trx, {
          tenantId: auth.tenantId,
          dealId: id,
          type: 'owner_changed',
          meta: {
            fromOwnerId: locked.owner_id,
            fromOwnerName: before.owner_name,
            toOwnerId: ownerId,
            toOwnerName: newOwner.full_name,
          },
          createdBy: auth.userId,
        });
        await recordAudit(trx, auth.tenantId, {
          action: 'deal.owner_changed',
          actorUserId: auth.userId,
          entityType: 'deal',
          entityId: id,
          oldValues: { ownerId: locked.owner_id },
          newValues: { ownerId },
          meta,
        });
        return loadPublic(trx, id);
      }),

    /**
     * Moves the deal to another stage. Status follows the stage kind; Lost needs a reason; moving back to
     * an open stage reopens the deal. Probability becomes the stage's probability.
     * @param {AuthContext} auth @param {Permissions} perms @param {string} id @param {MoveStageInput} input
     * @param {RequestMeta} meta
     */
    moveStage: (auth, perms, id, input, meta) =>
      inTenant(auth, async (trx) => {
        const locked = await access.writableDeal(trx, auth, perms, id);
        if (locked.version !== input.version) throw versionConflict();
        const target = await repo.getActiveStage(trx, input.stageId);
        if (!target) throw invalidStage();
        if (target.id === locked.stage_id) return loadPublic(trx, id);
        // Won needs a final quotation (goal 15 decision 10).
        if (target.kind === 'won' && !(await dealHasAcceptedQuotation(trx, id))) {
          throw new AppError(
            'FINAL_QUOTATION_REQUIRED',
            409,
            'A deal can only be won when the customer has accepted a quotation. Record the acceptance on the quotation first.',
          );
        }
        if (target.kind === 'lost' && !input.lostReason) {
          throw new AppError('LOST_REASON_REQUIRED', 400, 'Say briefly why the deal was lost.');
        }
        const before = await repo.getDeal(trx, id);
        const closing = target.kind !== 'open';
        /** @type {Record<string, unknown>} */
        const patch = {
          stage_id: target.id,
          status: target.kind,
          probability: target.probability,
          stage_changed_at: trx.fn.now(),
          lost_reason: target.kind === 'lost' ? input.lostReason : null,
          closed_at: closing ? trx.fn.now() : null,
        };
        if (!(await repo.updateDeal(trx, id, input.version, patch))) throw versionConflict();
        /** @type {Record<string, unknown>} */
        const activityMeta = {
          fromStageId: before.stage_id,
          fromStageName: before.stage_name,
          toStageId: target.id,
          toStageName: target.name,
        };
        if (target.kind === 'lost') activityMeta.lostReason = input.lostReason;
        await repo.insertActivity(trx, {
          tenantId: auth.tenantId,
          dealId: id,
          type: 'stage_changed',
          meta: activityMeta,
          createdBy: auth.userId,
        });
        await recordAudit(trx, auth.tenantId, {
          action: 'deal.stage_changed',
          actorUserId: auth.userId,
          entityType: 'deal',
          entityId: id,
          oldValues: { stageId: before.stage_id, status: before.status },
          newValues: {
            stageId: target.id,
            status: target.kind,
            ...(target.kind === 'lost' ? { lostReason: input.lostReason } : {}),
          },
          meta,
        });
        return loadPublic(trx, id);
      }),
  };
}

/** @typedef {ReturnType<typeof createDealService>} DealService */
