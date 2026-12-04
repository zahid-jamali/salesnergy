import { Router } from 'express';
import { chatController } from './controller.js';
import { manageChannels, useChat } from './permissions.js';

export function chatRoutes({ authenticate, requirePermission, requireFeature, ...deps }) {
  const router = Router();
  const controller = chatController(deps);
  const allow = [requirePermission(useChat), requireFeature('chat')];
  const manage = requirePermission(manageChannels);
  const rate = async (_req, res, next) => {
    await deps.service.limitWrite(res.locals.auth);
    next();
  };
  router.use(authenticate, (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  router.get('/availability', controller.availability);
  router.get('/people', ...allow, controller.people);
  router.get('/conversations', ...allow, controller.conversations);
  router.post('/direct', ...allow, rate, controller.direct);
  router.post('/channels', ...allow, manage, rate, controller.channel);
  router.get('/conversations/:id', ...allow, controller.detail);
  router.get('/conversations/:id/members', ...allow, controller.members);
  router.put('/channels/:id/members', ...allow, manage, rate, controller.setMembers);
  router.get('/conversations/:id/messages', ...allow, controller.history);
  router.post('/conversations/:id/messages', ...allow, rate, controller.send);
  router.post('/conversations/:id/read', ...allow, rate, controller.read);
  return router;
}
