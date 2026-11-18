// @ts-check
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { AppError } from '../errors.js';

export class LocalDiskDriver {
  /**
   * @param {string | { storagePath?: string; storageRoot?: string }} [configOrRoot]
   */
  constructor(configOrRoot) {
    let root;
    if (typeof configOrRoot === 'string') {
      root = configOrRoot;
    } else if (configOrRoot && typeof configOrRoot === 'object') {
      root = configOrRoot.storagePath || configOrRoot.storageRoot;
    }
    this.storageRoot = path.resolve(root || process.env.STORAGE_PATH || path.resolve(process.cwd(), 'uploads'));
  }

  /**
   * Resolves a storage key to an absolute path, strictly forbidding path traversal.
   * @param {string} storageKey
   * @returns {string}
   */
  resolvePath(storageKey) {
    if (typeof storageKey !== 'string' || !storageKey.trim()) {
      throw new AppError('INVALID_KEY', 400, 'Storage key must be a non-empty string');
    }

    let decoded = storageKey;
    try {
      decoded = decodeURIComponent(storageKey);
    } catch {
      // Keep original if decoding fails
    }

    if (
      storageKey.includes('\0') ||
      decoded.includes('\0') ||
      storageKey.includes('..') ||
      decoded.includes('..') ||
      storageKey.startsWith('/') ||
      storageKey.startsWith('\\') ||
      decoded.startsWith('/') ||
      decoded.startsWith('\\') ||
      path.isAbsolute(storageKey) ||
      path.isAbsolute(decoded) ||
      /^[a-zA-Z]:/.test(storageKey) ||
      /^[a-zA-Z]:/.test(decoded)
    ) {
      throw new AppError('PATH_TRAVERSAL', 400, 'Security error: path traversal detected');
    }

    const resolved = path.resolve(this.storageRoot, storageKey);
    const rootWithSep = this.storageRoot.endsWith(path.sep)
      ? this.storageRoot
      : this.storageRoot + path.sep;

    if (resolved !== this.storageRoot && !resolved.startsWith(rootWithSep)) {
      throw new AppError('PATH_TRAVERSAL', 400, 'Security error: path traversal detected');
    }

    return resolved;
  }

  /**
   * Writes a buffer atomically to disk.
   * Ensures parent directories exist.
   * @param {string} storageKey
   * @param {Buffer} buffer
   * @returns {Promise<{ storageKey: string, size: number }>}
   */
  async writeBuffer(storageKey, buffer) {
    if (!Buffer.isBuffer(buffer)) {
      throw new AppError('INVALID_INPUT', 400, 'Expected a Buffer for writeBuffer');
    }

    const filePath = this.resolvePath(storageKey);
    const dir = path.dirname(filePath);
    await fs.promises.mkdir(dir, { recursive: true });

    const tempPath = `${filePath}.tmp.${Date.now()}.${crypto.randomBytes(6).toString('hex')}`;
    try {
      await fs.promises.writeFile(tempPath, buffer);
      try {
        await fs.promises.rename(tempPath, filePath);
      } catch {
        // Fallback on Windows if rename fails due to existing target file
        await fs.promises.unlink(filePath).catch(() => {});
        await fs.promises.rename(tempPath, filePath);
      }
      return { storageKey, size: buffer.length };
    } catch (err) {
      try {
        await fs.promises.unlink(tempPath);
      } catch {
        // ignore cleanup error
      }
      throw err;
    }
  }

  /**
   * Writes a readable stream atomically to disk.
   * Ensures parent directories exist.
   * @param {string} storageKey
   * @param {import('node:stream').Readable} stream
   * @returns {Promise<{ storageKey: string }>}
   */
  async writeStream(storageKey, stream) {
    if (!stream || typeof stream.pipe !== 'function') {
      throw new AppError('INVALID_INPUT', 400, 'Expected a readable stream for writeStream');
    }

    const filePath = this.resolvePath(storageKey);
    const dir = path.dirname(filePath);
    await fs.promises.mkdir(dir, { recursive: true });

    const tempPath = `${filePath}.tmp.${Date.now()}.${crypto.randomBytes(6).toString('hex')}`;
    try {
      const out = fs.createWriteStream(tempPath);
      await pipeline(stream, out);
      try {
        await fs.promises.rename(tempPath, filePath);
      } catch {
        // Fallback on Windows if rename fails due to existing target file
        await fs.promises.unlink(filePath).catch(() => {});
        await fs.promises.rename(tempPath, filePath);
      }
      return { storageKey };
    } catch (err) {
      try {
        await fs.promises.unlink(tempPath);
      } catch {
        // ignore cleanup error
      }
      throw err;
    }
  }

  /**
   * Creates and returns a readable stream for the file.
   * @param {string} storageKey
   * @returns {fs.ReadStream}
   */
  createReadStream(storageKey) {
    const filePath = this.resolvePath(storageKey);
    return fs.createReadStream(filePath);
  }

  /**
   * Reads a stored file entirely into a Buffer.
   * @param {string} storageKey
   * @returns {Promise<Buffer>}
   */
  async readBuffer(storageKey) {
    const filePath = this.resolvePath(storageKey);
    return await fs.promises.readFile(filePath);
  }

  /**
   * Removes file from disk if it exists.
   * Returns true if file was removed, false if it did not exist.
   * @param {string} storageKey
   * @returns {Promise<boolean>}
   */
  async delete(storageKey) {
    const filePath = this.resolvePath(storageKey);
    try {
      await fs.promises.unlink(filePath);
      return true;
    } catch (err) {
      if (/** @type {NodeJS.ErrnoException} */ (err).code === 'ENOENT') {
        return false;
      }
      throw err;
    }
  }

  /**
   * Checks if file exists on disk.
   * @param {string} storageKey
   * @returns {Promise<boolean>}
   */
  async exists(storageKey) {
    const filePath = this.resolvePath(storageKey);
    try {
      await fs.promises.access(filePath, fs.constants.F_OK);
      return true;
    } catch {
      return false;
    }
  }
}
