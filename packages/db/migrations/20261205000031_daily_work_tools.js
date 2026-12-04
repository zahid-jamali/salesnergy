import { enableTenantRls, grantToApp } from '../src/migration-helpers.js';

const flags = [
  'deskTasks',
  'deskCalendar',
  'deskNotes',
  'deskAnnouncements',
  'deskFiles',
  'deskCalculator',
];

export async function up(knex) {
  await knex.raw(`
    create table desk_entries (
      id uuid primary key default gen_random_uuid(),
      tenant_id uuid not null references tenants(id),
      created_by uuid not null,
      kind text not null check (kind in ('tasks', 'notes', 'events', 'holidays', 'announcements')),
      title text not null check (length(title) between 1 and 160),
      body text not null default '' check (length(body) <= 8000),
      day date,
      reminder_day date,
      priority text check (priority in ('low', 'normal', 'high')),
      done boolean not null default false,
      deal_id uuid,
      version int not null default 1,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      deleted_at timestamptz,
      unique (tenant_id, id),
      foreign key (tenant_id, created_by) references users(tenant_id, id),
      foreign key (tenant_id, deal_id) references deals(tenant_id, id),
      check (kind = 'tasks' or (priority is null and not done and reminder_day is null and deal_id is null)),
      check (kind <> 'tasks' or priority is not null),
      check (kind not in ('events', 'holidays') or day is not null),
      check (kind not in ('notes', 'announcements') or day is null),
      check (reminder_day is null or (day is not null and reminder_day <= day))
    );
    create index desk_entries_person_idx on desk_entries(tenant_id, created_by, kind, updated_at desc, id)
      where deleted_at is null;
    create index desk_entries_day_idx on desk_entries(tenant_id, kind, day, id)
      where deleted_at is null;
    create index desk_entries_company_idx on desk_entries(tenant_id, kind, created_at desc, id)
      where deleted_at is null and kind = 'announcements';
    update packages set features = coalesce(
      (select jsonb_object_agg(flag, true) from jsonb_array_elements_text(features) as old_flags(flag)
       where flag is not null),
      '{}'::jsonb
    )
    where code in ('free','starter','growth','enterprise') and jsonb_typeof(features) = 'array';
    insert into role_permissions (tenant_id, role_id, permission_key, effect)
    select tenant_id, id, 'desk.company.publish', 'allow' from roles
    where version = 1 and template_key = 'company_manager'
    on conflict (role_id, permission_key) do nothing;
    insert into role_permissions (tenant_id, role_id, permission_key, effect)
    select tenant_id, id, 'desk.workspace.use', 'allow' from roles
    on conflict (role_id, permission_key) do nothing;
  `);
  for (const flag of flags) {
    await knex.raw(
      `update packages set features = features || jsonb_build_object(?::text, code <> 'free')
       where code in ('free','starter','growth','enterprise') and not jsonb_exists(features, ?)`,
      [flag, flag],
    );
  }
  await enableTenantRls(knex, 'desk_entries');
  await knex.raw(`
    create policy desk_member_scope on desk_entries as restrictive
      using (nullif(current_setting('app.user_id', true), '') is not null and
        (kind in ('holidays', 'announcements') or
          created_by = nullif(current_setting('app.user_id', true), '')::uuid))
      with check (nullif(current_setting('app.user_id', true), '') is not null and
        (kind in ('holidays', 'announcements') or
          created_by = nullif(current_setting('app.user_id', true), '')::uuid));
  `);
  await grantToApp(
    knex,
    'select, insert (tenant_id, created_by, kind, title, body, day, reminder_day, priority, done, deal_id), update (title, body, day, reminder_day, priority, done, deal_id, version, updated_at, deleted_at)',
    'table desk_entries',
  );
}

export async function down(knex) {
  await knex.raw(`
    drop table desk_entries;
    delete from role_permissions where permission_key in ('desk.company.publish', 'desk.workspace.use');
  `);
  for (const flag of flags) {
    await knex.raw(
      `update packages set features = features - ? where code in ('free','starter','growth','enterprise')`,
      [flag],
    );
  }
}
