import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { resolveUiConfig } from '@salesnergy/shared';
import { DashboardWidgets } from './Dashboard.jsx';
import { WidgetFields } from './WidgetSettings.jsx';
import { defaultMapping } from '../pages/DataExchangePage.jsx';
import { currentMonth } from './common.jsx';

describe('Goal 22 UI', () => {
  it('uses the configured widget order and omits data a user cannot see', () => {
    const config = resolveUiConfig({
      company: { dashboardWidgets: ['targets', 'pipeline', 'sales'] },
      roles: [{ dashboardWidgets: ['targets', 'sales', 'pipeline'] }],
    });
    const result = renderToStaticMarkup(
      <DashboardWidgets
        widgets={config.dashboardWidgets}
        data={{
          sales: null,
          pipeline: [],
          targets: [{ name: 'Example', amount: '500.00', achieved: '10.25', currency: 'PKR' }],
        }}
      />,
    );
    expect(result.indexOf('Target progress')).toBeLessThan(result.indexOf('Deal pipeline'));
    expect(result).not.toContain('Confirmed sales');
    expect(result).toContain('10.25 of 500.00 PKR');
    expect(result).toContain('No activity to show.');
  });

  it('renders accessible ordering controls for visible widgets', () => {
    const html = renderToStaticMarkup(
      <WidgetFields value={['sales', 'pipeline']} onChange={() => {}} />,
    );
    expect(html).toContain('Move Confirmed sales up');
    expect(html).toContain('Move Deal pipeline down');
    expect(html.match(/disabled=""/g)).toHaveLength(2);
    expect(html).toContain('Target progress');
  });

  it('suggests Excel or CSV mappings by normalized heading and preserves unmatched columns', () => {
    expect(
      defaultMapping(['name', 'salePrice', 'sku', 'notes'], ['SKU', 'Name', 'Sale Price']),
    ).toEqual({ name: 1, salePrice: 2, sku: 0 });
  });

  it('starts the reporting month in Pakistan time', () => {
    expect(currentMonth(new Date('2026-11-30T20:00:00Z'))).toEqual({
      from: '2026-12-01',
      to: '2026-12-01',
    });
  });
});
