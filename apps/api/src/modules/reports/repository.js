// @ts-check
// SQL for the goal 21 reports. Always called inside withTenant, so RLS keeps every query inside one
// company. Reports read journal lines (decision 1): every posted entry counts, and a voided document's
// reversal entry cancels it. Document tables are only used to name parties and documents, and for the
// per-document views (ageing, tax lines). Money is summed in SQL numeric and returned as text.

/** @typedef {import('knex').Knex.Transaction} Trx */

/** @param {Trx} trx */
export const companyProfile = (trx) =>
  trx('company_profiles')
    .first('base_currency', 'fiscal_year_start_month')
    .then((r) => r ?? null);

/**
 * Net (debit - credit) per account of the given types, for entries in [from, to] (no `from` = from the
 * start). Only accounts with lines are returned.
 * @param {Trx} trx @param {{ from?: string, to: string, types: string[] }} q
 * @returns {Promise<Array<{ id: string, code: string, name: string, type: string, net: string }>>}
 */
export const accountNets = (trx, q) =>
  trx
    .raw(
      `select a.id, a.code, a.name, a.type,
              sum(l.debit - l.credit)::numeric(38,2)::text as net
       from journal_lines l
       join journal_entries e on e.id = l.journal_entry_id
       join gl_accounts a on a.id = l.account_id
       where a.type = any(?::text[]) and e.entry_date <= ?::date
         and (?::date is null or e.entry_date >= ?::date)
       group by a.id, a.code, a.name, a.type
       order by a.code`,
      [q.types, q.to, q.from ?? null, q.from ?? null],
    )
    .then((r) => r.rows);

// ---- Cash flow ---------------------------------------------------------------------------------

/** Net balance of all money accounts before a date. @param {Trx} trx @param {string} before */
export const moneyBalanceBefore = (trx, before) =>
  trx
    .raw(
      `select coalesce(sum(l.debit - l.credit), 0)::numeric(38,2)::text as net
       from journal_lines l
       join journal_entries e on e.id = l.journal_entry_id
       join gl_accounts a on a.id = l.account_id
       where a.is_money_account and e.entry_date < ?`,
      [before],
    )
    .then((r) => /** @type {string} */ (r.rows[0].net));

/** Money in and out per journal source in [from, to]. @param {Trx} trx @param {string} from @param {string} to */
export const moneyBySource = (trx, from, to) =>
  trx
    .raw(
      `select e.source,
              sum(l.debit)::numeric(38,2)::text as inflow,
              sum(l.credit)::numeric(38,2)::text as outflow,
              sum(l.debit - l.credit)::numeric(38,2)::text as net
       from journal_lines l
       join journal_entries e on e.id = l.journal_entry_id
       join gl_accounts a on a.id = l.account_id
       where a.is_money_account and e.entry_date between ? and ?
       group by e.source
       order by e.source`,
      [from, to],
    )
    .then((r) => r.rows);

// ---- Ageing ------------------------------------------------------------------------------------

// Entries in force on a date: posted on or before it, and not reversed on or before it.
const LIVE = `
  live as (
    select e.id
    from journal_entries e
    left join journal_entries rv on rv.id = e.reversed_by_id
    where e.entry_date <= :asOf and (rv.id is null or rv.entry_date > :asOf)
  )`;

const BUCKET = `case when x.days <= 0 then 'current'
                     when x.days <= 30 then 'days1to30'
                     when x.days <= 60 then 'days31to60'
                     when x.days <= 90 then 'days61to90'
                     else 'over90' end`;

