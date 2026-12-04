import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { Button, MessageBar, PageHeader } from '@salesnergy/ui';
import { useAuth } from '../auth/AuthContext.jsx';
import { QueryStatus } from '../desk/common.jsx';
import { errorMessage } from '../lib/forms.js';
import { useInbox, useMessaging } from '../messaging/common.jsx';

const labels = { chat: 'Chat message', task: 'Task reminder', announcement: 'Announcement' };

export function notificationLink(item) {
  if (item.kind === 'chat') return `/chat?conversation=${encodeURIComponent(item.id)}`;
  return item.kind === 'task' ? '/desk?tool=tasks' : '/desk?tool=announcements';
}

export function NotificationsPage() {
  const { api, user } = useAuth();
  const client = useQueryClient();
  const { query, inboxHidden, chatHidden } = useMessaging();
  const enabled = Boolean(!inboxHidden && query.data?.inbox);
  const inbox = useInbox(enabled);
  const mark = useMutation({
    mutationFn: ({ kind, id, revision }) => api.readNotification({ kind, id, revision }),
    onSuccess: () => client.invalidateQueries({ queryKey: ['messaging', user.id, 'inbox'] }),
  });
  return (
    <>
      <PageHeader title="Notifications" />
      {!inboxHidden && <QueryStatus query={query} />}
      {(inboxHidden || (query.data && !enabled)) && (
        <MessageBar kind="info">Notifications are unavailable.</MessageBar>
      )}
      {enabled && (
        <>
          {!query.data.writable && (
            <MessageBar kind="warning">Your company subscription is read-only.</MessageBar>
          )}
          <QueryStatus query={inbox} />
          {mark.isError && <MessageBar kind="error">{errorMessage(mark.error)}</MessageBar>}
          {inbox.data?.length === 0 && <p>No notifications yet.</p>}
          <ul>
            {inbox.data?.map((item) => (
              <li
                key={`${item.kind}:${item.id}`}
                className="flex flex-wrap items-center justify-between gap-3 border-b border-line py-3"
              >
                <div className="min-w-0">
                  <p className="text-sm text-ink-secondary">
                    {labels[item.kind]}
                    {item.unread ? ' · New' : ''}
                  </p>
                  {item.kind === 'chat' && chatHidden ? (
                    <p className="wrap-anywhere">{item.title}</p>
                  ) : (
                    <Link className="wrap-anywhere" to={notificationLink(item)}>
                      {item.title}
                    </Link>
                  )}
                </div>
                {query.data.writable && item.unread && (
                  <Button
                    variant="secondary"
                    disabled={mark.isPending}
                    onClick={() => mark.mutate(item)}
                  >
                    Mark read
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}
