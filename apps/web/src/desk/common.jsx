import { useQuery } from '@tanstack/react-query';
import { Button, MessageBar } from '@salesnergy/ui';
import { DEFAULT_TIMEZONE } from '@salesnergy/shared';
import { useAuth } from '../auth/AuthContext.jsx';
import { errorMessage } from '../lib/forms.js';

export const selectClass = 'min-h-11 w-full border border-line bg-page px-2';
export const entryNames = {
  tasks: 'task',
  notes: 'note',
  events: 'event',
  holidays: 'holiday',
  announcements: 'announcement',
};

export function companyToday(timeZone = DEFAULT_TIMEZONE, now = new Date()) {
  const options = { year: 'numeric', month: '2-digit', day: '2-digit' };
  let format;
  try {
    format = new Intl.DateTimeFormat('en', { ...options, timeZone });
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    format = new Intl.DateTimeFormat('en', { ...options, timeZone: DEFAULT_TIMEZONE });
  }
  const parts = format.formatToParts(now);
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${values.year}-${values.month}-${values.day}`;
}

export function useDeskAvailability(enabled = true) {
  const { api, user } = useAuth();
  return useQuery({
    queryKey: ['desk', user?.id, 'availability'],
    queryFn: () => api.deskAvailability().then((response) => response.data),
    enabled: enabled && Boolean(user),
  });
}

export function QueryStatus({ query }) {
  if (query.isPending) return <p role="status">Loading…</p>;
  if (!query.isError) return null;
  return (
    <MessageBar kind="error">
      {errorMessage(query.error)}{' '}
      <Button variant="secondary" onClick={() => query.refetch()}>
        Try again
      </Button>
    </MessageBar>
  );
}

export function DeskPages({ offset, hasMore, onChange }) {
  if (!offset && !hasMore) return null;
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button variant="secondary" disabled={!offset} onClick={() => onChange(offset - 50)}>
        Previous
      </Button>
      <span>Page {offset / 50 + 1}</span>
      <Button variant="secondary" disabled={!hasMore} onClick={() => onChange(offset + 50)}>
        Next
      </Button>
    </div>
  );
}
