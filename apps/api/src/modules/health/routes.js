// @ts-check
import { Router } from 'express';

/**
 * Public liveness check for load balancers and monitoring. Reveals nothing about the system.
 * Dependency checks (database, Redis) are added with readiness in goal 26.
 */
export function healthRoutes() {
  const router = Router();
  router.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });
  return router;
}
