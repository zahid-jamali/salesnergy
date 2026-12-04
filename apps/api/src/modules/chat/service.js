import { runInTenantContext, withTenant } from '@salesnergy/db';
import { can } from '@salesnergy/permissions';
import { AppError } from '../../lib/errors.js';
import { recordAudit } from '../audit/service.js';
import { createRateLimiter, rateKey } from '../auth/rate-limit.js';
import { useChat } from './permissions.js';
import * as repo from './repository.js';

const missing = () => new AppError('NOT_FOUND', 404, 'Conversation or person not found.');
const activeMember = (row) => row.status === 'active' && !row.deleted_at;
const person = (row) => ({ id: row.id, name: row.full_name });
const conversation = (row) => ({
  id: row.id,
  name: row.name,
  kind: row.kind,
  unread: row.unread,
  version: row.version,
  latestAt: row.created_at ?? null,
  sequence: row.sequence ?? null,
});
const message = (row, perms) => ({
  id: row.id,
  sequence: row.sequence,
  body: row.body,
  createdAt: row.created_at,
  author: { id: row.created_by, name: row.full_name },
  file:
    row.original_name && can(perms, 'company.file.view')
      ? { id: row.file_id, name: row.original_name }
      : null,
});

function historyDays(limits) {
  const value = limits.chatHistoryDays;
  return Number.isSafeInteger(value) && value >= 1 && value <= 3650 ? value : 365;
}

