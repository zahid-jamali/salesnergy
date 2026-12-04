import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { CalendarAgenda, calendarPeriod } from './DeskCalendar.jsx';
import { DeskCalculator } from './DeskCalculator.jsx';
import { DeskEntryCard } from './DeskEntries.jsx';
import { companyToday, DeskPages } from './common.jsx';

describe('Goal 23 UI', () => {
  it('renders linked CRM closes, task deadlines and holidays in date order', () => {
    const markup = renderToStaticMarkup(
      <MemoryRouter>
        <CalendarAgenda
          dealLabel="Opportunity"
          entries={[
            { id: 't', kind: 'tasks', title: 'Call supplier', day: '2026-12-22', done: true },
            { id: 'h', kind: 'holidays', title: 'Company holiday', day: '2026-12-10' },
          ]}
          deals={[{ id: 'd', title: 'Renewal', day: '2026-12-20' }]}
        />
      </MemoryRouter>,
    );
    expect(markup).toContain('Opportunity expected to close');
    expect(markup).toContain('href="/deals/d"');
    expect(markup.indexOf('Company holiday')).toBeLessThan(markup.indexOf('Renewal'));
    expect(markup.indexOf('Renewal')).toBeLessThan(markup.indexOf('Call supplier'));
    expect(markup).toContain('(done)');
  });

  it('navigates across years and includes the last day of leap-year February', () => {
    expect(calendarPeriod('2026-12', 1)).toMatchObject({ from: '2027-01-01', to: '2027-01-31' });
    expect(calendarPeriod('2028-03', -1)).toMatchObject({ from: '2028-02-01', to: '2028-02-29' });
  });

  it('uses the company timezone for reminders and falls back for legacy invalid settings', () => {
    const now = new Date('2026-12-04T20:00:00Z');
    expect(companyToday('Asia/Karachi', now)).toBe('2026-12-05');
    expect(companyToday('UTC', now)).toBe('2026-12-04');
    expect(companyToday('unknown-zone', now)).toBe('2026-12-05');
  });

  it('shows read-only entry details as text and omits all write controls', () => {
    const markup = renderToStaticMarkup(
      <DeskEntryCard
        canWrite={false}
        entry={{
          kind: 'tasks',
          title: '<img src=image>',
          body: 'Call first.',
          done: false,
          priority: 'high',
          day: '2026-12-04',
          reminderDay: '2026-12-01',
        }}
      />,
    );
    expect(markup).toContain('&lt;img src=image&gt;');
    expect(markup).toContain('Due 2026-12-04');
    expect(markup).toContain('Reminder 2026-12-01');
    expect(markup).not.toContain('<button');
  });

  it('renders labelled decimal input fields and a live result region', () => {
    const markup = renderToStaticMarkup(<DeskCalculator />);
    expect(markup).toContain('Selling price');
    expect(markup).toContain('>Cost');
    expect(markup.match(/inputMode="decimal"/gi)).toHaveLength(2);
    expect(markup).toContain('aria-live="polite"');
    expect(markup).toContain('type="submit"');
  });

  it('renders pagination only when another page can be reached', () => {
    expect(renderToStaticMarkup(<DeskPages offset={0} hasMore={false} />)).toBe('');
    expect(renderToStaticMarkup(<DeskPages offset={50} hasMore={false} />)).toContain('Page 2');
  });
});
