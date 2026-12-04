import { runInTenantContext, withTenant } from '@salesnergy/db';
import { chatFileModule } from '@salesnergy/shared';

export async function purgeExpiredChat({ db, driver, logger }) {
  const { rows } = await db.raw('select tenant_id from chat_expiry_tenants()');
  for (const { tenant_id: tenantId } of rows) {
    try {
      await runInTenantContext({ tenantId }, () =>
        withTenant(db, async (trx) => {
          const expired = trx('chat_messages')
            .where({ tenant_id: tenantId })
            .where('expires_at', '<=', trx.fn.now())
            .orderBy('expires_at')
            .limit(100)
            .select('id');
          await trx('chat_messages').where('tenant_id', tenantId).whereIn('id', expired).delete();
          const files = await trx('tenant_files as f')
            .where({ 'f.tenant_id': tenantId, 'f.module': chatFileModule })
            .whereRaw("f.created_at <= now() - interval '1 day'")
            .whereNotExists(
              trx('chat_messages as m').whereRaw('m.tenant_id=f.tenant_id and m.file_id=f.id'),
            )
            .orderBy('f.created_at')
            .limit(100)
            .forUpdate('f')
            .skipLocked()
            .select('f.id', 'f.storage_key');
          for (const file of files) {
            // Recheck in a fresh statement under the file lock before removing a pending upload.
            const attached = await trx('chat_messages')
              .where({ tenant_id: tenantId, file_id: file.id })
              .first('id');
            if (attached) continue;
            await driver.delete(file.storage_key);
            await trx('tenant_files')
              .where({ tenant_id: tenantId, id: file.id, module: chatFileModule })
              .delete();
          }
        }),
      );
    } catch (error) {
      logger.warn({ code: error.code }, 'Chat retention batch will retry');
    }
  }
}

export function scheduleChatExpiry(deps) {
  let pending;
  function run() {
    if (pending) return;
    pending = purgeExpiredChat(deps)
      .catch(() => deps.logger.warn('Chat retention scan will retry'))
      .finally(() => {
        pending = null;
      });
  }
  run();
  const timer = setInterval(run, 60_000);
  timer.unref();
  return async () => {
    clearInterval(timer);
    await pending;
  };
}