/** Open invoices on a date (base currency), after posted credit notes and receipts. @param {Trx} trx @param {string} asOf */
export const openInvoices = (trx, asOf) =>
  trx
    .raw(
      `with ${LIVE},
       credited as (
         select cn.invoice_id, sum(cn.base_grand_total) as amount
         from credit_notes cn join live on live.id = cn.journal_entry_id
         group by cn.invoice_id
       ),
       paid as (
         select ra.invoice_id, sum(coalesce(ra.base_carrying_amount, ra.base_amount)) as amount
         from receipt_allocations ra
         join receipts r on r.id = ra.receipt_id
         join live on live.id = r.journal_entry_id
         group by ra.invoice_id
       ),
       x as (
         select i.id, i.number, i.customer_id as party_id, c.name as party_name,
                to_char(i.invoice_date, 'YYYY-MM-DD') as doc_date,
                to_char(coalesce(i.due_date, i.invoice_date), 'YYYY-MM-DD') as due_date,
                (:asOf::date - coalesce(i.due_date, i.invoice_date)) as days,
                i.base_grand_total - coalesce(cr.amount, 0) - coalesce(p.amount, 0) as open
         from invoices i
         join live on live.id = i.journal_entry_id
         join customers c on c.id = i.customer_id
         left join credited cr on cr.invoice_id = i.id
         left join paid p on p.invoice_id = i.id
       )
       select x.id, x.number, x.party_id, x.party_name, x.doc_date, x.due_date, x.days,
              ${BUCKET} as bucket, x.open::numeric(38,2)::text as open
       from x where x.open > 0
       order by x.party_name, x.party_id, x.due_date, x.number`,
      { asOf },
    )
    .then((r) => r.rows);

/** Open bills on a date, after posted vendor payments. @param {Trx} trx @param {string} asOf */
export const openBills = (trx, asOf) =>
  trx
    .raw(
      `with ${LIVE},
       paid as (
         select a.bill_id, sum(a.amount) as amount
         from vendor_payment_allocations a
         join vendor_payments p on p.id = a.vendor_payment_id
         join live on live.id = p.journal_entry_id
         group by a.bill_id
       ),
       x as (
         select b.id, b.number, b.vendor_id as party_id, v.name as party_name,
                to_char(b.bill_date, 'YYYY-MM-DD') as doc_date,
                to_char(coalesce(b.due_date, b.bill_date), 'YYYY-MM-DD') as due_date,
                (:asOf::date - coalesce(b.due_date, b.bill_date)) as days,
                b.grand_total - coalesce(p.amount, 0) as open
         from bills b
         join live on live.id = b.journal_entry_id
         join vendors v on v.id = b.vendor_id
         left join paid p on p.bill_id = b.id
       )
       select x.id, x.number, x.party_id, x.party_name, x.doc_date, x.due_date, x.days,
              ${BUCKET} as bucket, x.open::numeric(38,2)::text as open
       from x where x.open > 0
       order by x.party_name, x.party_id, x.due_date, x.number`,
      { asOf },
    )
    .then((r) => r.rows);

// ---- Statements and books ----------------------------------------------------------------------

/** @param {Trx} trx @param {string} id */
export const getCustomer = (trx, id) =>
  trx('customers')
    .where({ id })
    .first('id', 'name')
    .then((r) => r ?? null);

/** @param {Trx} trx @param {string} id */
export const getVendor = (trx, id) =>
  trx('vendors')
    .where({ id })
    .first('id', 'name')
    .then((r) => r ?? null);

/** @param {Trx} trx @param {string} id */
export const getMoneyAccount = (trx, id) =>
  trx('gl_accounts')
    .where({ id, is_money_account: true })
    .first('id', 'code', 'name', 'money_kind')
    .then((r) => r ?? null);

/** @param {Trx} trx @param {{ kind: 'customer' | 'vendor' | 'money', search: string }} q */
export function reportOptions(trx, q) {
  if (q.kind === 'money') {
    return trx('gl_accounts')
      .where({ is_money_account: true })
      .select('id', 'name', 'code', 'money_kind as kind')
      .orderBy('code');
  }
  return trx(q.kind === 'customer' ? 'customers' : 'vendors')
    .select('id', 'name')
    .whereILike('name', `%${q.search.replace(/[\\%_]/g, '\\$&')}%`)
    .orderBy(['name', 'id'])
    .limit(20);
}

