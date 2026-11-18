// @ts-check
import crypto from 'node:crypto';
import path from 'node:path';
import { AppError } from '../errors.js';

export const ALLOWED_MIME_TYPES = {
  'image/jpeg': ['.jpg', '.jpeg'],
  'image/png': ['.png'],
  'image/webp': ['.webp'],
  'application/pdf': ['.pdf'],
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': ['.docx'],
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['.xlsx'],
  'text/plain': ['.txt'],
  'text/csv': ['.csv'],
};

export const ALLOWED_EXTENSIONS = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.pdf': 'application/pdf',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.txt': 'text/plain',
  '.csv': 'text/csv',
};

export const DISALLOWED_EXTENSIONS = new Set([
  '.exe',
  '.sh',
  '.bat',
  '.cmd',
  '.js',
  '.mjs',
  '.cjs',
  '.ts',
  '.py',
  '.php',
  '.pl',
  '.rb',
  '.ps1',
  '.vbs',
  '.com',
  '.msi',
  '.scr',
  '.jar',
  '.dll',
  '.so',
  '.dylib',
  '.bin',
  '.app',
  '.hta',
  '.cpl',
  '.wsf',
]);

/**
 * Checks if buffer matches PNG magic bytes: 89 50 4E 47 0D 0A 1A 0A
 * @param {Buffer} buffer
 * @returns {boolean}
 */
export function isPng(buffer) {
  if (!buffer || buffer.length < 8) return false;
  return (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  );
}

/**
 * Checks if buffer matches JPEG magic bytes: FF D8 FF
 * @param {Buffer} buffer
 * @returns {boolean}
 */
export function isJpeg(buffer) {
  if (!buffer || buffer.length < 3) return false;
  return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
}

/**
 * Checks if buffer matches WebP header (RIFF ... WEBP)
 * @param {Buffer} buffer
 * @returns {boolean}
 */
export function isWebp(buffer) {
  if (!buffer || buffer.length < 12) return false;
  return (
    buffer[0] === 0x52 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x46 &&
    buffer[8] === 0x57 &&
    buffer[9] === 0x45 &&
    buffer[10] === 0x42 &&
    buffer[11] === 0x50
  );
}

/**
 * Checks if buffer matches PDF signature: %PDF- (25 50 44 46 2D)
 * @param {Buffer} buffer
 * @returns {boolean}
 */
export function isPdf(buffer) {
  if (!buffer || buffer.length < 5) return false;
  return (
    buffer[0] === 0x25 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x44 &&
    buffer[3] === 0x46 &&
    buffer[4] === 0x2d
  );
}

/**
 * Checks if buffer matches PK Zip signature: 50 4B 03 04 (used by DOCX and XLSX)
 * @param {Buffer} buffer
 * @returns {boolean}
 */
export function isPkZip(buffer) {
  if (!buffer || buffer.length < 4) return false;
  return (
    buffer[0] === 0x50 &&
    buffer[1] === 0x4b &&
    buffer[2] === 0x03 &&
    buffer[3] === 0x04
  );
}

/**
 * Validates text files (TXT / CSV): valid UTF-8 without null bytes or binary control chars,
 * and rejecting <script, <?php, <html, <svg.
 * @param {Buffer} buffer
 * @returns {string}
 */
export function validateTextContent(buffer) {
  if (buffer.includes(0x00)) {
    throw new AppError('INVALID_TEXT_FILE', 400, 'Text files must not contain binary null bytes');
  }

  let text;
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    text = decoder.decode(buffer);
  } catch {
    throw new AppError('INVALID_ENCODING', 400, 'Text files must be valid UTF-8');
  }

  // Reject binary control characters (allow \t 0x09, \n 0x0A, \r 0x0D; reject code < 32 and DEL 127)
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if ((code < 32 && code !== 9 && code !== 10 && code !== 13) || code === 127) {
      throw new AppError('INVALID_TEXT_FILE', 400, 'Text files must not contain binary control characters');
    }
  }

  const lower = text.toLowerCase();
  if (lower.includes('<svg')) {
    throw new AppError('SVG_NOT_PERMITTED', 400, 'SVG files are not permitted for security reasons');
  }

  if (lower.includes('<script') || lower.includes('<?php') || lower.includes('<html')) {
    throw new AppError('DISALLOWED_CONTENT', 400, 'Text files must not contain HTML or executable scripts');
  }

  return text;
}

/**
 * Validates an uploaded file: checks executable rejection, strict SVG rejection,
 * size limit, extension whitelist, magic bytes signature, and computes SHA-256.
 *
 * @param {object} params
 * @param {Buffer} params.buffer
 * @param {string} params.originalName
 * @param {string} [params.declaredMimeType]
 * @param {number} [params.maxFileMb]
 * @returns {{ valid: boolean, detectedMimeType: string, extension: string, sha256: string }}
 */
