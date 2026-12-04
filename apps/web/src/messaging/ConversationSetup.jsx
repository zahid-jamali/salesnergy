import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, MessageBar, TextField } from '@salesnergy/ui';
import { channelMembersSchema, newChannelSchema } from '@salesnergy/shared';
import { useAuth } from '../auth/AuthContext.jsx';
import { QueryStatus } from '../desk/common.jsx';
import { errorMessage } from '../lib/forms.js';
import { dataOf } from './common.jsx';

function usePeopleSearch({ search, change }) {
  const { user, api } = useAuth();
  const query = useQuery({
    queryKey: ['messaging', user.id, 'people', search.trim()],
    queryFn: () => dataOf(api.chatPeople(search.trim())),
  });
  return [
    query,
    <TextField
      key="person-search"
      label="Find a coworker"
      value={search}
      maxLength={100}
      onChange={(event) => change(event.target.value)}
    />,
  ];
}

export function DirectSetup({ close, select }) {
  const { api } = useAuth();
  const [search, setSearch] = useState('');
  const [people, searchField] = usePeopleSearch({ search, change: setSearch });
  const create = useMutation({
    mutationFn: (userId) => dataOf(api.createDirect({ userId })),
    onSuccess: ({ id }) => select(id),
  });
  return (
    <section className="grid gap-3 border border-line p-3" aria-label="New direct message">
      <h2 className="font-bold">New direct message</h2>
      {searchField}
      <QueryStatus query={people} />
      {people.data?.length === 0 && <p>No coworkers match. Try another name.</p>}
      {create.isError && <MessageBar kind="error">{errorMessage(create.error)}</MessageBar>}
      <ul className="flex max-h-56 flex-col items-start gap-1 overflow-auto">
        {people.data?.map((person) => (
          <li key={person.id}>
            <Button
              variant="secondary"
              disabled={create.isPending}
              onClick={() => create.mutate(person.id)}
            >
              {person.name}
            </Button>
          </li>
        ))}
      </ul>
      <div>
        <Button variant="secondary" disabled={create.isPending} onClick={close}>
          Cancel
        </Button>
      </div>
    </section>
  );
}

export function ChannelSetup({ item, members, close, select }) {
  const { api, user } = useAuth();
  const client = useQueryClient();
  const [selected, setSelected] = useState(
    () =>
      new Map(
        (members ?? [])
          .filter((person) => person.active && person.id !== user.id)
          .map((person) => [person.id, person.name]),
      ),
  );
  const [search, setSearch] = useState('');
  const [validation, setValidation] = useState('');
  const [people, searchField] = usePeopleSearch({ search, change: setSearch });
  const save = useMutation({
    mutationFn: (input) =>
      dataOf(item ? api.updateChannelMembers(item.id, input) : api.createChannel(input)),
    onSuccess: async (response) => {
      await client.invalidateQueries({ queryKey: ['messaging', user.id] });
      if (item) close();
      else select(response.id);
    },
  });
  const available = new Map([
    ...selected,
    ...(people.data ?? []).map(({ id, name }) => [id, name]),
  ]);
  function choose(id, name, checked) {
    const next = new Map(selected);
    if (checked) next.set(id, name);
    else next.delete(id);
    setSelected(next);
  }
  function onSubmit(event) {
    event.preventDefault();
    const name = new FormData(event.currentTarget).get('name');
    const parsed = item
      ? channelMembersSchema.safeParse({
          members: [user.id, ...selected.keys()],
          version: item.version,
        })
      : newChannelSchema.safeParse({ name, members: [...selected.keys()] });
    if (!parsed.success) {
      setValidation(parsed.error.issues[0].message);
      return;
    }
    setValidation('');
    save.mutate(parsed.data);
  }
  return (
    <form
      className="grid gap-3 border border-line p-3"
      aria-label={item ? 'Channel members' : 'New channel'}
      onSubmit={onSubmit}
    >
      <h2 className="font-bold">{item ? 'Channel members' : 'New channel'}</h2>
      {!item && <TextField label="Channel name" name="name" required maxLength={100} />}
      <p>Members can read the channel’s retained messages.</p>
      {searchField}
      <QueryStatus query={people} />
      <fieldset className="max-h-56 overflow-auto border border-line p-2">
        <legend className="font-bold">Coworkers</legend>
        {item && <p>You are included as a member.</p>}
        {available.size === 0 && <p>No coworkers match. Try another name.</p>}
        {[...available].map(([id, name]) => (
          <label className="flex min-h-10 items-center gap-2" key={id}>
            <input
              type="checkbox"
              checked={selected.has(id)}
              disabled={save.isPending}
              onChange={(event) => choose(id, name, event.target.checked)}
            />
            <span className="wrap-anywhere">{name}</span>
          </label>
        ))}
      </fieldset>
      {validation && <MessageBar kind="error">{validation}</MessageBar>}
      {save.isError && <MessageBar kind="error">{errorMessage(save.error)}</MessageBar>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" busy={save.isPending}>
          {item ? 'Save members' : 'Create channel'}
        </Button>
        <Button variant="secondary" disabled={save.isPending} onClick={close}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
