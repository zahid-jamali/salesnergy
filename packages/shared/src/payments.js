// @ts-check
// Goal 20: payments, bills and expenses. Request schemas shared by the API and the web screens, plus the
// exact receipt allocation maths. Contract: docs/planning/goal-20-plan.md.
// Money and quantities are text in JSON and decimal.js in code, never JavaScript floats. Dates are
// YYYY-MM-DD from 2000 to 2100.
//
// Receipt allocation (decision 3), per invoice, rounded half-up to 2 decimals:
//   amount       what the receipt settles of the invoice, in the invoice currency (withholding included)
//   rate         base currency per unit of the invoice currency at settlement (1 for base invoices)
//   baseAmount   round(amount x rate): the base value received for it
//   withholding  tax the customer deducted, in the base currency (<= baseAmount)
//   cash part    baseAmount - withholding
// Receipt amount >= sum of cash parts; the rest is the customer's advance.
import Decimal from 'decimal.js';
import { z } from 'zod';

const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });

export const RECEIPT_METHODS = Object.freeze(['cash', 'bank_transfer', 'cheque', 'card']);
export const PAYMENT_METHODS = RECEIPT_METHODS;
export const PAYMENT_METHOD_LABELS = Object.freeze({
  cash: 'Cash',
  bank_transfer: 'Bank transfer',
  cheque: 'Cheque',
  card: 'Card',
});

export const RECEIPT_STATUSES = Object.freeze(['draft', 'posted', 'void', 'bounced']);
export const RECEIPT_STATUS_LABELS = Object.freeze({
  draft: 'Draft',
  posted: 'Posted',
  void: 'Void',
  bounced: 'Bounced',
});

export const CHEQUE_STATUSES = Object.freeze(['pending', 'cleared', 'bounced']);
export const CHEQUE_STATUS_LABELS = Object.freeze({
  pending: 'Not cleared yet',
  cleared: 'Cleared',
  bounced: 'Bounced',
});

/** Bills and expenses (part 2): draft -> submitted (needs approval) -> approved -> posted -> paid / void. */
export const BILL_STATUSES = Object.freeze([
  'draft',
  'submitted',
  'approved',
  'posted',
  'partially_paid',
  'paid',
  'void',
]);
export const VENDOR_PAYMENT_STATUSES = Object.freeze(['draft', 'posted', 'void']);
export const EXPENSE_STATUSES = Object.freeze(['draft', 'submitted', 'approved', 'posted', 'void']);

/** Money accounts each method may use: cash in cash or petty cash, the rest through a bank. */
export const METHOD_MONEY_KINDS = Object.freeze({
  cash: Object.freeze(['cash', 'petty_cash']),
  bank_transfer: Object.freeze(['bank']),
  cheque: Object.freeze(['bank']),
  card: Object.freeze(['bank']),
});

// ---- Field schemas -------------------------------------------------------------------------------

const uuid = z.uuid();
const version = z.number().int().min(1);

export const paymentDate = z.iso
  .date({ error: 'Enter a date like 2026-12-31.' })
  .refine((v) => v >= '2000-01-01' && v <= '2100-12-31', 'Choose a date from 2000 to 2100.');

const optionalText = (/** @type {number} */ max) =>
  z
    .string()
    .trim()
    .max(max, `Use at most ${max} characters.`)
    .nullish()
    .transform((v) => (v ? v : null));

const requiredText = (/** @type {number} */ min, /** @type {number} */ max, label = 'text') =>
  z
    .string({ error: `Enter the ${label}.` })
    .trim()
    .min(min, `Enter the ${label}.`)
    .max(max, `Use at most ${max} characters.`);

const amountText = (/** @type {boolean} */ positive) =>
  z
    .string({ error: 'Enter an amount as text, for example "1500.00".' })
    .trim()
    .transform((v) => v.replace(/,/g, ''))
    .refine((v) => /^\d{1,16}(\.\d{1,2})?$/.test(v), {
      message: 'Enter an amount with up to 2 decimals.',
    })
    .refine((v) => !positive || new D(v).gt(0), { message: 'Enter an amount above 0.' });

