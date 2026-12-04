// @ts-check
import { chatFileModule } from '@salesnergy/shared';

/**
 * Tenant file storage repository.
 * Operates on `tenant_files` within the RLS tenant context.
 */
export const filesRepo = {
  /**
   * Insert a new file record.
   * @param {import('knex').Knex} trx
   * @param {object} file
   */
  async insertFile(trx, file) {
    const [row] = await trx('tenant_files')
      .insert({
        id: file.id,
        tenant_id: file.tenantId,
        user_id: file.userId,
        storage_key: file.storageKey,
        original_name: file.originalName,
        mime_type: file.mimeType,
        extension: file.extension,
        size_bytes: file.sizeBytes,
        sha256: file.sha256,
        visibility: file.visibility ?? 'company',
        module: file.module ?? null,
        record_id: file.recordId ?? null,
      })
      .returning('*');
    return row;
  },

  /**
   * Find an active (non-deleted) file by id.
   * @param {import('knex').Knex} trx
   * @param {string} id
   */
  async getFileById(trx, id) {
    return trx('tenant_files').where({ id, deleted_at: null }).first();
  },

  /**
   * List files for a module / record.
   * @param {import('knex').Knex} trx
   * @param {{ module?: string, excludedModule?: string, recordId?: string, limit?: number, offset?: number, privateUploaderIds?: string[] | null }} options
   *   privateUploaderIds: uploaders whose private files may be listed (null = all)
   */
  async listFiles(
    trx,
    { module, excludedModule, recordId, limit = 50, offset = 0, privateUploaderIds = [] } = {},
  ) {
    let q = trx('tenant_files')
      .where({ deleted_at: null })
      .whereRaw('module is distinct from ?', [chatFileModule]);
    if (privateUploaderIds !== null) {
      q = q.where((w) => {
        w.where({ visibility: 'company' });
        if (privateUploaderIds.length) w.orWhereIn('user_id', privateUploaderIds);
      });
    }
    if (module) q = q.where({ module });
    if (excludedModule) q = q.whereRaw('module is distinct from ?', [excludedModule]);
    if (recordId) q = q.where({ record_id: recordId });
    return q.orderBy('created_at', 'desc').orderBy('id').limit(limit).offset(offset);
  },

  /**
   * Soft-delete a file by id.
   * @param {import('knex').Knex} trx
   * @param {string} id
   */
  async softDeleteFile(trx, id) {
    const [row] = await trx('tenant_files')
      .where({ id, deleted_at: null })
      .update({ deleted_at: trx.fn.now() })
      .returning('*');
    return row;
  },

  /**
   * Get active storage usage (bytes and file count) for the tenant.
   * @param {import('knex').Knex} trx
   * @param {string} tenantId
   * @returns {Promise<{ usedBytes: bigint, fileCount: bigint }>}
   */
  async getStorageUsage(trx, tenantId) {
    const { rows } = await trx.raw(`select * from tenant_storage_usage(?)`, [tenantId]);
    if (!rows || rows.length === 0) {
      return { usedBytes: 0n, fileCount: 0n };
    }
    return {
      usedBytes: BigInt(rows[0].used_bytes || 0),
      fileCount: BigInt(rows[0].file_count || 0),
    };
  },
};
