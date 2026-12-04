import { Link, useSearchParams } from 'react-router';
import { MessageBar, PageHeader } from '@salesnergy/ui';
import { DeskCalendar } from '../desk/DeskCalendar.jsx';
import { DeskEntries } from '../desk/DeskEntries.jsx';
import { DeskCalculator } from '../desk/DeskCalculator.jsx';
import { DeskFiles } from '../desk/DeskFiles.jsx';
import { QueryStatus, useDeskAvailability } from '../desk/common.jsx';
import { useUiConfig } from '../ui-config/UiConfigContext.jsx';

const tools = {
  tasks: ['To-do', DeskEntries],
  events: ['Calendar', DeskCalendar],
  notes: ['Notes', DeskEntries],
  files: ['Shared files', DeskFiles],
  announcements: ['Announcements', DeskEntries],
  calculator: ['Calculator', DeskCalculator],
};

export function DeskPage() {
  const { config } = useUiConfig();
  const hidden = config.hiddenModules.includes('desk');
  const query = useDeskAvailability(!hidden);
  const [params] = useSearchParams();
  const preferred = params.get('tool');
  const entries = Object.entries(tools).filter(([key]) => query.data?.tools[key]);
  const selected = entries.find(([key]) => key === preferred) ?? entries[0];
  const [kind, [label, Panel]] = selected ?? ['', []];

  return (
    <>
      <PageHeader title="My Desk" />
      {!hidden && <QueryStatus query={query} />}
      {(hidden || (query.data && !selected)) && (
        <MessageBar kind="info">My Desk is unavailable.</MessageBar>
      )}
      {selected && !hidden && (
        <div className="grid gap-4">
          <nav
            aria-label="My Desk tools"
            className="flex flex-wrap gap-x-4 gap-y-2 border-b border-line pb-2"
          >
            {entries.map(([key, [name]]) => (
              <Link
                to={`/desk?tool=${key}`}
                key={key}
                aria-current={key === kind ? 'page' : undefined}
                className="inline-flex min-h-11 items-center aria-[current=page]:font-bold"
              >
                {name}
              </Link>
            ))}
          </nav>
          {!query.data.writable && (
            <MessageBar kind="warning">Your company subscription is read-only.</MessageBar>
          )}
          <h2 className="font-heading text-xl font-bold">{label}</h2>
          <Panel key={kind} access={query.data} kind={kind} />
        </div>
      )}
    </>
  );
}