/** Money above 0 as text with up to 2 decimals ("1,500.5" is accepted as "1500.5"). */
export const positiveMoneyText = amountText(true);
/** Money of 0 or more as text with up to 2 decimals. */
export const nonNegativeMoneyText = amountText(false);

/** Exchange rate above 0 as text, up to 6 decimals. */
export const rateText = z
  .string({ error: 'Enter the rate as text, for example "280.50".' })
  .trim()
  .refine((v) => /^\d{1,9}(\.\d{1,6})?$/.test(v) && new D(v).gt(0), {
    message: 'Enter an exchange rate above 0.',
  });

/** Quantity above 0 as text, up to 3 decimals. */
export const quantityText = z
  .string({ error: 'Enter the quantity as text, for example "2".' })
  .trim()
  .transform((v) => v.replace(/,/g, ''))
  .refine((v) => /^\d{1,12}(\.\d{1,3})?$/.test(v) && new D(v).gt(0), {
    message: 'Enter a quantity above 0 with up to 3 decimals.',
  });

/** Tax rate 0-100 as text, up to 2 decimals. */
export const taxRateText = z
  .string()
  .trim()
  .default('0')
  .refine((v) => /^\d{1,3}(\.\d{1,2})?$/.test(v) && new D(v).lte(100), {
    message: 'Enter a tax rate from 0 to 100.',
  });

const reason = requiredText(3, 1000, 'reason');
const page = z.coerce.number().int().min(1).max(1000).default(1);
const pageSize = z.coerce.number().int().min(1).max(100).default(25);
const search = z.string().trim().max(100).optional();

/** Cheque fields are required for the cheque method and refused otherwise. */
const chequeFields = {
  chequeNumber: optionalText(40),
  chequeBank: optionalText(120),
  chequeDate: paymentDate.nullish().transform((v) => v ?? null),
};

/**
 * @param {{ method: string, chequeNumber: string | null, chequeBank: string | null, chequeDate: string | null }} v
 * @param {z.RefinementCtx} ctx
 */
function checkCheque(v, ctx) {
  if (v.method === 'cheque') {
    for (const k of /** @type {const} */ (['chequeNumber', 'chequeBank', 'chequeDate'])) {
      if (!v[k]) ctx.addIssue({ code: 'custom', path: [k], message: 'Enter the cheque details.' });
    }
  } else if (v.chequeNumber || v.chequeBank || v.chequeDate) {
    ctx.addIssue({
      code: 'custom',
      path: ['method'],
      message: 'Cheque details are only for the cheque method.',
    });
  }
}

/**
 * @param {string} key
 * @param {string} message
 * @returns {(rows: Array<Record<string, unknown>>, ctx: z.RefinementCtx) => void}
 */
const uniqueBy = (key, message) => (rows, ctx) => {
  const seen = new Set();
  rows.forEach((r, i) => {
    if (seen.has(r[key])) ctx.addIssue({ code: 'custom', path: [i, key], message });
    seen.add(r[key]);
  });
};

// ---- Money accounts and transfers (decisions 1 and 8) --------------------------------------------

export const moneyTransferSchema = z
  .object({
    fromAccountId: uuid,
    toAccountId: uuid,
    amount: positiveMoneyText,
    date: paymentDate,
    memo: optionalText(500),
    // Sending the same key again returns the first transfer instead of moving the money twice.
    requestKey: uuid.nullish().transform((v) => v ?? null),
  })
  .refine((v) => v.fromAccountId !== v.toAccountId, {
    message: 'Choose two different accounts.',
    path: ['toAccountId'],
  });

export const moneyTransferListQuerySchema = z.object({
  accountId: uuid.optional(),
  page,
  pageSize,
});

