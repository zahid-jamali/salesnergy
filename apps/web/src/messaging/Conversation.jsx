import { useEffect, useRef, useState } from 'react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, MessageBar, TextField } from '@salesnergy/ui';
import { chatFileModule, chatMessageLength, sendChatMessageSchema } from '@salesnergy/shared';
import { useAuth } from '../auth/AuthContext.jsx';
import { QueryStatus } from '../desk/common.jsx';
import { errorMessage } from '../lib/forms.js';
import { ChannelSetup } from './ConversationSetup.jsx';
import { dataOf } from './common.jsx';

export function ChatMessage({ message, own, download, busy }) {
  return (
    <li className={`grid max-w-full gap-1 border border-line p-2 ${own ? 'ms-4' : 'me-4'}`}>
      <div className="flex flex-wrap gap-x-3">
        <strong className="wrap-anywhere">{own ? 'You' : message.author.name}</strong>
        <time className="text-sm text-ink-secondary" dateTime={message.createdAt}>
          {new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'short' }).format(
            new Date(message.createdAt),
          )}
        </time>
      </div>
      {message.body && <p className="wrap-anywhere whitespace-pre-wrap">{message.body}</p>}
      {message.file && (
        <div>
          <Button variant="secondary" disabled={busy} onClick={() => download(message.file)}>
            <span className="wrap-anywhere">Download {message.file.name}</span>
          </Button>
        </div>
      )}
      {!message.body && !message.file && <p>Attachment unavailable.</p>}
    </li>
  );
}

function Compose({ id, allowFile }) {
  const { api, user } = useAuth();
  const client = useQueryClient();
  const [body, setBody] = useState('');
  const [file, setFile] = useState(null);
  const [problem, setProblem] = useState('');
  const fileInput = useRef(null);
  const pending = useRef(null);
  const send = useMutation({
    mutationFn: async (draft) => {
      if (draft.file && !draft.fileId) {
        const uploaded = await api.uploadFile(draft.file, {
          module: chatFileModule,
          recordId: id,
          visibility: 'private',
        });
        draft.fileId = uploaded.file.id;
      }
      return api.sendChat(id, {
        body: draft.body,
        fileId: draft.fileId,
        requestId: draft.requestId,
      });
    },
    onSuccess: async () => {
      pending.current = null;
      setBody('');
      setFile(null);
      if (fileInput.current) fileInput.current.value = '';
      await client.invalidateQueries({ queryKey: ['messaging', user.id] });
    },
    onError: (error) => {
      if (error.code === 'FILE_NOT_FOUND' && pending.current) pending.current.fileId = null;
    },
  });
  function submit(event) {
    event.preventDefault();
    const text = body.trim();
    const draft =
      pending.current?.body === text && pending.current?.file === file
        ? pending.current
        : { body: text, file, requestId: crypto.randomUUID(), fileId: null };
    const parsed = sendChatMessageSchema.safeParse({
      body: text,
      requestId: draft.requestId,
      fileId: file ? draft.requestId : null,
    });
    if (!parsed.success) {
      setProblem(parsed.error.issues[0].message);
      return;
    }
    pending.current = draft;
    setProblem('');
    send.mutate(draft);
  }
  return (
    <form className="grid gap-2 border-t border-line pt-3" onSubmit={submit}>
      <label className="grid gap-1 font-bold">
        Message
        <textarea
          value={body}
          maxLength={chatMessageLength}
          disabled={send.isPending}
          onChange={(event) => setBody(event.target.value)}
          rows={3}
          className="w-full border border-line bg-page p-2 font-normal"
        />
      </label>
      {allowFile && (
        <TextField
          label="Attach a file"
          type="file"
          ref={fileInput}
          disabled={send.isPending}
          onChange={(event) => setFile(event.target.files?.[0] ?? null)}
        />
      )}
      {problem && <MessageBar kind="error">{problem}</MessageBar>}
      {send.isError && <MessageBar kind="error">{errorMessage(send.error)}</MessageBar>}
      <div>
        <Button type="submit" busy={send.isPending} busyText="Sending…">
          Send message
        </Button>
      </div>
    </form>
  );
}

export function Conversation({ id, access }) {
  const { api, user } = useAuth();
  const client = useQueryClient();
  const [editing, setEditing] = useState(false);
  const lastRead = useRef(null);
  const scroll = useRef(null);
  const key = ['messaging', user.id, 'conversation', id];
  const details = useQuery({ queryKey: key, queryFn: () => dataOf(api.conversation(id)) });
  const history = useInfiniteQuery({
    queryKey: [...key, 'history'],
    initialPageParam: undefined,
    enabled: details.isSuccess,
    queryFn: ({ pageParam }) => dataOf(api.chatHistory(id, pageParam)),
    getNextPageParam: (last) => last.next ?? undefined,
    refetchInterval: 30_000,
  });
  const roster = useQuery({
    queryKey: [...key, 'members'],
    queryFn: () => dataOf(api.channelMembers(id)),
    enabled: editing,
  });
  const download = useMutation({ mutationFn: (file) => api.downloadChatFile(file.id, file.name) });
  const latest = history.data?.pages[0]?.messages[0]?.sequence;

  useEffect(() => {
    if (latest && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [latest]);
  useEffect(() => {
    if (!latest || !access.writable || latest === lastRead.current) return;
    lastRead.current = latest;
    api
      .readChat(id, latest)
      .then(() =>
        Promise.all([
          client.invalidateQueries({ queryKey: ['messaging', user.id, 'conversations'] }),
          client.invalidateQueries({ queryKey: ['messaging', user.id, 'inbox'] }),
        ]),
      )
      .catch(() => {
        if (lastRead.current === latest) lastRead.current = null;
      });
  }, [api, access.writable, client, id, latest, user.id]);

  if (!details.isSuccess) return <QueryStatus query={details} />;
  if (history.isError && !history.isFetchNextPageError) return <QueryStatus query={history} />;
  const messages = history.data?.pages.flatMap((page) => page.messages).toReversed() ?? [];
  const item = details.data;
  return (
    <section aria-label="Conversation" className="grid min-w-0 gap-3 border border-line p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="wrap-anywhere font-bold">{item.name}</h2>
        {item.kind === 'channel' && access.writable && access.manageChannels && !editing && (
          <Button variant="secondary" onClick={() => setEditing(true)}>
            Manage members
          </Button>
        )}
      </div>
      {editing && <QueryStatus query={roster} />}
      {editing && roster.data && (
        <ChannelSetup
          key={item.version}
          item={item}
          members={roster.data}
          close={() => setEditing(false)}
        />
      )}
      <QueryStatus query={history} />
      {download.isError && <MessageBar kind="error">{errorMessage(download.error)}</MessageBar>}
      {history.hasNextPage && (
        <div>
          <Button
            variant="secondary"
            busy={history.isFetchingNextPage}
            onClick={() => history.fetchNextPage()}
          >
            Older messages
          </Button>
        </div>
      )}
      {history.data && !messages.length && <p>No messages yet.</p>}
      <ol ref={scroll} className="grid max-h-96 gap-2 overflow-auto" aria-label="Messages">
        {messages.map((entry) => (
          <ChatMessage
            key={entry.id}
            message={entry}
            own={entry.author.id === user.id}
            busy={download.isPending}
            download={(file) => download.mutate(file)}
          />
        ))}
      </ol>
      {access.writable && <Compose id={id} allowFile={access.attach} />}
    </section>
  );
}
