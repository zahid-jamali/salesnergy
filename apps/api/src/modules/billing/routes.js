// @ts-check
import { Router } from 'express';
import * as s from './schema.js';
import { AppError } from '../../lib/errors.js';
import { createRateLimiter, rateKey } from '../auth/rate-limit.js';

const publicFeatureKeys = [
  'sales',
  'operations',
  'finance',
  'multiBrandQuotations',
  'advancedReports',
  'customRoles',
  'importExport',
  'chat',
  'deskCalendar',
  'deskFiles',
  'deskTasks',
  'deskNotes',
  'deskAnnouncements',
  'companyUiSettings',
  'notifications',
  'auditLog',
];

/**
 * Creates billing, invoices, and bank transfer routes.
 * @param {{
 *   service: ReturnType<typeof import('./service.js').createEntitlementsService>,
 *   db: import('knex').Knex,
 *   authenticate: import('express').RequestHandler,
 *   requirePermission: (key: string) => import('express').RequestHandler,
 * }} deps
 */
export function createBillingRoutes({ service, db, authenticate, requirePermission }) {
  const router = Router();
  const limiter = createRateLimiter(db);

  const metaOf = (/** @type {import('express').Request} */ req) => ({
    ip: req.ip,
    userAgent: req.get('user-agent') ?? undefined,
    requestId: /** @type {string} */ (req.res?.locals.requestId),
  });

  /**
   * GET /api/v1/packages
   * Public or authenticated catalog of packages, features, and prices.
   */
  router.get('/packages', async (_req, res, next) => {
    try {
      const packages = await service.listPackages();
      res.json({ packages });
    } catch (err) {
      next(err);
    }
  });

  router.get('/public/pricing', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const wait = await limiter.hit(rateKey('pricing:ip', req.ip ?? 'unknown'), {
      max: 600,
      window: 60,
      block: 60,
    });
    if (wait) {
      res.set('Retry-After', String(wait));
      throw new AppError('RATE_LIMITED', 429, 'Too many pricing requests. Try again shortly.');
    }
    const packages = await service.listPackages();
    res.json({
      currency: 'PKR',
      plans: packages.map((pkg) => ({
        code: pkg.code,
        name: pkg.name,
        description: pkg.description,
        monthly: pkg.price_monthly,
        yearly: pkg.price_yearly,
        trialDays: pkg.trial_days,
        maxUsers: pkg.limits?.maxUsers ?? null,
        storageGb: pkg.limits?.storageGb ?? null,
        features: publicFeatureKeys.filter((key) => pkg.features?.[key] === true),
      })),
    });
  });

  /**
   * GET /api/v1/billing/bank-accounts
   * Active Salesnergy deposit bank accounts for payments.
   */
  router.get(
    '/billing/bank-accounts',
    authenticate,
    requirePermission('company.billing.view'),
    async (_req, res, next) => {
      try {
        const bankAccounts = await service.listPlatformBankAccounts();
        res.json({ bankAccounts });
      } catch (err) {
        next(err);
      }
    },
  );

  /**
   * GET /api/v1/billing/entitlements
   * Returns current tenant's subscription status, effective limits, usage, and enabled features.
   */
  router.get(
    '/billing/entitlements',
    authenticate,
    requirePermission('company.billing.view'),
    async (_req, res, next) => {
      try {
        const auth = res.locals.auth;
        const entitlements = await service.getTenantEntitlements(auth.tenantId, auth.userId);
        res.json(entitlements);
      } catch (err) {
        next(err);
      }
    },
  );

  /**
   * GET /api/v1/billing/subscription
   * Returns current tenant's subscription details and package summary.
   */
  router.get(
    '/billing/subscription',
    authenticate,
    requirePermission('company.billing.view'),
    async (_req, res, next) => {
      try {
        const auth = res.locals.auth;
        const data = await service.getTenantEntitlements(auth.tenantId, auth.userId);
        res.json({
          subscription: data.subscription,
          package: data.package,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  /**
   * POST /api/v1/billing/invoices
   * Generates a new invoice for plan upgrade or renewal.
   */
  router.post(
    '/billing/invoices',
    authenticate,
    requirePermission('company.billing.manage'),
    async (req, res, next) => {
      try {
        const auth = res.locals.auth;
        const parsed = s.createInvoiceSchema.parse(req.body);
        const invoice = await service.createInvoice(auth, parsed, metaOf(req));
        res.status(201).json({ invoice });
      } catch (err) {
        next(err);
      }
    },
  );

  /**
   * GET /api/v1/billing/invoices
   * Lists all invoices for the signed-in company.
   */
  router.get(
    '/billing/invoices',
    authenticate,
    requirePermission('company.billing.view'),
    async (_req, res, next) => {
      try {
        const auth = res.locals.auth;
        const invoices = await service.listInvoices(auth);
        res.json({ invoices });
      } catch (err) {
        next(err);
      }
    },
  );

  /**
   * GET /api/v1/billing/invoices/:id
   * Single invoice details.
   */
  router.get(
    '/billing/invoices/:id',
    authenticate,
    requirePermission('company.billing.view'),
    async (req, res, next) => {
      try {
        const auth = res.locals.auth;
        const invoice = await service.getInvoice(auth, req.params.id);
        res.json({ invoice });
      } catch (err) {
        next(err);
      }
    },
  );

  /**
   * POST /api/v1/billing/invoices/:id/payments
   * Submit bank transfer proof for an invoice.
   */
  router.post(
    '/billing/invoices/:id/payments',
    authenticate,
    requirePermission('company.billing.manage'),
    async (req, res, next) => {
      try {
        const auth = res.locals.auth;
        const parsed = s.submitPaymentSchema.parse(req.body);
        const submission = await service.submitPaymentProof(
          auth,
          req.params.id,
          parsed,
          metaOf(req),
        );
        res.status(201).json({ submission });
      } catch (err) {
        next(err);
      }
    },
  );

  /**
   * GET /api/v1/billing/payments
   * List payment submissions for the company.
   */
  router.get(
    '/billing/payments',
    authenticate,
    requirePermission('company.billing.view'),
    async (_req, res, next) => {
      try {
        const auth = res.locals.auth;
        const submissions = await service.listPaymentSubmissions(auth);
        res.json({ submissions });
      } catch (err) {
        next(err);
      }
    },
  );

  // Platform review routes (verification queue, approve/reject) come back in goal 9 behind the
  // platform login. They must never be reachable with a company token.

  return router;
}
