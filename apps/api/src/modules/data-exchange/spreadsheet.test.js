import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { readSpreadsheet, renderDataFile } from './spreadsheet.js';

describe('spreadsheet formats', () => {
  it('round-trips Excel string values exactly', async () => {
    const content = await renderDataFile(
      'xlsx',
      ['SKU', 'Amount'],
      [['0012', '9000000000000000.01']],
    );
    expect(await readSpreadsheet(content, 'table.xlsx', 2)).toEqual({
      headers: ['SKU', 'Amount'],
      rows: [{ row: 2, cells: ['0012', '9000000000000000.01'] }],
    });
  });

  it('reports physical CSV row numbers and enforces row limits', async () => {
    const csv = Buffer.from('name,city\n"A, Ltd.",Lahore\n\nB,Karachi\n');
    expect((await readSpreadsheet(csv, 'table.csv', 3)).rows.map((r) => r.row)).toEqual([2, 4]);
    await expect(readSpreadsheet(csv, 'table.csv', 2)).rejects.toMatchObject({ status: 400 });
  });

  it('keeps formula-like Excel cells as strings on export and refuses formula cells on import', async () => {
    const safe = await renderDataFile('xlsx', ['Name'], [['=1+1']]);
    expect((await readSpreadsheet(safe, 'table.xlsx', 2)).rows[0].cells).toEqual(['=1+1']);
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Data');
    sheet.addRow(['Name']);
    sheet.addRow([{ formula: '1+1', result: 2 }]);
    await expect(
      readSpreadsheet(Buffer.from(await workbook.xlsx.writeBuffer()), 'table.xlsx', 2),
    ).rejects.toMatchObject({ status: 400 });
    const csv = String(await renderDataFile('csv', ['Name'], [[' =1+1'], ['-2.50']]));
    expect(csv).toContain("' =1+1");
    expect(csv).toContain('\r\n-2.50\r\n');
  });

  it('writes a downloadable PDF document', async () => {
    const pdf = await renderDataFile('pdf', ['Order', 'Amount'], [['SO-1', '122.00']]);
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pdf.toString('latin1')).toContain('%%EOF');
  });
});