// ---- Receipts and cheques (decisions 3 and 4) ----------------------------------------------------

export const receiptAllocationSchema = z.object({
  invoiceId: uuid,
  amount: positiveMoneyText,
  // Required for invoices in another currency; base-currency invoices always use 1.
  rate: rateText.nullish().transform((v) => v ?? null),
  withholdingAmount: nonNegativeMoneyText.default('0'),
});

export const createReceiptSchema = z
  .object({
    customerId: uuid,
    receiptDate: paymentDate,
    moneyAccountId: uuid,
    method: z.enum(RECEIPT_METHODS),
    amount: positiveMoneyText,
    reference: optionalText(100),
    notes: optionalText(2000),
    ...chequeFields,
    allocations: z
      .array(receiptAllocationSchema)
      .max(200, 'Use at most 200 invoices on one receipt.')
      .default([])
      .superRefine(uniqueBy('invoiceId', 'This invoice is already on the receipt.')),
  })
  .superRefine(checkCheque);

export const postReceiptSchema = z.object({ version });
export const voidReceiptSchema = z.object({ version, reason });
export const clearChequeSchema = z.object({
  version,
  // Defaults to today; never before the cheque date (post-dated cheques wait) and never in the future.
  date: paymentDate.optional(),
});
export const bounceChequeSchema = z.object({ version, reason });

export const receiptListQuerySchema = z.object({
  search,
  status: z.enum([...RECEIPT_STATUSES, 'all']).default('all'),
  chequeStatus: z.enum([...CHEQUE_STATUSES, 'all']).default('all'),
  customerId: uuid.optional(),
  page,
  pageSize,
});

/**
 * Base amounts of receipt allocations and the advance left over, exactly.
 * @param {string} receiptAmount base currency
 * @param {Array<{ amount: string, rate: string, withholdingAmount?: string }>} allocations
 * @returns {{ ok: boolean, error?: string, lines: Array<{ baseAmount: string, withholding: string, cash: string }>,
 *   allocated: string, withholding: string, unallocated: string }}
 */
export function receiptAllocationTotals(receiptAmount, allocations) {
  let cash = new D(0);
  let wht = new D(0);
  /** @type {string | undefined} */
  let error;
  const lines = allocations.map((a) => {
    const base = new D(a.amount).mul(a.rate).toDecimalPlaces(2, D.ROUND_HALF_UP);
    const w = new D(a.withholdingAmount || 0);
    if (w.gt(base)) error ??= 'Withholding tax cannot be more than the amount settled.';
    cash = cash.plus(base.minus(w));
    wht = wht.plus(w);
    return {
      baseAmount: base.toFixed(2),
      withholding: w.toFixed(2),
      cash: base.minus(w).toFixed(2),
    };
  });
  const unallocated = new D(receiptAmount).minus(cash);
  if (unallocated.isNegative()) error ??= 'The invoices settle more than the amount received.';
  return {
    ok: !error,
    ...(error ? { error } : {}),
    lines,
    allocated: cash.toFixed(2),
    withholding: wht.toFixed(2),
    unallocated: unallocated.toFixed(2),
  };
}

// ---- Vendor bills (part 2, decision 5) -----------------------------------------------------------

export const billLineSchema = z.object({
  description: requiredText(1, 2000, 'description'),
  accountId: uuid,
  quantity: quantityText,
  unitPrice: nonNegativeMoneyText,
  taxRate: taxRateText,
  purchaseOrderLineId: uuid.nullish().transform((v) => v ?? null),
  goodsReceiptLineId: uuid.nullish().transform((v) => v ?? null),
});

const billFields = {
  vendorBillNumber: requiredText(1, 60, 'vendor bill number'),
  billDate: paymentDate,
  dueDate: paymentDate.nullish().transform((v) => v ?? null),
  notes: optionalText(4000),
  lines: z
    .array(billLineSchema)
    .min(1, 'Add at least one line.')
    .max(500, 'Use at most 500 lines.'),
};

