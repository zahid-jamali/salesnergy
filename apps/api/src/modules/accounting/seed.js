// @ts-check
// Default chart of accounts for a company (called when setup finishes; existing companies got it from
// migration 25). The chart itself lives in the database function so there is one copy of it, and the
// app role never writes the system flags. Safe to repeat.

/** @param {import('knex').Knex.Transaction} trx inside the company's tenant transaction */
export async function seedChartOfAccounts(trx) {
  await trx.raw('select seed_default_chart_of_accounts()');
}
