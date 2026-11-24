// @ts-check
// Helpers for migrations. The app role name is read from the database setting written by `pnpm db:setup`,
// so the same migration works for local, test and production roles.
// Inputs are written by developers in migration files, but are still checked so misuse cannot inject SQL.

const IDENTIFIER = /^[a-z_][a-z0-9_]{0,62}$/;
const PRIVILEGES = /^[a-z_ ,()]+$/;
const TARGET = /^(table [a-z_][a-z0-9_]*|function [a-z_][a-z0-9_]*\([a-z0-9_ ,[\]]*\))$/;

/**
 * @param {RegExp} pattern
 * @param {string} value
 * @param {string} label
 */
function check(pattern, value, label) {
  if (!pattern.test(value)) throw new Error(`migration helper: invalid ${label} "${value}"`);
}

/**
 * Grants privileges to the app role.
 * @param {import('knex').Knex} knex
 * @param {string} privileges e.g. 'select, insert, update (name)'
 * @param {string} target e.g. 'table users' or 'function auth_find_login(text, text)'
 */
export function grantToApp(knex, privileges, target) {
  check(PRIVILEGES, privileges, 'privileges');
  check(TARGET, target, 'target');
  return knex.raw(`
    do $$
    begin
      execute format('grant ${privileges} on ${target} to %I', current_setting('salesnergy.app_role'));
    end
    $$;
  `);
}

/**
 * Grants privileges to the platform role (Salesnergy team work across companies, goal 9).
 * @param {import('knex').Knex} knex
 * @param {string} privileges
 * @param {string} target
 */
export function grantToPlatform(knex, privileges, target) {
  check(PRIVILEGES, privileges, 'privileges');
  check(TARGET, target, 'target');
  return knex.raw(`
    do $$
    begin
      execute format('grant ${privileges} on ${target} to %I', current_setting('salesnergy.platform_role'));
    end
    $$;
  `);
}

/**
 * Takes privileges away from the platform role.
 * @param {import('knex').Knex} knex
 * @param {string} privileges
 * @param {string} target
 */
export function revokeFromPlatform(knex, privileges, target) {
  check(PRIVILEGES, privileges, 'privileges');
  check(TARGET, target, 'target');
  return knex.raw(`
    do $$
    begin
      execute format('revoke ${privileges} on ${target} from %I', current_setting('salesnergy.platform_role'));
    end
    $$;
  `);
}

/**
 * Takes privileges away from the app role (same input checks as grantToApp).
 * @param {import('knex').Knex} knex
 * @param {string} privileges
 * @param {string} target
 */
export function revokeFromApp(knex, privileges, target) {
  check(PRIVILEGES, privileges, 'privileges');
  check(TARGET, target, 'target');
  return knex.raw(`
    do $$
    begin
      execute format('revoke ${privileges} on ${target} from %I', current_setting('salesnergy.app_role'));
    end
    $$;
  `);
}

/**
 * Enables and forces Row Level Security with the standard tenant policy.
 * Missing tenant context yields NULL, which matches no rows.
 * @param {import('knex').Knex} knex
 * @param {string} table
 * @param {string} [column]
 */
export function enableTenantRls(knex, table, column = 'tenant_id') {
  check(IDENTIFIER, table, 'table');
  check(IDENTIFIER, column, 'column');
  return knex.raw(`
    alter table ${table} enable row level security;
    alter table ${table} force row level security;
    create policy tenant_isolation on ${table}
      using (${column} = nullif(current_setting('app.tenant_id', true), '')::uuid)
      with check (${column} = nullif(current_setting('app.tenant_id', true), '')::uuid);
  `);
}