/** @param {{ billDate?: string, dueDate?: string | null }} v */
const dueNotBefore = (v) => !v.dueDate || !v.billDate || v.dueDate >= v.billDate;

export const createBillSchema = z
  .object({
    vendorId: uuid,
    purchaseOrderId: uuid.nullish().transform((v) => v ?? null),
    goodsReceiptId: uuid.nullish().transform((v) => v ?? null),
    ...billFields,
  })
  .refine(dueNotBefore, {
    message: 'The due date cannot be before the bill date.',
    path: ['dueDate'],
  });

export const updateBillSchema = z
  .object({
    version,
    vendorBillNumber: billFields.vendorBillNumber.optional(),
    billDate: paymentDate.optional(),
    dueDate: paymentDate.nullish(),
    notes: optionalText(4000).optional(),
    lines: billFields.lines.optional(),
  })
  .refine(dueNotBefore, {
    message: 'The due date cannot be before the bill date.',
    path: ['dueDate'],
  });

export const billListQuerySchema = z.object({
  search,
  status: z.enum([...BILL_STATUSES, 'all']).default('all'),
  vendorId: uuid.optional(),
  page,
  pageSize,
});

/** submit, approve and post take the version only. */
export const documentActionSchema = z.object({ version });
export const voidDocumentSchema = z.object({ version, reason });

// ---- Vendor payments (part 2, decision 6) --------------------------------------------------------

export const vendorPaymentAllocationSchema = z.object({
  billId: uuid,
  amount: positiveMoneyText,
  withholdingAmount: nonNegativeMoneyText.default('0'),
});

export const createVendorPaymentSchema = z
  .object({
    vendorId: uuid,
    paymentDate,
    moneyAccountId: uuid,
    method: z.enum(PAYMENT_METHODS),
    amount: positiveMoneyText,
    reference: optionalText(100),
    notes: optionalText(2000),
    ...chequeFields,
    allocations: z
      .array(vendorPaymentAllocationSchema)
      .min(1, 'Choose at least one bill.')
      .max(200, 'Use at most 200 bills on one payment.')
      .superRefine(uniqueBy('billId', 'This bill is already on the payment.')),
  })
  .superRefine(checkCheque);

export const vendorPaymentListQuerySchema = z.object({
  search,
  status: z.enum([...VENDOR_PAYMENT_STATUSES, 'all']).default('all'),
  vendorId: uuid.optional(),
  page,
  pageSize,
});

// ---- Expenses (part 2, decision 7) ---------------------------------------------------------------

export const expenseLineSchema = z.object({
  accountId: uuid,
  description: optionalText(2000),
  amount: positiveMoneyText,
  taxRate: taxRateText,
});

const expenseFields = {
  expenseDate: paymentDate,
  moneyAccountId: uuid,
  payee: requiredText(1, 200, 'payee'),
  reference: optionalText(100),
  notes: optionalText(2000),
  receiptFileId: uuid.nullish().transform((v) => v ?? null),
  lines: z
    .array(expenseLineSchema)
    .min(1, 'Add at least one line.')
    .max(200, 'Use at most 200 lines.'),
};

export const createExpenseSchema = z.object(expenseFields);

export const updateExpenseSchema = z
  .object({
    version,
    expenseDate: expenseFields.expenseDate.optional(),
    moneyAccountId: uuid.optional(),
    payee: expenseFields.payee.optional(),
    reference: optionalText(100).optional(),
    notes: optionalText(2000).optional(),
    receiptFileId: uuid.nullish(),
    lines: expenseFields.lines.optional(),
  })
  .refine((v) => Object.keys(v).some((k) => k !== 'version'), {
    message: 'Change at least one field.',
  });

export const expenseListQuerySchema = z.object({
  search,
  status: z.enum([...EXPENSE_STATUSES, 'all']).default('all'),
  moneyAccountId: uuid.optional(),
  page,
  pageSize,
});
