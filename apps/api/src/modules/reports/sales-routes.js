import { Router } from 'express';
import { z } from 'zod';
import { salesReportFiltersSchema } from '@salesnergy/shared';
import { can } from '@salesnergy/permissions';

const pagination = z.object({ page: z.coerce.number().int().min(1).max(400).default(1) });

export function salesReportRoutes({
  service,
  authenticate,
  requireSales,
  requireAdvancedReports,
  requirePermission,
  accessService,
  entitlementsService,
}) {
  const r = Router();
  const read = [
    authenticate,
    requireSales,
    requireAdvancedReports,
    requirePermission('sales.order.view'),
  ];
  r.get('/availability', authenticate, async (_req, res) => {
    const auth = res.locals.auth;
    const { permissions } = await accessService.getAccess(auth);
    const { features, subscription } = await entitlementsService.getTenantEntitlements(
      auth.tenantId,
      auth.userId,
    );
    const sales = features.sales === true;
    const order = can(permissions, 'sales.order.view');
    res.set('Cache-Control', 'no-store').json({
      data: {
        workspace: {
          sales,
          operations: features.operations === true,
          finance: features.finance === true,
        },
        dashboard:
          sales &&
          (order || can(permissions, 'crm.deal.view') || can(permissions, 'sales.target.view')),
        salesReport: sales && order && features.advancedReports === true,
        files:
          features.importExport === true &&
          (can(permissions, 'data.batch.import') || can(permissions, 'data.batch.export')),
        export:
          features.importExport === true &&
          can(permissions, 'data.batch.export') &&
          !subscription.isSuspended,
      },
    });
  });
  r.get('/sales/options', ...read, async (_req, res) => {
    const data = await service.options(res.locals.auth, res.locals.access.permissions);
    res.set('Cache-Control', 'no-store').json({ data });
  });
  r.get('/sales', ...read, async (req, res) => {
    const filters = salesReportFiltersSchema.parse(req.query);
    const { page } = pagination.parse(req.query);
    const { rows, ...rest } = await service.report(
      res.locals.auth,
      res.locals.access.permissions,
      filters,
    );
    res
      .set('Cache-Control', 'no-store')
      .json({ data: { ...rest, rows: rows.slice((page - 1) * 25, page * 25), page } });
  });
  return r;
}
