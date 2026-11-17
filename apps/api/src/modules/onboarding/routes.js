// @ts-check
import { Router } from 'express';
import * as s from './schema.js';

/** @param {import('express').Request} req */
const metaOf = (req) => ({
  ip: req.ip,
  userAgent: req.get('user-agent') ?? undefined,
  requestId: /** @type {string} */ (req.res?.locals.requestId),
});

/**
 * @param {{
 *   onboardingService: import('./service.js').OnboardingService,
 *   authenticate: import('express').RequestHandler,
 * }} deps
 */
export function onboardingRoutes({ onboardingService, authenticate }) {
  const r = Router();
  r.use(authenticate);

  r.get('/', async (_req, res) => {
    const progress = await onboardingService.getProgress(res.locals.auth);
    res.json(progress);
  });

  r.put('/step/:stepNumber', async (req, res) => {
    const { stepNumber } = s.stepParamSchema.parse(req.params);
    const result = await onboardingService.saveStep(
      res.locals.auth,
      stepNumber,
      req.body,
      metaOf(req),
    );
    res.json(result);
  });

  r.post('/finish', async (req, res) => {
    const result = await onboardingService.finish(res.locals.auth, metaOf(req));
    res.json(result);
  });

  return r;
}
