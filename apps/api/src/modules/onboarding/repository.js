// @ts-check
// SQL repository for company onboarding and profiles. All functions taking `trx` run within withTenant.

/** @typedef {import('knex').Knex.Transaction} Trx */

/**
 * Gets onboarding state for the current tenant.
 * @param {Trx} trx
 * @param {string} tenantId
 */
export async function getOnboardingProgress(trx, tenantId) {
  return trx('tenant_onboarding').where({ tenant_id: tenantId }).first();
}

/**
 * Saves draft progress for a wizard step.
 * @param {Trx} trx
 * @param {string} tenantId
 * @param {number} stepNumber
 * @param {unknown} stepData
 * @param {number[]} completedSteps
 * @param {number} nextStep
 */
export async function saveStepProgress(
  trx,
  tenantId,
  stepNumber,
  stepData,
  completedSteps,
  nextStep,
) {
  const existing = await trx('tenant_onboarding').where({ tenant_id: tenantId }).first();
  const mergedData = { ...(existing?.step_data ?? {}), [stepNumber]: stepData };
  const updatedCompleted = Array.from(
    new Set([...(existing?.completed_steps ?? []), ...completedSteps]),
  );

  const [row] = await trx('tenant_onboarding')
    .insert({
      tenant_id: tenantId,
      current_step: nextStep,
      completed_steps: updatedCompleted,
      step_data: mergedData,
      updated_at: trx.fn.now(),
    })
    .onConflict('tenant_id')
    .merge({
      current_step: nextStep,
      completed_steps: updatedCompleted,
      step_data: mergedData,
      updated_at: trx.fn.now(),
    })
    .returning('*');

  return row;
}

/**
 * Gets company profile for the current tenant.
 * @param {Trx} trx
 * @param {string} tenantId
 */
export function getCompanyProfile(trx, tenantId) {
  return trx('company_profiles').where({ tenant_id: tenantId }).first();
}

/**
 * Activates tenant and saves full profile using SECURITY DEFINER function.
 * @param {Trx} trx
 * @param {{
 *   legalName: string,
 *   brandName?: string,
 *   profile: Record<string, unknown>,
 *   settings: Record<string, unknown>,
 * }} data
 */
export async function activateTenant(trx, { legalName, brandName, profile, settings }) {
  const r = await trx.raw('select tenant_activate_onboarding(?, ?, ?, ?) as ok', [
    legalName,
    brandName ?? null,
    JSON.stringify(profile),
    JSON.stringify(settings),
  ]);
  return r.rows[0].ok === true;
}
