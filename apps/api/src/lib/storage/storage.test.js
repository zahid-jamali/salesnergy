// @ts-check
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { LocalDiskDriver } from './local-driver.js';
import {
  validateFile,
  isPng,
  isJpeg,
  isWebp,
  isPdf,
  isPkZip,
} from './file-validator.js';
import { AppError } from '../errors.js';

describe('File Validator', () => {
  const validPng = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.from('png-body-data'),
  ]);
  const validJpg = Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
    Buffer.from('jpeg-body-data'),
  ]);
  const validWebp = Buffer.concat([
    Buffer.from('RIFF'),
    Buffer.from([0x24, 0x00, 0x00, 0x00]),
    Buffer.from('WEBP'),
    Buffer.from('VP8 '),
  ]);
  const validPdf = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF');
  const validDocx = Buffer.concat([
    Buffer.from([0x50, 0x4b, 0x03, 0x04]),
    Buffer.from('word-document-data'),
  ]);
  const validXlsx = Buffer.concat([
    Buffer.from([0x50, 0x4b, 0x03, 0x04]),
    Buffer.from('spreadsheet-data'),
  ]);
  const validTxt = Buffer.from('Plain text content\nLine 2\tTabbed.', 'utf-8');
  const validCsv = Buffer.from('sku,name,price\nIT-01,Laptop,150000\nIT-02,Mouse,2500\n', 'utf-8');

  describe('Valid Files', () => {
    it('validates PNG buffer', () => {
      const res = validateFile({ buffer: validPng, originalName: 'photo.png' });
      expect(res.valid).toBe(true);
      expect(res.detectedMimeType).toBe('image/png');
      expect(res.extension).toBe('.png');
      expect(res.sha256).toHaveLength(64);
    });

    it('validates JPEG buffer (.jpg and .jpeg)', () => {
      const res1 = validateFile({ buffer: validJpg, originalName: 'image.jpg' });
      expect(res1.valid).toBe(true);
      expect(res1.detectedMimeType).toBe('image/jpeg');
      expect(res1.extension).toBe('.jpg');

      const res2 = validateFile({ buffer: validJpg, originalName: 'image.jpeg' });
      expect(res2.valid).toBe(true);
      expect(res2.detectedMimeType).toBe('image/jpeg');
      expect(res2.extension).toBe('.jpeg');
    });

    it('validates WebP buffer', () => {
      const res = validateFile({ buffer: validWebp, originalName: 'graphic.webp' });
      expect(res.valid).toBe(true);
      expect(res.detectedMimeType).toBe('image/webp');
      expect(res.extension).toBe('.webp');
    });

    it('validates PDF buffer', () => {
      const res = validateFile({ buffer: validPdf, originalName: 'invoice.pdf' });
      expect(res.valid).toBe(true);
      expect(res.detectedMimeType).toBe('application/pdf');
      expect(res.extension).toBe('.pdf');
    });

    it('validates DOCX buffer', () => {
      const res = validateFile({ buffer: validDocx, originalName: 'quotation.docx' });
      expect(res.valid).toBe(true);
      expect(res.detectedMimeType).toBe('application/vnd.openxmlformats-officedocument.wordprocessingml.document');
      expect(res.extension).toBe('.docx');
    });

    it('validates XLSX buffer', () => {
      const res = validateFile({ buffer: validXlsx, originalName: 'pricing.xlsx' });
      expect(res.valid).toBe(true);
      expect(res.detectedMimeType).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      expect(res.extension).toBe('.xlsx');
    });

    it('validates TXT buffer', () => {
      const res = validateFile({ buffer: validTxt, originalName: 'readme.txt' });
      expect(res.valid).toBe(true);
      expect(res.detectedMimeType).toBe('text/plain');
      expect(res.extension).toBe('.txt');
    });

    it('validates CSV buffer', () => {
      const res = validateFile({ buffer: validCsv, originalName: 'items.csv' });
      expect(res.valid).toBe(true);
      expect(res.detectedMimeType).toBe('text/csv');
      expect(res.extension).toBe('.csv');
    });

    it('accepts compatible declared MIME types', () => {
      const res = validateFile({
        buffer: validPng,
        originalName: 'photo.png',
        declaredMimeType: 'image/png',
      });
      expect(res.valid).toBe(true);
    });
  });

  describe('Magic Bytes Detection Helpers', () => {
    it('correctly identifies buffer signatures', () => {
      expect(isPng(validPng)).toBe(true);
      expect(isPng(validJpg)).toBe(false);

      expect(isJpeg(validJpg)).toBe(true);
      expect(isJpeg(validPng)).toBe(false);

      expect(isWebp(validWebp)).toBe(true);
      expect(isWebp(validPng)).toBe(false);

      expect(isPdf(validPdf)).toBe(true);
      expect(isPdf(validPng)).toBe(false);

      expect(isPkZip(validDocx)).toBe(true);
      expect(isPkZip(validTxt)).toBe(false);
    });
  });

  describe('Spoofed Extension Detection', () => {
    it('rejects text file disguised as PNG', () => {
      expect(() =>
        validateFile({ buffer: Buffer.from('hello world not a png'), originalName: 'fake.png' }),
      ).toThrowError(/magic bytes mismatch/i);
    });

    it('rejects text file disguised as JPEG', () => {
      expect(() =>
        validateFile({ buffer: Buffer.from('hello world not a jpeg'), originalName: 'fake.jpg' }),
      ).toThrowError(/magic bytes mismatch/i);
    });

    it('rejects text file disguised as WebP', () => {
      expect(() =>
        validateFile({ buffer: Buffer.from('hello world not a webp'), originalName: 'fake.webp' }),
      ).toThrowError(/magic bytes mismatch/i);
    });

    it('rejects text file disguised as PDF', () => {
      expect(() =>
        validateFile({ buffer: Buffer.from('hello world not a pdf'), originalName: 'fake.pdf' }),
      ).toThrowError(/magic bytes mismatch/i);
    });

    it('rejects text file disguised as DOCX', () => {
      expect(() =>
        validateFile({ buffer: Buffer.from('hello world not a docx'), originalName: 'fake.docx' }),
      ).toThrowError(/magic bytes mismatch/i);
    });

    it('rejects PNG file renamed to PDF', () => {
      expect(() =>
        validateFile({ buffer: validPng, originalName: 'spoofed.pdf' }),
      ).toThrowError(/magic bytes mismatch/i);
    });
  });

  describe('Strict SVG Rejection', () => {
    it('rejects .svg extension', () => {
      expect(() =>
        validateFile({
          buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><circle r="5"/></svg>'),
          originalName: 'logo.svg',
        }),
      ).toThrowError('SVG files are not permitted for security reasons');
    });

    it('rejects image/svg+xml declared MIME type', () => {
      expect(() =>
        validateFile({
          buffer: validPng,
          originalName: 'logo.png',
          declaredMimeType: 'image/svg+xml',
        }),
      ).toThrowError('SVG files are not permitted for security reasons');
    });

    it('rejects file containing <svg tag disguised as PNG or TXT', () => {
      const disguisedSvg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
      expect(() =>
        validateFile({ buffer: disguisedSvg, originalName: 'innocent.txt' }),
      ).toThrowError('SVG files are not permitted for security reasons');
    });
  });

  describe('Executable & Script Rejection', () => {
    it.each(['.exe', '.sh', '.bat', '.cmd', '.js', '.py', '.php', '.ps1', '.vbs'])(
      'rejects executable extension %s immediately',
      (ext) => {
        expect(() =>
          validateFile({ buffer: Buffer.from('code'), originalName: `malware${ext}` }),
        ).toThrowError(/executable and script files are strictly rejected/i);
      },
    );
  });

  describe('Text and CSV Safety', () => {
    it('rejects text files with null bytes', () => {
      const nullByteBuf = Buffer.from('Hello\0World', 'utf-8');
      expect(() =>
        validateFile({ buffer: nullByteBuf, originalName: 'binary.txt' }),
      ).toThrowError(/must not contain binary null bytes/i);
    });

    it('rejects text files with binary control characters', () => {
      const ctrlBuf = Buffer.from([0x48, 0x65, 0x07, 0x6c, 0x6f]); // 0x07 = BEL
      expect(() =>
        validateFile({ buffer: ctrlBuf, originalName: 'control.txt' }),
      ).toThrowError(/must not contain binary control characters/i);
    });

    it('rejects text files with <script tag', () => {
      const scriptBuf = Buffer.from('hello <script>alert(1)</script> world', 'utf-8');
      expect(() =>
        validateFile({ buffer: scriptBuf, originalName: 'notes.txt' }),
      ).toThrowError(/must not contain html or executable scripts/i);
    });

    it('rejects text files with <?php tag', () => {
      const phpBuf = Buffer.from('hello <?php phpinfo(); ?> world', 'utf-8');
      expect(() =>
        validateFile({ buffer: phpBuf, originalName: 'notes.txt' }),
      ).toThrowError(/must not contain html or executable scripts/i);
    });

    it('rejects text files with <html> tag', () => {
      const htmlBuf = Buffer.from('<html><body>Click here</body></html>', 'utf-8');
      expect(() =>
        validateFile({ buffer: htmlBuf, originalName: 'page.txt' }),
      ).toThrowError(/must not contain html or executable scripts/i);
    });
  });

  describe('Size and input limits', () => {
    it('rejects empty files', () => {
      expect(() =>
        validateFile({ buffer: Buffer.alloc(0), originalName: 'empty.png' }),
      ).toThrowError(/file is empty/i);
    });

    it('rejects files exceeding maxFileMb', () => {
      const twoMb = Buffer.alloc(2 * 1024 * 1024);
      twoMb[0] = 0x89;
      twoMb[1] = 0x50;
      twoMb[2] = 0x4e;
      twoMb[3] = 0x47;
      twoMb[4] = 0x0d;
      twoMb[5] = 0x0a;
      twoMb[6] = 0x1a;
      twoMb[7] = 0x0a;

      expect(() =>
        validateFile({ buffer: twoMb, originalName: 'large.png', maxFileMb: 1 }),
      ).toThrowError(/exceeds the limit of 1 MB/i);
    });

    it('rejects files without extension or with unsupported extensions', () => {
      expect(() =>
        validateFile({ buffer: validPng, originalName: 'noext' }),
      ).toThrowError(/not supported/i);

      expect(() =>
        validateFile({ buffer: validPng, originalName: 'archive.tar' }),
      ).toThrowError(/not supported/i);
    });
  });
});