export function createChatService({ db, entitlementsService, accessService, notify = () => {} }) {
  const rate = createRateLimiter(db);
  const inTenant = (auth, fn) => runInTenantContext(auth, () => withTenant(db, fn));
  async function requireConversation(trx, auth, id, lock) {
    const item = await repo.allowedConversation(trx, auth, id, lock);
    if (!item) throw missing();
    return item;
  }
  async function assertPeople(trx, auth, ids) {
    if ((await repo.activeIds(trx, auth.tenantId, ids)).length !== ids.length) throw missing();
  }
  async function ensureDirectPeer(trx, auth, item) {
    if (item.kind === 'direct') {
      const peer = item.direct_low === auth.userId ? item.direct_high : item.direct_low;
      await assertPeople(trx, auth, [peer]);
    }
  }
  async function limitWrite(auth) {
    const wait = await rate.hit(rateKey('chat:write', auth.tenantId, auth.userId), {
      max: 60,
      window: 60,
      block: 60,
    });
    if (wait) throw new AppError('RATE_LIMITED', 429, 'Too many chat actions. Try again shortly.');
  }

  return {
    limitWrite,
    async people(auth, search) {
      return inTenant(auth, async (trx) => (await repo.chatPeople(trx, auth, search)).map(person));
    },
    async list(auth, query) {
      const rows = await inTenant(auth, (trx) => repo.listConversations(trx, auth, query));
      return { conversations: rows.slice(0, 50).map(conversation), hasMore: rows.length > 50 };
    },
    async incoming(auth) {
      const rows = await inTenant(auth, (trx) =>
        repo.listConversations(trx, auth, { incoming: true }),
      );
      return rows.slice(0, 50).map(conversation);
    },
    async direct(auth, peer) {
      if (auth.userId === peer) throw new AppError('INVALID_PEER', 400, 'Choose another person.');
      const row = await inTenant(auth, async (trx) => {
        await assertPeople(trx, auth, [peer]);
        return repo.createDirect(trx, auth, peer);
      });
      notify(auth.tenantId, [auth.userId, peer]);
      return row;
    },
    async channel(auth, { name, members }, meta) {
      const ids = [...new Set([auth.userId, ...members])];
      if (ids.length > 100)
        throw new AppError('CHANNEL_LIMIT', 400, 'Choose up to 100 people including yourself.');
      const row = await inTenant(auth, async (trx) => {
        await assertPeople(trx, auth, ids);
        const item = await repo.createChannel(trx, auth, name);
        await repo.addMembers(trx, auth.tenantId, item.id, ids);
        await recordAudit(trx, auth.tenantId, {
          actorUserId: auth.userId,
          entityType: 'chat_channel',
          entityId: item.id,
          action: 'chat.channel.created',
          meta,
        });
        return item;
      });
      notify(auth.tenantId, ids);
      return row;
    },
    async detail(auth, id) {
      return inTenant(auth, async (trx) => {
        const item = await requireConversation(trx, auth, id, false);
        const peer =
          item.kind === 'direct'
            ? (await repo.conversationMembers(trx, auth.tenantId, id)).find(
                (row) => row.id !== auth.userId,
              )
            : null;
        return { id, kind: item.kind, name: item.name ?? peer?.full_name, version: item.version };
      });
    },
    async members(auth, id) {
      return inTenant(auth, async (trx) => {
        await requireConversation(trx, auth, id, false);
        return (await repo.conversationMembers(trx, auth.tenantId, id)).map((row) => ({
          ...person(row),
          active: activeMember(row),
        }));
      });
    },
    async setMembers(auth, id, { members, version }, meta) {
      if (!members.includes(auth.userId))
        throw new AppError('INVALID_MEMBERS', 400, 'Keep yourself in the channel.');
      const affected = await inTenant(auth, async (trx) => {
        const item = await requireConversation(trx, auth, id, true);
        if (item.kind !== 'channel') throw missing();
        if (item.version !== version)
          throw new AppError('VERSION_CONFLICT', 409, 'Membership changed. Reload and try again.');
        await assertPeople(trx, auth, members);
        const previous = (await repo.conversationMembers(trx, auth.tenantId, id)).map(
          (row) => row.id,
        );
        await repo.replaceMembers(trx, auth.tenantId, id, members, version);
        await recordAudit(trx, auth.tenantId, {
          actorUserId: auth.userId,
          entityType: 'chat_channel',
          entityId: id,
          action: 'chat.channel.members_updated',
          oldValues: { members: previous },
          newValues: { members },
          meta,
        });
        return [...new Set([...previous, ...members])];
      });
      notify(auth.tenantId, affected);
      return { version: version + 1 };
    },
    async history(auth, perms, id, before) {
      return inTenant(auth, async (trx) => {
        await requireConversation(trx, auth, id, false);
        const rows = await repo.history(trx, auth, id, before);
        return {
          messages: rows.slice(0, 50).map((row) => message(row, perms)),
          next: rows.length > 50 ? rows[49].sequence : null,
        };
      });
    },
    async send(auth, perms, limits, id, input) {
      const { row, recipients } = await inTenant(auth, async (trx) => {
        const item = await requireConversation(trx, auth, id, true);
        await ensureDirectPeer(trx, auth, item);
        const previous = await repo.messageByRequest(trx, auth, id, input.requestId);
        if (previous) {
          if (previous.body !== input.body || previous.file_id !== (input.fileId ?? null)) {
            throw new AppError('MESSAGE_CHANGED', 409, 'This message has already been sent.');
          }
          return { row: previous, recipients: [] };
        }
        if (input.fileId) {
          if (!can(perms, 'company.file.upload') || !can(perms, 'company.file.view')) {
            throw new AppError('FORBIDDEN', 403, 'You do not have permission to attach files.');
          }
          const staged = await repo.stagedFile(trx, auth, id, input.fileId);
          if (!staged || (await repo.referencedFile(trx, auth.tenantId, input.fileId))) {
            throw new AppError('FILE_NOT_FOUND', 404, 'Attachment not found. Upload it again.');
          }
        }
        const row = await repo.newMessage(trx, auth, id, input, historyDays(limits));
        const members = await repo.conversationMembers(trx, auth.tenantId, id);
        return { row, recipients: members.filter(activeMember).map(({ id }) => id) };
      });
      if (recipients.length) notify(auth.tenantId, recipients);
      return message(row, perms);
    },
    async read(auth, id, sequence) {
      await inTenant(auth, async (trx) => {
        await requireConversation(trx, auth, id, false);
        await repo.markRead(trx, auth, id, sequence);
      });
    },
    async authorizeUpload(auth, entitlements, id) {
      const { permissions } = await accessService.getAccess(auth);
      if (
        entitlements.features.chat !== true ||
        !can(permissions, useChat) ||
        !can(permissions, 'company.file.view') ||
        !can(permissions, 'company.file.upload')
      ) {
        throw new AppError('FORBIDDEN', 403, 'You do not have permission to attach files.');
      }
      await limitWrite(auth);
      await inTenant(auth, async (trx) => {
        const item = await requireConversation(trx, auth, id, false);
        await ensureDirectPeer(trx, auth, item);
      });
    },
    async authorizeDownload(auth, perms, file) {
      if (
        !file.record_id ||
        file.visibility !== 'private' ||
        !can(perms, useChat) ||
        !can(perms, 'company.file.view')
      )
        return false;
      const plan = await entitlementsService.getTenantEntitlements(auth.tenantId, auth.userId);
      if (plan.features.chat !== true) return false;
      return inTenant(auth, async (trx) =>
        Boolean(
          (await repo.allowedConversation(trx, auth, file.record_id)) &&
          (await repo.liveFileMessage(trx, auth.tenantId, file.id, file.record_id)),
        ),
      );
    },
  };
}
