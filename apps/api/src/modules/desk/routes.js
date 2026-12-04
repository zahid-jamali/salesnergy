import { Router } from 'express';
import { deskFlags } from '@salesnergy/shared';
import { deskController } from './controller.js';
import { isCompanyEntry, publishDesk, useDesk } from './permissions.js';
import { kindParams } from './schema.js';

export function deskRoutes({
  authenticate,
  requireFeature,
  requirePermission,
  accessService,
  ...deps
}) {
  const router = Router();
  const controller = deskController({ ...deps, accessService });
  router.use(authenticate, (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  const member = requirePermission(useDesk);
  const checkFlag = (req, res, next) => {
    const { kind } = kindParams.parse(req.params);
    return requireFeature(deskFlags[kind])(req, res, next);
  };
  const checkWrite = (req, res, next) => {
    const { kind } = kindParams.parse(req.params);
    return isCompanyEntry(kind) ? requirePermission(publishDesk)(req, res, next) : next();
  };
  router.get('/availability', controller.availability);
  router.get('/calendar', member, requireFeature(deskFlags.events), controller.calendar);
  router.get('/:kind', member, checkFlag, controller.list);
  router.post('/:kind', member, checkFlag, checkWrite, controller.save);
  router.patch('/:kind/:id', member, checkFlag, checkWrite, controller.save);
  router.delete('/:kind/:id', member, checkFlag, checkWrite, controller.save);
  return router;
}
