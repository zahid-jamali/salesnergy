// @ts-check
import { ZodError } from 'zod';
import { AppError } from '../lib/errors.js';

/** @type {import('express').RequestHandler} */
export function notFound(_req, _res, next) {
  next(new AppError('NOT_FOUND', 404, 'The page or item was not found.'));
}

/**
 * One place that formats errors. Clients never see stack traces or internal messages.
 * @param {import('pino').Logger} logger
 * @returns {import('express').ErrorRequestHandler}
 */
export function errorHandler(logger) {
  return (err, req, res, _next) => {
    const requestId = res.locals.requestId;

    if (err instanceof AppError) {
      if (err.status >= 500) logger.error({ err, requestId }, 'request failed');
      const retryAfter = /** @type {any} */ (err.details)?.retryAfterSeconds;
      if (err.status === 429 && Number.isInteger(retryAfter))
        res.set('retry-after', String(retryAfter));
      return res.status(err.status).json({
        error: { code: err.code, message: err.message, details: err.details, requestId },
      });
    }

    if (err instanceof ZodError) {
      return res.status(400).json({
        error: {
          code: 'VALIDATION_FAILED',
          message: 'Some fields are not valid.',
          details: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
          requestId,
        },
      });
    }

    // Body parser errors (bad JSON, body too large) carry a 4xx status and are safe to surface generically.
    const status =
      typeof err?.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500;
    if (status === 500) logger.error({ err, requestId, path: req.path }, 'unhandled error');
    return res.status(status).json({
      error: {
        code: status === 500 ? 'INTERNAL_ERROR' : 'BAD_REQUEST',
        message:
          status === 500
            ? 'Something went wrong. Please try again.'
            : 'The request could not be read.',
        requestId,
      },
    });
  };
}
