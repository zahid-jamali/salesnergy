// @ts-check
import express from 'express';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import { requestId } from './middleware/request-id.js';
import { errorHandler, notFound } from './middleware/error-handler.js';
import { healthRoutes } from './modules/health/routes.js';

/**
 * Builds the Express app without starting a server, so tests can use it directly.
 * @param {{ config: import('./lib/config.js').Config, logger: import('pino').Logger }} deps
 */
export function createApp({ config, logger }) {
  const app = express();

  app.disable('x-powered-by');
  // Behind nginx in every deployed environment (docs/architecture/stack-and-structure.md).
  app.set('trust proxy', config.NODE_ENV === 'production' ? 1 : false);

  app.use(requestId);
  app.use(
    pinoHttp({
      logger,
      genReqId: (_req, res) => res.locals.requestId,
      autoLogging: { ignore: (req) => req.url === '/health' },
    }),
  );
  app.use(helmet());
  app.use(express.json({ limit: '1mb' }));

  app.use(healthRoutes());
  // REST modules mount under /api/v1 from goal 2 onwards.

  app.use(notFound);
  app.use(errorHandler(logger));
  return app;
}
