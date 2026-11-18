// @ts-check
import { randomInt } from 'node:crypto';
import { runInTenantContext, withTenant } from '@salesnergy/db';
import { AppError } from '../../lib/errors.js';
import { recordAudit } from '../audit/service.js';
import { billingRepo } from './repository.js';

/** @typedef {{ userId?: string, tenantId: string }} AuthContext */
/** @typedef {{ ip?: string, userAgent?: string, requestId?: string }} RequestMeta */

function generatePaymentReference() {
  const chars = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  let code = '';
  for (let i = 0; i < 6; i += 1) {
    code += chars[randomInt(chars.length)];
  }
  return `SN-${code}`;
}

function generateInvoiceNumber(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const seq = String(randomInt(1000, 9999));
  return `INV-${year}${month}-${seq}`;
}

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
     * Lists active platform bank accounts for deposits.
     */
    async listPlatformBankAccounts() {
      return billingRepo.listPlatformBankAccounts(db);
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
            priceMonthly: String(row.price_monthly),
            priceYearly: String(row.price_yearly),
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
            priceMonthly: '0.00',
            priceYearly: '0.00',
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

    /**
     * Generates a new subscription invoice for renewal or package upgrade.
     * @param {AuthContext} auth
     * @param {{ packageCode: string, billingCycle: 'monthly' | 'yearly' }} input
     * @param {RequestMeta} [meta]
     */
    async createInvoice(auth, input, meta) {
      return inTenant(auth.tenantId, auth.userId, async (trx) => {
        const pkg = await billingRepo.getPackageByCode(db, input.packageCode);
        if (!pkg || pkg.status !== 'active') {
          throw new AppError('PACKAGE_NOT_FOUND', 404, 'Selected package was not found.');
        }

        // Money stays an exact decimal string from PostgreSQL numeric, never a JavaScript float.
        const price = String(
          input.billingCycle === 'yearly' ? pkg.price_yearly : pkg.price_monthly,
        );
        if (!/[1-9]/.test(price)) {
          throw new AppError(
            'NOTHING_TO_PAY',
            400,
            'This package is free. There is nothing to pay.',
          );
        }

        const now = new Date();
        const periodStartsAt = now;
        const periodEndsAt = new Date(
          input.billingCycle === 'yearly' ? now.getFullYear() + 1 : now.getFullYear(),
          input.billingCycle === 'yearly' ? now.getMonth() : now.getMonth() + 1,
          now.getDate(),
        );
        const dueDate = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000); // 7 days

        const invoice = await billingRepo.createInvoice(trx, {
          tenant_id: auth.tenantId,
          invoice_number: generateInvoiceNumber(now),
          payment_reference: generatePaymentReference(),
          package_id: pkg.id,
          billing_cycle: input.billingCycle,
          amount: price,
          currency: 'PKR',
          status: 'pending',
          period_starts_at: periodStartsAt,
          period_ends_at: periodEndsAt,
          due_date: dueDate,
        });

        await recordAudit(trx, auth.tenantId, {
          action: 'billing.invoice_created',
          actorUserId: auth.userId,
          entityType: 'billing_invoice',
          entityId: invoice.id,
          newValues: {
            invoiceNumber: invoice.invoice_number,
            paymentReference: invoice.payment_reference,
            amount: price,
            packageCode: pkg.code,
          },
          meta,
        });

        return invoice;
      });
    },

    /**
     * Lists all billing invoices for current tenant.
     * @param {AuthContext} auth
     */
    async listInvoices(auth) {
      return inTenant(auth.tenantId, auth.userId, (trx) =>
        billingRepo.listTenantInvoices(trx, auth.tenantId),
      );
    },

    /**
     * Gets a single invoice by id.
     * @param {AuthContext} auth
     * @param {string} invoiceId
     */
    async getInvoice(auth, invoiceId) {
      return inTenant(auth.tenantId, auth.userId, async (trx) => {
        const invoice = await billingRepo.getInvoice(trx, auth.tenantId, invoiceId);
        if (!invoice) {
          throw new AppError('INVOICE_NOT_FOUND', 404, 'Invoice not found.');
        }
        return invoice;
      });
    },

    /**
     * Submits a bank transfer payment proof for an invoice.
     * @param {AuthContext} auth
     * @param {string} invoiceId
     * @param {{
     *   amount: number,
     *   bankName: string,
     *   transactionReference: string,
     *   paymentDate: string,
     *   payerName: string,
     *   proofFilePath?: string,
     *   notes?: string,
     * }} input
     * @param {RequestMeta} [meta]
     */
    async submitPaymentProof(auth, invoiceId, input, meta) {
      return inTenant(auth.tenantId, auth.userId, async (trx) => {
        const invoice = await billingRepo.getInvoice(trx, auth.tenantId, invoiceId);
        if (!invoice) {
          throw new AppError('INVOICE_NOT_FOUND', 404, 'Invoice not found.');
        }

        if (invoice.status === 'paid') {
          throw new AppError(
            'INVOICE_ALREADY_PAID',
            400,
            'This invoice is already marked as paid.',
          );
        }

        if (invoice.status === 'cancelled') {
          throw new AppError('INVOICE_CANCELLED', 400, 'Cannot pay a cancelled invoice.');
        }

        // Fraud protection: check if transaction reference has already been submitted anywhere
        const existingTx = await billingRepo.findSubmissionByTxRef(db, input.transactionReference);
        if (existingTx) {
          throw new AppError(
            'DUPLICATE_TRANSACTION_REFERENCE',
            400,
            'This transaction reference has already been submitted.',
            { transactionReference: input.transactionReference },
          );
        }

        const submission = await billingRepo.createPaymentSubmission(trx, {
          tenant_id: auth.tenantId,
          invoice_id: invoice.id,
          amount: input.amount,
          currency: 'PKR',
          bank_name: input.bankName,
          transaction_reference: input.transactionReference.trim(),
          payment_date: input.paymentDate,
          payer_name: input.payerName.trim(),
          proof_file_path: input.proofFilePath ?? null,
          notes: input.notes ?? null,
          status: 'submitted',
        });

        // Update invoice status to 'submitted'
        await billingRepo.updateInvoiceStatus(trx, invoice.id, 'submitted');

        await recordAudit(trx, auth.tenantId, {
          action: 'billing.payment_submitted',
          actorUserId: auth.userId,
          entityType: 'payment_submission',
          entityId: submission.id,
          newValues: {
            invoiceId: invoice.id,
            amount: input.amount,
            bankName: input.bankName,
            transactionReference: input.transactionReference,
          },
          meta,
        });

        return submission;
      });
    },

    /**
     * Lists payment submissions for an invoice or tenant.
     * @param {AuthContext} auth
     * @param {string} [invoiceId]
     */
    async listPaymentSubmissions(auth, invoiceId) {
      return inTenant(auth.tenantId, auth.userId, (trx) =>
        billingRepo.listPaymentSubmissions(trx, auth.tenantId, invoiceId),
      );
    },

    /**
     * Lists verification queue for platform administrators.
     */
    async listVerificationQueue() {
      return billingRepo.listVerificationQueue(db);
    },

    /**
     * Approves or rejects a payment submission (platform manager only).
     * @param {AuthContext} reviewerAuth
     * @param {string} submissionId
     * @param {{ action: 'approve' | 'reject', reason?: string }} review
     * @param {RequestMeta} [_meta]
     */
    async reviewPayment(reviewerAuth, submissionId, review, _meta) {
      if (!reviewerAuth.userId) {
        throw new AppError('UNAUTHENTICATED', 401, 'Reviewer authentication required.');
      }

      if (review.action === 'approve') {
        const ok = await billingRepo.approvePaymentSubmission(
          db,
          submissionId,
          reviewerAuth.userId,
        );
        if (!ok) {
          throw new AppError(
            'PAYMENT_APPROVAL_FAILED',
            400,
            'Could not approve payment submission.',
          );
        }

        return { success: true, status: 'approved' };
      }

      if (review.action === 'reject') {
        if (!review.reason || !review.reason.trim()) {
          throw new AppError(
            'REASON_REQUIRED',
            400,
            'A reason is required when rejecting a payment.',
          );
        }

        const ok = await billingRepo.rejectPaymentSubmission(
          db,
          submissionId,
          reviewerAuth.userId,
          review.reason.trim(),
        );
        if (!ok) {
          throw new AppError(
            'PAYMENT_REJECTION_FAILED',
            400,
            'Could not reject payment submission.',
          );
        }

        return { success: true, status: 'rejected' };
      }

      throw new AppError('INVALID_ACTION', 400, 'Action must be approve or reject.');
    },
  };
}