// Entries with the document they belong to: a reversal belongs to the document of the entry it reverses.
const DOCS = `
  docs as (
    select e.id, e.number, e.entry_date, e.created_at, e.source, e.memo,
           coalesce(o.source, e.source) as doc_source, coalesce(o.source_id, e.source_id) as doc_id
    from journal_entries e
    left join journal_entries o on o.id = e.reversal_of_id
    where e.entry_date <= :to
  )`;

const PARTY_DOCS = {
  customer: `
    left join invoices i on d.doc_source = 'invoice' and i.id = d.doc_id
    left join credit_notes cn on d.doc_source = 'credit_note' and cn.id = d.doc_id
    left join receipts r on d.doc_source = 'receipt' and r.id = d.doc_id`,
  vendor: `
    left join bills b on d.doc_source = 'bill' and b.id = d.doc_id
    left join vendor_payments vp on d.doc_source = 'vendor_payment' and vp.id = d.doc_id`,
};
const PARTY_ID = {
  customer: 'coalesce(i.customer_id, cn.customer_id, r.customer_id)',
  vendor: 'coalesce(b.vendor_id, vp.vendor_id)',
};
const DOC_NUMBER = {
  customer: 'coalesce(i.number, cn.number, r.number)',
  vendor: 'coalesce(b.number, vp.number)',
};

/**
 * Lines of the party's documents on the given system accounts, up to `to`, with `sign * (debit - credit)`
 * as the running balance, then the lines from `from` on (at most `limit`), and the opening and totals.
 * @param {Trx} trx
 * @param {{ party: 'customer' | 'vendor', partyId: string, keys: string[], sign: 1 | -1, from: string, to: string, limit: number }} q
 */
export async function partyStatement(trx, q) {
  const base = `
    with ${DOCS},
    mine as (
      select d.*, ${DOC_NUMBER[q.party]} as doc_number
      from docs d ${PARTY_DOCS[q.party]}
      where ${PARTY_ID[q.party]} = :partyId
    ),
    lines as (
      select m.id as entry_id, m.number, m.entry_date, m.source, m.doc_source, m.doc_number,
             coalesce(l.memo, m.memo) as memo, l.debit, l.credit,
             sum(:sign::int * (l.debit - l.credit)) over w as running,
             row_number() over w as rn
      from mine m
      join journal_lines l on l.journal_entry_id = m.id
      join gl_accounts a on a.id = l.account_id and a.system_key = any(:keys::text[])
      window w as (order by m.entry_date, m.created_at, m.number, l.position
                   rows between unbounded preceding and current row)
    )`;
  const params = { to: q.to, from: q.from, partyId: q.partyId, keys: q.keys, sign: q.sign };
  const { rows } = await trx.raw(
    `${base}
     select entry_id, number, to_char(entry_date, 'YYYY-MM-DD') as entry_date, source, doc_source,
            doc_number, memo, debit::text as debit, credit::text as credit,
            running::numeric(38,2)::text as running
     from lines where entry_date >= :from
     order by rn limit :limit`,
    { ...params, limit: q.limit + 1 },
  );
  const { rows: sums } = await trx.raw(
    `${base}
     select coalesce(sum(:sign::int * (debit - credit)) filter (where entry_date < :from), 0)::numeric(38,2)::text as opening,
            coalesce(sum(debit) filter (where entry_date >= :from), 0)::numeric(38,2)::text as debit,
            coalesce(sum(credit) filter (where entry_date >= :from), 0)::numeric(38,2)::text as credit
     from lines`,
    params,
  );
  return { rows, ...sums[0] };
}

/**
 * Lines of one account in [from, to] with a running (debit - credit) balance, at most `limit`.
 * @param {Trx} trx @param {{ accountId: string, from: string, to: string, limit: number }} q
 */
