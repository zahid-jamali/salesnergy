// @ts-check
// Invoices, credit notes and tax lines (goal 19). Contract: docs/planning/goal-19-plan.md items 6-8.
// Rules:
// - Finance is company-wide: finance.invoice.view / finance.invoice.manage are unscoped (checked by the
//   routes), so the service has no owner scope.
// - An invoice is made from a sales order (confirmed or later, not cancelled) for quantities not yet on
//   another invoice that is not cancelled, or from a delivery note (its delivered quantities, once).
//   The order row is locked first (after the delivery note, as goal 18 locks them), so two invoices
//   for one order are made one after the other and can never over-invoice it.
// - Line amounts come from the order line with the shared engine (computeInvoiceTotals).
// - Posting (draft only) writes one journal through postEntry: Dr Accounts Receivable = total,
//   Cr Sales = net, Cr Sales Tax Payable = tax, in the base currency with the rate given at posting;
//   a rounding difference goes to the Rounding account. It stores the rate, the base totals and the tax
//   per rate. A posted invoice never changes (database trigger too). When posted invoices cover every
//   order line, the order becomes invoiced (version bump + sales_order.status_changed audit).
// - A credit note is against one posted invoice, for at most invoiced - already credited per line
//   (checked on create and again on post under the invoice line locks). Posting: Dr Sales Returns,
//   Dr Sales Tax Payable, Cr Accounts Receivable at the invoice's rate.
// - Open amount = total - posted credit notes - settled by posted receipts (goal 20).
import Decimal from 'decimal.js';
import { runInTenantContext, withTenant } from '@salesnergy/db';
import {
  POSTED_INVOICE_STATUSES,
  computeInvoiceTotals,
  invoiceOpenAmount,
  toBaseAmount,
  toBaseAmounts,
} from '@salesnergy/shared';
import { AppError } from '../../lib/errors.js';
import { recordAudit } from '../audit/service.js';
import { postEntry, todayInKarachi } from '../accounting/posting.js';
import * as repo from './repository.js';

/** @typedef {{ userId: string, tenantId: string }} AuthContext */
/** @typedef {{ ip?: string, userAgent?: string, requestId?: string }} RequestMeta */
/** @typedef {import('knex').Knex.Transaction} Trx */
/** @typedef {import('zod').infer<typeof import('@salesnergy/shared').createInvoiceSchema>} CreateInput */
/** @typedef {import('zod').infer<typeof import('@salesnergy/shared').updateInvoiceSchema>} UpdateInput */
/** @typedef {import('zod').infer<typeof import('@salesnergy/shared').postInvoiceSchema>} PostInput */
/** @typedef {import('zod').infer<typeof import('@salesnergy/shared').cancelInvoiceSchema>} CancelInput */
/** @typedef {import('zod').infer<typeof import('@salesnergy/shared').invoiceListQuerySchema>} ListQuery */
/** @typedef {import('zod').infer<typeof import('@salesnergy/shared').createCreditNoteSchema>} CreditInput */
/** @typedef {import('zod').infer<typeof import('@salesnergy/shared').creditNoteListQuerySchema>} CreditListQuery */

/** Sales order statuses that can be invoiced (invoiced ones have nothing left and say so). */
const INVOICEABLE = ['confirmed', 'in_fulfilment', 'partially_delivered', 'delivered', 'invoiced'];
/** Sales order statuses that move to invoiced once posted invoices cover every line. */
const TO_INVOICED = ['confirmed', 'in_fulfilment', 'partially_delivered', 'delivered'];
const POSTING_ACCOUNTS = ['receivable', 'sales', 'sales_returns', 'sales_tax_payable', 'rounding'];

const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });

const notFound = () => new AppError('NOT_FOUND', 404, 'This invoice was not found.');
const creditNotFound = () => new AppError('NOT_FOUND', 404, 'This credit note was not found.');
const conflict = (what = 'invoice') =>
  new AppError(
    'VERSION_CONFLICT',
    409,
    `Someone else changed this ${what}. Reload it and try again.`,
  );
const alreadyInvoiced = () =>
  new AppError('ALREADY_INVOICED', 409, 'This delivery note is already on an invoice.');

/** Friendly answers for constraints a concurrent request hit first. @param {any} err */
function mapDbError(err) {
  if (err?.code === '22003')
    return new AppError('AMOUNT_TOO_LARGE', 400, 'An amount is too large.');
  if (err?.code === '23505') {
    if (err.constraint === 'invoices_dn_once') return alreadyInvoiced();
    return new AppError('CONFLICT', 409, 'Someone else changed this document. Reload it.');
  }
  if (err?.code === '23514') {
    if (err.constraint?.startsWith('fiscal_periods_')) {
      return new AppError(
        'DATE_OUT_OF_RANGE',
        400,
        'Choose a date in a financial year from 2000 to 2100.',
      );
    }
    if (err.constraint === 'journal_period_locked') {
      return new AppError(
        'PERIOD_LOCKED',
        409,
        'This fiscal period is locked. Choose a date in an open period.',
      );
    }
    if (err.constraint === 'invoice_lines_credited_quantity_check') {
      return new AppError(
        'OVER_CREDITED',
        409,
        'This is more than is left to credit on the invoice.',
      );
    }
    return new AppError('CONFLICT', 409, 'Someone else changed this document. Reload it.');
  }
  return err;
}

