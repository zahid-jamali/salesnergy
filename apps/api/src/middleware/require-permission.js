// @ts-check
// Route guard: the signed-in user must hold the permission. Effective permissions are loaded once per
// request and kept in res.locals.access; the scopes for this permission go to res.locals.scope.
// Runs after `authenticate`. Hiding a button in the UI is never enough; this is the real check.
import { can } from '@salesnergy/permissions';
import { AppError } from '../lib/errors.js';

/** @param {import('../modules/access/service.js').AccessService} accessService */
export function createRequirePermission(accessService) {
  /**
   * @param {string} key permission key from @salesnergy/permissions
   * @returns {import('express').RequestHandler}
   */
  return (key) => async (_req, res, next) => {
    try {
      res.locals.access ??= await accessService.getAccess(res.locals.auth);
      if (!can(res.locals.access.permissions, key)) {
        throw new AppError('FORBIDDEN', 403, 'You do not have permission to do this.');
      }
      res.locals.scope = res.locals.access.permissions[key];
      next();
    } catch (err) {
      next(err);
    }
  };
}
