// @ts-check
import { randomUUID } from 'node:crypto';
import { runInTenantContext, withTenant } from '@salesnergy/db';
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
 * }} deps
 */
export function createFilesService({ db, driver, entitlementsService }) {
  /**
   * @template T
   * @param {string} tenantId
   * @param {string | undefined} userId
   * @param {(trx: import('knex').Knex.Transaction) => Promise<T>} fn
   */
  const inTenant = (tenantId, userId, fn) =>
    runInTenantContext({ tenantId, userId }, () => withTenant(db, fn));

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
      if (entitlements.subscription.isSuspended) {
        throw new AppError(
          'SUBSCRIPTION_SUSPENDED',
          403,
          'Your company subscription is suspended. File uploads are disabled.',
        );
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
     */
    async getFileMetadata(tenantId, userId, fileId) {
      const file = await inTenant(tenantId, userId, (trx) => filesRepo.getFileById(trx, fileId));
      if (!file) {
        throw new AppError('FILE_NOT_FOUND', 404, 'File not found');
      }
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
     */
    async getFileStream(tenantId, userId, fileId) {
      const file = await inTenant(tenantId, userId, (trx) => filesRepo.getFileById(trx, fileId));
      if (!file) {
        throw new AppError('FILE_NOT_FOUND', 404, 'File not found');
      }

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
     */
    async deleteFile(tenantId, userId, fileId, meta) {
      const file = await inTenant(tenantId, userId, (trx) => filesRepo.getFileById(trx, fileId));
      if (!file) {
        throw new AppError('FILE_NOT_FOUND', 404, 'File not found');
      }

      await inTenant(tenantId, userId, async (trx) => {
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
     */
    async listFiles(tenantId, userId, options) {
      const files = await inTenant(tenantId, userId, (trx) => filesRepo.listFiles(trx, options));
      return files.map((f) => ({
        id: f.id,
        originalName: f.original_name,
        mimeType: f.mime_type,
        extension: f.extension,
        sizeBytes: Number(f.size_bytes),
        module: f.module,
        recordId: f.record_id,
        createdAt: f.created_at,
      }));
    },
  };
}
