// @ts-check
import { Router } from 'express';
import busboy from 'busboy';
import { AppError } from '../../lib/errors.js';
import * as s from './schema.js';

/**
 * Parses multipart form upload using busboy.
 * @param {import('express').Request} req
 * @returns {Promise<{ buffer: Buffer, originalName: string, declaredMimeType: string, fields: Record<string, string> }>}
 */
function parseFileUpload(req) {
  return new Promise((resolve, reject) => {
    const contentType = req.headers['content-type'] || '';
    if (!contentType.includes('multipart/form-data')) {
      return reject(
        new AppError('INVALID_CONTENT_TYPE', 400, 'Content-Type must be multipart/form-data'),
      );
    }

    let bb;
    try {
      bb = busboy({
        headers: req.headers,
        limits: {
          files: 1,
          fileSize: 100 * 1024 * 1024,
        },
      });
    } catch (err) {
      return reject(new AppError('INVALID_MULTIPART', 400, 'Invalid multipart request', err));
    }

    const fields = /** @type {Record<string, string>} */ ({});
    let fileBuffer = /** @type {Buffer | null} */ (null);
    let fileInfo = /** @type {{ filename: string, mimeType: string } | null} */ (null);
    let fileLimitHit = false;

    bb.on('file', (_name, fileStream, info) => {
      fileInfo = info;
      const chunks = /** @type {Buffer[]} */ ([]);
      fileStream.on('data', (data) => {
        chunks.push(data);
      });
      fileStream.on('limit', () => {
        fileLimitHit = true;
      });
      fileStream.on('end', () => {
        fileBuffer = Buffer.concat(chunks);
      });
    });

    bb.on('field', (name, val) => {
      fields[name] = val;
    });

    bb.on('error', (err) => {
      reject(err);
    });

    bb.on('finish', () => {
      if (fileLimitHit) {
        return reject(
          new AppError('FILE_TOO_LARGE', 413, 'Uploaded file exceeds the maximum allowed size'),
        );
      }
      if (!fileBuffer || !fileInfo || !fileInfo.filename) {
        return reject(
          new AppError('NO_FILE_UPLOADED', 400, 'No file was provided in the upload request'),
        );
      }
      resolve({
        buffer: fileBuffer,
        originalName: fileInfo.filename,
        declaredMimeType: fileInfo.mimeType,
        fields,
      });
    });

    req.pipe(bb);
  });
}

/**
 * Creates files API router.
 * @param {{
 *   service: ReturnType<typeof import('./service.js').createFilesService>,
 *   authenticate: import('express').RequestHandler,
 *   requirePermission: (key: string) => import('express').RequestHandler,
 *   requireWritable?: import('express').RequestHandler,
 * }} deps
 */
export function createFilesRoutes({
  service,
  authenticate,
  requirePermission,
  // A suspended company is read-only: no uploads or deletes.
  requireWritable = (_req, _res, next) => next(),
}) {
  const router = Router();

  const metaOf = (/** @type {import('express').Request} */ req) => ({
    ip: req.ip,
    userAgent: req.get('user-agent') ?? undefined,
    requestId: /** @type {string} */ (req.res?.locals.requestId),
  });

  /**
   * POST /api/v1/files/upload
   * Multipart file upload with magic byte verification and quota checks.
   */
  router.post(
    '/files/upload',
    authenticate,
    requirePermission('company.file.upload'),
    requireWritable,
    async (req, res, next) => {
      try {
        const { tenantId, userId } = /** @type {{ tenantId: string, userId: string }} */ (
          res.locals.auth
        );
        const { buffer, originalName, declaredMimeType, fields } = await parseFileUpload(req);

        const options = s.uploadOptionsSchema.parse(fields);
        const file = await service.uploadFile(
          {
            tenantId,
            userId,
            buffer,
            originalName,
            declaredMimeType,
            module: options.module,
            recordId: options.recordId,
            visibility: options.visibility,
          },
          metaOf(req),
        );

        res.status(201).json({ file });
      } catch (err) {
        next(err);
      }
    },
  );

  /**
   * GET /api/v1/files/usage
   * Get tenant storage usage and quota status.
   */
  router.get(
    '/files/usage',
    authenticate,
    requirePermission('company.file.view'),
    async (req, res, next) => {
      try {
        const { tenantId, userId } = /** @type {{ tenantId: string, userId: string }} */ (
          res.locals.auth
        );
        const usage = await service.getStorageUsageSummary(tenantId, userId);
        res.json({ usage });
      } catch (err) {
        next(err);
      }
    },
  );

  /**
   * GET /api/v1/files
   * List files matching query options.
   */
  router.get(
    '/files',
    authenticate,
    requirePermission('company.file.view'),
    async (req, res, next) => {
      try {
        const { tenantId, userId } = /** @type {{ tenantId: string, userId: string }} */ (
          res.locals.auth
        );
        const query = s.listFilesQuerySchema.parse(req.query);
        const files = await service.listFiles(
          tenantId,
          userId,
          query,
          res.locals.access.permissions,
        );
        res.json({ files });
      } catch (err) {
        next(err);
      }
    },
  );

  /**
   * GET /api/v1/files/:id
   * Get file metadata.
   */
  router.get(
    '/files/:id',
    authenticate,
    requirePermission('company.file.view'),
    async (req, res, next) => {
      try {
        const { tenantId, userId } = /** @type {{ tenantId: string, userId: string }} */ (
          res.locals.auth
        );
        const { id } = s.fileIdParamSchema.parse(req.params);
        const file = await service.getFileMetadata(
          tenantId,
          userId,
          id,
          res.locals.access.permissions,
        );
        res.json({ file });
      } catch (err) {
        next(err);
      }
    },
  );

  /**
   * GET /api/v1/files/:id/download
   * Authorized streaming download with security headers.
   */
  router.get(
    '/files/:id/download',
    authenticate,
    requirePermission('company.file.view'),
    async (req, res, next) => {
      try {
        const { tenantId, userId } = /** @type {{ tenantId: string, userId: string }} */ (
          res.locals.auth
        );
        const { id } = s.fileIdParamSchema.parse(req.params);
        const { stream, file } = await service.getFileStream(
          tenantId,
          userId,
          id,
          res.locals.access.permissions,
        );

        const safeFilename = encodeURIComponent(file.originalName);
        res.setHeader('Content-Type', file.mimeType);
        res.setHeader('Content-Length', file.sizeBytes);
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="${safeFilename}"; filename*=UTF-8''${safeFilename}`,
        );
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Content-Security-Policy', "default-src 'none'");

        stream.pipe(res);
      } catch (err) {
        next(err);
      }
    },
  );

  /**
   * DELETE /api/v1/files/:id
   * Delete file and reclaim quota.
   */
  router.delete(
    '/files/:id',
    authenticate,
    requirePermission('company.file.delete'),
    requireWritable,
    async (req, res, next) => {
      try {
        const { tenantId, userId } = /** @type {{ tenantId: string, userId: string }} */ (
          res.locals.auth
        );
        const { id } = s.fileIdParamSchema.parse(req.params);
        const result = await service.deleteFile(
          tenantId,
          userId,
          id,
          metaOf(req),
          res.locals.access.permissions,
        );
        res.json(result);
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
