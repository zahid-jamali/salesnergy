import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { useAuth } from '../auth/AuthContext.jsx';
import { useUiConfig } from '../ui-config/UiConfigContext.jsx';
import { companyToday, QueryStatus, useDeskAvailability } from './common.jsx';

export function SetupChecklist() {
  const { user } = useAuth();
  return (
    <details className="border border-line p-3" open>
      <summary className="cursor-pointer font-bold">Company setup checklist</summary>
      <ul className="mt-2 grid gap-1">
        <li>Company created · Complete</li>
        <li>
          {user?.twoFactorEnabled ? (
            'Two-step sign-in · Complete'
          ) : (
            <Link to="/account/security">Turn on two-step sign-in</Link>
          )}
        </li>
        <li>
          <Link to="/settings">Review company settings and document formats</Link>
        </li>
        <li>
          <Link to="/team">Invite your team</Link>
        </li>
      </ul>
    </details>
  );
}

export function DeskPreview() {
  const { api, user } = useAuth();
  const { config } = useUiConfig();
  const visible = !config.hiddenModules.includes('desk');
  const access = useDeskAvailability(visible);
  const today = companyToday(access.data?.timezone);
  const reminders = useQuery({
    queryKey: ['desk', user?.id, 'tasks', 'reminders', today],
    enabled: visible && Boolean(access.data?.tools.tasks),
    queryFn: () => api.deskEntries('tasks', { remindBy: today }).then((response) => response.data),
  });
  const announcements = useQuery({
    queryKey: ['desk', user?.id, 'announcements', 0],
    enabled: visible && Boolean(access.data?.tools.announcements),
    queryFn: () =>
      api.deskEntries('announcements', { offset: 0 }).then((response) => response.data),
  });
  if (!visible || !access.data) return null;
  const available = Object.values(access.data.tools).some(Boolean);
  if (!available && !access.data.setup) return null;
  return (
    <section
      className="my-4 grid gap-3 border border-line p-4"
      aria-labelledby="desk-preview-heading"
    >
      <h2 id="desk-preview-heading" className="font-heading text-xl font-bold">
        {available ? <Link to="/desk">My Desk</Link> : 'My Desk'}
      </h2>
      {access.data.setup && <SetupChecklist />}
      <div className="grid gap-4 sm:grid-cols-2">
        {access.data.tools.tasks && (
          <div>
            <h3 className="font-bold">
              <Link to="/desk?tool=tasks">Task reminders</Link>
            </h3>
            <QueryStatus query={reminders} />
            {reminders.data?.entries.length === 0 && <p>No reminders right now.</p>}
            <ul className="grid gap-1">
              {reminders.data?.entries.slice(0, 5).map((task) => (
                <li key={task.id} className="break-words">
                  {task.title}{' '}
                  <span className="text-ink-secondary">
                    {task.day < today
                      ? 'Overdue'
                      : task.day === today
                        ? 'Due today'
                        : `Due ${task.day}`}
                  </span>
                </li>
              ))}
            </ul>
            {(reminders.data?.entries.length > 5 || reminders.data?.hasMore) && (
              <Link to="/desk?tool=tasks">See all tasks</Link>
            )}
          </div>
        )}
        {access.data.tools.announcements && (
          <div>
            <h3 className="font-bold">
              <Link to="/desk?tool=announcements">Announcements</Link>
            </h3>
            <QueryStatus query={announcements} />
            {announcements.data?.entries.length === 0 && <p>No announcements yet.</p>}
            <ul className="grid gap-1">
              {announcements.data?.entries.slice(0, 3).map((announcement) => (
                <li className="break-words" key={announcement.id}>
                  {announcement.title}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </section>
  );
}
