import { enableTenantRls, grantToApp } from '../src/migration-helpers.js';

const accessKeys = ['chat.workspace.use', 'notifications.inbox.use'];

export async function up(knex) {
  await knex.raw(`
    create table chat_conversations (
      id uuid primary key default gen_random_uuid(),
      tenant_id uuid not null references tenants(id),
      kind text not null check (kind in ('direct','channel')),
      name text check (length(name) between 1 and 100),
      direct_low uuid,
      direct_high uuid,
      created_by uuid not null,
      created_at timestamptz not null default now(),
      version int not null default 1,
      unique (tenant_id, id),
      unique (tenant_id, direct_low, direct_high),
      foreign key (tenant_id, created_by) references users(tenant_id,id),
      foreign key (tenant_id, direct_low) references users(tenant_id,id),
      foreign key (tenant_id, direct_high) references users(tenant_id,id),
      check ((kind = 'channel' and name is not null and direct_low is null and direct_high is null) or
        (kind = 'direct' and name is null and direct_low is not null and direct_high is not null and direct_low < direct_high))
    );
    create table chat_members (
      tenant_id uuid not null references tenants(id),
      conversation_id uuid not null,
      user_id uuid not null,
      created_at timestamptz not null default now(),
      last_read bigint not null default 0 check(last_read >= 0),
      primary key (tenant_id, conversation_id, user_id),
      foreign key (tenant_id, conversation_id) references chat_conversations(tenant_id,id) on delete cascade,
      foreign key (tenant_id, user_id) references users(tenant_id,id)
    );
    create index chat_members_user_idx on chat_members(tenant_id, user_id, conversation_id);
    create table chat_messages (
      id uuid primary key default gen_random_uuid(),
      tenant_id uuid not null references tenants(id),
      conversation_id uuid not null,
      created_by uuid not null,
      request_id uuid not null,
      sequence bigint generated always as identity,
      body text not null check (length(body) <= 4000),
      file_id uuid,
      created_at timestamptz not null default clock_timestamp(),
      expires_at timestamptz not null,
      unique (tenant_id, conversation_id, created_by, request_id),
      unique (tenant_id, file_id),
      foreign key (tenant_id, conversation_id) references chat_conversations(tenant_id,id),
      foreign key (tenant_id, created_by) references users(tenant_id,id),
      foreign key (tenant_id, file_id) references tenant_files(tenant_id,id),
      check (length(body) > 0 or file_id is not null)
    );
    create unique index chat_messages_history_idx on chat_messages(tenant_id, conversation_id, sequence desc);
    create index chat_messages_expiry_idx on chat_messages(tenant_id, expires_at);
    create index chat_staged_expiry_idx on tenant_files(tenant_id, created_at) where module='chat_attachment';
    create table inbox_reads (
      tenant_id uuid not null references tenants(id),
      user_id uuid not null,
      kind text not null check (kind in ('chat','task','announcement')),
      source_id uuid not null,
      revision bigint not null check (revision > 0),
      created_at timestamptz not null default now(),
      primary key (tenant_id, user_id, kind, source_id),
      foreign key (tenant_id, user_id) references users(tenant_id,id)
    );
    -- The scheduler needs tenant ids only. All writes and file access still run as the restricted app role per tenant.
    create function chat_expiry_tenants()
    returns table (tenant_id uuid)
    language sql stable security definer set search_path = pg_catalog, pg_temp
    as $$
      select m.tenant_id from public.chat_messages m where m.expires_at <= now()
      union
      select f.tenant_id from public.tenant_files f where f.module = 'chat_attachment'
        and f.created_at <= now() - interval '1 day'
        and not exists (select 1 from public.chat_messages m where m.tenant_id=f.tenant_id and m.file_id=f.id)
    $$;
    revoke all on function chat_expiry_tenants() from public;
    insert into role_permissions (tenant_id, role_id, permission_key, effect)
    select tenant_id, id, 'chat.channel.manage', 'allow' from roles
    where template_key='company_manager' and version=1
    on conflict (role_id, permission_key) do nothing;
  `);
  for (const key of accessKeys) {
    await knex.raw(
      `insert into role_permissions (tenant_id, role_id, permission_key, effect)
       select tenant_id, id, ?, 'allow' from roles on conflict (role_id, permission_key) do nothing`,
      [key],
    );
  }
  for (const flag of ['chat', 'notifications']) {
    await knex.raw(
      `update packages set features=features || jsonb_build_object(?::text, code <> 'free')
       where code in ('free','starter','growth','enterprise') and not jsonb_exists(features, ?)`,
      [flag, flag],
    );
  }
  await knex.raw(`update packages set limits=limits || '{"chatHistoryDays":365}'::jsonb
    where code in ('free','starter','growth','enterprise') and not jsonb_exists(limits, 'chatHistoryDays')`);
  for (const table of ['chat_conversations', 'chat_members', 'chat_messages', 'inbox_reads']) {
    await enableTenantRls(knex, table);
  }
  await knex.raw(`
    create policy inbox_recipient on inbox_reads as restrictive
      using (user_id=nullif(current_setting('app.user_id',true),'')::uuid)
      with check (user_id=nullif(current_setting('app.user_id',true),'')::uuid);
  `);
  await grantToApp(
    knex,
    'select, insert (tenant_id, kind, name, direct_low, direct_high, created_by), update (version)',
    'table chat_conversations',
  );
  await grantToApp(
    knex,
    'select, insert (tenant_id, conversation_id, user_id), update (last_read), delete',
    'table chat_members',
  );
  await grantToApp(
    knex,
    'select, insert (tenant_id, conversation_id, created_by, body, file_id, request_id, expires_at), delete',
    'table chat_messages',
  );
  await grantToApp(
    knex,
    'select, insert (tenant_id, user_id, kind, source_id, revision), update (revision)',
    'table inbox_reads',
  );
  await grantToApp(knex, 'execute', 'function chat_expiry_tenants()');
}

export async function down(knex) {
  await knex.raw(`
    drop function chat_expiry_tenants();
    drop table inbox_reads, chat_messages, chat_members, chat_conversations;
    delete from role_permissions where permission_key in ('chat.workspace.use','chat.channel.manage','notifications.inbox.use');
    update packages set features=features - 'chat' - 'notifications', limits=limits - 'chatHistoryDays'
    where code in ('free','starter','growth','enterprise');
  `);
}
