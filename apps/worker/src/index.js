import { Worker } from 'bullmq';
import { Redis } from 'ioredis';
import pino from 'pino';
import { loadConfig } from './config.js';
import { createProcessor, DEFAULT_QUEUE } from './processor.js';
import { handlers } from './jobs/index.js';
import { createDataExchangeHandlers } from '@salesnergy/api/data-exchange-worker';

let config;
try {
  config = loadConfig(process.env);
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
}

const logger = pino({ level: config.LOG_LEVEL, base: { service: 'worker' } });
// BullMQ workers need maxRetriesPerRequest: null on their Redis connection.
const connection = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });
const exchange = createDataExchangeHandlers(config, logger);

const worker = new Worker(DEFAULT_QUEUE, createProcessor({ ...handlers, ...exchange.handlers }), {
  connection,
  concurrency: config.WORKER_CONCURRENCY,
});

worker.on('ready', () => logger.info({ queue: DEFAULT_QUEUE }, 'worker ready'));
// Log job id and name only; job data can contain personal or business details.
worker.on('failed', (job, err) =>
  logger.error({ jobId: job?.id, jobName: job?.name, err: err.message }, 'job failed'),
);
worker.on('error', (err) => logger.error({ err: err.message }, 'worker error'));

async function shutdown(signal) {
  logger.info({ signal }, 'shutting down');
  await worker.close();
  await exchange.close();
  await connection.quit();
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
