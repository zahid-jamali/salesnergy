// @ts-check
import busboy from 'busboy';
import { AppError } from '../../lib/errors.js';
import { MAX_CSV_BYTES, parseStatementCsv } from './csv.js';
import { statementHeaderSchema } from './schemas.js';

const invalidUpload = () => new AppError('INVALID_UPLOAD', 400, 'Choose one CSV statement file.');

/** @param {import('express').Request} req */
export async function readStatementUpload(req) {
  const { fields, chunks, fileName } = await new Promise((resolve, reject) => {
    let form;
    try {
      form = busboy({
        headers: req.headers,
        limits: { files: 1, fields: 5, parts: 7, fieldSize: 256, fileSize: MAX_CSV_BYTES + 1 },
      });
    } catch {
      reject(invalidUpload());
      return;
    }
    const fields = Object.create(null);
    /** @type {Buffer[]} */
    const chunks = [];
    let fileName = '';
    let problem;
    const invalid = () => {
      problem ??= invalidUpload();
    };
    form.on('file', (name, stream, info) => {
      fileName = info.filename?.replace(/[\p{Cc}\p{Cf}]/gu, '').slice(0, 255);
      if (name !== 'file' || !/\.csv$/i.test(fileName)) invalid();
      stream.on('data', (chunk) => {
        if (!problem) chunks.push(chunk);
      });
      stream.on('limit', () => {
        problem = new AppError('FILE_TOO_LARGE', 413, 'The file is larger than 2 MB.');
      });
      stream.on('error', () => reject(invalidUpload()));
    });
    form.on('field', (name, value, info) => {
      if (info.valueTruncated || Object.hasOwn(fields, name)) invalid();
      fields[name] = value;
    });
    form.on('filesLimit', invalid);
    form.on('fieldsLimit', invalid);
    form.on('partsLimit', invalid);
    form.on('error', () => reject(invalidUpload()));
    req.once('aborted', () => form.destroy(invalidUpload()));
    form.on('close', () => {
      if (problem || !fileName) reject(problem ?? invalidUpload());
      else resolve({ fields, chunks, fileName });
    });
    req.pipe(form);
  });
  const header = statementHeaderSchema.parse(fields);
  const { lines, errors } = parseStatementCsv(Buffer.concat(chunks));
  if (errors.length) {
    const { row, message } = errors[0];
    throw new AppError('INVALID_BANK_CSV', 400, row ? `Row ${row}: ${message}` : message, {
      rows: errors,
    });
  }
  return { ...header, lines, fileName, source: /** @type {const} */ ('csv') };
}
