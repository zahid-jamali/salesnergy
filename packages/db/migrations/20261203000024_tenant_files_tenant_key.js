// Gives tenant_files a (tenant_id, id) key so other tables can point at a file of the same company only,
// then ties a delivery note's proof of delivery to a file of the same company (goal 18). One file proves
// one delivery note.

/** @param {import('knex').Knex} knex */
export async function up(knex) {
  await knex.raw(`
    alter table tenant_files add constraint tenant_files_tenant_id_id_key unique (tenant_id, id);

    alter table delivery_notes
      add constraint delivery_notes_file_fkey foreign key (tenant_id, proof_file_id)
      references tenant_files (tenant_id, id);
    create unique index delivery_notes_proof_file_key
      on delivery_notes (tenant_id, proof_file_id) where proof_file_id is not null;
  `);
}

/** @param {import('knex').Knex} knex */
export async function down(knex) {
  await knex.raw(`
    drop index if exists delivery_notes_proof_file_key;
    alter table delivery_notes drop constraint if exists delivery_notes_file_fkey;
    alter table tenant_files drop constraint if exists tenant_files_tenant_id_id_key;
  `);
}
