import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { Button, MessageBar, PageHeader } from '@salesnergy/ui';
import { useAuth } from '../auth/AuthContext.jsx';
import { DeskPages, QueryStatus } from '../desk/common.jsx';
import { Conversation } from '../messaging/Conversation.jsx';
import { ChannelSetup, DirectSetup } from '../messaging/ConversationSetup.jsx';
import { dataOf, useMessaging } from '../messaging/common.jsx';

function Chats({ access }) {
  const { api, user } = useAuth();
  const client = useQueryClient();
  const [params, setParams] = useSearchParams();
  const id = params.get('conversation');
  const [setup, setSetup] = useState(null);
  const [offset, setOffset] = useState(0);
  const conversations = useQuery({
    queryKey: ['messaging', user.id, 'conversations', offset],
    queryFn: () => dataOf(api.conversations(offset)),
    refetchInterval: 30_000,
  });
  function select(conversation) {
    setSetup(null);
    setOffset(0);
    setParams({ conversation });
    void client.invalidateQueries({ queryKey: ['messaging', user.id] });
  }
  return (
    <div className="grid items-start gap-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
      <section className="grid min-w-0 gap-3" aria-label="Conversations">
        {access.writable && (
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => setSetup('direct')}>New message</Button>
            {access.manageChannels && (
              <Button variant="secondary" onClick={() => setSetup('channel')}>
                New channel
              </Button>
            )}
          </div>
        )}
        <QueryStatus query={conversations} />
        {conversations.data?.conversations.length === 0 && <p>No conversations yet.</p>}
        <ul>
          {conversations.data?.conversations.map((item) => (
            <li key={item.id} className="border-b border-line py-2">
              <Link
                to={`/chat?conversation=${encodeURIComponent(item.id)}`}
                onClick={() => setSetup(null)}
                aria-current={id === item.id ? 'page' : undefined}
                className="inline-flex min-h-10 flex-wrap items-center gap-x-2 wrap-anywhere aria-[current=page]:font-bold"
              >
                {item.kind === 'channel' ? '# ' : ''}
                {item.name}
                {item.unread && <span className="text-sm font-bold">Unread</span>}
              </Link>
            </li>
          ))}
        </ul>
        <DeskPages offset={offset} hasMore={conversations.data?.hasMore} onChange={setOffset} />
      </section>
      {setup === 'direct' && access.writable && (
        <DirectSetup close={() => setSetup(null)} select={select} />
      )}
      {setup === 'channel' && access.writable && access.manageChannels && (
        <ChannelSetup close={() => setSetup(null)} select={select} />
      )}
      {!setup && id && <Conversation key={id} id={id} access={access} />}
      {!setup && !id && Boolean(conversations.data?.conversations.length) && (
        <p>Choose a conversation.</p>
      )}
    </div>
  );
}

export function ChatPage() {
  const { query, chatHidden } = useMessaging();
  const access = query.data;
  return (
    <>
      <PageHeader title="Chat" />
      {!chatHidden && <QueryStatus query={query} />}
      {(chatHidden || (access && !access.chat)) && (
        <MessageBar kind="info">Chat is unavailable.</MessageBar>
      )}
      {!chatHidden && access?.chat && (
        <>
          {!access.writable && (
            <MessageBar kind="warning">Your company subscription is read-only.</MessageBar>
          )}
          <Chats access={access} />
        </>
      )}
    </>
  );
}
