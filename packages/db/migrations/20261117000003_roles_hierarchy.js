// Goal 4: roles and permissions, company-defined levels and departments, reporting lines with a closure
// table (who is above whom, at any depth). Open decision 5: closure table.
import { enableTenantRls, grantToApp } from '../src/migration-helpers.js';

const SCOPES = "('own', 'direct', 'team', 'department', 'all')";

/** @param {import('knex').Knex} knex */
export async function up(knex) {
  // --- Departments (functional teams for the `department` scope) -------------------------------------
  await knex.raw(`
    create table departments (
      id          uuid primary key default gen_random_uuid(),
      tenant_id   uuid not null references tenants (id) on delete restrict,
      name        text not null check (length(btrim(name)) between 1 and 100),
      sort_order  int not null default 0,
      created_at  timestamptz not null default now(),
      updated_at  timestamptz not null default now(),
      constraint departments_tenant_id_id_key unique (tenant_id, id)
    );
    create unique index departments_tenant_name_key on departments (tenant_id, lower(btrim(name)));
  `);
  await enableTenantRls(knex, 'departments');
  await grantToApp(
    knex,
    'select, insert, update (name, sort_order, updated_at), delete',
    'table departments',
  );

  // --- Hierarchy levels (names and order; rank 1 is the top) ------------------------------------------
  await knex.raw(`
    create table hierarchy_levels (
      id          uuid primary key default gen_random_uuid(),
      tenant_id   uuid not null references tenants (id) on delete restrict,
      name        text not null check (length(btrim(name)) between 1 and 100),
      rank        int not null check (rank between 1 and 50),
      created_at  timestamptz not null default now(),
      updated_at  timestamptz not null default now(),
      constraint hierarchy_levels_tenant_id_id_key unique (tenant_id, id),
      -- Deferred so levels can be reordered inside one transaction.
      constraint hierarchy_levels_tenant_rank_key unique (tenant_id, rank) deferrable initially deferred
    );
    create unique index hierarchy_levels_tenant_name_key on hierarchy_levels (tenant_id, lower(btrim(name)));
  `);
  await enableTenantRls(knex, 'hierarchy_levels');
  await grantToApp(
    knex,
    'select, insert, update (name, rank, updated_at), delete',
    'table hierarchy_levels',
  );

  // --- Roles and their permissions --------------------------------------------------------------------
  await knex.raw(`
    create table roles (
      id            uuid primary key default gen_random_uuid(),
      tenant_id     uuid not null references tenants (id) on delete restrict,
      name          text not null check (length(btrim(name)) between 1 and 100),
      description   text check (length(description) <= 500),
      template_key  text check (template_key ~ '^[a-z_]{2,50}$'),
      is_owner      boolean not null default false,
      created_at    timestamptz not null default now(),
      updated_at    timestamptz not null default now(),
      version       int not null default 1,
      constraint roles_tenant_id_id_key unique (tenant_id, id)
    );
    create unique index roles_tenant_name_key on roles (tenant_id, lower(btrim(name)));
    -- One owner role per company.
    create unique index roles_tenant_owner_key on roles (tenant_id) where is_owner;

    create table role_permissions (
      tenant_id       uuid not null,
      role_id         uuid not null,
      permission_key  text not null check (permission_key ~ '^[a-z]+\\.[a-z_]+\\.[a-z_]+$'),
      effect          text not null check (effect in ('allow', 'deny')),
      scope           text check (scope in ${SCOPES}),
      primary key (role_id, permission_key),
      constraint role_permissions_role_fkey foreign key (tenant_id, role_id)
        references roles (tenant_id, id) on delete cascade
    );
    create index role_permissions_tenant_idx on role_permissions (tenant_id, role_id);

    create table user_roles (
      tenant_id   uuid not null,
      user_id     uuid not null,
      role_id     uuid not null,
      created_at  timestamptz not null default now(),
      primary key (user_id, role_id),
      constraint user_roles_user_fkey foreign key (tenant_id, user_id) references users (tenant_id, id),
      constraint user_roles_role_fkey foreign key (tenant_id, role_id) references roles (tenant_id, id)
    );
    create index user_roles_tenant_role_idx on user_roles (tenant_id, role_id);
  `);
  await enableTenantRls(knex, 'roles');
  await enableTenantRls(knex, 'role_permissions');
  await enableTenantRls(knex, 'user_roles');
  // is_owner is never written by the app: the owner role comes only from ensure_owner_role() below.
  await grantToApp(
    knex,
    'select, insert (tenant_id, name, description, template_key), update (name, description, updated_at, version), delete',
    'table roles',
  );
  await knex.raw(`
    -- Creates the company's owner role if it does not exist yet; returns its id. Current company only.
    create function ensure_owner_role()
    returns uuid
    language plpgsql
    volatile
    security definer
    set search_path = pg_catalog, pg_temp
    as $$
    declare
      t uuid := nullif(current_setting('app.tenant_id', true), '')::uuid;
      rid uuid;
    begin
      if t is null then
        raise exception 'no company context';
      end if;
      select id into rid from public.roles where tenant_id = t and is_owner;
      if rid is null then
        insert into public.roles (tenant_id, name, description, template_key, is_owner)
        values (t, 'Owner', 'Everything in the company, including billing and security.', 'owner', true)
        returning id into rid;
      end if;
      return rid;
    end
    $$;
    revoke all on function ensure_owner_role() from public;

    -- The owner role can never be deleted.
    create function roles_protect_owner()
    returns trigger
    language plpgsql
    as $$
    begin
      if old.is_owner then
        raise exception 'the owner role cannot be deleted' using errcode = '23514';
      end if;
      return old;
    end
    $$;
    create trigger roles_protect_owner before delete on roles
      for each row execute function roles_protect_owner();
  `);
  await grantToApp(knex, 'execute', 'function ensure_owner_role()');
  await grantToApp(
    knex,
    'select, insert, update (effect, scope), delete',
    'table role_permissions',
  );
  await grantToApp(knex, 'select, insert, delete', 'table user_roles');

  // --- Position of each user ---------------------------------------------------------------------------
  await knex.raw(`
    alter table users
      add column level_id       uuid,
      add column department_id  uuid,
      add column reports_to     uuid,
      add constraint users_not_own_manager check (reports_to is null or reports_to <> id),
      add constraint users_level_fkey foreign key (tenant_id, level_id)
        references hierarchy_levels (tenant_id, id) on delete restrict,
      add constraint users_department_fkey foreign key (tenant_id, department_id)
        references departments (tenant_id, id) on delete restrict,
      add constraint users_reports_to_fkey foreign key (tenant_id, reports_to)
        references users (tenant_id, id) on delete restrict;
    create index users_tenant_reports_to_idx on users (tenant_id, reports_to);
    create index users_tenant_department_idx on users (tenant_id, department_id);
  `);
  await grantToApp(
    knex,
    'select (level_id, department_id, reports_to), update (level_id, department_id, reports_to)',
    'table users',
  );

  // --- Closure table: one row per (ancestor, descendant) pair, including (self, self) at depth 0 --------
  await knex.raw(`
    create table user_hierarchy (
      tenant_id      uuid not null,
      ancestor_id    uuid not null,
      descendant_id  uuid not null,
      depth          int not null check (depth >= 0),
      primary key (ancestor_id, descendant_id),
      constraint user_hierarchy_ancestor_fkey foreign key (tenant_id, ancestor_id)
        references users (tenant_id, id) on delete cascade,
      constraint user_hierarchy_descendant_fkey foreign key (tenant_id, descendant_id)
        references users (tenant_id, id) on delete cascade
    );
    create index user_hierarchy_tenant_descendant_idx on user_hierarchy (tenant_id, descendant_id);
    create index user_hierarchy_tenant_ancestor_idx on user_hierarchy (tenant_id, ancestor_id, depth);
  `);
  await enableTenantRls(knex, 'user_hierarchy');
  // Read only for the app: the table is kept correct by the trigger below, never written by app code.
  await grantToApp(knex, 'select', 'table user_hierarchy');

  await knex.raw(`
    -- Runs as the owner role so the app role cannot write the closure table directly. It only touches rows
    -- of the company of the user row being changed (NEW.tenant_id), which RLS already checked.
    create function users_maintain_hierarchy()
    returns trigger
    language plpgsql
    security definer
    set search_path = pg_catalog, pg_temp
    as $$
    begin
      -- One reporting-line change at a time per company, so two changes made at the same moment cannot
      -- together create a loop or leave the closure table out of date.
      perform pg_advisory_xact_lock(hashtext('hierarchy:' || new.tenant_id::text));
      if tg_op = 'INSERT' then
        insert into public.user_hierarchy (tenant_id, ancestor_id, descendant_id, depth)
        values (new.tenant_id, new.id, new.id, 0);
        if new.reports_to is not null then
          insert into public.user_hierarchy (tenant_id, ancestor_id, descendant_id, depth)
          select new.tenant_id, h.ancestor_id, new.id, h.depth + 1
          from public.user_hierarchy h
          where h.descendant_id = new.reports_to and h.tenant_id = new.tenant_id;
        end if;
        return new;
      end if;

      if new.reports_to is not distinct from old.reports_to then
        return new;
      end if;

      -- A user cannot report to themselves or to anyone below them.
      if new.reports_to is not null and exists (
        select 1 from public.user_hierarchy
        where ancestor_id = new.id and descendant_id = new.reports_to and tenant_id = new.tenant_id
      ) then
        raise exception 'reporting line would create a loop' using errcode = '23514';
      end if;

      -- Detach the subtree from its old ancestors ...
      delete from public.user_hierarchy d
      using public.user_hierarchy sub, public.user_hierarchy sup
      where sub.ancestor_id = new.id and sub.tenant_id = new.tenant_id
        and sup.descendant_id = new.id and sup.ancestor_id <> new.id and sup.tenant_id = new.tenant_id
        and d.ancestor_id = sup.ancestor_id and d.descendant_id = sub.descendant_id;

      -- ... and attach it under the new manager (the whole subtree moves along).
      if new.reports_to is not null then
        insert into public.user_hierarchy (tenant_id, ancestor_id, descendant_id, depth)
        select new.tenant_id, sup.ancestor_id, sub.descendant_id, sup.depth + sub.depth + 1
        from public.user_hierarchy sup
        join public.user_hierarchy sub on sub.ancestor_id = new.id and sub.tenant_id = new.tenant_id
        where sup.descendant_id = new.reports_to and sup.tenant_id = new.tenant_id;
      end if;
      return new;
    end
    $$;
    revoke all on function users_maintain_hierarchy() from public;

    create trigger users_hierarchy_insert after insert on users
      for each row execute function users_maintain_hierarchy();
    create trigger users_hierarchy_update after update of reports_to on users
      for each row execute function users_maintain_hierarchy();

    -- Existing users start as their own (only) node.
    insert into user_hierarchy (tenant_id, ancestor_id, descendant_id, depth)
    select tenant_id, id, id, 0 from users;
  `);
}

/** @param {import('knex').Knex} knex */
export async function down(knex) {
  await knex.raw(`
    drop trigger if exists users_hierarchy_update on users;
    drop trigger if exists users_hierarchy_insert on users;
    drop function if exists users_maintain_hierarchy();
    drop table if exists user_hierarchy;
    alter table users
      drop constraint if exists users_reports_to_fkey,
      drop constraint if exists users_department_fkey,
      drop constraint if exists users_level_fkey,
      drop constraint if exists users_not_own_manager,
      drop column if exists reports_to,
      drop column if exists department_id,
      drop column if exists level_id;
    drop table if exists user_roles;
    drop table if exists role_permissions;
    drop trigger if exists roles_protect_owner on roles;
    drop function if exists roles_protect_owner();
    drop function if exists ensure_owner_role();
    drop table if exists roles;
    drop table if exists hierarchy_levels;
    drop table if exists departments;
  `);
}
