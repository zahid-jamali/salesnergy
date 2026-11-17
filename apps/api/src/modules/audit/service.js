// @ts-check
// Append-only audit log (who, what, when, from where). Call inside the caller's withTenant transaction so
// the entry is saved together with the change it describes.

/**
 * @typedef {{
 *   action: string,
 *   actorUserId?: string | null,
 *   entityType?: string,
 *   entityId?: string | null,
 *   oldValues?: Record<string, unknown>,
 *   newValues?: Record<string, unknown>,
 *   meta?: { ip?: string, userAgent?: string, requestId?: string },
 * }} AuditEntry
 */

/**
 * @param {import('knex').Knex.Transaction} trx transaction from withTenant
 * @param {string} tenantId
 * @param {AuditEntry} entry
 */
export async function recordAudit(trx, tenantId, entry) {
  await trx('audit_log').insert({
    tenant_id: tenantId,
    actor_user_id: entry.actorUserId ?? null,
    action: entry.action,
    entity_type: entry.entityType ?? null,
    entity_id: entry.entityId ?? null,
    old_values: entry.oldValues ?? null,
    new_values: entry.newValues ?? null,
    ip: entry.meta?.ip ?? null,
    user_agent: entry.meta?.userAgent?.slice(0, 300) ?? null,
    request_id: entry.meta?.requestId ?? null,
  });
}
