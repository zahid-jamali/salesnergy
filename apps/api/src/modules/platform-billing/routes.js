// @ts-check
// /api/v1/platform/billing: payment review queue for Salesnergy billing staff.
// Every route: platform login (company tokens refused) + platform.payment.verify.
import { Router } from 'express';
import { z } from 'zod';
import { requirePlatformPermission } from '../../middleware/authenticate-platform.js';

const reviewSchema = z
  .object({
    decision: z.enum(['approve', 'reject', 'need_more_info']),
    reason: z.string().trim().max(500).optional(),
    // Required when the payment has warnings (amount mismatch, reused reference).
    acknowledgeWarnings: z.boolean().optional(),
  })
  .refine((v) => v.decision === 'approve' || (v.reason?.length ?? 0) >= 5, {
    path: ['reason'],
    message: 'Write a short reason the company will see.',
  });

/** @param {import('express').Request} req */
const metaOf = (req) => ({
  ip: req.ip,
  userAgent: req.get('user-agent') ?? undefined,
  requestId: /** @type {string} */ (req.res?.locals.requestId),
});

/**
 * @param {{ service: import('./service.js').PlatformBillingService, authenticatePlatform: import('express').RequestHandler }} deps
 */
export function platformBillingRoutes({ service, authenticatePlatform }) {
  const r = Router();
  r.use(authenticatePlatform, requirePlatformPermission('platform.payment.verify'));

  r.get('/queue', async (_req, res) => {
    res.json({ data: await service.listQueue() });
  });

  r.post('/queue/:id/review', async (req, res) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const input = reviewSchema.parse(req.body);
    res.json({ data: await service.review(res.locals.platformUser, id, input, metaOf(req)) });
  });

  return r;
}