/** @param {unknown} v */
const trimText = (v) => (typeof v === 'string' ? v.trim() : v);
/** @param {Decimal.Value} v */
const qty = (v) => new D(v).toFixed(3);

/**
 * A credit note never credits more than is still open on its invoice (total - posted credit notes -
 * posted receipts). The invoice row must be locked by this transaction.
 * @param {import('knex').Knex.Transaction} trx @param {{ id: string, number: string, currency: string }} inv
 * @param {string} grandTotal the credit note total
 */
async function checkCreditFitsOpen(trx, inv, grandTotal) {
  const s = await repo.invoiceSettled(trx, inv.id);
  const open = invoiceOpenAmount(s.grand_total, s.credited_total, s.paid_total);
  if (new D(grandTotal).gt(open)) {
    throw new AppError(
      'OVER_CREDITED',
      409,
      `Invoice ${inv.number} has only ${open} ${String(inv.currency).trim()} open to credit.`,
      { invoiceId: inv.id, openAmount: open },
    );
  }
}

/** @param {any} r */
const baseTotalsOf = (r) =>
  r.base_grand_total === null || r.base_grand_total === undefined
    ? null
    : { net: r.base_net_total, tax: r.base_tax_total, grandTotal: r.base_grand_total };

/** @param {any} r */
const totalsOf = (r) => ({
  subtotal: r.subtotal,
  discount: r.discount_total,
  net: r.net_total,
  tax: r.tax_total,
  grandTotal: r.grand_total,
  total: r.grand_total,
});

/** @param {any} l */
const amountsOf = (l) => ({
  gross: l.gross_amount,
  discount: l.discount_amount,
  net: l.net_amount,
  tax: l.tax_amount,
  total: l.total_amount,
});

/** Line amounts nested and flat (the web reads the flat ones). @param {any} l */
const lineAmounts = (l) => ({
  amounts: amountsOf(l),
  netAmount: l.net_amount,
  taxAmount: l.tax_amount,
  totalAmount: l.total_amount,
});

/** @param {any} t */
const publicTaxLine = (t) => ({
  taxRate: t.tax_rate,
  taxable: t.taxable_amount,
  tax: t.tax_amount,
  baseTaxable: t.base_taxable_amount,
  baseTax: t.base_tax_amount,
});

