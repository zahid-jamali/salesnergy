// @ts-check
import { randomUUID } from 'node:crypto';
import { runInTenantContext, withTenant } from '@salesnergy/db';
import { chatFileModule, deskFileModule, deskFlags } from '@salesnergy/shared';
import { AppError } from '../../lib/errors.js';
import { recordAudit } from '../audit/service.js';
import { filesRepo } from './repository.js';
import { validateFile } from '../../lib/storage/index.js';

/**
 * Creates the Files Service for multi-tenant file storage, validation, quota tracking,
 * and secure authorized streaming downloads.
 * @param {{
 *   db: import('knex').Knex,
 *   driver: import('../../lib/storage/local-driver.js').LocalDiskDriver,
 *   entitlementsService: ReturnType<typeof import('../billing/service.js').createEntitlementsService>,
 *   accessService: Pick<import('../access/service.js').AccessService, 'visibleUserIds'>,
 *   chat?: ReturnType<typeof import('../chat/service.js').createChatService>,
 * }} deps
 */
export function createFilesService({ db, driver, entitlementsService, accessService, chat }) {
  /**
   * @template T
   * @param {string} tenantId
   * @param {string | undefined} userId
   * @param {(trx: import('knex').Knex.Transaction) => Promise<T>} fn
   */
  const inTenant = (tenantId, userId, fn) =>
    runInTenantContext({ tenantId, userId }, () => withTenant(db, fn));

  const sharedFilesEnabled = async (tenantId, userId) =>
    (await entitlementsService.getTenantEntitlements(tenantId, userId)).features[
      deskFlags.files
    ] === true;

  /** @typedef {Record<string, string[] | null>} Permissions */

  /**
   * Uploader ids the scopes cover: null = whole company, [] = nobody.
   * @param {import('knex').Knex.Transaction} trx @param {string} tenantId @param {string} userId
   * @param {string[] | null | undefined} scopes
   */
  const coveredUsers = async (trx, tenantId, userId, scopes) =>
    scopes?.length
      ? accessService.visibleUserIds(trx, { tenantId, userId }, /** @type {any} */ (scopes))
      : [];

  /**
   * Who may see a file: 'company' files (logo, shared documents) everyone with file view; private files
   * only when the file view scope covers the uploader, or when the file is on a deal the user can see.
   * @param {import('knex').Knex.Transaction} trx @param {string} tenantId @param {string} userId
   * @param {Permissions} perms @param {any} file
   */
  async function canSee(trx, tenantId, userId, perms, file) {
    if (file.visibility === 'company') return true;
    const ids = await coveredUsers(trx, tenantId, userId, perms['company.file.view']);
    if (ids === null || ids.includes(file.user_id)) return true;
    if (file.module === 'deal' && file.record_id) {
      const deal = await trx('deals').where({ id: file.record_id }).first('owner_id');
      if (deal) {
        const owners = await coveredUsers(trx, tenantId, userId, perms['crm.deal.view']);
        return owners === null || owners.includes(deal.owner_id);
      }
    }
    // A delivery's proof file (only once it is the proof of that note): seen by people who see delivery
    // notes (an unscoped permission).
    if (
      file.module === 'delivery_note' &&
      file.record_id &&
      Object.hasOwn(perms, 'ops.delivery.view')
    ) {
      const note = await trx('delivery_notes')
        .where({ id: file.record_id, proof_file_id: file.id })
        .first('id');
      return Boolean(note);
    }
    // An expense's receipt file (only once it is that expense's receipt): seen by people who see
    // expenses (an unscoped permission).
    if (
      file.module === 'expense' &&
      file.record_id &&
      Object.hasOwn(perms, 'finance.expense.view')
    ) {
      const expense = await trx('expenses')
        .where({ id: file.record_id, receipt_file_id: file.id })
        .first('id');
      return Boolean(expense);
    }
    return false;
  }

  /**
   * A file the user may see; 404 otherwise (so ids cannot be probed).
   * @param {string} tenantId @param {string} userId @param {Permissions} perms @param {string} fileId
   */
  const visibleFile = async (tenantId, userId, perms, fileId) => {
    const file = await inTenant(tenantId, userId, async (trx) => {
      const file = await filesRepo.getFileById(trx, fileId);
      if (
        !file ||
        (file.module !== chatFileModule && !(await canSee(trx, tenantId, userId, perms, file)))
      ) {
        throw new AppError('FILE_NOT_FOUND', 404, 'File not found');
      }
      return file;
    });
    if (
      file.module === chatFileModule &&
      !(await chat?.authorizeDownload({ tenantId, userId }, perms, file))
    ) {
      throw new AppError('FILE_NOT_FOUND', 404, 'File not found');
    }
    if (file.module === deskFileModule && !(await sharedFilesEnabled(tenantId, userId))) {
      throw new AppError('FILE_NOT_FOUND', 404, 'File not found');
    }
    return file;
  };

  return {
    /**
     * Upload and validate a file. Enforces quotas and package limits.
     * @param {{
     *   tenantId: string,
     *   userId: string,
     *   buffer: Buffer,
     *   originalName: string,
     *   declaredMimeType?: string,
     *   module?: string,
     *   recordId?: string,
     *   visibility?: string,
     * }} params
     * @param {{ ip?: string, userAgent?: string, requestId?: string }} [meta]
     */
    async uploadFile(
      {
        tenantId,
        userId,
        buffer,
        originalName,
        declaredMimeType,
        module,
        recordId,
        visibility = 'company',
      },
      meta,
    ) {
      if (!tenantId || !userId) {
        throw new AppError('UNAUTHORIZED', 401, 'Authentication required');
      }

      const entitlements = await entitlementsService.getTenantEntitlements(tenantId, userId);
      if (module === deskFileModule) {
        if (entitlements.features[deskFlags.files] !== true) {
          throw new AppError(
            'FEATURE_NOT_IN_PACKAGE',
            403,
            'Shared files are not included in your plan.',
          );
        }
        if (visibility !== 'company' || (recordId !== undefined && recordId !== null)) {
          throw new AppError(
            'INVALID_SHARED_FILE',
            400,
            'Shared files must be visible to the company.',
          );
        }
      }
      if (entitlements.subscription.isSuspended) {
        throw new AppError(
          'SUBSCRIPTION_SUSPENDED',
          403,
          'Your company subscription is suspended. File uploads are disabled.',
        );
      }
      if (module === chatFileModule) {
        if (!chat || !recordId || visibility !== 'private') {
          throw new AppError(
            'INVALID_CHAT_ATTACHMENT',
            400,
            'Choose a conversation for this private attachment.',
          );
        }
        await chat.authorizeUpload({ tenantId, userId }, entitlements, recordId);
      }

      const sizeBytes = buffer.length;
      const maxFileMb = entitlements.limits.maxFileMb || 5;
      if (sizeBytes > maxFileMb * 1024 * 1024) {
        throw new AppError(
          'FILE_TOO_LARGE',
          413,
          `File size (${(sizeBytes / (1024 * 1024)).toFixed(2)} MB) exceeds package limit of ${maxFileMb} MB.`,
          { maxFileMb, currentSizeBytes: sizeBytes },
        );
      }

      // Security and magic byte validation
      const validated = validateFile({
        buffer,
        originalName,
        declaredMimeType,
        maxFileMb,
      });

      // Storage quota check
      const storageGb = entitlements.limits.storageGb || 1;
      const maxStorageBytes = BigInt(storageGb) * 1024n * 1024n * 1024n;
      const currentUsage = await inTenant(tenantId, userId, (trx) =>
        filesRepo.getStorageUsage(trx, tenantId),
      );

      if (currentUsage.usedBytes + BigInt(sizeBytes) > maxStorageBytes) {
        throw new AppError(
          'STORAGE_QUOTA_EXCEEDED',
          400,
          `Uploading this file would exceed your company storage quota of ${storageGb} GB. Please delete unused files or upgrade your plan.`,
          {
            storageGb,
            currentUsedBytes: currentUsage.usedBytes.toString(),
            fileSizeBytes: sizeBytes,
          },
        );
      }

      const fileId = randomUUID();
      const storageKey = `${tenantId}/${fileId}-${validated.sha256.slice(0, 12)}${validated.extension}`;

      // Write to disk
      await driver.writeBuffer(storageKey, buffer);

      // Record in database
      let record;
      try {
        record = await inTenant(tenantId, userId, async (trx) => {
          await trx.raw('select pg_advisory_xact_lock(hashtextextended(?::text, 20124))', [
            tenantId,
          ]);
          const { usedBytes } = await filesRepo.getStorageUsage(trx, tenantId);
          if (BigInt(usedBytes) + BigInt(sizeBytes) > maxStorageBytes) {
            throw new AppError(
              'STORAGE_QUOTA_EXCEEDED',
              400,
              'This upload would exceed your company storage quota.',
            );
          }
          const inserted = await filesRepo.insertFile(trx, {
            id: fileId,
            tenantId,
            userId,
            storageKey,
            originalName,
            mimeType: validated.detectedMimeType,
            extension: validated.extension,
            sizeBytes,
            sha256: validated.sha256,
            visibility,
            module: module ?? null,
            recordId: recordId ?? null,
          });

          if (module !== chatFileModule)
            await recordAudit(trx, tenantId, {
              action: 'file.uploaded',
              actorUserId: userId,
              entityType: 'file',
              entityId: fileId,
              newValues: {
                originalName,
                mimeType: validated.detectedMimeType,
                sizeBytes,
                module: module ?? null,
                recordId: recordId ?? null,
              },
              meta,
            });

          return inserted;
        });
      } catch (err) {
        // Clean up disk file if DB insert fails
        try {
          await driver.delete(storageKey);
        } catch {
          // ignore cleanup error
        }
        throw err;
      }

      return {
        id: record.id,
        originalName: record.original_name,
        mimeType: record.mime_type,
        extension: record.extension,
        sizeBytes: Number(record.size_bytes),
        sha256: record.sha256,
        module: record.module,
        recordId: record.record_id,
        createdAt: record.created_at,
      };
    },

    /**
     * Get file metadata.
     * @param {string} tenantId
     * @param {string} userId
     * @param {string} fileId
     * @param {Permissions} perms
     */
    async getFileMetadata(tenantId, userId, fileId, perms) {
      const file = await visibleFile(tenantId, userId, perms, fileId);
      return {
        id: file.id,
        originalName: file.original_name,
        mimeType: file.mime_type,
        extension: file.extension,
        sizeBytes: Number(file.size_bytes),
        sha256: file.sha256,
        module: file.module,
        recordId: file.record_id,
        createdAt: file.created_at,
      };
    },

    /**
     * Get readable file stream for authorized streaming download.
     * @param {string} tenantId
     * @param {string} userId
     * @param {string} fileId
     * @param {Permissions} perms
     */
    async getFileStream(tenantId, userId, fileId, perms) {
      const file = await visibleFile(tenantId, userId, perms, fileId);

      const exists = await driver.exists(file.storage_key);
      if (!exists) {
        throw new AppError('FILE_NOT_FOUND_ON_DISK', 404, 'File content not found on disk');
      }

      const stream = driver.createReadStream(file.storage_key);
      return {
        stream,
        file: {
          id: file.id,
          originalName: file.original_name,
          mimeType: file.mime_type,
          sizeBytes: Number(file.size_bytes),
          sha256: file.sha256,
        },
      };
    },

    /**
     * Soft-delete file and immediately reclaim storage quota.
     * @param {string} tenantId
     * @param {string} userId
     * @param {string} fileId
     * @param {{ ip?: string, userAgent?: string, requestId?: string }} [meta]
     * @param {Permissions} [perms]
     */
    async deleteFile(tenantId, userId, fileId, meta, perms = {}) {
      const file = await visibleFile(tenantId, userId, perms, fileId);
      if (file.module === chatFileModule) {
        throw new AppError(
          'CHAT_ATTACHMENT_IN_USE',
          409,
          'Chat attachments expire with their messages.',
        );
      }
      // Deleting needs the delete scope to cover whoever uploaded the file.
      const deletable = await inTenant(tenantId, userId, (trx) =>
        coveredUsers(trx, tenantId, userId, perms['company.file.delete']),
      );
      if (deletable !== null && !deletable.includes(file.user_id)) {
        throw new AppError(
          'FORBIDDEN',
          403,
          'You can only delete files you are allowed to manage.',
        );
      }

      await inTenant(tenantId, userId, async (trx) => {
        // A file that is evidence for a record (an expense receipt, a proof of delivery) stays. The row
        // lock makes a linking request wait, and that request refuses a deleted file.
        await trx('tenant_files').where({ id: fileId }).forUpdate().first('id');
        const inUse = await trx
          .select(
            trx.raw(
              `exists (select 1 from expenses where receipt_file_id = ?)
               or exists (select 1 from delivery_notes where proof_file_id = ?) as used`,
              [fileId, fileId],
            ),
          )
          .first();
        if (inUse?.used) {
          throw new AppError(
            'FILE_IN_USE',
            409,
            'This file is the receipt or proof of a record, so it cannot be deleted.',
          );
        }
        await filesRepo.softDeleteFile(trx, fileId);
        await recordAudit(trx, tenantId, {
          action: 'file.deleted',
          actorUserId: userId,
          entityType: 'file',
          entityId: fileId,
          oldValues: {
            originalName: file.original_name,
            sizeBytes: Number(file.size_bytes),
          },
          meta,
        });
      });

      return { deleted: true, id: fileId };
    },

    /**
     * Get storage quota and usage summary for the tenant.
     * @param {string} tenantId
     * @param {string} userId
     */
    async getStorageUsageSummary(tenantId, userId) {
      const entitlements = await entitlementsService.getTenantEntitlements(tenantId, userId);
      const usage = await inTenant(tenantId, userId, (trx) =>
        filesRepo.getStorageUsage(trx, tenantId),
      );

      const storageGb = entitlements.limits.storageGb || 1;
      const quotaBytes = Number(BigInt(storageGb) * 1024n * 1024n * 1024n);
      const usedBytes = Number(usage.usedBytes);
      const usedPercentage = Math.min(100, Number(((usedBytes / quotaBytes) * 100).toFixed(2)));

      return {
        usedBytes,
        quotaBytes,
        storageGb,
        maxFileMb: entitlements.limits.maxFileMb || 5,
        fileCount: Number(usage.fileCount),
        usedPercentage,
      };
    },

    /**
     * List files matching query filters.
     * @param {string} tenantId
     * @param {string} userId
     * @param {{ module?: string, recordId?: string, limit?: number, offset?: number }} options
     * @param {Permissions} perms
     */
    async listFiles(tenantId, userId, options, perms) {
      const excludeShared = !(await sharedFilesEnabled(tenantId, userId));
      if (excludeShared && options.module === deskFileModule) return [];
      // Company files, plus private files whose uploader the view scope covers (deal files are
      // listed on the deal's own timeline).
      const { files, deletable } = await inTenant(tenantId, userId, async (trx) => ({
        files: await filesRepo.listFiles(trx, {
          ...options,
          excludedModule: excludeShared ? deskFileModule : undefined,
          privateUploaderIds: await coveredUsers(trx, tenantId, userId, perms['company.file.view']),
        }),
        deletable:
          options.module === deskFileModule
            ? await coveredUsers(trx, tenantId, userId, perms['company.file.delete'])
            : [],
      }));
      return files.map((f) => ({
        id: f.id,
        originalName: f.original_name,
        mimeType: f.mime_type,
        extension: f.extension,
        sizeBytes: Number(f.size_bytes),
        module: f.module,
        recordId: f.record_id,
        createdAt: f.created_at,
        ...(options.module === deskFileModule && {
          canDelete: deletable === null || deletable.includes(f.user_id),
        }),
      }));
    },
  };
}
