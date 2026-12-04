import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ReportActions, ReportSections, ReportTable } from './ReportTable.jsx';
import { findReport, reportRows, reportSections } from './helpers.js';

describe('Goal 21 report UI', () => {
  it('renders API cash-flow groups with exact amounts and column totals', () => {
    const columns = findReport('cash-flow').columns;
    const rows = reportRows({
      groups: [{ source: 'bank_adjustment', inflow: '0.00', outflow: '1234.05', net: '-1234.05' }],
    });
    const html = renderToStaticMarkup(
      <ReportTable columns={columns} rows={rows} totals={{ moneyOut: '1234.05' }} />,
    );
    expect(html).toContain('Bank adjustment');
    expect(html).toContain('-1,234.05');
    expect(html).toContain('<tfoot>');
    expect(html).toContain('scope="col"');
    expect(html).toContain('overflow-x-auto');
  });

  it('renders customer and vendor withholding separately and escapes names', () => {
    const rows = reportRows({
      receivable: [{ month: '2026-10', partyName: '<Customer>', amount: '10.00' }],
      payable: [{ month: '2026-10', partyName: 'Vendor', amount: '5.00' }],
    });
    const html = renderToStaticMarkup(
      <ReportTable columns={findReport('withholding').columns} rows={rows} />,
    );
    expect(html).toContain('Deducted by customer');
    expect(html).toContain('Deducted from vendor');
    expect(html).toContain('&lt;Customer&gt;');
  });

  it('shows comparison rows and totals in the statement table', () => {
    const sections = reportSections({
      income: [{ code: '4100', name: 'Sales', amount: '150.00', compareAmount: '100.00' }],
    });
    const html = renderToStaticMarkup(<ReportSections sections={sections} compare />);
    expect(html).toContain('Compare');
    expect(html).toContain('Total income');
    expect(html.match(/100\.00/g)).toHaveLength(2);
  });

  it('disables export and print until report data is ready', () => {
    const html = renderToStaticMarkup(<ReportActions disabled onDownload={() => {}} />);
    expect(html.match(/disabled=""/g)).toHaveLength(2);
    expect(html).toContain('print:hidden');
  });
});
