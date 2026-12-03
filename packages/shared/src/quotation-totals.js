// @ts-check
// Quotation totals engine (goal 15). A pure function: the API stores what it returns, the web shows the
// same numbers while the user types. Exact decimals only (decimal.js), never JavaScript floats.
//
// Rules (docs/product/sales-and-quotations.md, docs/rules/money-accounting.md):
// - Every amount is in the quotation currency. A line in another currency is converted with the rate
//   saved on the quotation (1 unit of the line currency = rate units of the quotation currency).
// - Per line, rounded half-up to 2 decimals at exactly these points:
//     gross    = round(quantity x unit price x rate)
//     discount = round(gross x discount% / 100)
//     net      = gross - discount
//     tax      = round(net x tax% / 100)
//     total    = net + tax
//     cost     = round(quantity x cost price x rate)   (only when the line has a cost price)
// - Section and grand totals are sums of the rounded line amounts.
// - Grand total = INCLUDED + SELECTED sections only. OPTIONAL and DECLINED sections never add.
// - Margin % = (net - cost) / net x 100 over counted lines that have a cost, rounded to 2 decimals.
//   When there is cost but the costed net is zero or less, the margin is -100.00 (below any minimum).
// - With rules.requireCostForMargin, a line without a cost price in a counted or optional section makes
//   approval needed, because the margin cannot be checked.
import Decimal from 'decimal.js';

const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });
const ZERO = new D(0);
const HUNDRED = new D(100);

/** Sections whose totals count in the grand total. */
export const COUNTED_SECTION_MODES = Object.freeze(['included', 'selected']);
export const SECTION_MODES = Object.freeze(['included', 'optional', 'selected', 'declined']);

