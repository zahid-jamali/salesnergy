import { isCompanyEntry } from './permissions.js';

export async function companyTimezone(trx, tenantId) {
  const profile = await trx('company_profiles').where({ tenant_id: tenantId }).first('timezone');
  return profile?.timezone;
}

function entries(trx, auth, kind) {
  const query = trx('desk_entries').where({ tenant_id: auth.tenantId, kind, deleted_at: null });
  if (!isCompanyEntry(kind)) query.where({ created_by: auth.userId });
  return query;
}

const fields = (trx) => [
  'id',
  'kind',
  'title',
  'body',
  'priority',
  'done',
  'deal_id',
  'version',
  'created_at',
  trx.raw("to_char(day, 'YYYY-MM-DD') as day"),
  trx.raw("to_char(reminder_day, 'YYYY-MM-DD') as reminder_day"),
];

export function listEntries(trx, auth, kind, { offset, remindBy }) {
  const query = entries(trx, auth, kind);
  if (kind === 'tasks' && remindBy) {
    query.where({ done: false }).andWhere((date) => {
      date.where('reminder_day', '<=', remindBy).orWhere('day', '<=', remindBy);
    });
    query.orderBy('day');
  }
  return query
    .select(fields(trx))
    .orderBy('created_at', 'desc')
    .orderBy('id')
    .limit(51)
    .offset(offset);
}

export function calendarEntries(trx, auth, kinds, { from, to }) {
  return trx('desk_entries')
    .where({ tenant_id: auth.tenantId, deleted_at: null })
    .whereIn('kind', kinds)
    .whereBetween('day', [from, to])
    .andWhere((scope) => scope.where('kind', 'holidays').orWhere('created_by', auth.userId))
    .select(fields(trx))
    .orderBy('day')
    .orderBy('id')
    .limit(501);
}

export function lockEntry(trx, auth, kind, id) {
  return entries(trx, auth, kind).where({ id }).forUpdate().first('version', 'deal_id');
}

export async function addEntry(trx, auth, kind, values) {
  const [row] = await trx('desk_entries')
    .insert({
      tenant_id: auth.tenantId,
      created_by: auth.userId,
      kind,
      ...values,
    })
    .returning(fields(trx));
  return row;
}

export async function changeEntry(trx, auth, kind, id, version, values) {
  const [row] = await entries(trx, auth, kind)
    .where({ id })
    .update({
      ...values,
      version: version + 1,
      updated_at: trx.fn.now(),
    })
    .returning(fields(trx));
  return row;
}