export async function accountBook(trx, q) {
  const { rows } = await trx.raw(
    `select * from (
       select e.id as entry_id, e.number, to_char(e.entry_date, 'YYYY-MM-DD') as entry_date,
              e.source, coalesce(l.memo, e.memo) as memo, l.debit::text as debit, l.credit::text as credit,
              (sum(l.debit - l.credit) over w)::numeric(38,2)::text as running,
              e.entry_date as d, row_number() over w as rn
       from journal_lines l
       join journal_entries e on e.id = l.journal_entry_id
       where l.account_id = :accountId and e.entry_date <= :to
       window w as (order by e.entry_date, e.created_at, e.number, l.position
                    rows between unbounded preceding and current row)
     ) x where x.d >= :from order by x.rn limit :limit`,
    { accountId: q.accountId, from: q.from, to: q.to, limit: q.limit + 1 },
  );
  const { rows: sums } = await trx.raw(
    `select coalesce(sum(l.debit - l.credit) filter (where e.entry_date < :from), 0)::numeric(38,2)::text as opening,
            coalesce(sum(l.debit) filter (where e.entry_date >= :from), 0)::numeric(38,2)::text as debit,
            coalesce(sum(l.credit) filter (where e.entry_date >= :from), 0)::numeric(38,2)::text as credit
     from journal_lines l
     join journal_entries e on e.id = l.journal_entry_id
     where l.account_id = :accountId and e.entry_date <= :to`,
    { accountId: q.accountId, from: q.from, to: q.to },
  );
  return { rows, ...sums[0] };
}

/** Every journal line in [from, to], at most `limit`. @param {Trx} trx @param {{ from: string, to: string, limit: number }} q */
export async function dayBook(trx, q) {
  const { rows } = await trx.raw(
    `select e.id as entry_id, e.number, to_char(e.entry_date, 'YYYY-MM-DD') as entry_date, e.source,
            e.status, coalesce(l.memo, e.memo) as memo, a.id as account_id, a.code as account_code,
            a.name as account_name, l.debit::text as debit, l.credit::text as credit
     from journal_lines l
     join journal_entries e on e.id = l.journal_entry_id
     join gl_accounts a on a.id = l.account_id
     where e.entry_date between :from and :to
     order by e.entry_date, e.created_at, e.number, l.position
     limit :limit`,
    { from: q.from, to: q.to, limit: q.limit + 1 },
  );
  const { rows: sums } = await trx.raw(
    `select count(distinct e.id)::int as entries,
            coalesce(sum(l.debit), 0)::numeric(38,2)::text as debit,
            coalesce(sum(l.credit), 0)::numeric(38,2)::text as credit
     from journal_lines l
     join journal_entries e on e.id = l.journal_entry_id
     where e.entry_date between :from and :to`,
    { from: q.from, to: q.to },
  );
  return { rows, ...sums[0] };
}

// ---- Tax ---------------------------------------------------------------------------------------

// Attribute each tax movement to the actual posting date. A reversal in a later month must not
// erase an amount in an earlier month's report.
const TAX_MOVEMENTS = `with movements as (
  select entry_date, coalesce(reversal_of_id, id) as document_entry_id,
         case when reversal_of_id is null then 1 else -1 end as sign
  from journal_entries where entry_date between ? and ?
)`;

/**
 * Output tax by month and rate from invoices and credit notes.
 * @param {Trx} trx @param {string} from @param {string} to
 */
export const outputTax = (trx, from, to) =>
  trx
    .raw(
      `${TAX_MOVEMENTS}
       select to_char(je.entry_date, 'YYYY-MM') as month, t.tax_rate::text as rate,
              sum(je.sign * case when t.kind = 'invoice' then t.base_taxable_amount else -t.base_taxable_amount end)::numeric(38,2)::text as taxable,
              sum(je.sign * case when t.kind = 'invoice' then t.base_tax_amount else -t.base_tax_amount end)::numeric(38,2)::text as tax
       from document_tax_lines t
       left join invoices i on t.kind = 'invoice' and i.id = t.invoice_id
       left join credit_notes cn on t.kind = 'credit_note' and cn.id = t.credit_note_id
       join movements je on je.document_entry_id = coalesce(i.journal_entry_id, cn.journal_entry_id)
       group by 1, 2`,
      [from, to],
    )
    .then((r) => r.rows);

