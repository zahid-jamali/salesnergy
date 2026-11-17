// @ts-check
import { runInTenantContext, withTenant } from '@salesnergy/db';
import { AppError } from '../../lib/errors.js';
import { billingRepo } from './repository.js';

/** @typedef {{ userId?: string, tenantId: string }} AuthContext */

/**
 * Creates the Entitlements and Billing service.
 * @param {{ db: import('knex').Knex }} deps
 */
export function createEntitlementsService({ db }) {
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
     * Lists all publicly available packages.
     */
    async listPackages() {
      return billingRepo.listPackages(db);
    },

    /**
     * Gets effective entitlements, limits, and usage for a tenant.
     * @param {string} tenantId
     * @param {string} [userId]
     */
    async getTenantEntitlements(tenantId, userId) {
      return inTenant(tenantId, userId, async (trx) => {
        const row = await billingRepo.getTenantSubscription(trx, tenantId);
        const activeUsers = await billingRepo.getActiveUsersCount(trx, tenantId);

        let pkg;
        let subscriptionStatus = 'active';
        let billingCycle = 'monthly';
        let customLimits = null;
        let customFeatures = null;
        let overrideReason = null;
        let startsAt = null;
        let currentPeriodEndsAt = null;

        if (row) {
          subscriptionStatus = row.subscription_status;
          billingCycle = row.billing_cycle;
          customLimits = row.custom_limits;
          customFeatures = row.custom_features;
          overrideReason = row.override_reason;
          startsAt = row.starts_at;
          currentPeriodEndsAt = row.current_period_ends_at;

          pkg = {
            code: row.package_code,
            name: row.package_name,
            description: row.package_description,
            limits: row.package_limits || {},
            features: row.package_features || {},
            priceMonthly: Number(row.price_monthly),
            priceYearly: Number(row.price_yearly),
          };
        } else {
          // Fallback to default 'free' package if not yet subscribed
          const freePkg = await billingRepo.getPackageByCode(db, 'free');
          pkg = {
            code: freePkg?.code || 'free',
            name: freePkg?.name || 'Free Forever',
            description: freePkg?.description || '',
            limits: freePkg?.limits || {
              maxUsers: 2,
              storageGb: 1,
              maxFileMb: 5,
              auditRetentionDays: 30,
              importRowLimit: 100,
            },
            features: freePkg?.features || {
              sales: true,
              operations: false,
              finance: false,
              multiBrandQuotations: false,
              customRoles: false,
              auditLog: true,
              companyUiSettings: true,
              advancedReports: false,
            },
            priceMonthly: 0,
            priceYearly: 0,
          };
        }

        const isSuspended = subscriptionStatus === 'suspended';
        const isPastDue = subscriptionStatus === 'past_due';

        // Effective limits: package defaults overridden by tenant-specific custom limits
        const effectiveLimits = {
          ...pkg.limits,
          ...(customLimits || {}),
        };

        // Effective features: package defaults overridden by tenant-specific custom features
        const effectiveFeatures = {
          ...pkg.features,
          ...(customFeatures || {}),
        };

        return {
          subscription: {
            status: subscriptionStatus,
            billingCycle,
            startsAt,
            currentPeriodEndsAt,
            isSuspended,
            isPastDue,
            isReadOnly: isSuspended,
            overrideReason,
          },
          package: {
            code: pkg.code,
            name: pkg.name,
            description: pkg.description,
            priceMonthly: pkg.priceMonthly,
            priceYearly: pkg.priceYearly,
          },
          limits: effectiveLimits,
          features: effectiveFeatures,
          usage: {
            activeUsers,
            remainingUsers: Math.max(0, (effectiveLimits.maxUsers || 2) - activeUsers),
          },
        };
      });
    },

    /**
     * Checks if a tenant is entitled to use a specific feature flag.
     * Throws an AppError if not entitled.
     * @param {string} tenantId
     * @param {string} featureKey
     * @param {string} [userId]
     */
    async checkFeature(tenantId, featureKey, userId) {
      const entitlements = await this.getTenantEntitlements(tenantId, userId);

      if (entitlements.subscription.isSuspended) {
        throw new AppError(
          'SUBSCRIPTION_SUSPENDED',
          403,
          'Your company subscription is suspended. Read-only access only. Contact your administrator or Salesnergy billing.',
        );
      }

      if (entitlements.features[featureKey] !== true) {
        throw new AppError(
          'FEATURE_NOT_IN_PACKAGE',
          403,
          `Your company's current plan (${entitlements.package.name}) does not include the '${featureKey}' feature. Please upgrade your plan to unlock it.`,
          {
            feature: featureKey,
            currentPackage: entitlements.package.code,
          },
        );
      }

      return entitlements;
    },

    /**
     * Checks if an operation would exceed a numerical package limit.
     * @param {string} tenantId
     * @param {string} limitKey
     * @param {number} currentCount
     * @param {number} [increment=1]
     * @param {string} [userId]
     */
    async checkLimit(tenantId, limitKey, currentCount, increment = 1, userId) {
      const entitlements = await this.getTenantEntitlements(tenantId, userId);

      if (entitlements.subscription.isSuspended) {
        throw new AppError(
          'SUBSCRIPTION_SUSPENDED',
          403,
          'Your company subscription is suspended. Limit check failed.',
        );
      }

      const limit = entitlements.limits[limitKey];
      if (typeof limit === 'number' && currentCount + increment > limit) {
        throw new AppError(
          'PACKAGE_LIMIT_REACHED',
          403,
          `Your plan allows up to ${limit} ${limitKey}. You have currently used ${currentCount}. Please upgrade your plan to increase this limit.`,
          {
            limitKey,
            limit,
            currentCount,
            attemptedTotal: currentCount + increment,
          },
        );
      }

      return entitlements;
    },

    /**
     * Helper to verify if the tenant can add another active user.
     * @param {string} tenantId
     * @param {string} [userId]
     */
    async canAddUser(tenantId, userId) {
      const entitlements = await this.getTenantEntitlements(tenantId, userId);

      if (entitlements.subscription.isSuspended) {
        throw new AppError(
          'SUBSCRIPTION_SUSPENDED',
          403,
          'Your company subscription is suspended. Cannot add new users.',
        );
      }

      const maxUsers = entitlements.limits.maxUsers || 2;
      if (entitlements.usage.activeUsers >= maxUsers) {
        throw new AppError(
          'USER_LIMIT_REACHED',
          403,
          `Your package allows ${maxUsers} users. Upgrade your package or deactivate a user to invite more team members.`,
          {
            maxUsers,
            activeUsers: entitlements.usage.activeUsers,
          },
        );
      }

      return true;
    },
  };
}
