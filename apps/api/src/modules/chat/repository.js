import { chatFileModule } from '@salesnergy/shared';

const active = (query) => query.where('status', 'active').whereNull('deleted_at');
const live = (query, trx, column = 'expires_at') => query.where(column, '>', trx.fn.now());

export function chatPeople(trx, auth, search) {
  const query = active(trx('users').where('tenant_id', auth.tenantId))
    .whereNot('id', auth.userId)
    .select('id', 'full_name');
  if (search) query.whereRaw('strpos(lower(full_name), lower(?)) > 0', [search]);
  return query.orderBy('full_name').orderBy('id').limit(50);
}

export async function activeIds(trx, tenantId, ids) {
  return active(trx('users').where({ tenant_id: tenantId }))
    .whereIn('id', ids)
    .pluck('id');
}

export function allowedConversation(trx, auth, id, lock = false) {
  const query = trx('chat_conversations as c')
    .where({ 'c.tenant_id': auth.tenantId, 'c.id': id })
    .whereExists(
      trx('chat_members as cm')
        .whereRaw('cm.tenant_id=c.tenant_id and cm.conversation_id=c.id')
        .where('cm.user_id', auth.userId),
    )
    .first('c.*');
  return lock ? query.forUpdate('c') : query.forShare('c');
}

export function conversationMembers(trx, tenantId, id) {
  return trx('chat_members as m')
    .join('users as u', (join) =>
      join.on('m.tenant_id', '=', 'u.tenant_id').andOn('m.user_id', '=', 'u.id'),
    )
    .where({ 'm.tenant_id': tenantId, 'm.conversation_id': id })
    .select('u.id', 'u.full_name', 'u.status', 'u.deleted_at')
    .orderBy('u.full_name')
    .orderBy('u.id');
}

export async function createDirect(trx, auth, peer) {
  const [direct_low, direct_high] = [auth.userId, peer].sort();
  const key = { tenant_id: auth.tenantId, direct_low, direct_high };
  const [inserted] = await trx('chat_conversations')
    .insert({
      ...key,
      kind: 'direct',
      created_by: auth.userId,
    })
    .onConflict(['tenant_id', 'direct_low', 'direct_high'])
    .ignore()
    .returning('id');
  if (inserted) {
    await addMembers(trx, auth.tenantId, inserted.id, [direct_low, direct_high]);
    return inserted;
  }
  return trx('chat_conversations').where(key).first('id');
}

export async function createChannel(trx, auth, name) {
  const [channel] = await trx('chat_conversations')
    .insert({
      tenant_id: auth.tenantId,
      created_by: auth.userId,
      kind: 'channel',
      name,
    })
    .returning(['id', 'name', 'version']);
  return channel;
}

export function addMembers(trx, tenantId, id, ids) {
  return trx('chat_members')
    .insert(ids.map((user_id) => ({ tenant_id: tenantId, conversation_id: id, user_id })))
    .onConflict(['tenant_id', 'conversation_id', 'user_id'])
    .ignore();
}

export async function replaceMembers(trx, tenantId, id, ids, version) {
  await trx('chat_members')
    .where({ tenant_id: tenantId, conversation_id: id })
    .whereNotIn('user_id', ids)
    .delete();
  await addMembers(trx, tenantId, id, ids);
  await trx('chat_conversations')
    .where({ tenant_id: tenantId, id })
    .update({ version: version + 1 });
}

