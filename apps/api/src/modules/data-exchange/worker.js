import { createDb } from '@salesnergy/db';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { LocalDiskDriver } from '../../lib/storage/index.js';
import { createAccessService } from '../access/service.js';
import { createEntitlementsService } from '../billing/service.js';
import { createSalesReportingService } from '../reports/sales-service.js';
import { createDataExchangeService } from './service.js';
import { createDataExchangeQueue, EXCHANGE_JOB, EXPIRY_JOB } from './queue.js';

const jobSchema = z.strictObject({ tenantId: z.uuid(), userId: z.uuid(), id: z.uuid() });

export function createDataExchangeHandlers(config, logger) {
  if (!config.DATABASE_URL) return { handlers: {}, close: () => Promise.resolve() };
  const db = createDb(config.DATABASE_URL);
  const entitlementsService = createEntitlementsService({ db });
  const accessService = createAccessService({ db, entitlementsService });
  const queue = createDataExchangeQueue(config.REDIS_URL, logger);
  const service = createDataExchangeService({
    db,
    entitlementsService,
    accessService,
    driver: new LocalDiskDriver(
      config.STORAGE_PATH ?? fileURLToPath(new URL('../../../uploads', import.meta.url)),
    ),
    salesReports: createSalesReportingService({ db, accessService }),
  });
  return {
    handlers: {
      [EXCHANGE_JOB]: async ({ data: raw }) => {
        const data = jobSchema.parse(raw);
        const expiry = await service.run({ tenantId: data.tenantId, userId: data.userId }, data.id);
        if (expiry) await queue.scheduleExpiry(data, expiry);
      },
      [EXPIRY_JOB]: ({ data }) => {
        const { tenantId, userId, id } = jobSchema.parse(data);
        return service.expire({ tenantId, userId }, id);
      },
    },
    close: () => Promise.all([queue.close(), db.destroy()]),
  };
}
