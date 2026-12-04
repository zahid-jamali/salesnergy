import { COUNTED_ORDER_STATUSES } from '@salesnergy/shared';

export function scopedOrders(trx, visible) {
  return trx('sales_orders as o')
    .whereIn('o.status', COUNTED_ORDER_STATUSES)
    .modify((q) => {
      if (visible !== null) q.whereIn('o.owner_id', visible);
    });
}

export function confirmedBetween(query, filters) {
  return query
    .whereRaw("o.confirmed_at >= (?::date::timestamp at time zone 'Asia/Karachi')", [filters.from])
    .whereRaw("o.confirmed_at < ((?::date + 1)::timestamp at time zone 'Asia/Karachi')", [
      filters.to,
    ]);
}

export function salesRows(trx, visible, filters) {
  const q = confirmedBetween(scopedOrders(trx, visible), filters).join(
    'customers as c',
    'c.id',
    'o.customer_id',
  );
  if (filters.ownerId) q.where('o.owner_id', filters.ownerId);
  if (filters.customerId) q.where('o.customer_id', filters.customerId);
  if (filters.teamId) q.whereRaw('?::uuid = any(o.team_path)', [filters.teamId]);
  if (filters.brandId) {
    q.join('sales_order_lines as l', 'l.order_id', 'o.id')
      .where('l.brand_id', filters.brandId)
      .groupBy('o.id', 'c.id')
      .select(trx.raw('round(sum(l.net_amount) * o.base_rate, 2)::text as "netTotal"'));
  } else {
    q.select(trx.raw('o.base_net_total::text as "netTotal"'));
  }
  return q
    .select(
      'o.number',
      'c.name as customer',
      'o.owner_name as owner',
      'o.base_currency as currency',
    )
    .select(trx.raw(`to_char(o.confirmed_at at time zone 'Asia/Karachi', 'YYYY-MM-DD') as date`))
    .orderBy('o.confirmed_at', 'desc')
    .orderBy('o.id')
    .limit(10001);
}

export async function salesReportOptions(trx, visible) {
  const source = scopedOrders(trx, visible);
  const owners = await source
    .clone()
    .distinct('o.owner_id as id', 'o.owner_name as name')
    .orderBy('name')
    .limit(500);
  const customers = await source
    .clone()
    .join('customers as c', 'c.id', 'o.customer_id')
    .distinct('c.id', 'c.name')
    .orderBy('c.name')
    .limit(500);
  const brands = await source
    .clone()
    .join('sales_order_lines as l', 'l.order_id', 'o.id')
    .join('brands as b', 'b.id', 'l.brand_id')
    .distinct('b.id', 'b.name')
    .orderBy('b.name')
    .limit(500);
  const teams = await source
    .clone()
    .joinRaw('join users as u on u.id = any(o.team_path)')
    .distinct('u.id', 'u.full_name as name')
    .orderBy('name')
    .limit(500);
  return { owners, customers, brands, teams };
}

export function salesSummary(trx, visible, filters) {
  return confirmedBetween(scopedOrders(trx, visible), filters)
    .select('o.base_currency as currency')
    .select(trx.raw('count(*)::int as count, sum(o.base_net_total)::text as amount'))
    .groupBy('o.base_currency')
    .orderBy('o.base_currency');
}

export function pipelineSummary(trx, visible) {
  return trx('deals as d')
    .join('pipeline_stages as p', 'p.id', 'd.stage_id')
    .modify((q) => {
      if (visible !== null) q.whereIn('d.owner_id', visible);
    })
    .select('p.name')
    .count({ count: '*' })
    .groupBy('p.id', 'p.name', 'p.position')
    .orderBy('p.position')
    .limit(100)
    .then((rows) => rows.map((r) => ({ ...r, count: Number(r.count) })));
}
