import Decimal from 'decimal.js';
import { runInTenantContext, withTenant } from '@salesnergy/db';
import { can } from '@salesnergy/permissions';
import { AppError } from '../../lib/errors.js';
import { createTargetService } from '../targets/service.js';
import * as repo from './sales-repository.js';

export const SALES_REPORT_HEADERS = [
  'Date',
  'Order',
  'Customer',
  'Salesperson',
  'Currency',
  'Net sales',
];
export const salesReportCells = (row) => [
  row.date,
  row.number,
  row.customer,
  row.owner,
  row.currency,
  row.netTotal,
];
const Amount = Decimal.clone({ precision: 40 });

export function createSalesReportingService({ db, accessService }) {
  const targets = createTargetService({ db, accessService });
  const read = (auth, f) =>
    runInTenantContext(auth, () =>
      withTenant(db, f, { isolationLevel: 'repeatable read', readOnly: true }),
    );
  const scope = (trx, auth, perms, key) => accessService.visibleUserIds(trx, auth, perms[key]);

  function check(perms) {
    if (!can(perms, 'sales.order.view'))
      throw new AppError('FORBIDDEN', 403, 'You do not have access to sales orders.');
  }

  return {
    report(auth, perms, filters, { includeScope = false, transaction } = {}) {
      check(perms);
      const build = async (trx) => {
        const ownerScope = await scope(trx, auth, perms, 'sales.order.view');
        const rows = await repo.salesRows(trx, ownerScope, filters);
        if (rows.length > 10000)
          throw new AppError(
            'REPORT_TOO_LARGE',
            422,
            'Choose a shorter date range for this report.',
          );
        const amounts = new Map();
        for (const row of rows)
          amounts.set(
            row.currency,
            (amounts.get(row.currency) ?? new Amount(0)).plus(row.netTotal),
          );
        return {
          rows,
          total: rows.length,
          totals: Array.from(amounts, ([currency, amount]) => ({
            currency,
            amount: amount.toFixed(2),
          })),
          ...(includeScope ? { ownerScope } : {}),
        };
      };
      return transaction ? build(transaction) : read(auth, build);
    },
    options(auth, perms) {
      check(perms);
      return read(auth, async (trx) =>
        repo.salesReportOptions(trx, await scope(trx, auth, perms, 'sales.order.view')),
      );
    },
    async dashboard(auth, perms, filters) {
      const data = await read(auth, async (trx) => ({
        sales: can(perms, 'sales.order.view')
          ? await repo.salesSummary(trx, await scope(trx, auth, perms, 'sales.order.view'), filters)
          : null,
        pipeline: can(perms, 'crm.deal.view')
          ? await repo.pipelineSummary(trx, await scope(trx, auth, perms, 'crm.deal.view'))
          : null,
      }));
      const progress = can(perms, 'sales.target.view')
        ? await targets.dashboard(auth, perms['sales.target.view'], filters.to)
        : null;
      return {
        ...data,
        targets: progress,
      };
    },
  };
}
