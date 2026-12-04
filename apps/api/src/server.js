import { createDb } from '@salesnergy/db';
import { createApp } from './app.js';
import { loadConfig } from './lib/config.js';
import { createLogger } from './lib/logger.js';
import { createMailer } from './lib/mailer.js';
import { createDataExchangeQueue } from './modules/data-exchange/queue.js';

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
const server = createApp({
  config,
  logger,
  db,
  mailer,
  platformDb,
  enqueueDataJob: dataQueue?.enqueue,
  expireDataJob: dataQueue?.scheduleExpiry,
}).listen(config.API_PORT, () => {
  logger.info({ port: config.API_PORT }, 'api listening');
});

function shutdown(signal) {
  logger.info({ signal }, 'shutting down');
  server.close(() =>
    Promise.allSettled([db.destroy(), platformDb?.destroy(), dataQueue?.close()]).finally(() =>
      process.exit(0),
    ),
  );
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