/** Input tax by month and rate from posted bill and expense lines. @param {Trx} trx @param {string} from @param {string} to */
export const inputTax = (trx, from, to) =>
  trx
    .raw(
      `${TAX_MOVEMENTS}
       select month, rate, sum(taxable)::numeric(38,2)::text as taxable, sum(tax)::numeric(38,2)::text as tax
       from (
         select to_char(je.entry_date, 'YYYY-MM') as month, bl.tax_rate::text as rate,
                je.sign * bl.net_amount as taxable, je.sign * bl.tax_amount as tax
         from bills b
         join bill_lines bl on bl.bill_id = b.id and bl.revision = b.lines_revision
         join movements je on je.document_entry_id = b.journal_entry_id
         union all
         select to_char(je.entry_date, 'YYYY-MM'), el.tax_rate::text, je.sign * el.amount, je.sign * el.tax_amount
         from expenses x
         join expense_lines el on el.expense_id = x.id and el.revision = x.lines_revision
         join movements je on je.document_entry_id = x.journal_entry_id
       ) s
       group by month, rate`,
      [from, to],
    )
    .then((r) => r.rows);

/** Net movement in [from, to] of system accounts, as debit - credit. @param {Trx} trx @param {string[]} keys @param {string} from @param {string} to */
export const systemAccountNets = (trx, keys, from, to) =>
  trx
    .raw(
      `select a.system_key, coalesce(sum(l.debit - l.credit), 0)::numeric(38,2)::text as net
       from gl_accounts a
       left join journal_lines l on l.account_id = a.id
         and exists (select 1 from journal_entries e where e.id = l.journal_entry_id and e.entry_date between ? and ?)
       where a.system_key = any(?::text[])
       group by a.system_key`,
      [from, to, keys],
    )
    .then((r) => Object.fromEntries(r.rows.map((x) => [x.system_key, x.net])));

/** Withholding deducted by customers on posted receipts, by month and customer. @param {Trx} trx @param {string} from @param {string} to */
export const withholdingReceivable = (trx, from, to) =>
  trx
    .raw(
      `${TAX_MOVEMENTS}
       select to_char(je.entry_date, 'YYYY-MM') as month, c.id as party_id, c.name as party_name,
              sum(je.sign * a.withholding_amount)::numeric(38,2)::text as amount
       from receipt_allocations a
       join receipts r on r.id = a.receipt_id
       join movements je on je.document_entry_id = r.journal_entry_id
       join customers c on c.id = r.customer_id
       where a.withholding_amount > 0
       group by 1, c.id, c.name
       order by 1, c.name, c.id`,
      [from, to],
    )
    .then((r) => r.rows);

/** Withholding deducted from vendors on posted payments, by month and vendor. @param {Trx} trx @param {string} from @param {string} to */
export const withholdingPayable = (trx, from, to) =>
  trx
    .raw(
      `${TAX_MOVEMENTS}
       select to_char(je.entry_date, 'YYYY-MM') as month, v.id as party_id, v.name as party_name,
              sum(je.sign * a.withholding_amount)::numeric(38,2)::text as amount
       from vendor_payment_allocations a
       join vendor_payments p on p.id = a.vendor_payment_id
       join movements je on je.document_entry_id = p.journal_entry_id
       join vendors v on v.id = p.vendor_id
       where a.withholding_amount > 0
       group by 1, v.id, v.name
       order by 1, v.name, v.id`,
      [from, to],
    )
    .then((r) => r.rows);
