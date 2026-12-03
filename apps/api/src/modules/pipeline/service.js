// @ts-check
// Pipeline stages and the deal timeline: activities and linked files (goal 14).
// Contract: docs/planning/goal-14-plan.md. Rules:
// - Deal scope always comes from deals/access.js: outside the view scope a deal is 404, inside view but
//   outside manage it is 403.
// - Stages are never deleted: a stage left out of the list becomes inactive. A stage with open deals
//   cannot be removed, and a stage with any deals cannot change kind (deal status follows the kind).
// - System entries (created, stage_changed, owner_changed, file) cannot be changed or deleted; people
//   delete only their own notes, calls, meetings and tasks.
import { runInTenantContext, withTenant } from '@salesnergy/db';
import { can } from '@salesnergy/permissions';
import { AppError } from '../../lib/errors.js';
import { recordAudit } from '../audit/service.js';
import { createDealAccess, forbidden } from '../deals/access.js';
import * as repo from './repository.js';

/** @typedef {{ userId: string, tenantId: string }} AuthContext */
/** @typedef {{ ip?: string, userAgent?: string, requestId?: string }} RequestMeta */
/** @typedef {Record<string, string[] | null>} Permissions */
/** @typedef {import('knex').Knex.Transaction} Trx */

const USER_TYPES = new Set(['note', 'call', 'meeting', 'task']);

const activityNotFound = () =>
  new AppError('NOT_FOUND', 404, 'This entry was not found on the deal.');
const fileNotFound = () => new AppError('NOT_FOUND', 404, 'This file was not found.');
const fileAlreadyLinked = () =>
  new AppError('FILE_ALREADY_LINKED', 409, 'This file is already added to a deal.');

/** @param {any} err */
function mapDbError(err) {
  if (err?.code === '23505' && err.constraint === 'deal_activities_file_key') {
    return fileAlreadyLinked();
  }
  if (err?.code === '23505' && String(err.constraint).startsWith('pipeline_stages_one_')) {
    return new AppError('CONFLICT', 409, 'Someone else changed the stages. Reload and try again.');
  }
  return err;
}

/** @param {any} s */
const publicStage = (s) => ({
  id: s.id,
  name: s.name,
  position: s.position,
  kind: s.kind,
  probability: s.probability,
  isActive: s.is_active,
  dealCount: Number(s.deal_count ?? 0),
});

/** @param {any} a */
const publicActivity = (a) => ({
  id: a.id,
  type: a.type,
  body: a.body,
  dueAt: a.due_at,
  doneAt: a.done_at,
  file: a.file_id
    ? {
        id: a.file_id,
        originalName: a.file_original_name,
        sizeBytes: Number(a.file_size_bytes),
        mimeType: a.file_mime_type,
      }
    : null,
  meta: a.meta ?? {},
  createdBy: a.created_by,
  createdByName: a.created_by_name ?? null,
  createdAt: a.created_at,
});

/** Stage list for the audit log. @param {any[]} stages */
const auditStages = (stages) =>
  stages.map((s) => ({ id: s.id, name: s.name, kind: s.kind, probability: s.probability }));

/**
 * @param {{
 *   db: import('knex').Knex,
 *   accessService: import('../access/service.js').AccessService,
 * }} deps
 */
