import { runInTenantContext, withTenant } from '@salesnergy/db';
import { AppError } from '../../lib/errors.js';
import { recordAudit } from '../audit/service.js';
import * as repo from './repository.js';
import { isCompanyEntry } from './permissions.js';

const publicEntry = (row) => ({
  id: row.id,
  kind: row.kind,
  title: row.title,
  body: row.body,
  day: row.day,
  reminderDay: row.reminder_day,
  priority: row.priority,
  done: row.done,
  version: row.version,
  createdAt: row.created_at,
});

export function createDeskService({ db, deals }) {
  const inTenant = (auth, fn) => runInTenantContext(auth, () => withTenant(db, fn));
  const attachDeals = async (auth, perms, rows) => {
    const ids = [...new Set(rows.map((row) => row.deal_id).filter(Boolean))];
    const visible = new Map(
      ids.length
        ? (await deals.deskDeals(auth, perms, { ids })).map((deal) => [deal.id, deal])
        : [],
    );
    return rows.map((row) => ({ ...publicEntry(row), deal: visible.get(row.deal_id) ?? null }));
  };

  return {
    timezone: (auth) => inTenant(auth, (trx) => repo.companyTimezone(trx, auth.tenantId)),
    async list(auth, perms, kind, query) {
      const rows = await inTenant(auth, (trx) => repo.listEntries(trx, auth, kind, query));
      return {
        entries: await attachDeals(auth, perms, rows.slice(0, 50)),
        hasMore: rows.length > 50,
      };
    },
    async calendar(auth, perms, features, range) {
      const kinds = ['events', 'holidays'];
      if (features.deskTasks === true) kinds.push('tasks');
      const [entries, overlays] = await Promise.all([
        inTenant(auth, (trx) => repo.calendarEntries(trx, auth, kinds, range)),
        features.sales === true ? deals.deskDeals(auth, perms, range) : [],
      ]);
      return {
        entries: entries.slice(0, 500).map(publicEntry),
        deals: overlays.slice(0, 500),
        truncated: entries.length > 500 || overlays.length > 500,
      };
    },
    async save(auth, perms, kind, input, { id, version, remove, meta }) {
      const linked = input?.dealId
        ? await deals.deskDeals(auth, perms, { ids: [input.dealId] })
        : [];
      if (input?.dealId && !linked.length) throw new AppError('NOT_FOUND', 404, 'Deal not found.');
      return inTenant(auth, async (trx) => {
        const previous = id && (await repo.lockEntry(trx, auth, kind, id));
        if (id && !previous) throw new AppError('NOT_FOUND', 404, 'Item not found.');
        if (previous && previous.version !== version) {
          throw new AppError(
            'VERSION_CONFLICT',
            409,
            'This item changed. Reload it and try again.',
          );
        }
        const values = remove
          ? { deleted_at: trx.fn.now() }
          : {
              title: input.title,
              body: input.body,
              day: input.day ?? null,
              reminder_day: input.reminderDay ?? null,
              priority: input.priority ?? null,
              done: input.done ?? false,
              // Preserve an existing link when the editing user cannot see it.
              deal_id: input.dealId === undefined ? (previous?.deal_id ?? null) : input.dealId,
            };
        const entry = id
          ? await repo.changeEntry(trx, auth, kind, id, version, values)
          : await repo.addEntry(trx, auth, kind, values);
        if (isCompanyEntry(kind)) {
          await recordAudit(trx, auth.tenantId, {
            action: `desk.${kind}.${remove ? 'deleted' : id ? 'updated' : 'created'}`,
            actorUserId: auth.userId,
            entityType: 'desk_entry',
            entityId: entry.id,
            meta,
          });
        }
        return { ...publicEntry(entry), deal: linked[0] ?? null };
      });
    },
  };
}
