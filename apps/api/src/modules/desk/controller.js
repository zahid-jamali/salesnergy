import { can } from '@salesnergy/permissions';
import { deskFlags, deskEntrySchemas, deskRangeSchema } from '@salesnergy/shared';
import { entryParams, kindParams, listQuery, versionInput } from './schema.js';
import { publishDesk, useDesk } from './permissions.js';

export function deskController({ service, entitlementsService, accessService }) {
  return {
    async availability(_req, res) {
      const auth = res.locals.auth;
      const [{ features, subscription }, { permissions, isOwner }, timezone] = await Promise.all([
        entitlementsService.getTenantEntitlements(auth.tenantId, auth.userId),
        accessService.getAccess(auth),
        service.timezone(auth),
      ]);
      const tools = Object.fromEntries(
        Object.entries(deskFlags).map(([tool, flag]) => [
          tool,
          can(permissions, useDesk) && features[flag] === true,
        ]),
      );
      tools.files &&= can(permissions, 'company.file.view');
      res.json({
        data: {
          tools,
          timezone,
          setup: isOwner,
          writable: !subscription.isSuspended,
          publish: can(permissions, publishDesk),
          upload: can(permissions, 'company.file.upload'),
          deals: features.sales === true && can(permissions, 'crm.deal.view'),
        },
      });
    },
    async list(req, res) {
      const { kind } = kindParams.parse(req.params);
      const permissions =
        res.locals.entitlements.features.sales === true ? res.locals.access.permissions : {};
      const data = await service.list(
        res.locals.auth,
        permissions,
        kind,
        listQuery.parse(req.query),
      );
      res.json({ data });
    },
    async calendar(req, res) {
      const data = await service.calendar(
        res.locals.auth,
        res.locals.access.permissions,
        res.locals.entitlements.features,
        deskRangeSchema.parse(req.query),
      );
      res.json({ data });
    },
    async save(req, res) {
      const inserting = req.method === 'POST';
      const remove = req.method === 'DELETE';
      const { kind, id } = inserting ? kindParams.parse(req.params) : entryParams.parse(req.params);
      const version = inserting ? undefined : versionInput.parse(req.body).version;
      const input = remove ? null : deskEntrySchemas[kind].parse(req.body);
      const permissions =
        res.locals.entitlements.features.sales === true ? res.locals.access.permissions : {};
      const data = await service.save(res.locals.auth, permissions, kind, input, {
        id,
        version,
        remove,
        meta: { ip: req.ip, userAgent: req.get('user-agent'), requestId: res.locals.requestId },
      });
      if (remove) return res.sendStatus(204);
      res.status(inserting ? 201 : 200).json({ data });
    },
  };
}
