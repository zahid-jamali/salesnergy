import { runInTenantContext, withTenant } from '@salesnergy/db';
import { can } from '@salesnergy/permissions';
import { DEFAULT_TIMEZONE } from '@salesnergy/shared';
import { AppError } from '../../lib/errors.js';
import { createRateLimiter, rateKey } from '../auth/rate-limit.js';
import { useDesk } from '../desk/permissions.js';
import { useChat } from '../chat/permissions.js';
import { readReceipts, storeReceipt } from './repository.js';

const keyOf = (kind, id) => `${kind}:${id}`;
function today(timeZone) {
  let format;
  try {
    format = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
  } catch {
    format = new Intl.DateTimeFormat('en-CA', {
      timeZone: DEFAULT_TIMEZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
  }
  const parts = Object.fromEntries(format.formatToParts().map(({ type, value }) => [type, value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function createInboxService({ db, chat, desk }) {
  const rate = createRateLimiter(db);
  const inTenant = (auth, fn) => runInTenantContext(auth, () => withTenant(db, fn));
  async function currentItems(auth, permissions, features) {
    const deskAccess = can(permissions, useDesk);
    const tz = deskAccess && features.deskTasks === true ? await desk.timezone(auth) : undefined;
    const [chats, announcements, tasks] = await Promise.all([
      features.chat === true && can(permissions, useChat) ? chat.incoming(auth) : [],
      deskAccess && features.deskAnnouncements === true
        ? desk.list(auth, {}, 'announcements', { offset: 0 }).then(({ entries }) => entries)
        : [],
      deskAccess && features.deskTasks === true
        ? desk
            .list(auth, {}, 'tasks', { offset: 0, remindBy: today(tz || DEFAULT_TIMEZONE) })
            .then(({ entries }) => entries)
        : [],
    ]);
    return [
      ...chats.map(({ id, name, sequence, latestAt }) => ({
        kind: 'chat',
        id,
        title: name,
        revision: sequence,
        date: latestAt,
      })),
      ...announcements.map(({ id, title, version, createdAt }) => ({
        kind: 'announcement',
        id,
        title,
        revision: String(version),
        date: createdAt,
      })),
      ...tasks.map(({ id, title, version, day }) => ({
        kind: 'task',
        id,
        title,
        revision: String(version),
        date: day,
      })),
    ].sort(
      (a, b) => Number(new Date(b.date)) - Number(new Date(a.date)) || a.id.localeCompare(b.id),
    );
  }
  return {
    async list(auth, permissions, features) {
      const items = await currentItems(auth, permissions, features);
      const receipts = await inTenant(auth, (trx) => readReceipts(trx, auth, items));
      const checkpoints = new Map(
        receipts.map((row) => [keyOf(row.kind, row.source_id), BigInt(row.revision)]),
      );
      return items.map((item) => ({
        ...item,
        unread: BigInt(item.revision) > (checkpoints.get(keyOf(item.kind, item.id)) ?? 0n),
      }));
    },
    async read(auth, permissions, features, receipt) {
      const wait = await rate.hit(rateKey('inbox:read', auth.tenantId, auth.userId), {
        max: 60,
        window: 60,
        block: 60,
      });
      if (wait) throw new AppError('RATE_LIMITED', 429, 'Too many requests. Try again shortly.');
      const items = await currentItems(auth, permissions, features);
      if (
        !items.some(
          ({ kind, id, revision }) =>
            kind === receipt.kind && id === receipt.id && revision === receipt.revision,
        )
      ) {
        throw new AppError(
          'NOT_FOUND',
          404,
          'Notification not found. Reload to see the latest notifications.',
        );
      }
      await inTenant(auth, (trx) => storeReceipt(trx, auth, receipt));
    },
  };
}