export function listConversations(trx, auth, { offset = 0, incoming = false } = {}) {
  // The lateral query reads only the most recent matching message for each current membership.
  const from = trx('chat_conversations as c')
    .join('chat_members as m', (join) =>
      join.on('c.tenant_id', '=', 'm.tenant_id').andOn('c.id', '=', 'm.conversation_id'),
    )
    .leftJoin('users as peer', (join) =>
      join
        .on('peer.tenant_id', '=', 'c.tenant_id')
        .andOn(
          'peer.id',
          '=',
          trx.raw('case when c.direct_low = ? then c.direct_high else c.direct_low end', [
            auth.userId,
          ]),
        ),
    )
    .joinRaw(
      `left join lateral (
      select msg.sequence, msg.created_at from chat_messages msg
      where msg.tenant_id=c.tenant_id and msg.conversation_id=c.id and msg.expires_at > now()
      and (?::boolean = false or msg.created_by <> ?)
      order by msg.sequence desc limit 1
    ) latest on true`,
      [incoming, auth.userId],
    )
    .where({ 'c.tenant_id': auth.tenantId, 'm.user_id': auth.userId })
    .select(
      'c.id',
      'c.kind',
      'c.version',
      'latest.sequence',
      'latest.created_at',
      'm.last_read',
      trx.raw('coalesce(c.name, peer.full_name) as name'),
      trx.raw(
        `exists (
        select 1 from chat_messages u
        where u.tenant_id=c.tenant_id and u.conversation_id=c.id and u.expires_at > now()
        and u.sequence > m.last_read and u.created_by <> ?
      ) as unread`,
        [auth.userId],
      ),
    );
  if (incoming) from.whereRaw('latest.sequence > m.last_read');
  return from
    .orderByRaw('coalesce(latest.created_at,c.created_at) desc, c.id')
    .limit(51)
    .offset(offset);
}

function messageRows(trx, auth, id) {
  return live(trx('chat_messages as msg'), trx, 'msg.expires_at')
    .join('users as u', (join) =>
      join.on('u.tenant_id', '=', 'msg.tenant_id').andOn('u.id', '=', 'msg.created_by'),
    )
    .leftJoin('tenant_files as f', (join) =>
      join
        .on('f.tenant_id', '=', 'msg.tenant_id')
        .andOn('f.id', '=', 'msg.file_id')
        .andOnVal('f.module', '=', chatFileModule)
        .onNull('f.deleted_at'),
    )
    .where({ 'msg.tenant_id': auth.tenantId, 'msg.conversation_id': id })
    .select(
      'msg.id',
      'msg.sequence',
      'msg.file_id',
      'msg.body',
      'msg.created_at',
      'msg.created_by',
      'u.full_name',
      'f.original_name',
    );
}

export function history(trx, auth, id, before) {
  const query = messageRows(trx, auth, id);
  if (before) query.where('msg.sequence', '<', before);
  return query.orderBy('msg.sequence', 'desc').limit(51);
}

export function messageByRequest(trx, auth, id, requestId) {
  return messageRows(trx, auth, id)
    .where({ 'msg.created_by': auth.userId, 'msg.request_id': requestId })
    .first();
}

export async function newMessage(trx, auth, id, input, days) {
  await trx('chat_messages').insert({
    tenant_id: auth.tenantId,
    conversation_id: id,
    created_by: auth.userId,
    request_id: input.requestId,
    body: input.body,
    file_id: input.fileId ?? null,
    expires_at: trx.raw('clock_timestamp() + make_interval(days => ?::integer)', [days]),
  });
  return messageByRequest(trx, auth, id, input.requestId);
}

export function stagedFile(trx, auth, conversationId, fileId) {
  return trx('tenant_files')
    .where({
      tenant_id: auth.tenantId,
      user_id: auth.userId,
      id: fileId,
      module: chatFileModule,
      record_id: conversationId,
      visibility: 'private',
      deleted_at: null,
    })
    .whereRaw("created_at > now() - interval '1 day'")
    .forUpdate()
    .first('id');
}

export function referencedFile(trx, tenantId, fileId) {
  return trx('chat_messages')
    .where({ tenant_id: tenantId, file_id: fileId })
    .first('id', 'expires_at');
}

export function liveFileMessage(trx, tenantId, fileId, conversationId) {
  return live(
    trx('chat_messages').where({
      tenant_id: tenantId,
      file_id: fileId,
      conversation_id: conversationId,
    }),
    trx,
  ).first('id');
}

export function markRead(trx, auth, id, sequence) {
  return trx('chat_members')
    .where({ tenant_id: auth.tenantId, conversation_id: id, user_id: auth.userId })
    .where('last_read', '<', sequence)
    .whereExists(
      live(
        trx('chat_messages').where({ tenant_id: auth.tenantId, conversation_id: id, sequence }),
        trx,
      ),
    )
    .update({ last_read: sequence });
}
