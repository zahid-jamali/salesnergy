import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { Button, MessageBar } from '@salesnergy/ui';
import { useAuth } from '../auth/AuthContext.jsx';
import { useLabel } from '../ui-config/UiConfigContext.jsx';
import { DeskEntries } from './DeskEntries.jsx';
import { companyToday, QueryStatus } from './common.jsx';

export function calendarPeriod(month, shift = 0) {
  const [year, number] = month.split('-').map(Number);
  const date = new Date(Date.UTC(year, number - 1 + shift, 1));
  const last = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0));
  return {
    from: date.toISOString().slice(0, 10),
    to: last.toISOString().slice(0, 10),
    label: new Intl.DateTimeFormat('en', {
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(date),
  };
}

export function CalendarAgenda({ entries, deals, dealLabel }) {
  const items = [...entries, ...deals.map((deal) => ({ ...deal, kind: 'deal' }))].sort(
    (a, b) => a.day.localeCompare(b.day) || a.title.localeCompare(b.title),
  );
  if (!items.length) return <p>Nothing scheduled this month.</p>;
  const labels = {
    events: 'Event',
    holidays: 'Holiday',
    tasks: 'Task due',
    deal: `${dealLabel} expected to close`,
  };
  return (
    <ol className="grid gap-3">
      {items.map((item) => (
        <li
          key={`${item.kind}-${item.id}`}
          className="grid gap-1 break-words border-b border-line pb-2"
        >
          <time dateTime={item.day} className="text-ink-secondary">
            {item.day}
          </time>
          <p>
            {labels[item.kind]}{' '}
            {item.kind === 'deal' ? (
              <Link to={`/deals/${item.id}`}>{item.title}</Link>
            ) : (
              <strong>{item.title}</strong>
            )}
            {item.done && ' (done)'}
          </p>
        </li>
      ))}
    </ol>
  );
}

export function DeskCalendar({ access }) {
  const { api, user } = useAuth();
  const dealLabel = useLabel('deal');
  const [month, setMonth] = useState(() => companyToday(access.timezone).slice(0, 7));
  const [mode, setMode] = useState('agenda');
  const { from, to, label } = calendarPeriod(month);
  const query = useQuery({
    queryKey: ['desk', user?.id, 'calendar', from],
    queryFn: () => api.deskCalendar({ from, to }).then((response) => response.data),
    enabled: mode === 'agenda',
  });
  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap gap-2">
        {[
          ['agenda', 'Agenda'],
          ['events', 'My events'],
          ['holidays', 'Company holidays'],
        ].map(([value, name]) => (
          <Button
            key={value}
            variant={mode === value ? 'primary' : 'secondary'}
            aria-pressed={mode === value}
            onClick={() => setMode(value)}
          >
            {name}
          </Button>
        ))}
      </div>
      {mode === 'agenda' ? (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <Button
              variant="secondary"
              onClick={() => setMonth(calendarPeriod(month, -1).from.slice(0, 7))}
            >
              Previous month
            </Button>
            <h3 className="font-bold" aria-live="polite">
              {label}
            </h3>
            <Button
              variant="secondary"
              onClick={() => setMonth(calendarPeriod(month, 1).from.slice(0, 7))}
            >
              Next month
            </Button>
          </div>
          <QueryStatus query={query} />
          {query.data?.truncated && (
            <MessageBar kind="warning">Only the first 500 items per source are shown.</MessageBar>
          )}
          {query.data && (
            <CalendarAgenda
              entries={query.data.entries}
              deals={query.data.deals}
              dealLabel={dealLabel}
            />
          )}
        </>
      ) : (
        <DeskEntries key={mode} kind={mode} access={access} />
      )}
    </div>
  );
}
