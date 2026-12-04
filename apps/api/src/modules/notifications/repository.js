export function readReceipts(trx, auth, items) {
  return trx('inbox_reads')
    .where({ tenant_id: auth.tenantId, user_id: auth.userId })
    .whereIn('source_id', [...new Set(items.map(({ id }) => id))])
    .select('kind', 'source_id', 'revision');
}

export function storeReceipt(trx, auth, { kind, id, revision }) {
  return trx('inbox_reads')
    .insert({
      tenant_id: auth.tenantId,
      user_id: auth.userId,
      kind,
      source_id: id,
      revision,
    })
    .onConflict(['tenant_id', 'user_id', 'kind', 'source_id'])
    .merge({ revision: trx.raw('greatest(inbox_reads.revision, excluded.revision)') });
}