/** List row and the head of the detail. @param {any} r */
function publicInvoice(r) {
  const posted = POSTED_INVOICE_STATUSES.includes(r.status);
  return {
    id: r.id,
    number: r.number,
    status: r.status,
    salesOrderId: r.sales_order_id,
    salesOrderNumber: r.sales_order_number,
    deliveryNoteId: r.delivery_note_id ?? null,
    deliveryNoteNumber: r.delivery_note_number ?? null,
    customerId: r.customer_id,
    customerName: r.customer_name,
    invoiceDate: r.invoice_date,
    dueDate: r.due_date ?? null,
    notes: r.notes ?? null,
    currency: trimText(r.currency),
    totals: totalsOf(r),
    baseCurrency: trimText(r.base_currency),
    baseRate: r.base_rate ?? null,
    baseTotals: baseTotalsOf(r),
    creditedTotal: r.credited_total,
    paidTotal: r.paid_total,
    openAmount: posted ? invoiceOpenAmount(r.grand_total, r.credited_total, r.paid_total) : null,
    journalEntryId: r.journal_entry_id ?? null,
    journalNumber: r.journal_number ?? null,
    postedAt: r.posted_at ?? null,
    cancelledAt: r.cancelled_at ?? null,
    cancelReason: r.cancel_reason ?? null,
    version: r.version,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

/** @param {any} r */
const publicCreditNote = (r) => ({
  id: r.id,
  number: r.number,
  status: r.status,
  invoiceId: r.invoice_id,
  invoiceNumber: r.invoice_number,
  customerId: r.customer_id,
  customerName: r.customer_name,
  creditDate: r.credit_date,
  date: r.credit_date,
  reason: r.reason,
  currency: trimText(r.currency),
  totals: totalsOf(r),
  baseCurrency: trimText(r.base_currency),
  baseRate: r.base_rate ?? null,
  baseTotals: baseTotalsOf(r),
  journalEntryId: r.journal_entry_id ?? null,
  journalNumber: r.journal_number ?? null,
  postedAt: r.posted_at ?? null,
  version: r.version,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

/**
 * Tax per rate from stored lines, in the document and the base currency. The base amounts are rounded
 * per rate; the rounding difference against the journal (base net and base tax of the whole document)
 * goes to the largest rate group, so the tax lines add up to the ledger exactly.
 * @param {Array<{ tax_rate: string, net_amount: string, tax_amount: string }>} lines @param {string} rate
 * @param {{ net: string, tax: string }} base
 */
function taxByRate(lines, rate, base) {
  /** @type {Map<string, { taxable: Decimal, tax: Decimal }>} */
  const groups = new Map();
  for (const l of lines) {
    const key = new D(l.tax_rate).toFixed(2);
    const g = groups.get(key) ?? { taxable: new D(0), tax: new D(0) };
    groups.set(key, { taxable: g.taxable.plus(l.net_amount), tax: g.tax.plus(l.tax_amount) });
  }
  const rows = [...groups.entries()].map(([taxRate, g]) => ({
    tax_rate: taxRate,
    taxable_amount: g.taxable.toFixed(2),
    tax_amount: g.tax.toFixed(2),
    base_taxable_amount: new D(toBaseAmount(g.taxable.toFixed(2), rate)),
    base_tax_amount: new D(toBaseAmount(g.tax.toFixed(2), rate)),
  }));
  if (rows.length) {
    const largest = rows.reduce((a, b) =>
      b.base_tax_amount.gt(a.base_tax_amount) ||
      (b.base_tax_amount.eq(a.base_tax_amount) && b.base_taxable_amount.gt(a.base_taxable_amount))
        ? b
        : a,
    );
    const sum = (/** @type {'base_tax_amount' | 'base_taxable_amount'} */ k) =>
      rows.reduce((acc, r) => acc.plus(r[k]), new D(0));
    largest.base_tax_amount = largest.base_tax_amount.plus(
      new D(base.tax).minus(sum('base_tax_amount')),
    );
    largest.base_taxable_amount = largest.base_taxable_amount.plus(
      new D(base.net).minus(sum('base_taxable_amount')),
    );
  }
  return rows.map((r) => ({
    ...r,
    base_taxable_amount: D.max(r.base_taxable_amount, 0).toFixed(2),
    base_tax_amount: D.max(r.base_tax_amount, 0).toFixed(2),
  }));
}

/** @param {any} l stored line @param {any} a computed amounts */
const sameAmounts = (l, a) =>
  l.gross_amount === a.gross &&
  l.discount_amount === a.discount &&
  l.net_amount === a.net &&
  l.tax_amount === a.tax &&
  l.total_amount === a.total;

/** @param {string | null | undefined} invoiceDate @param {string | null | undefined} dueDate */
function checkDueDate(invoiceDate, dueDate) {
  if (dueDate && invoiceDate && dueDate < invoiceDate) {
    throw new AppError('INVALID_DUE_DATE', 400, 'The due date cannot be before the invoice date.');
  }
}

/** @param {{ db: import('knex').Knex }} deps */
export function createInvoiceService({ db }) {
  /**
   * @template T
   * @param {AuthContext} auth @param {(trx: Trx) => Promise<T>} fn
   */
  const inTenant = async (auth, fn) => {
    try {
      return await runInTenantContext({ tenantId: auth.tenantId, userId: auth.userId }, () =>
        withTenant(db, fn),
      );
    } catch (err) {
      throw mapDbError(err);
    }
  };

  /** @param {Trx} trx @param {AuthContext} auth @param {string} action @param {string} entityType @param {string} entityId @param {Record<string, unknown>} newValues @param {RequestMeta} meta @param {Record<string, unknown>} [oldValues] */
  const audit = (trx, auth, action, entityType, entityId, newValues, meta, oldValues) =>
    recordAudit(trx, auth.tenantId, {
      action,
      actorUserId: auth.userId,
      entityType,
      entityId,
      oldValues,
      newValues,
      meta,
    });

  /** The detail Invoice object. @param {Trx} trx @param {string} id */
  async function loadInvoice(trx, id) {
    const r = await repo.getInvoice(trx, id);
    if (!r) throw notFound();
    const lines = await repo.getInvoiceLines(trx, id);
    return {
      ...publicInvoice(r),
      lines: lines.map((l) => ({
        id: l.id,
        position: l.position,
        salesOrderLineId: l.sales_order_line_id,
        productId: l.product_id ?? null,
        description: l.description,
        quantity: l.quantity,
        creditedQuantity: l.credited_quantity,
        unit: l.unit,
        unitPrice: l.unit_price,
        currency: trimText(l.currency),
        discountPercent: l.discount_percent,
        taxRate: l.tax_rate,
        ...lineAmounts(l),
      })),
      taxLines: (await repo.getTaxLines(trx, 'invoice_id', id)).map(publicTaxLine),
      creditNotes: (await repo.creditNotesOfInvoice(trx, id)).map((c) => ({
        id: c.id,
        number: c.number,
        status: c.status,
        creditDate: c.credit_date,
        grandTotal: c.grand_total,
        total: c.grand_total,
      })),
    };
  }

  /** The detail CreditNote object. @param {Trx} trx @param {string} id */
  async function loadCreditNote(trx, id) {
    const r = await repo.getCreditNote(trx, id);
    if (!r) throw creditNotFound();
    const lines = await repo.getCreditNoteLines(trx, id);
    return {
      ...publicCreditNote(r),
      lines: lines.map((l) => ({
        id: l.id,
        position: l.position,
        invoiceLineId: l.invoice_line_id,
        description: l.description,
        quantity: l.quantity,
        unit: l.unit,
        unitPrice: l.unit_price,
        discountPercent: l.discount_percent,
        taxRate: l.tax_rate,
        ...lineAmounts(l),
      })),
      taxLines: (await repo.getTaxLines(trx, 'credit_note_id', id)).map(publicTaxLine),
    };
  }

  /**
   * A draft invoice locked for this transaction at the expected version.
   * @param {Trx} trx @param {string} id @param {number} version @param {string} wrongStatusMessage
   */
  async function lockedDraft(trx, id, version, wrongStatusMessage) {
    const inv = await repo.lockInvoice(trx, id);
    if (!inv) throw notFound();
    if (inv.status !== 'draft') throw new AppError('INVALID_STATUS', 409, wrongStatusMessage);
    if (inv.version !== version) throw conflict();
    return inv;
  }

  /** @param {Trx} trx */
  async function postingAccounts(trx) {
    const acc = await repo.systemAccounts(trx, POSTING_ACCOUNTS);
    const missing = POSTING_ACCOUNTS.find((k) => !acc[k]);
    if (missing) {
      throw new AppError('ACCOUNT_NOT_FOUND', 400, `The ${missing} system account is missing.`);
    }
    return acc;
  }

  /**
   * The document's base currency must still be the company's (settings refuse a change once the books
   * have postings; this also catches documents made before such a change).
   * @param {Trx} trx @param {unknown} docBase
   */
  async function sameBaseCurrency(trx, docBase) {
    const companyBase = trimText(await repo.getBaseCurrency(trx));
    if (companyBase !== docBase) {
      throw new AppError(
        'BASE_CURRENCY_CHANGED',
        409,
        `This document is in base currency ${docBase}, but the company now uses ${companyBase}. Cancel it and make it again.`,
      );
    }
  }

  /**
   * Once posted invoices cover every order line, the order becomes invoiced. The order is locked here
   * (invoice first, then order, as everywhere in this module).
   * @param {Trx} trx @param {AuthContext} auth @param {string} orderId @param {RequestMeta} meta
   */
  async function syncOrderStatus(trx, auth, orderId, meta) {
    const so = await repo.lockOrder(trx, orderId);
    if (!so || !TO_INVOICED.includes(so.status)) return;
    const lines = await repo.getOrderLines(trx, orderId);
    const posted = await repo.invoicedByLine(trx, orderId, true);
    const all = lines.every((l) => new D(posted.get(l.id)?.q ?? 0).gte(l.quantity));
    if (!all || !lines.length) return;
    if ((await repo.setOrderStatus(trx, orderId, so.version, 'invoiced')) !== 1) {
      throw new AppError('CONFLICT', 409, 'Someone else changed this sales order. Reload it.');
    }
    await audit(
      trx,
      auth,
      'sales_order.status_changed',
      'sales_order',
      orderId,
      { number: so.number, status: 'invoiced', version: so.version + 1, cause: 'invoice' },
      meta,
      { status: so.status, version: so.version },
    );
  }

  return {
    /** @param {AuthContext} auth @param {ListQuery} q */
    list: (auth, q) =>
      inTenant(auth, async (trx) => {
        const { rows, total } = await repo.listInvoices(trx, q);
        return {
          data: rows.map(publicInvoice),
          page: { page: q.page, pageSize: q.pageSize, total },
        };
      }),

    /** @param {AuthContext} auth @param {string} id */
    get: (auth, id) => inTenant(auth, (trx) => loadInvoice(trx, id)),

    /** The invoice for the print page: posted ones only. @param {AuthContext} auth @param {string} id */
    printable: (auth, id) =>
      inTenant(auth, async (trx) => {
        const inv = await loadInvoice(trx, id);
        if (!POSTED_INVOICE_STATUSES.includes(inv.status)) {
          throw new AppError('NOT_PRINTABLE', 409, 'Only posted invoices can be printed.');
        }
        return inv;
      }),

    /**
     * Makes a draft invoice from a sales order (chosen or all remaining quantities) or a delivery note.
     * @param {AuthContext} auth @param {CreateInput} input @param {RequestMeta} meta
     */
    create: (auth, input, meta) =>
      inTenant(auth, async (trx) => {
        /** @type {string} */
        let orderId;
        /** @type {Map<string, string> | null} */
        let wanted = null;
        let noteId = null;
        if ('deliveryNoteId' in input) {
          const dn = await repo.lockDeliveryNote(trx, input.deliveryNoteId);
          if (!dn) throw new AppError('NOT_FOUND', 404, 'This delivery note was not found.');
          if (dn.status === 'cancelled') {
            throw new AppError(
              'INVALID_STATUS',
              409,
              'A cancelled delivery note cannot be invoiced.',
            );
          }
          if (await repo.noteInvoiced(trx, dn.id)) throw alreadyInvoiced();
          noteId = dn.id;
          orderId = dn.sales_order_id;
          wanted = new Map(
            (await repo.deliveredLines(trx, dn.id))
              .filter((l) => new D(l.q).gt(0))
              .map((l) => [l.sales_order_line_id, l.q]),
          );
        } else {
          orderId = input.salesOrderId;
          if (input.lines) {
            wanted = new Map(input.lines.map((l) => [l.salesOrderLineId, l.quantity]));
          }
        }

        const so = await repo.lockOrder(trx, orderId);
        if (!so) throw new AppError('NOT_FOUND', 404, 'This sales order was not found.');
        if (!INVOICEABLE.includes(so.status)) {
          throw new AppError(
            'INVALID_STATUS',
            409,
            'Only a confirmed sales order that is not cancelled can be invoiced.',
          );
        }
        const orderLines = await repo.getOrderLines(trx, so.id);
        const invoiced = await repo.invoicedByLine(trx, so.id);
        const remainingOf = (/** @type {any} */ l) =>
          new D(l.quantity).minus(invoiced.get(l.id)?.q ?? 0);

        /** @type {Array<{ line: any, quantity: string }>} */
        const picked = [];
        if (wanted) {
          const byId = new Map(orderLines.map((l) => [l.id, l]));
          for (const [lineId, q] of wanted) {
            const line = byId.get(lineId);
            if (!line) {
              throw new AppError(
                'LINE_NOT_FOUND',
                400,
                'A line is not on this sales order. Reload it and try again.',
              );
            }
            const left = remainingOf(line);
            if (new D(q).gt(left)) {
              throw new AppError(
                'OVER_INVOICED',
                409,
                `Only ${qty(D.max(left, 0))} of "${line.description}" is left to invoice.`,
              );
            }
            picked.push({ line, quantity: qty(q) });
          }
          picked.sort((a, b) => orderLines.indexOf(a.line) - orderLines.indexOf(b.line));
        } else {
          for (const line of orderLines) {
            const left = remainingOf(line);
            if (left.gt(0)) picked.push({ line, quantity: qty(left) });
          }
        }
        if (!picked.length) {
          throw new AppError(
            'NOTHING_TO_INVOICE',
            409,
            'Everything on this sales order is already invoiced.',
          );
        }

        const invoiceDate = input.invoiceDate ?? todayInKarachi();
        checkDueDate(invoiceDate, input.dueDate);
        const totals = computeInvoiceTotals(
          picked.map((p) => ({
            sourceQuantity: p.line.quantity,
            sourceGross: p.line.gross_amount,
            billedQuantity: invoiced.get(p.line.id)?.q ?? '0',
            billedGross: invoiced.get(p.line.id)?.gross ?? '0',
            quantity: p.quantity,
            discountPercent: p.line.discount_percent,
            taxRate: p.line.tax_rate,
          })),
        );
        const number = await repo.nextNumber(trx, 'invoice');
        const id = await repo.insertInvoice(trx, {
          tenant_id: auth.tenantId,
          number,
          sales_order_id: so.id,
          delivery_note_id: noteId,
          customer_id: so.customer_id,
          invoice_date: invoiceDate,
          due_date: input.dueDate ?? null,
          currency: trimText(so.currency),
          subtotal: totals.subtotal,
          discount_total: totals.discount,
          net_total: totals.net,
          tax_total: totals.tax,
          grand_total: totals.grandTotal,
          base_currency:
            trimText(so.base_currency) || trimText(await repo.getBaseCurrency(trx)) || 'PKR',
          created_by: auth.userId,
        });
        await repo.insertInvoiceLines(
          trx,
          picked.map((p, i) => {
            const a = totals.lines[i];
            return {
              tenant_id: auth.tenantId,
              invoice_id: id,
              position: i + 1,
              sales_order_line_id: p.line.id,
              product_id: p.line.product_id ?? null,
              description: p.line.description,
              quantity: p.quantity,
              unit: p.line.unit,
              unit_price: p.line.unit_price,
              currency: trimText(p.line.currency),
              discount_percent: p.line.discount_percent,
              tax_rate: p.line.tax_rate,
              gross_amount: a.gross,
              discount_amount: a.discount,
              net_amount: a.net,
              tax_amount: a.tax,
              total_amount: a.total,
            };
          }),
        );
        await audit(
          trx,
          auth,
          'invoice.created',
          'invoice',
          id,
          {
            number,
            salesOrderId: so.id,
            salesOrderNumber: so.number,
            deliveryNoteId: noteId,
            currency: trimText(so.currency),
            grandTotal: totals.grandTotal,
            lines: picked.length,
          },
          meta,
        );
        return loadInvoice(trx, id);
      }),

    /**
     * Changes a draft's invoice date, due date and notes.
     * @param {AuthContext} auth @param {string} id @param {UpdateInput} input @param {RequestMeta} meta
     */
    update: (auth, id, input, meta) =>
      inTenant(auth, async (trx) => {
        const inv = await lockedDraft(
          trx,
          id,
          input.version,
          'Only a draft invoice can be changed.',
        );
        /** @type {Record<string, unknown>} */
        const patch = {};
        if (input.invoiceDate !== undefined) patch.invoice_date = input.invoiceDate;
        if (input.dueDate !== undefined) patch.due_date = input.dueDate;
        if (input.notes !== undefined) patch.notes = input.notes;
        checkDueDate(
          /** @type {string} */ (patch.invoice_date ?? inv.invoice_date),
          /** @type {string | null} */ (
            patch.due_date !== undefined ? patch.due_date : inv.due_date
          ),
        );
        if ((await repo.updateInvoice(trx, inv.id, inv.version, patch)) !== 1) throw conflict();
        await audit(
          trx,
          auth,
          'invoice.updated',
          'invoice',
          inv.id,
          { number: inv.number, ...patch },
          meta,
        );
        return loadInvoice(trx, inv.id);
      }),

    /**
     * Posts a draft invoice to the general ledger and locks it.
     * @param {AuthContext} auth @param {string} id @param {PostInput} input @param {RequestMeta} meta
     */
    post: (auth, id, input, meta) =>
      inTenant(auth, async (trx) => {
        const inv = await lockedDraft(
          trx,
          id,
          input.version,
          'Only a draft invoice can be posted.',
        );
        const currency = trimText(inv.currency);
        const baseCurrency = trimText(inv.base_currency);
        if (currency !== baseCurrency && !input.baseRate) {
          throw new AppError(
            'BASE_RATE_REQUIRED',
            400,
            `Enter the exchange rate from ${currency} to ${baseCurrency}.`,
          );
        }
        const rate = currency === baseCurrency ? '1' : /** @type {string} */ (input.baseRate);
        await sameBaseCurrency(trx, baseCurrency);
        if (new D(inv.grand_total).lte(0)) {
          throw new AppError('ZERO_TOTAL', 409, 'An invoice with a zero total cannot be posted.');
        }
        const so = await repo.lockOrder(trx, inv.sales_order_id);
        if (!so || so.status === 'cancelled') {
          throw new AppError(
            'INVALID_STATUS',
            409,
            'The sales order of this invoice is cancelled. Cancel this draft instead.',
          );
        }
        const base = toBaseAmounts(
          { net: inv.net_total, tax: inv.tax_total, grandTotal: inv.grand_total },
          rate,
        );
        const acc = await postingAccounts(trx);
        const rounding = new D(base.rounding);
        const lines = [
          { accountId: acc.receivable, debit: base.grandTotal },
          { accountId: acc.sales, credit: base.net },
          { accountId: acc.sales_tax_payable, credit: base.tax },
          rounding.gt(0)
            ? { accountId: acc.rounding, credit: rounding.toFixed(2) }
            : { accountId: acc.rounding, debit: rounding.abs().toFixed(2) },
        ].filter((l) => new D(l.debit ?? l.credit ?? 0).gt(0));
        const entry = await postEntry(
          trx,
          auth,
          {
            date: inv.invoice_date,
            memo: `Invoice ${inv.number}`,
            source: 'invoice',
            sourceId: inv.id,
            lines,
          },
          meta,
        );
        const changed = await repo.updateInvoice(trx, inv.id, inv.version, {
          status: 'posted',
          base_rate: rate,
          base_net_total: base.net,
          base_tax_total: base.tax,
          base_grand_total: base.grandTotal,
          journal_entry_id: entry.id,
          posted_at: trx.fn.now(),
          posted_by: auth.userId,
        });
        if (changed !== 1) throw conflict();
        const stored = await repo.getInvoiceLines(trx, inv.id);
        await repo.insertTaxLines(
          trx,
          taxByRate(stored, rate, base).map((t) => ({
            tenant_id: auth.tenantId,
            kind: 'invoice',
            invoice_id: inv.id,
            document_date: inv.invoice_date,
            currency,
            ...t,
          })),
        );
        await audit(
          trx,
          auth,
          'invoice.posted',
          'invoice',
          inv.id,
          {
            number: inv.number,
            journalEntryId: entry.id,
            journalNumber: entry.number,
            baseRate: rate,
            baseGrandTotal: base.grandTotal,
          },
          meta,
        );
        await syncOrderStatus(trx, auth, inv.sales_order_id, meta);
        return loadInvoice(trx, inv.id);
      }),

    /**
     * Cancels a draft invoice (its quantities can be invoiced again). Posted invoices get credit notes.
     * @param {AuthContext} auth @param {string} id @param {CancelInput} input @param {RequestMeta} meta
     */
    cancel: (auth, id, input, meta) =>
      inTenant(auth, async (trx) => {
        const inv = await lockedDraft(
          trx,
          id,
          input.version,
          'Only a draft invoice can be cancelled. Make a credit note for a posted invoice.',
        );
        const changed = await repo.updateInvoice(trx, inv.id, inv.version, {
          status: 'cancelled',
          cancelled_at: trx.fn.now(),
          cancel_reason: input.reason ?? null,
        });
        if (changed !== 1) throw conflict();
        await audit(
          trx,
          auth,
          'invoice.cancelled',
          'invoice',
          inv.id,
          { number: inv.number, reason: input.reason ?? null },
          meta,
        );
        return loadInvoice(trx, inv.id);
      }),

    // ---- Credit notes ---------------------------------------------------------------------------

    /** @param {AuthContext} auth @param {CreditListQuery} q */
    listCreditNotes: (auth, q) =>
      inTenant(auth, async (trx) => {
        const { rows, total } = await repo.listCreditNotes(trx, q);
        return {
          data: rows.map(publicCreditNote),
          page: { page: q.page, pageSize: q.pageSize, total },
        };
      }),

    /** @param {AuthContext} auth @param {string} id */
    getCreditNote: (auth, id) => inTenant(auth, (trx) => loadCreditNote(trx, id)),

    /**
     * Makes a draft credit note against a posted invoice.
     * @param {AuthContext} auth @param {CreditInput} input @param {RequestMeta} meta
     */
    createCreditNote: (auth, input, meta) =>
      inTenant(auth, async (trx) => {
        const inv = await repo.lockInvoice(trx, input.invoiceId);
        if (!inv) throw notFound();
        if (!POSTED_INVOICE_STATUSES.includes(inv.status)) {
          throw new AppError(
            'INVOICE_NOT_POSTED',
            409,
            'Credit notes can only be made for a posted invoice.',
          );
        }
        const creditDate = input.creditDate ?? todayInKarachi();
        if (creditDate < inv.invoice_date) {
          throw new AppError(
            'INVALID_DATE',
            400,
            'The credit note date cannot be before the invoice date.',
          );
        }
        const invLines = await repo.getInvoiceLines(trx, inv.id);
        const byId = new Map(invLines.map((l) => [l.id, l]));
        const creditedGross = await repo.creditedGrossByLine(trx, inv.id);
        const picked = input.lines
          .map((l) => {
            const line = byId.get(l.invoiceLineId);
            if (!line) {
              throw new AppError('LINE_NOT_FOUND', 400, 'A line is not on this invoice.');
            }
            const left = new D(line.quantity).minus(line.credited_quantity);
            if (new D(l.quantity).gt(left)) {
              throw new AppError(
                'OVER_CREDITED',
                409,
                `Only ${qty(left)} of "${line.description}" is left to credit.`,
              );
            }
            return { line, quantity: qty(l.quantity) };
          })
          .sort((a, b) => a.line.position - b.line.position);
        const totals = computeInvoiceTotals(
          picked.map((p) => ({
            sourceQuantity: p.line.quantity,
            sourceGross: p.line.gross_amount,
            billedQuantity: p.line.credited_quantity,
            billedGross: creditedGross.get(p.line.id) ?? '0',
            quantity: p.quantity,
            discountPercent: p.line.discount_percent,
            taxRate: p.line.tax_rate,
          })),
        );
        await checkCreditFitsOpen(trx, inv, totals.grandTotal);
        const number = await repo.nextNumber(trx, 'credit_note');
        const id = await repo.insertCreditNote(trx, {
          tenant_id: auth.tenantId,
          number,
          invoice_id: inv.id,
          customer_id: inv.customer_id,
          credit_date: creditDate,
          reason: input.reason,
          currency: trimText(inv.currency),
          subtotal: totals.subtotal,
          discount_total: totals.discount,
          net_total: totals.net,
          tax_total: totals.tax,
          grand_total: totals.grandTotal,
          base_currency: trimText(inv.base_currency),
          created_by: auth.userId,
        });
        await repo.insertCreditNoteLines(
          trx,
          picked.map((p, i) => {
            const a = totals.lines[i];
            return {
              tenant_id: auth.tenantId,
              credit_note_id: id,
              position: i + 1,
              invoice_line_id: p.line.id,
              description: p.line.description,
              quantity: p.quantity,
              unit: p.line.unit,
              unit_price: p.line.unit_price,
              discount_percent: p.line.discount_percent,
              tax_rate: p.line.tax_rate,
              gross_amount: a.gross,
              discount_amount: a.discount,
              net_amount: a.net,
              tax_amount: a.tax,
              total_amount: a.total,
            };
          }),
        );
        await audit(
          trx,
          auth,
          'credit_note.created',
          'credit_note',
          id,
          {
            number,
            invoiceId: inv.id,
            invoiceNumber: inv.number,
            reason: input.reason,
            grandTotal: totals.grandTotal,
            lines: picked.length,
          },
          meta,
        );
        return loadCreditNote(trx, id);
      }),

    /**
     * Posts a draft credit note at its invoice's rate and adds its quantities to the invoice lines.
     * @param {AuthContext} auth @param {string} id @param {{ version: number }} input @param {RequestMeta} meta
     */
    postCreditNote: (auth, id, input, meta) =>
      inTenant(auth, async (trx) => {
        const cn = await repo.lockCreditNote(trx, id);
        if (!cn) throw creditNotFound();
        if (cn.status !== 'draft') {
          throw new AppError('INVALID_STATUS', 409, 'Only a draft credit note can be posted.');
        }
        if (cn.version !== input.version) throw conflict('credit note');
        const inv = await repo.lockInvoice(trx, cn.invoice_id);
        if (!inv || !POSTED_INVOICE_STATUSES.includes(inv.status)) {
          throw new AppError('INVOICE_NOT_POSTED', 409, 'The invoice is not posted.');
        }
        const invLines = new Map(
          (await repo.getInvoiceLines(trx, inv.id, { lock: true })).map((l) => [l.id, l]),
        );
        await sameBaseCurrency(trx, trimText(inv.base_currency));
        const creditedGross = await repo.creditedGrossByLine(trx, inv.id);
        const draftLines = await repo.getCreditNoteLines(trx, cn.id);
        // Amounts are worked out again against what is credited now (another credit note may have
        // been posted since this draft was made), so the last piece takes exactly what is left.
        /** @type {any[]} */
        const cnLines = [];
        for (const l of draftLines) {
          const line = /** @type {any} */ (invLines.get(l.invoice_line_id));
          const credited = new D(line.credited_quantity).plus(l.quantity);
          if (credited.gt(line.quantity)) {
            throw new AppError(
              'OVER_CREDITED',
              409,
              `Only ${qty(new D(line.quantity).minus(line.credited_quantity))} of "${line.description}" is left to credit.`,
            );
          }
          const [a] = computeInvoiceTotals([
            {
              sourceQuantity: line.quantity,
              sourceGross: line.gross_amount,
              billedQuantity: line.credited_quantity,
              billedGross: creditedGross.get(line.id) ?? '0',
              quantity: l.quantity,
              discountPercent: line.discount_percent,
              taxRate: line.tax_rate,
            },
          ]).lines;
          if (!sameAmounts(l, a)) {
            await repo.updateCreditNoteLine(trx, l.id, {
              gross_amount: a.gross,
              discount_amount: a.discount,
              net_amount: a.net,
              tax_amount: a.tax,
              total_amount: a.total,
            });
          }
          cnLines.push({ ...l, net_amount: a.net, tax_amount: a.tax, amounts: a });
          await repo.setCreditedQuantity(trx, line.id, qty(credited));
        }
        const sumOf = (/** @type {'gross' | 'discount' | 'net' | 'tax'} */ k) =>
          cnLines.reduce((acc, l) => acc.plus(l.amounts[k]), new D(0)).toFixed(2);
        const totals = {
          subtotal: sumOf('gross'),
          discount_total: sumOf('discount'),
          net_total: sumOf('net'),
          tax_total: sumOf('tax'),
          grand_total: new D(sumOf('net')).plus(sumOf('tax')).toFixed(2),
        };
        if (new D(totals.grand_total).lte(0)) {
          throw new AppError(
            'ZERO_TOTAL',
            409,
            'A credit note with a zero total cannot be posted.',
          );
        }
        await checkCreditFitsOpen(trx, inv, totals.grand_total);
        const rate = /** @type {string} */ (inv.base_rate);
        const base = toBaseAmounts(
          { net: totals.net_total, tax: totals.tax_total, grandTotal: totals.grand_total },
          rate,
        );
        const acc = await postingAccounts(trx);
        const rounding = new D(base.rounding);
        const lines = [
          { accountId: acc.sales_returns, debit: base.net },
          { accountId: acc.sales_tax_payable, debit: base.tax },
          { accountId: acc.receivable, credit: base.grandTotal },
          rounding.gt(0)
            ? { accountId: acc.rounding, debit: rounding.toFixed(2) }
            : { accountId: acc.rounding, credit: rounding.abs().toFixed(2) },
        ].filter((l) => new D(l.debit ?? l.credit ?? 0).gt(0));
        const entry = await postEntry(
          trx,
          auth,
          {
            date: cn.credit_date,
            memo: `Credit note ${cn.number} for invoice ${inv.number}`,
            source: 'credit_note',
            sourceId: cn.id,
            lines,
          },
          meta,
        );
        const changed = await repo.updateCreditNote(trx, cn.id, cn.version, {
          ...totals,
          status: 'posted',
          base_rate: rate,
          base_net_total: base.net,
          base_tax_total: base.tax,
          base_grand_total: base.grandTotal,
          journal_entry_id: entry.id,
          posted_at: trx.fn.now(),
          posted_by: auth.userId,
        });
        if (changed !== 1) throw conflict('credit note');
        await repo.insertTaxLines(
          trx,
          taxByRate(cnLines, rate, base).map((t) => ({
            tenant_id: auth.tenantId,
            kind: 'credit_note',
            credit_note_id: cn.id,
            document_date: cn.credit_date,
            currency: trimText(inv.currency),
            ...t,
          })),
        );
        await audit(
          trx,
          auth,
          'credit_note.posted',
          'credit_note',
          cn.id,
          {
            number: cn.number,
            invoiceId: inv.id,
            journalEntryId: entry.id,
            journalNumber: entry.number,
            baseGrandTotal: base.grandTotal,
          },
          meta,
        );
        // A credit note can settle what receipts left open: the invoice may now be paid.
        const settled = await repo.invoiceSettled(trx, inv.id);
        const open = new D(
          invoiceOpenAmount(settled.grand_total, settled.credited_total, settled.paid_total),
        );
        let status = 'posted';
        if (new D(settled.paid_total).gt(0)) status = open.lte(0) ? 'paid' : 'partially_paid';
        if (status !== inv.status) {
          if ((await repo.updateInvoice(trx, inv.id, inv.version, { status })) !== 1) {
            throw conflict('invoice');
          }
          await audit(
            trx,
            auth,
            'invoice.status_changed',
            'invoice',
            inv.id,
            {
              number: inv.number,
              status,
              version: inv.version + 1,
              cause: 'credit_note',
              creditNoteId: cn.id,
              creditNoteNumber: cn.number,
            },
            meta,
            { status: inv.status, version: inv.version },
          );
        }
        return loadCreditNote(trx, cn.id);
      }),
  };
}

/** @typedef {ReturnType<typeof createInvoiceService>} InvoiceService */
