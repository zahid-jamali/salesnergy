import { describe, expect, it } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createApp } from './app.js';
import { loadConfig } from './lib/config.js';
import { createLogger } from './lib/logger.js';
import { AppError } from './lib/errors.js';
import { errorHandler } from './middleware/error-handler.js';

const config = loadConfig({
  NODE_ENV: 'test',
  DATABASE_URL: 'postgres://u:p@localhost:5432/db',
  REDIS_URL: 'redis://localhost:6379',
  JWT_ACCESS_SECRET: 'test-access',
  JWT_REFRESH_SECRET: 'test-refresh',
});
const logger = createLogger(config);
// No database calls happen in these tests; the auth service only needs a db object to exist.
const app = createApp({
  config,
  logger,
  db: /** @type {any} */ ({}),
  mailer: { send: async () => {} },
});

describe('api app', () => {
  it('GET /health returns ok', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
  });

  it('reports readiness with a generic response and keeps liveness independent', async () => {
    let ready = false;
    const monitored = createApp({
      config,
      logger,
      db: /** @type {any} */ ({}),
      mailer: { send: async () => {} },
      checkReadiness: async () => ready,
    });
    const unavailable = await request(monitored).get('/ready').expect(503);
    expect(unavailable.body).toEqual({ status: 'unavailable' });
    expect(unavailable.headers['cache-control']).toBe('no-store');
    await request(monitored).get('/health').expect(200, { status: 'ok' });

    ready = true;
    await request(monitored).get('/ready').expect(200, { status: 'ready' });
  });

  it('sets security headers and hides the framework', async () => {
    const res = await request(app).get('/health');
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-request-id']).toBeTruthy();
  });

  it('returns a JSON 404 for unknown routes', async () => {
    const res = await request(app).get('/nope');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
    expect(res.body.error.requestId).toBe(res.headers['x-request-id']);
  });

  it('rejects malformed JSON without leaking parser details', async () => {
    const res = await request(app)
      .post('/health')
      .set('content-type', 'application/json')
      .send('{bad json');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('BAD_REQUEST');
    expect(JSON.stringify(res.body)).not.toMatch(/Unexpected|SyntaxError|at /);
  });

  it('ignores an unsafe client request id', async () => {
    const res = await request(app).get('/health').set('x-request-id', '<script>');
    expect(res.headers['x-request-id']).not.toBe('<script>');
  });
});

describe('errorHandler', () => {
  const build = (thrown) => {
    const a = express();
    a.get('/boom', () => {
      throw thrown;
    });
    a.use(errorHandler(logger));
    return a;
  };

  it('formats AppError with its code and status', async () => {
    const res = await request(build(new AppError('FORBIDDEN', 403, 'Not allowed.'))).get('/boom');
    expect(res.status).toBe(403);
    expect(res.body.error).toMatchObject({ code: 'FORBIDDEN', message: 'Not allowed.' });
  });

  it('hides internal error messages and stack traces', async () => {
    const res = await request(build(new Error('db password is hunter2'))).get('/boom');
    expect(res.status).toBe(500);
    expect(res.body.error.code).toBe('INTERNAL_ERROR');
    expect(JSON.stringify(res.body)).not.toContain('hunter2');
  });
});
