import { can } from '@salesnergy/permissions';
import {
  channelMembersSchema,
  chatPeerSchema,
  newChannelSchema,
  sendChatMessageSchema,
} from '@salesnergy/shared';
import {
  conversationParams,
  conversationsQuery,
  chatReadInput,
  historyQuery,
  peopleQuery,
} from './schema.js';
import { manageChannels, useChat, useInbox } from './permissions.js';

const idOf = (req) => conversationParams.parse(req.params).id;
const metaOf = (req, res) => ({
  ip: req.ip,
  userAgent: req.get('user-agent'),
  requestId: res.locals.requestId,
});

export function chatController({ service, entitlementsService, accessService }) {
  return {
    async availability(_req, res) {
      const auth = res.locals.auth;
      const [{ features, subscription }, { permissions }] = await Promise.all([
        entitlementsService.getTenantEntitlements(auth.tenantId, auth.userId),
        accessService.getAccess(auth),
      ]);
      const chat = features.chat === true && can(permissions, useChat);
      res.json({
        data: {
          chat,
          inbox: features.notifications === true && can(permissions, useInbox),
          writable: !subscription.isSuspended,
          manageChannels: chat && can(permissions, manageChannels),
          attach:
            chat &&
            can(permissions, 'company.file.upload') &&
            can(permissions, 'company.file.view'),
        },
      });
    },
    async people(req, res) {
      res.json({
        data: await service.people(res.locals.auth, peopleQuery.parse(req.query).search),
      });
    },
    async conversations(req, res) {
      res.json({ data: await service.list(res.locals.auth, conversationsQuery.parse(req.query)) });
    },
    async direct(req, res) {
      res.json({
        data: await service.direct(res.locals.auth, chatPeerSchema.parse(req.body).userId),
      });
    },
    async channel(req, res) {
      res.status(201).json({
        data: await service.channel(
          res.locals.auth,
          newChannelSchema.parse(req.body),
          metaOf(req, res),
        ),
      });
    },
    async members(req, res) {
      res.json({ data: await service.members(res.locals.auth, idOf(req)) });
    },
    async detail(req, res) {
      res.json({ data: await service.detail(res.locals.auth, idOf(req)) });
    },
    async setMembers(req, res) {
      const data = await service.setMembers(
        res.locals.auth,
        idOf(req),
        channelMembersSchema.parse(req.body),
        metaOf(req, res),
      );
      res.json({ data });
    },
    async history(req, res) {
      const data = await service.history(
        res.locals.auth,
        res.locals.access.permissions,
        idOf(req),
        historyQuery.parse(req.query).before,
      );
      res.json({ data });
    },
    async send(req, res) {
      const { auth, access, entitlements } = res.locals;
      const data = await service.send(
        auth,
        access.permissions,
        entitlements.limits,
        idOf(req),
        sendChatMessageSchema.parse(req.body),
      );
      res.status(201).json({ data });
    },
    async read(req, res) {
      await service.read(res.locals.auth, idOf(req), chatReadInput.parse(req.body).sequence);
      res.sendStatus(204);
    },
  };
}