describe('LocalDiskDriver', () => {
  let tempDir;
  let driver;

  beforeAll(async () => {
    tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'salesnergy-storage-test-'));
    driver = new LocalDiskDriver({ storageRoot: tempDir });
  });

  afterAll(async () => {
    try {
      await fs.promises.rm(tempDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup error
    }
  });

  describe('Path Traversal Protection', () => {
    it('rejects keys containing .. traversal', () => {
      expect(() => driver.resolvePath('../secret.txt')).toThrowError(AppError);
      expect(() => driver.resolvePath('folder/../../secret.txt')).toThrowError(AppError);
    });

    it('rejects keys with leading slashes or backslashes', () => {
      expect(() => driver.resolvePath('/etc/passwd')).toThrowError(/path traversal/i);
      expect(() => driver.resolvePath('\\Windows\\System32')).toThrowError(/path traversal/i);
    });

    it('rejects absolute paths with drive letters', () => {
      expect(() => driver.resolvePath('C:\\malicious\\file.txt')).toThrowError(/path traversal/i);
      expect(() => driver.resolvePath('D:/malicious/file.txt')).toThrowError(/path traversal/i);
    });

    it('rejects null bytes in key', () => {
      expect(() => driver.resolvePath('valid/path\0/evil.txt')).toThrowError(/path traversal/i);
    });

    it('rejects URL-encoded traversal', () => {
      expect(() => driver.resolvePath('%2e%2e/secret.txt')).toThrowError(/path traversal/i);
      expect(() => driver.resolvePath('folder/%2e%2e/secret.txt')).toThrowError(/path traversal/i);
    });

    it('rejects empty or non-string keys', () => {
      // @ts-ignore
      expect(() => driver.resolvePath('')).toThrowError(/non-empty string/i);
      // @ts-ignore
      expect(() => driver.resolvePath(null)).toThrowError(/non-empty string/i);
    });
  });

  describe('File Operations (write, read, exists, delete)', () => {
    const testKey = 'tenant-123/2026/11/test-file.txt';
    const testBuffer = Buffer.from('Hello Local Storage!', 'utf-8');

    it('writes buffer atomically and creates nested directories', async () => {
      const res = await driver.writeBuffer(testKey, testBuffer);
      expect(res.storageKey).toBe(testKey);
      expect(res.size).toBe(testBuffer.length);

      const exists = await driver.exists(testKey);
      expect(exists).toBe(true);
    });

    it('reads buffer correctly', async () => {
      const readBuf = await driver.readBuffer(testKey);
      expect(readBuf.toString('utf-8')).toBe('Hello Local Storage!');
    });

    it('streams file via createReadStream', async () => {
      const stream = driver.createReadStream(testKey);
      const chunks = [];
      for await (const chunk of stream) {
        chunks.push(chunk);
      }
      const readBuf = Buffer.concat(chunks);
      expect(readBuf.toString('utf-8')).toBe('Hello Local Storage!');
    });

    it('writes from a readable stream atomically', async () => {
      const streamKey = 'tenant-123/stream-test.txt';
      const sourceStream = Readable.from(['Streamed ', 'data ', 'content']);
      await driver.writeStream(streamKey, sourceStream);

      expect(await driver.exists(streamKey)).toBe(true);
      const content = await driver.readBuffer(streamKey);
      expect(content.toString('utf-8')).toBe('Streamed data content');
    });

    it('deletes existing file and returns true', async () => {
      expect(await driver.exists(testKey)).toBe(true);
      const deleted = await driver.delete(testKey);
      expect(deleted).toBe(true);
      expect(await driver.exists(testKey)).toBe(false);
    });

    it('returns false when deleting a non-existent file', async () => {
      const deleted = await driver.delete('non-existent-key.txt');
      expect(deleted).toBe(false);
    });

    it('exists returns false for non-existent file', async () => {
      expect(await driver.exists('missing/file.png')).toBe(false);
    });
  });
});
