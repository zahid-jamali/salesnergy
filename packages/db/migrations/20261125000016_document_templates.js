// Goal 11: one template per company and document type. The API validates the template with the shared
// Zod schema; the database stores it. Missing rows mean "use the starting template".
import { enableTenantRls, grantToApp } from '../src/migration-helpers.js';

/** @param {import('knex').Knex} knex */
export async function up(knex) {
  await knex.raw(`
    create table document_templates (
      tenant_id   uuid not null references tenants (id) on delete restrict,
      doc_type    text not null check (doc_type in ('quotation', 'sales_order', 'invoice', 'delivery_note', 'purchase_order')),
      template    jsonb not null check (jsonb_typeof(template) = 'object' and length(template::text) <= 10000),
      version     int not null default 1,
      updated_by  uuid,
      updated_at  timestamptz not null default now(),
      primary key (tenant_id, doc_type),
      constraint document_templates_updated_by_fkey foreign key (tenant_id, updated_by) references users (tenant_id, id)
    );
  `);
  await enableTenantRls(knex, 'document_templates');
  await grantToApp(
    knex,
    'select, insert (tenant_id, doc_type, template, updated_by), update (template, version, updated_by, updated_at), delete',
    'table document_templates',
  );
}

/** @param {import('knex').Knex} knex */
export async function down(knex) {
  await knex.raw('drop table if exists document_templates');
}
