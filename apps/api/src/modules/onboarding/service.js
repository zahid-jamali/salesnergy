// @ts-check
import { runInTenantContext, withTenant } from '@salesnergy/db';
import { AppError } from '../../lib/errors.js';
import { recordAudit } from '../audit/service.js';
import { seedChartOfAccounts } from '../accounting/seed.js';
import { seedPipelineStages } from '../pipeline/seed.js';
import * as repo from './repository.js';
import { getStepSchema } from './schema.js';

/** @typedef {{ userId: string, tenantId: string, sessionId?: string }} AuthContext */
/** @typedef {{ ip?: string, userAgent?: string, requestId?: string }} RequestMeta */

/**
 * Creates the onboarding service.
 * @param {{
 *   db: import('knex').Knex,
 *   accessService: Pick<import('../access/service.js').AccessService, 'seedCompanyAccess' | 'inviteFromWizard'>,
 * }} deps
 */
export function createOnboardingService({ db, accessService }) {
  /**
   * @template T
   * @param {string} tenantId
   * @param {string | undefined} userId
   * @param {(trx: import('knex').Knex.Transaction) => Promise<T>} fn
   */
  const inTenant = (tenantId, userId, fn) =>
    runInTenantContext({ tenantId, userId }, () => withTenant(db, fn));

  return {
    /**
     * Gets the onboarding progress for the current tenant.
     * @param {AuthContext} auth
     */
    async getProgress(auth) {
      return inTenant(auth.tenantId, auth.userId, async (trx) => {
        const progress = await repo.getOnboardingProgress(trx, auth.tenantId);
        const profile = await repo.getCompanyProfile(trx, auth.tenantId);
        return {
          currentStep: progress?.current_step ?? 1,
          completedSteps: progress?.completed_steps ?? [],
          data: progress?.step_data ?? {},
          profile: profile ?? null,
        };
      });
    },

    /**
     * Saves data for a specific wizard step.
     * @param {AuthContext} auth
     * @param {number} stepNumber
     * @param {unknown} rawData
     * @param {RequestMeta} _meta
     */
    async saveStep(auth, stepNumber, rawData, _meta) {
      const schema = getStepSchema(stepNumber);
      const validatedData = schema.parse(rawData);

      return inTenant(auth.tenantId, auth.userId, async (trx) => {
        const existing = await repo.getOnboardingProgress(trx, auth.tenantId);
        const nextStep =
          stepNumber >= 10 ? 10 : Math.max(existing?.current_step ?? 1, stepNumber + 1);

        const saved = await repo.saveStepProgress(
          trx,
          auth.tenantId,
          stepNumber,
          validatedData,
          [stepNumber],
          nextStep,
        );

        return {
          currentStep: saved.current_step,
          completedSteps: saved.completed_steps,
          data: saved.step_data,
        };
      });
    },

    /**
     * Finalizes the onboarding wizard and activates the company account.
     * @param {AuthContext} auth
     * @param {RequestMeta} meta
     */
    async finish(auth, meta) {
      /** @type {{ email: string, role?: string }[]} */
      let wizardInvites = [];
      const result = await inTenant(auth.tenantId, auth.userId, async (trx) => {
        const progress = await repo.getOnboardingProgress(trx, auth.tenantId);
        const data = progress?.step_data ?? {};

        const step1 = data['1'] ?? {};
        const step2 = data['2'] ?? {};
        const step3 = data['3'] ?? {};
        const step4 = data['4'] ?? {};
        const step5 = data['5'] ?? {};
        const step6 = data['6'] ?? {};
        const step7 = data['7'] ?? {};
        const step8 = data['8'] ?? {};
        wizardInvites = Array.isArray(step8.invites) ? step8.invites : [];
        const step9 = data['9'] ?? {};

        if (!step1.legalName) {
          throw new AppError(
            'VALIDATION_FAILED',
            400,
            'Company basics (Step 1) must be completed before activating.',
          );
        }

        const profile = {
          ...step1,
          ...step2,
          ...step3,
        };

        const settings = {
          branding: step4,
          documentTemplates: step5,
          crm: step6,
          hierarchy: step7,
          invitedUsers: step8,
          // Kept as a request only. The company starts on Free; a paid package becomes active only after
          // Salesnergy approves its bank transfer (docs/product/packages-and-billing.md, rule 7). The
          // activation function reads settings.package, so it must not be set here.
          requestedPackage: step9,
        };

        const ok = await repo.activateTenant(trx, {
          legalName: step1.legalName,
          brandName: step1.brandName ? step1.brandName.trim() : null,
          profile,
          settings,
        });

        if (!ok) {
          throw new AppError('INTERNAL_ERROR', 500, 'Could not activate company account.');
        }
        // Starting roles, levels and departments (docs/product/company-onboarding.md, 'On finish').
        await accessService.seedCompanyAccess(trx, auth.tenantId);
        // Pipeline stages from wizard step 6 (or the defaults).
        await seedPipelineStages(trx, auth.tenantId, step6.pipelineStages);
        // Default chart of accounts (goal 19), so finance can post as soon as it is in the package.
        await seedChartOfAccounts(trx);
        // Quotation rules from step 6 (validity days and the discount that needs approval).
        await trx('quotation_settings')
          .insert({
            tenant_id: auth.tenantId,
            validity_days: Number.isInteger(step6.quotationValidityDays)
              ? step6.quotationValidityDays
              : 15,
            discount_approval_percent: String(step6.discountApprovalThreshold ?? 10),
          })
          .onConflict('tenant_id')
          .ignore();

        await repo.saveStepProgress(trx, auth.tenantId, 10, { confirmed: true }, [10], 10);

        await recordAudit(trx, auth.tenantId, {
          action: 'tenant.onboarding_completed',
          actorUserId: auth.userId,
          entityType: 'tenant',
          entityId: auth.tenantId,
          meta,
        });

        return {
          success: true,
          message: 'Company setup complete. Your account is now active.',
        };
      });

      // Invitations entered in step 8 go out once the company is active, as far as seats allow.
      const invites = { sent: [], notSent: [] };
      for (const inv of wizardInvites) {
        try {
          await accessService.inviteFromWizard(auth, inv, meta);
          invites.sent.push(inv.email);
        } catch (err) {
          invites.notSent.push({
            email: inv.email,
            reason: err instanceof AppError ? err.message : 'Could not send.',
          });
        }
      }
      return { ...result, invites };
    },
  };
}

/** @typedef {ReturnType<typeof createOnboardingService>} OnboardingService */
