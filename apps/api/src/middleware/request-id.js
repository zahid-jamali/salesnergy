// @ts-check
import { randomUUID } from 'node:crypto';

const SAFE_ID = /^[A-Za-z0-9-]{8,64}$/;

/**
 * Gives every request an id for logs and error responses. A client-sent id is kept only if it looks safe.
 * @type {import('express').RequestHandler}
 */
export function requestId(req, res, next) {
  const incoming = req.get('x-request-id');
  const id = incoming && SAFE_ID.test(incoming) ? incoming : randomUUID();
  res.locals.requestId = id;
  res.set('x-request-id', id);
  next();
}