export function createPipelineService({ db, accessService }) {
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
   * Stages with the number of open deals the user can see.
   * @param {Trx} trx @param {AuthContext} auth @param {Permissions} perms @param {boolean} includeInactive
   */
  async function stagesFor(trx, auth, perms, includeInactive) {
    const scopes = perms['crm.deal.view'];
    const ownerIds = scopes?.length ? await access.visibleOwnerIds(trx, auth, scopes) : [];
    return (await repo.listStages(trx, { includeInactive, ownerIds })).map(publicStage);
  }

  /** @param {Trx} trx @param {string} id */
  const loadActivity = async (trx, id) => publicActivity(await repo.getActivityDetails(trx, id));

  return {
    /** @param {AuthContext} auth @param {Permissions} perms @param {{ all: boolean }} q */
    listStages: (auth, perms, q) => {
      if (q.all && !can(perms, 'crm.pipeline.manage')) throw forbidden();
      return inTenant(auth, (trx) => stagesFor(trx, auth, perms, q.all));
    },

    /**
     * Replaces the ordered stage list.
     * @param {AuthContext} auth @param {Permissions} perms
     * @param {import('zod').infer<typeof import('@salesnergy/shared').pipelineStagesSchema>} input
     * @param {RequestMeta} meta
     */
    replaceStages: (auth, perms, input, meta) =>
      inTenant(auth, async (trx) => {
        const existing = await repo.lockStages(trx);
        const byId = new Map(existing.map((s) => [s.id, s]));
        const keptIds = input.stages.flatMap((s) => (s.id ? [s.id] : []));
        if (new Set(keptIds).size !== keptIds.length) {
          throw new AppError('VALIDATION_FAILED', 400, 'Each stage can appear only once.');
        }
        if (keptIds.some((id) => !byId.has(id))) {
          throw new AppError('NOT_FOUND', 404, 'This stage was not found.');
        }

        const kept = new Set(keptIds);
        const removed = existing.filter((s) => s.is_active && !kept.has(s.id));
        const kindChanged = input.stages.flatMap((s) =>
          s.id && byId.get(s.id).kind !== s.kind ? [byId.get(s.id)] : [],
        );
        const counts = await repo.dealCountsByStage(trx, [
          ...removed.map((s) => s.id),
          ...kindChanged.map((s) => s.id),
        ]);
        const inUse =
          removed.find((s) => counts.get(s.id)?.open) ??
          kindChanged.find((s) => counts.get(s.id)?.total);
        if (inUse) {
          throw new AppError(
            'STAGE_IN_USE',
            409,
            `The stage "${inUse.name}" still has deals. Move them to another stage first.`,
            { stageId: inUse.id, stageName: inUse.name },
          );
        }

        // Only one active Won and one active Lost stage may exist at any moment, so stages that leave or
        // change kind are made inactive first; the kept ones are then written back in their new order.
        await repo.deactivateStages(trx, [
          ...removed.map((s) => s.id),
          ...kindChanged.filter((s) => s.is_active).map((s) => s.id),
        ]);
        for (const [i, s] of input.stages.entries()) {
          const values = {
            name: s.name,
            kind: s.kind,
            probability: s.probability,
            position: i + 1,
          };
          if (s.id) await repo.updateStage(trx, s.id, values);
          else await repo.insertStage(trx, { tenant_id: auth.tenantId, ...values });
        }

        const result = await stagesFor(trx, auth, perms, false);
        await recordAudit(trx, auth.tenantId, {
          action: 'pipeline.stages_updated',
          actorUserId: auth.userId,
          entityType: 'pipeline',
          entityId: auth.tenantId,
          oldValues: { stages: auditStages(existing.filter((s) => s.is_active)) },
          newValues: { stages: auditStages(result) },
          meta,
        });
        return result;
      }),

    /** @param {AuthContext} auth @param {Permissions} perms @param {string} dealId */
    listActivities: (auth, perms, dealId) =>
      inTenant(auth, async (trx) => {
        await access.visibleDeal(trx, auth, perms, dealId);
        return (await repo.listActivities(trx, dealId)).map(publicActivity);
      }),

    /**
     * @param {AuthContext} auth @param {Permissions} perms @param {string} dealId
     * @param {import('zod').infer<typeof import('@salesnergy/shared').createActivitySchema>} input
     */
    addActivity: (auth, perms, dealId, input) =>
      inTenant(auth, async (trx) => {
        await access.writableDeal(trx, auth, perms, dealId);
        const id = await repo.insertActivity(trx, {
          tenant_id: auth.tenantId,
          deal_id: dealId,
          type: input.type,
          body: input.body,
          due_at: input.type === 'task' ? (input.dueAt ?? null) : null,
          created_by: auth.userId,
        });
        return loadActivity(trx, id);
      }),

    /**
     * Marks a task done or not done.
     * @param {AuthContext} auth @param {Permissions} perms @param {string} dealId @param {string} id
     * @param {{ done: boolean }} input
     */
    updateActivity: (auth, perms, dealId, id, input) =>
      inTenant(auth, async (trx) => {
        await access.writableDeal(trx, auth, perms, dealId);
        const a = await repo.lockActivity(trx, dealId, id);
        if (!a) throw activityNotFound();
        if (a.type !== 'task') {
          throw new AppError('NOT_A_TASK', 409, 'Only tasks can be marked done.');
        }
        await repo.setActivityDone(trx, id, input.done);
        return loadActivity(trx, id);
      }),

    /**
     * @param {AuthContext} auth @param {Permissions} perms @param {string} dealId @param {string} id
     * @param {RequestMeta} meta
     */
    deleteActivity: (auth, perms, dealId, id, meta) =>
      inTenant(auth, async (trx) => {
        await access.writableDeal(trx, auth, perms, dealId);
        const a = await repo.lockActivity(trx, dealId, id);
        if (!a) throw activityNotFound();
        if (!USER_TYPES.has(a.type)) {
          throw new AppError(
            'SYSTEM_ENTRY',
            409,
            'This entry is part of the deal history and cannot be deleted.',
          );
        }
        if (a.created_by !== auth.userId) throw forbidden('You can only delete your own entries.');
        await repo.deleteActivity(trx, id);
        await recordAudit(trx, auth.tenantId, {
          action: 'deal.activity_deleted',
          actorUserId: auth.userId,
          entityType: 'deal_activity',
          entityId: id,
          oldValues: {
            dealId,
            type: a.type,
            body: a.body,
            dueAt: a.due_at,
            doneAt: a.done_at,
            createdAt: a.created_at,
          },
          meta,
        });
      }),

    /**
     * Links a file the user uploaded (files API) to the deal as a 'file' timeline entry.
     * @param {AuthContext} auth @param {Permissions} perms @param {string} dealId @param {string} fileId
     */
    linkFile: (auth, perms, dealId, fileId) =>
      inTenant(auth, async (trx) => {
        await access.writableDeal(trx, auth, perms, dealId);
        const file = await repo.lockFile(trx, fileId);
        if (!file || file.deleted_at) throw fileNotFound();
        if (file.user_id !== auth.userId) {
          throw forbidden('You can only add files you uploaded yourself.');
        }
        // A file uploaded for another record cannot be moved onto this deal.
        if (file.module !== null && !(file.module === 'deal' && file.record_id === dealId)) {
          throw new AppError(
            'FILE_BELONGS_ELSEWHERE',
            409,
            'This file belongs to something else. Upload it again for this deal.',
          );
        }
        if (await repo.fileIsLinked(trx, fileId)) throw fileAlreadyLinked();
        const id = await repo.insertActivity(trx, {
          tenant_id: auth.tenantId,
          deal_id: dealId,
          type: 'file',
          file_id: fileId,
          created_by: auth.userId,
        });
        await repo.tagFileForDeal(trx, fileId, dealId);
        await recordAudit(trx, auth.tenantId, {
          action: 'deal.file_linked',
          actorUserId: auth.userId,
          entityType: 'deal',
          entityId: dealId,
          newValues: { fileId },
        });
        return loadActivity(trx, id);
      }),
  };
}
