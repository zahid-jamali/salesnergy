import { createDb } from '@salesnergy/db';
import { createApp } from './app.js';
import { loadConfig } from './lib/config.js';
import { createLogger } from './lib/logger.js';
import { createMailer } from './lib/mailer.js';
import { createDataExchangeQueue } from './modules/data-exchange/queue.js';
import { createServer } from 'node:http';
import { attachChatRealtime } from './realtime/chat.js';
import { scheduleChatExpiry } from './modules/chat/expiry.js';
import { LocalDiskDriver } from './lib/storage/index.js';
import { createReadinessCheck } from './modules/health/readiness.js';
import { access, stat } from 'node:fs/promises';
import { constants } from 'node:fs';

let config;
try {
  config = loadConfig(process.env);
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
}

const logger = createLogger(config);
// The API always connects as the app role (DATABASE_URL), never the owner or admin.
const db = createDb(config.DATABASE_URL);
// Platform (Salesnergy team) work uses its own least-privilege role.
const platformDb = config.DATABASE_PLATFORM_URL ? createDb(config.DATABASE_PLATFORM_URL) : null;
const mailer = createMailer(config, logger);
const dataQueue = createDataExchangeQueue(config.REDIS_URL, logger);
const checks = [
  async () => db.raw('select 1').timeout(1000),
  async () => {
    const storage = await stat(config.STORAGE_PATH);
    if (!storage.isDirectory()) throw new Error('Storage mount must be a directory');
    await access(config.STORAGE_PATH, constants.R_OK | constants.W_OK | constants.X_OK);
  },
];
if (platformDb) checks.push(async () => platformDb.raw('select 1').timeout(1000));
if (dataQueue) checks.push(dataQueue.ping);
let realtime;
const app = createApp({
  config,
  logger,
  db,
  mailer,
  platformDb,
  checkReadiness: createReadinessCheck(checks),
  enqueueDataJob: dataQueue?.enqueue,
  expireDataJob: dataQueue?.scheduleExpiry,
  notifyChat: (tenantId, recipients) => realtime.notify(tenantId, recipients),
});
const server = createServer(app);
realtime = attachChatRealtime(server, {
  verify: app.locals.verifyChatSocket,
  db,
  webUrl: config.WEB_APP_URL,
});
const stopChatExpiry = scheduleChatExpiry({
  db,
  driver: new LocalDiskDriver({ storagePath: config.STORAGE_PATH }),
  logger,
});
server.listen({ port: config.API_PORT, host: config.API_HOST }, () => {
  logger.info({ port: config.API_PORT }, 'api listening');
});

function shutdown(signal) {
  logger.info({ signal }, 'shutting down');
  Promise.allSettled([realtime.close(), stopChatExpiry()])
    .then(() => Promise.allSettled([db.destroy(), platformDb?.destroy(), dataQueue?.close()]))
    .finally(() => process.exit(0));
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
