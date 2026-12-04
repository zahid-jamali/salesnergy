// @ts-check
import Decimal from 'decimal.js';
import { z } from 'zod';

const Exact = Decimal.clone({ precision: 52, rounding: Decimal.ROUND_HALF_UP });
const amount = z
  .string()
  .trim()
  .regex(/^\d{1,16}(\.\d{1,12})?$/, 'Enter a decimal amount.');
const inputs = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('margin'), sellingPrice: amount, cost: amount }),
  z.object({ mode: z.literal('tax'), subtotal: amount, rate: amount }),
  z.object({ mode: z.literal('currency'), amount, rate: amount }),
]);

/** @param {unknown} input */
export function calculateDeskValue(input) {
  const values = inputs.parse(input);
  switch (values.mode) {
    case 'margin': {
      const price = new Exact(values.sellingPrice);
      if (price.isZero()) throw new RangeError('Selling price must be greater than zero.');
      const profit = price.minus(values.cost);
      return { profit: profit.toFixed(2), marginPercent: profit.times(100).div(price).toFixed(2) };
    }
    case 'tax': {
      const subtotal = new Exact(values.subtotal).toDecimalPlaces(2);
      const tax = subtotal.times(values.rate).div(100).toDecimalPlaces(2);
      return { tax: tax.toFixed(2), total: subtotal.plus(tax).toFixed(2) };
    }
    case 'currency': {
      const rate = new Exact(values.rate);
      if (rate.isZero()) throw new RangeError('Exchange rate must be greater than zero.');
      return { convertedAmount: rate.times(values.amount).toFixed(2) };
    }
  }
}
