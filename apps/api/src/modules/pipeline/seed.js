// @ts-check
// Pipeline stages for a company that has none yet (called when setup finishes). Uses the wizard's
// stage names (step 6) when given, otherwise the defaults.
import { stagesFromNames } from '@salesnergy/shared';

/**
 * @param {import('knex').Knex.Transaction} trx inside the company's tenant transaction
 * @param {string} tenantId
 * @param {string[] | undefined} names
 */
export async function seedPipelineStages(trx, tenantId, names) {
  const existing = await trx('pipeline_stages').first('id');
  if (existing) return;
  const rows = stagesFromNames(names).map((s, i) => ({
    tenant_id: tenantId,
    name: s.name,
    position: i + 1,
    kind: s.kind,
    probability: s.probability,
  }));
  await trx('pipeline_stages').insert(rows);
}
