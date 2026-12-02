// Goal 12: invitations. An invited person gets a single-use link (only its sha256 is stored) and
// chooses their own password; the admin never knows it.
import { enableTenantRls, grantToApp } from '../src/migration-helpers.js';

/** @param {import('knex').Knex} knex */
export async function up(knex) {
  await knex.raw(`
    create table user_invitations (
      id          uuid primary key default gen_random_uuid(),
      tenant_id   uuid not null references tenants (id) on delete restrict,
      user_id     uuid not null,
      token_hash  text not null check (length(token_hash) = 64),
      created_by  uuid,
      created_at  timestamptz not null default now(),
      expires_at  timestamptz not null,
      used_at     timestamptz,
      revoked_at  timestamptz,
      constraint user_invitations_tenant_id_id_key unique (tenant_id, id),
      constraint user_invitations_user_fkey foreign key (tenant_id, user_id) references users (tenant_id, id),
      constraint user_invitations_created_by_fkey foreign key (tenant_id, created_by) references users (tenant_id, id)
    );
    create index user_invitations_tenant_user_idx on user_invitations (tenant_id, user_id);
  `);
  await enableTenantRls(knex, 'user_invitations');
  await grantToApp(
    knex,
    'select, insert (id, tenant_id, user_id, token_hash, created_by, expires_at), update (used_at, revoked_at)',
    'table user_invitations',
  );
}

/** @param {import('knex').Knex} knex */
export async function down(knex) {
  await knex.raw('drop table if exists user_invitations');
}
