import { useId, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { Button, MessageBar, TextField } from '@salesnergy/ui';
import { deskEntrySchemas } from '@salesnergy/shared';
import { useAuth } from '../auth/AuthContext.jsx';
import { errorMessage } from '../lib/forms.js';
import { ConfirmBox } from '../finance/common.jsx';
import { useLabel } from '../ui-config/UiConfigContext.jsx';
import { DeskPages, QueryStatus, entryNames, selectClass } from './common.jsx';

function DealPicker({ entry }) {
  const { api, user } = useAuth();
  const label = useLabel('deal');
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('');
  const options = useQuery({
    queryKey: ['desk-deals', user?.id, filter],
    queryFn: () => api.listDeals({ search: filter, status: 'all', pageSize: 50 }),
  });
  const choices = new Map((options.data?.data ?? []).map((deal) => [deal.id, deal]));
  if (entry.deal) choices.set(entry.deal.id, entry.deal);
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-end gap-2">
        <TextField
          label={`Find a ${label.toLowerCase()}`}
          value={search}
          maxLength={100}
          onChange={(event) => setSearch(event.target.value)}
        />
        <Button type="button" variant="secondary" onClick={() => setFilter(search.trim())}>
          Search
        </Button>
      </div>
      <QueryStatus query={options} />
      <label className="grid gap-1 font-bold">
        Linked {label.toLowerCase()}
        <select name="dealId" className={selectClass} defaultValue="">
          <option value="">{entry.id ? 'Keep current link' : 'No linked record'}</option>
          {entry.id && <option value="remove">Remove link</option>}
          {[...choices.values()].map((deal) => (
            <option key={deal.id} value={deal.id}>
              {deal.title}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}

function EntryEditor({ kind, entry, access, busy, cancel, save }) {
  const [validation, setValidation] = useState('');
  const bodyId = useId();
  const task = kind === 'tasks';
  const dated = task || kind === 'events' || kind === 'holidays';

  function submit(event) {
    event.preventDefault();
    const { title, body, day, reminderDay, priority, dealId } = Object.fromEntries(
      new FormData(event.currentTarget),
    );
    const parsed = deskEntrySchemas[kind].safeParse({
      title,
      body,
      day: day || null,
      reminderDay: reminderDay || null,
      priority,
      dealId: dealId === 'remove' ? null : dealId || undefined,
      done: entry.done ?? false,
    });
    if (!parsed.success) {
      setValidation(parsed.error.issues[0].message);
      return;
    }
    setValidation('');
    save(entry.id, { ...parsed.data, version: entry.version });
  }

  return (
    <form className="grid gap-3 border border-line p-4" onSubmit={submit}>
      <TextField label="Title" name="title" defaultValue={entry.title} maxLength={160} required />
      <label htmlFor={bodyId} className="font-bold">
        {task ? 'Details' : 'Text'}
      </label>
      <textarea
        id={bodyId}
        name="body"
        defaultValue={entry.body}
        maxLength={8000}
        rows={3}
        className="border border-line bg-page p-2"
      />
      {dated && (
        <TextField
          label={task ? 'Due date' : 'Date'}
          type="date"
          name="day"
          defaultValue={entry.day}
          required={!task}
        />
      )}
      {task && (
        <>
          <TextField
            label="Remind me on"
            type="date"
            name="reminderDay"
            defaultValue={entry.reminderDay}
          />
          <label className="grid gap-1 font-bold">
            Priority
            <select
              name="priority"
              className={selectClass}
              defaultValue={entry.priority ?? 'normal'}
            >
              <option value="normal">Normal</option>
              <option value="high">High</option>
              <option value="low">Low</option>
            </select>
          </label>
          {access.deals && <DealPicker entry={entry} />}
        </>
      )}
      {validation && <MessageBar kind="error">{validation}</MessageBar>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={busy}>
          {kind === 'announcements' && !entry.id ? 'Publish' : 'Save'}
        </Button>
        <Button type="button" variant="secondary" disabled={busy} onClick={cancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

export function DeskEntryCard({ entry, canWrite, onEdit, onRemove, onToggle, busy }) {
  return (
    <li className="grid gap-2 break-words border-b border-line py-3">
      <strong>{entry.title}</strong>
      {entry.body && <p className="whitespace-pre-wrap">{entry.body}</p>}
      {entry.kind === 'tasks' && (
        <p>
          {entry.done ? 'Done' : 'Open'} ·{' '}
          {entry.priority[0].toUpperCase() + entry.priority.slice(1)} priority
          {entry.day && ` · Due ${entry.day}`}
          {entry.reminderDay && ` · Reminder ${entry.reminderDay}`}
        </p>
      )}
      {entry.kind !== 'tasks' && entry.day && <time dateTime={entry.day}>{entry.day}</time>}
      {entry.deal && <Link to={`/deals/${entry.deal.id}`}>{entry.deal.title}</Link>}
      {canWrite && (
        <div className="flex flex-wrap gap-2">
          {entry.kind === 'tasks' && (
            <Button variant="secondary" disabled={busy} onClick={() => onToggle(entry)}>
              {entry.done ? 'Reopen' : 'Mark done'}
            </Button>
          )}
          <Button variant="secondary" disabled={busy} onClick={() => onEdit(entry)}>
            Edit
          </Button>
          <Button variant="secondary" disabled={busy} onClick={() => onRemove(entry)}>
            Remove
          </Button>
        </div>
      )}
    </li>
  );
}

export function DeskEntries({ kind, access }) {
  const { api, user } = useAuth();
  const client = useQueryClient();
  const [offset, setOffset] = useState(0);
  const [editing, setEditing] = useState(null);
  const [removing, setRemoving] = useState(null);
  const [message, setMessage] = useState('');
  const name = entryNames[kind];
  const shared = kind === 'announcements' || kind === 'holidays';
  const canWrite = access.writable && (!shared || access.publish);
  const list = useQuery({
    queryKey: ['desk', user?.id, kind, offset],
    queryFn: () => api.deskEntries(kind, { offset }).then((response) => response.data),
  });
  const mutation = useMutation({
    mutationFn: ({ id, body, remove }) =>
      remove ? api.removeDeskEntry(kind, id, body.version) : api.saveDeskEntry(kind, id, body),
    onSuccess: async (_data, { remove }) => {
      setEditing(null);
      setRemoving(null);
      setMessage(remove ? 'Removed.' : 'Saved.');
      if (remove && offset && list.data?.entries.length === 1) setOffset(offset - 50);
      await client.invalidateQueries({ queryKey: ['desk', user?.id] });
    },
  });
  function toggle(entry) {
    const { id, title, body, day, reminderDay, priority, version } = entry;
    mutation.mutate({
      id,
      body: { title, body, day, reminderDay, priority, version, done: !entry.done },
    });
  }
  return (
    <div className="grid gap-3">
      {message && <MessageBar kind="success">{message}</MessageBar>}
      {mutation.isError && <MessageBar kind="error">{errorMessage(mutation.error)}</MessageBar>}
      {canWrite && !editing && (
        <div>
          <Button
            disabled={mutation.isPending}
            onClick={() => {
              mutation.reset();
              setEditing({});
            }}
          >
            {kind === 'announcements' ? 'New announcement' : `Add ${name}`}
          </Button>
        </div>
      )}
      {editing && canWrite && (
        <EntryEditor
          key={editing.id ?? 'new'}
          kind={kind}
          entry={editing}
          access={access}
          busy={mutation.isPending}
          cancel={() => setEditing(null)}
          save={(id, body) => mutation.mutate({ id, body })}
        />
      )}
      <QueryStatus query={list} />
      {list.data && list.data.entries.length === 0 && <p>No {kind} yet.</p>}
      <ul>
        {list.data?.entries.map((entry) => (
          <DeskEntryCard
            key={entry.id}
            entry={entry}
            canWrite={canWrite}
            busy={mutation.isPending}
            onEdit={setEditing}
            onRemove={setRemoving}
            onToggle={toggle}
          />
        ))}
      </ul>
      <DeskPages offset={offset} hasMore={list.data?.hasMore} onChange={setOffset} />
      {removing && canWrite && (
        <ConfirmBox
          title={`Remove ${name}?`}
          confirmText="Remove"
          busy={mutation.isPending}
          onCancel={() => setRemoving(null)}
          onConfirm={() =>
            mutation.mutate({ id: removing.id, body: { version: removing.version }, remove: true })
          }
        >
          {removing.title}
        </ConfirmBox>
      )}
    </div>
  );
}
