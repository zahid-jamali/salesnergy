import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import yauzl from 'yauzl';
import { AppError } from '../../lib/errors.js';
import { splitCsv } from '../bank/csv.js';
import { toCsv } from '../reports/csv.js';

export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const MAX_EXPANDED_BYTES = 24 * 1024 * 1024;
const MAX_COLUMNS = 40;
const MAX_CELL = 2000;
const invalid = (message) => new AppError('INVALID_SPREADSHEET', 400, message);

function verifyWorkbook(bytes) {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(bytes, { lazyEntries: true, validateEntrySizes: true }, (err, zip) => {
      if (err) return reject(invalid('Choose a valid Excel workbook.'));
      let size = 0;
      let expanded = 0;
      const seen = new Set();
      const fail = () => {
        zip.close();
        reject(invalid('The Excel workbook contains unsupported content or is too large.'));
      };
      zip.on('error', fail);
      zip.on('end', () => {
        if (!seen.has('xl/workbook.xml') || !seen.has('[Content_Types].xml')) return fail();
        resolve();
      });
      zip.on('entry', (entry) => {
        const file = entry.fileName;
        size += entry.uncompressedSize;
        if (
          size > MAX_EXPANDED_BYTES ||
          seen.size >= 300 ||
          seen.has(file) ||
          /(?:vbaProject|externalLinks|embeddings|\.bin$)/i.test(file) ||
          entry.generalPurposeBitFlag & 1
        )
          return fail();
        seen.add(file);
        if (file.endsWith('/')) {
          zip.readEntry();
          return;
        }
        zip.openReadStream(entry, (streamError, stream) => {
          if (streamError) return fail();
          stream.on('error', fail);
          stream.on('data', (chunk) => {
            expanded += chunk.length;
            if (expanded > MAX_EXPANDED_BYTES) {
              stream.destroy();
              fail();
            }
          });
          stream.once('end', () => zip.readEntry());
        });
      });
      zip.readEntry();
    });
  });
}

async function workbookRows(bytes, maximum) {
  await verifyWorkbook(bytes);
  const book = new ExcelJS.Workbook();
  try {
    await book.xlsx.load(bytes);
  } catch {
    throw invalid('Choose a valid Excel workbook.');
  }
  if (book.worksheets.length !== 1) throw invalid('Use a workbook with one sheet.');
  const sheet = book.worksheets[0];
  if (sheet.rowCount > maximum + 1 || sheet.columnCount > MAX_COLUMNS)
    throw invalid('The worksheet has too many rows or columns.');
  const rows = [];
  sheet.eachRow({ includeEmpty: true }, (row) => {
    const cells = [];
    row.eachCell({ includeEmpty: true }, (cell) => {
      if (
        cell.value !== null &&
        cell.value !== undefined &&
        !['string', 'number'].includes(typeof cell.value)
      ) {
        throw invalid('Use plain text or numbers in spreadsheet cells.');
      }
      if (
        typeof cell.value === 'number' &&
        (!Number.isFinite(cell.value) || Math.abs(cell.value) >= 1e15)
      ) {
        throw invalid('Store long numbers as text to keep their exact digits.');
      }
      cells.push(String(cell.value ?? ''));
    });
    rows.push(cells);
  });
  return rows;
}

export async function readSpreadsheet(bytes, filename, maximum) {
  if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > MAX_UPLOAD_BYTES)
    throw invalid('Choose a CSV or Excel file up to 5 MB.');
  let rows;
  if (/\.xlsx$/i.test(filename)) {
    rows = await workbookRows(bytes, maximum);
  } else if (/\.csv$/i.test(filename)) {
    let text;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      throw invalid('Save the CSV file as UTF-8.');
    }
    if (/[\p{Cc}&&[^\t\r\n]]/v.test(text)) throw invalid('Choose a CSV text file.');
    const parsed = splitCsv(text);
    if (parsed.error) throw invalid(parsed.error);
    rows = parsed.rows;
  } else {
    throw invalid('Choose a .csv or .xlsx file.');
  }
  if (rows.length > maximum + 1)
    throw invalid(`Your plan allows up to ${maximum} data rows per file.`);
  if (rows.some((row) => row.length > MAX_COLUMNS || row.some((cell) => cell.length > MAX_CELL)))
    throw invalid('Some rows or cells are too long.');
  const [headers, ...data] = rows;
  if (!headers?.some((s) => s.trim())) throw invalid('Add column headings to the first row.');
  return {
    headers: headers.map((h) => h.trim()),
    rows: data
      .map((cells, i) => ({ cells, row: i + 2 }))
      .filter(({ cells }) => cells.some((s) => s.trim())),
  };
}

export async function renderDataFile(format, headers, rows, title = 'Sales report') {
  if (format === 'csv') return Buffer.from(toCsv(headers, rows));
  if (format === 'xlsx') {
    const book = new ExcelJS.Workbook();
    const sheet = book.addWorksheet('Data');
    sheet.addRow(headers).font = { bold: true };
    for (const row of rows) sheet.addRow(row.map((value) => String(value ?? '')));
    sheet.columns.forEach((c) => {
      c.width = 25;
    });
    return Buffer.from(await book.xlsx.writeBuffer());
  }
  return new Promise((resolve, reject) => {
    const pdf = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 32 });
    const chunks = [];
    pdf.on('data', (chunk) => chunks.push(chunk));
    pdf.on('error', reject);
    pdf.on('end', () => resolve(Buffer.concat(chunks)));
    const width = (pdf.page.width - 64) / headers.length;
    const printRow = (cells, y) =>
      cells.forEach((cell, i) => {
        pdf.text(String(cell ?? ''), 32 + width * i, y, {
          width: width - 8,
          lineBreak: false,
          ellipsis: true,
        });
      });
    const heading = () => {
      pdf.font('Helvetica-Bold').fontSize(14).text(title, 32, 32);
      pdf.fontSize(9);
      printRow(headers, 59);
      pdf
        .moveTo(32, 72)
        .lineTo(pdf.page.width - 32, 72)
        .stroke();
      pdf.font('Helvetica');
    };
    heading();
    let y = 80;
    for (const row of rows) {
      if (y > pdf.page.height - 45) {
        pdf.addPage();
        heading();
        y = 80;
      }
      printRow(row, y);
      y += 15;
    }
    pdf.end();
  });
}