export function validateFile({ buffer, originalName, declaredMimeType, maxFileMb }) {
  if (!Buffer.isBuffer(buffer)) {
    throw new AppError('INVALID_INPUT', 400, 'File buffer is required');
  }

  if (buffer.length === 0) {
    throw new AppError('EMPTY_FILE', 400, 'File is empty');
  }

  if (!originalName || typeof originalName !== 'string' || !originalName.trim()) {
    throw new AppError('INVALID_FILENAME', 400, 'Original filename is required');
  }

  const baseName = path.basename(originalName.trim());
  const ext = path.extname(baseName).toLowerCase();

  // Executable rejection
  if (DISALLOWED_EXTENSIONS.has(ext)) {
    throw new AppError('DISALLOWED_EXTENSION', 400, `Executable and script files are strictly rejected (${ext})`);
  }

  // Strict SVG rejection by extension or declared MIME type
  if (
    ext === '.svg' ||
    (declaredMimeType && declaredMimeType.toLowerCase().includes('svg'))
  ) {
    throw new AppError('SVG_NOT_PERMITTED', 400, 'SVG files are not permitted for security reasons');
  }

  // Strict SVG rejection by inspecting file content
  const preview = buffer.subarray(0, Math.min(buffer.length, 1024 * 1024)).toString('utf-8');
  if (/<svg/i.test(preview)) {
    throw new AppError('SVG_NOT_PERMITTED', 400, 'SVG files are not permitted for security reasons');
  }

  // Extension whitelist check
  if (!ext || !ALLOWED_EXTENSIONS[ext]) {
    throw new AppError('UNSUPPORTED_FILE_TYPE', 400, `File extension '${ext}' is not supported`);
  }

  // Size limit check
  if (typeof maxFileMb === 'number' && maxFileMb > 0) {
    const maxBytes = maxFileMb * 1024 * 1024;
    if (buffer.length > maxBytes) {
      throw new AppError('FILE_TOO_LARGE', 400, `File size exceeds the limit of ${maxFileMb} MB`);
    }
  }

  // Magic bytes / content signature check based on extension
  let detectedMimeType;

  switch (ext) {
    case '.png': {
      if (!isPng(buffer)) {
        throw new AppError('INVALID_FILE_SIGNATURE', 400, 'File content does not match PNG signature (magic bytes mismatch)');
      }
      detectedMimeType = 'image/png';
      break;
    }
    case '.jpg':
    case '.jpeg': {
      if (!isJpeg(buffer)) {
        throw new AppError('INVALID_FILE_SIGNATURE', 400, 'File content does not match JPEG signature (magic bytes mismatch)');
      }
      detectedMimeType = 'image/jpeg';
      break;
    }
    case '.webp': {
      if (!isWebp(buffer)) {
        throw new AppError('INVALID_FILE_SIGNATURE', 400, 'File content does not match WebP signature (magic bytes mismatch)');
      }
      detectedMimeType = 'image/webp';
      break;
    }
    case '.pdf': {
      if (!isPdf(buffer)) {
        throw new AppError('INVALID_FILE_SIGNATURE', 400, 'File content does not match PDF signature (magic bytes mismatch)');
      }
      detectedMimeType = 'application/pdf';
      break;
    }
    case '.docx': {
      if (!isPkZip(buffer)) {
        throw new AppError('INVALID_FILE_SIGNATURE', 400, 'File content does not match DOCX signature (magic bytes mismatch)');
      }
      detectedMimeType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
      break;
    }
    case '.xlsx': {
      if (!isPkZip(buffer)) {
        throw new AppError('INVALID_FILE_SIGNATURE', 400, 'File content does not match XLSX signature (magic bytes mismatch)');
      }
      detectedMimeType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
      break;
    }
    case '.txt': {
      validateTextContent(buffer);
      detectedMimeType = 'text/plain';
      break;
    }
    case '.csv': {
      validateTextContent(buffer);
      detectedMimeType = 'text/csv';
      break;
    }
    default: {
      throw new AppError('UNSUPPORTED_FILE_TYPE', 400, `Unsupported file extension: ${ext}`);
    }
  }

  // Validate declared MIME type compatibility if specified
  if (declaredMimeType) {
    const decl = declaredMimeType.trim().toLowerCase();
    if (decl !== 'application/octet-stream' && decl !== 'binary/octet-stream') {
      const isAllowedForType =
        decl === detectedMimeType ||
        (detectedMimeType === 'image/jpeg' && decl === 'image/pjpeg') ||
        (detectedMimeType === 'text/csv' && ['text/plain', 'application/csv', 'application/vnd.ms-excel'].includes(decl)) ||
        (['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'].includes(detectedMimeType) &&
          ['application/zip', 'application/x-zip-compressed'].includes(decl));

      if (!isAllowedForType) {
        throw new AppError('MIME_TYPE_MISMATCH', 400, `Declared MIME type '${declaredMimeType}' does not match detected type '${detectedMimeType}'`);
      }
    }
  }

  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');

  return {
    valid: true,
    detectedMimeType,
    extension: ext,
    sha256,
  };
}
