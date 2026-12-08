import { Queue } from 'bullmq';
import { Redis } from 'ioredis';

export const EXPIRY_JOB = 'expire-data-export';
export const EXCHANGE_JOB = 'process-data-exchange';

export function createDataExchangeQueue(redisUrl, logger) {
  if (!redisUrl) return null;
  const connection = new Redis(redisUrl, {
    maxRetriesPerRequest: 1,
    connectTimeout: 3000,
    enableOfflineQueue: false,
  });
  const queue = new Queue('default', { connection });
  queue.on('error', () => logger.warn('file job queue unavailable'));
  connection.on('error', () => logger.warn('file job Redis connection unavailable'));
  const submit = (name, data, delay = 0) =>
    queue.add(name, data, {
      jobId: `${data.tenantId}_${data.id}_${name}`,
      delay,
      attempts: 3,
      backoff: { type: 'fixed', delay: 1500 },
      removeOnComplete: { age: 86400 },
      removeOnFail: { age: 86400 },
    });
  return {
    ping: () => connection.ping(),
    enqueue: (data) => submit(EXCHANGE_JOB, data),
    scheduleExpiry: (data, when) =>
      submit(EXPIRY_JOB, data, Math.max(0, when.getTime() - Date.now())),
    async close() {
      await queue.close();
      connection.disconnect();
    },
  };
}