export class QuotationTotalsError extends Error {
  /** @param {string} code @param {string} message */
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** @param {import('decimal.js').default} d */
const money = (d) => d.toDecimalPlaces(2, D.ROUND_HALF_UP);
/** @param {import('decimal.js').default} d */
const text = (d) => d.toFixed(2);

/**
 * @param {unknown} v @param {string} what
 * @returns {import('decimal.js').default}
 */
function dec(v, what) {
  if (typeof v === 'number') {
    throw new QuotationTotalsError('INVALID_NUMBER', `${what} must be sent as text, not a number.`);
  }
  const s = String(v ?? '').trim();
  if (!/^-?\d+(\.\d+)?$/.test(s)) {
    throw new QuotationTotalsError('INVALID_NUMBER', `${what} is not a valid number.`);
  }
  return new D(s);
}

/**
 * @typedef {{
 *   quantity: string, unitPrice: string, currency?: string,
 *   discountPercent?: string | null, taxRate?: string | null, costPrice?: string | null,
 * }} LineInput
 * @typedef {{ mode: string, lines: LineInput[] }} SectionInput
 * @typedef {{ currency: string, exchangeRates?: Record<string, string>, sections: SectionInput[] }} QuotationInput
 * @typedef {{ discountLimitPercent?: string | null, minMarginPercent?: string | null, requireCostForMargin?: boolean }} ApprovalRules
 */

/**
 * Converts an amount between currencies with the rates saved on a quotation (1 unit of a currency =
 * rate units of the quotation currency), rounded half-up to 2 decimals. Returns null when a needed rate
 * is missing or not usable.
 * @param {string} amount @param {string} from @param {string} to
 * @param {{ currency: string, exchangeRates?: Record<string, string> }} q
 * @returns {string | null}
 */
export function convertQuotationAmount(amount, from, to, q) {
  const rates = q.exchangeRates ?? {};
  /** @param {string} c */
  const rateOf = (c) => {
    if (c === q.currency) return new D(1);
    const r = rates[c];
    if (r === undefined || !/^\d+(\.\d+)?$/.test(String(r).trim())) return null;
    const d = new D(String(r).trim());
    return d.gt(0) ? d : null;
  };
  const value = dec(amount, 'Amount');
  if (from === to) return text(money(value));
  const fromRate = rateOf(from);
  const toRate = rateOf(to);
  if (!fromRate || !toRate) return null;
  return text(money(value.mul(fromRate).div(toRate)));
}

/**
 * Calculates every line, section and grand total of one quotation version.
 * @param {QuotationInput} q
 * @param {ApprovalRules} [rules]
 */
export function computeQuotationTotals(q, rules = {}) {
  const currency = q.currency;
  const rates = q.exchangeRates ?? {};

  /** @param {string | undefined} lineCurrency */
  const rateFor = (lineCurrency) => {
    if (!lineCurrency || lineCurrency === currency) return new D(1);
    if (rates[lineCurrency] === undefined) {
      throw new QuotationTotalsError(
        'EXCHANGE_RATE_MISSING',
        `Add the exchange rate for ${lineCurrency} to ${currency}.`,
      );
    }
    const r = dec(rates[lineCurrency], `The ${lineCurrency} rate`);
    if (r.lte(0)) {
      throw new QuotationTotalsError('INVALID_NUMBER', `The ${lineCurrency} rate must be above 0.`);
    }
    return r;
  };

  /** @type {string[]} */
  const discountProblems = [];
  let missingCost = false;
  const limit =
    rules.discountLimitPercent !== null && rules.discountLimitPercent !== undefined
      ? dec(rules.discountLimitPercent, 'Discount limit')
      : null;

  const sections = q.sections.map((section, si) => {
    if (!SECTION_MODES.includes(section.mode)) {
      throw new QuotationTotalsError('INVALID_MODE', `Section ${si + 1} has an unknown mode.`);
    }
    const sum = { gross: ZERO, discount: ZERO, net: ZERO, tax: ZERO, cost: ZERO, costedNet: ZERO };
    const lines = section.lines.map((line, li) => {
      const where = `Line ${li + 1} of section ${si + 1}`;
      const qty = dec(line.quantity, `${where}: quantity`);
      const price = dec(line.unitPrice, `${where}: unit price`);
      const disc = line.discountPercent ? dec(line.discountPercent, `${where}: discount`) : ZERO;
      const taxRate = line.taxRate ? dec(line.taxRate, `${where}: tax rate`) : ZERO;
      if (qty.lte(0))
        throw new QuotationTotalsError('INVALID_NUMBER', `${where}: quantity must be above 0.`);
      if (price.lt(0))
        throw new QuotationTotalsError('INVALID_NUMBER', `${where}: price cannot be negative.`);
      for (const [p, name] of [
        [disc, 'discount'],
        [taxRate, 'tax rate'],
      ]) {
        if (/** @type {any} */ (p).lt(0) || /** @type {any} */ (p).gt(100)) {
          throw new QuotationTotalsError('INVALID_NUMBER', `${where}: ${name} must be 0 to 100%.`);
        }
      }
      const rate = rateFor(line.currency);
      const gross = money(qty.mul(price).mul(rate));
      const discount = money(gross.mul(disc).div(HUNDRED));
      const net = gross.minus(discount);
      const tax = money(net.mul(taxRate).div(HUNDRED));
      const cost =
        line.costPrice !== null && line.costPrice !== undefined && line.costPrice !== ''
          ? money(qty.mul(dec(line.costPrice, `${where}: cost price`)).mul(rate))
          : null;
      if (!cost && section.mode !== 'declined') missingCost = true;
      if (limit && disc.gt(limit))
        discountProblems.push(`${where} has ${disc.toString()}% discount`);
      sum.gross = sum.gross.plus(gross);
      sum.discount = sum.discount.plus(discount);
      sum.net = sum.net.plus(net);
      sum.tax = sum.tax.plus(tax);
      if (cost) {
        sum.cost = sum.cost.plus(cost);
        sum.costedNet = sum.costedNet.plus(net);
      }
      return {
        amounts: {
          gross: text(gross),
          discount: text(discount),
          net: text(net),
          tax: text(tax),
          total: text(net.plus(tax)),
        },
        cost: cost ? text(cost) : null,
      };
    });
    return { mode: section.mode, sum, lines };
  });

  const counted = sections.filter((s) => COUNTED_SECTION_MODES.includes(s.mode));
  /** @param {typeof sections} list @param {'gross' | 'discount' | 'net' | 'tax' | 'cost' | 'costedNet'} key */
  const add = (list, key) => list.reduce((acc, s) => acc.plus(s.sum[key]), ZERO);
  /** @param {typeof sections} list */
  const marginOf = (list) => {
    const base = add(list, 'costedNet');
    if (base.lte(0)) return add(list, 'cost').gt(0) ? new D(-100).toDecimalPlaces(2) : null;
    return base.minus(add(list, 'cost')).div(base).mul(HUNDRED).toDecimalPlaces(2, D.ROUND_HALF_UP);
  };

  const net = add(counted, 'net');
  const tax = add(counted, 'tax');
  const margin = marginOf(counted);

  // Whatever the customer picks, the margin must hold: check the counted sections together with each
  // optional section on its own, and use the lowest.
  const optional = sections.filter((s) => s.mode === 'optional');
  const margins = [margin, ...optional.map((o) => marginOf([...counted, o]))].filter(
    (m) => m !== null,
  );
  const lowestMargin = margins.length
    ? margins.reduce((a, b) => (/** @type {any} */ (b).lt(a) ? b : a))
    : null;

  /** @type {string[]} */
  const reasons = [];
  if (discountProblems.length) {
    reasons.push(`Discount above the ${limit?.toString()}% limit: ${discountProblems.join('; ')}.`);
  }
  let marginTooLow = false;
  if (
    rules.minMarginPercent !== null &&
    rules.minMarginPercent !== undefined &&
    lowestMargin !== null
  ) {
    const min = dec(rules.minMarginPercent, 'Minimum margin');
    if (/** @type {any} */ (lowestMargin).lt(min)) {
      marginTooLow = true;
      reasons.push(`Margin ${lowestMargin.toFixed(2)}% is below the ${min.toString()}% minimum.`);
    }
  }

  if (rules.requireCostForMargin && missingCost) {
    reasons.push('Some lines have no cost price, so the margin cannot be checked.');
  }

  return {
    sections: sections.map((s) => ({
      totals: {
        subtotal: text(s.sum.gross),
        discount: text(s.sum.discount),
        net: text(s.sum.net),
        tax: text(s.sum.tax),
        total: text(s.sum.net.plus(s.sum.tax)),
        cost: text(s.sum.cost),
      },
      lines: s.lines,
    })),
    totals: {
      subtotal: text(add(counted, 'gross')),
      discount: text(add(counted, 'discount')),
      net: text(net),
      tax: text(tax),
      grandTotal: text(net.plus(tax)),
      cost: text(add(counted, 'cost')),
      margin: margin === null ? null : margin.toFixed(2),
      lowestMargin: lowestMargin === null ? null : lowestMargin.toFixed(2),
    },
    approval: { needed: reasons.length > 0, reasons, marginTooLow },
  };
}
