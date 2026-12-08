// @ts-check
import { Router } from 'express';

/**
 * Public liveness check for load balancers and monitoring. Reveals nothing about the system.
 * @param {() => Promise<boolean>} checkReadiness
 */
export function healthRoutes(checkReadiness) {
  const router = Router();
  router.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });
  router.get('/ready', async (_req, res) => {
    const ready = await checkReadiness();
    res.set('Cache-Control', 'no-store');
    res.status(ready ? 200 : 503).json({ status: ready ? 'ready' : 'unavailable' });
  });
  return router;
}
