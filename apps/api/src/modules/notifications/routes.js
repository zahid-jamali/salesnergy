import { Router } from 'express';
import { notificationReadSchema } from '@salesnergy/shared';
import { useInbox } from '../chat/permissions.js';

export function inboxRoutes({ authenticate, requirePermission, requireFeature, inbox }) {
  const router = Router();
  router.use(
    authenticate,
    requirePermission(useInbox),
    requireFeature('notifications'),
    (_req, res, next) => {
      res.set('Cache-Control', 'no-store');
      next();
    },
  );
  router.get('/', async (_req, res) => {
    const { auth, access, entitlements } = res.locals;
    res.json({ data: await inbox.list(auth, access.permissions, entitlements.features) });
  });
  router.post('/read', async (req, res) => {
    const { auth, access, entitlements } = res.locals;
    await inbox.read(
      auth,
      access.permissions,
      entitlements.features,
      notificationReadSchema.parse(req.body),
    );
    res.sendStatus(204);
  });
  return router;
}
