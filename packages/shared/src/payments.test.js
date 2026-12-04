import { describe, expect, it } from 'vitest';
import {
  createBillSchema,
  createExpenseSchema,
  createReceiptSchema,
  createVendorPaymentSchema,
  invoiceOpenAmount,
  moneyTransferSchema,
  receiptAllocationTotals,
  updateExpenseSchema,
  updateGlAccountSchema,
  voidReceiptSchema,
} from './index.js';

const U = (n) => `00000000-0000-4000-8000-00000000000${n}`;
const receipt = (extra = {}) => ({
  customerId: U(1),
  receiptDate: '2026-12-04',
  moneyAccountId: U(2),
  method: 'cash',
  amount: '1,000.50',
  ...extra,
});

describe('receipt schemas', () => {
  it('accepts a cash receipt with allocations and keeps money as text', () => {
    const r = createReceiptSchema.parse(
      receipt({ allocations: [{ invoiceId: U(3), amount: '500', rate: '1' }] }),
    );
    expect(r).toMatchObject({ amount: '1000.50', chequeNumber: null, reference: null });
    expect(r.allocations[0]).toEqual({
      invoiceId: U(3),
      amount: '500',
      rate: '1',
      withholdingAmount: '0',
    });
  });

  it('needs cheque details for cheques and refuses them otherwise', () => {
    expect(createReceiptSchema.safeParse(receipt({ method: 'cheque' })).success).toBe(false);
    expect(
      createReceiptSchema.safeParse(
        receipt({
          method: 'cheque',
          chequeNumber: '123',
          chequeBank: 'HBL',
          chequeDate: '2026-12-31',
        }),
      ).success,
    ).toBe(true);
    expect(createReceiptSchema.safeParse(receipt({ chequeNumber: '1' })).success).toBe(false);
  });

  it('refuses zero, negative, float-like and out-of-range values and duplicate invoices', () => {
    for (const bad of [
      { amount: '0' },
      { amount: '-5' },
      { amount: 12 },
      { amount: '1.005' },
      { receiptDate: '1999-12-31' },
      { receiptDate: '2101-01-01' },
      { allocations: [{ invoiceId: U(3), amount: '1', rate: '0' }] },
      {
        allocations: [
          { invoiceId: U(3), amount: '1' },
          { invoiceId: U(3), amount: '2' },
        ],
      },
    ]) {
      expect(createReceiptSchema.safeParse(receipt(bad)).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it('needs a reason to void', () => {
    expect(voidReceiptSchema.safeParse({ version: 1, reason: ' x ' }).success).toBe(false);
    expect(voidReceiptSchema.parse({ version: 1, reason: 'Entered twice' }).reason).toBe(
      'Entered twice',
    );
  });
});

describe('receiptAllocationTotals', () => {
  it('splits the receipt exactly into allocations, withholding and advance', () => {
    const t = receiptAllocationTotals('1000.00', [
      { amount: '590.00', rate: '1', withholdingAmount: '23.60' },
      { amount: '1.33', rate: '280.125', withholdingAmount: '0' },
    ]);
    expect(t).toEqual({
      ok: true,
      lines: [
        { baseAmount: '590.00', withholding: '23.60', cash: '566.40' },
        { baseAmount: '372.57', withholding: '0.00', cash: '372.57' },
      ],
      allocated: '938.97',
      withholding: '23.60',
      unallocated: '61.03',
    });
  });

  it('refuses settling more than received or withholding above the amount', () => {
    expect(receiptAllocationTotals('10', [{ amount: '10.01', rate: '1' }]).ok).toBe(false);
    expect(
      receiptAllocationTotals('100', [{ amount: '10', rate: '1', withholdingAmount: '11' }]).ok,
    ).toBe(false);
    expect(receiptAllocationTotals('100', [])).toMatchObject({ ok: true, unallocated: '100.00' });
  });

  it('works out the open amount with credits and payments', () => {
    expect(invoiceOpenAmount('118.00', '18.00', '50.50')).toBe('49.50');
    expect(invoiceOpenAmount('118.00', '0')).toBe('118.00');
  });
});

describe('money accounts and transfers', () => {
  it('needs a kind for a money account', () => {
    expect(updateGlAccountSchema.safeParse({ version: 1, isMoneyAccount: true }).success).toBe(
      false,
    );
    expect(
      updateGlAccountSchema.parse({ version: 1, isMoneyAccount: true, moneyKind: 'bank' }),
    ).toMatchObject({ moneyKind: 'bank' });
    expect(
      updateGlAccountSchema.safeParse({ version: 1, isMoneyAccount: false, moneyKind: 'bank' })
        .success,
    ).toBe(false);
  });

  it('moves money between two different accounts', () => {
    const base = { fromAccountId: U(1), toAccountId: U(2), amount: '50', date: '2026-12-04' };
    expect(moneyTransferSchema.parse(base)).toMatchObject({ memo: null, requestKey: null });
    expect(moneyTransferSchema.safeParse({ ...base, toAccountId: U(1) }).success).toBe(false);
  });
});

describe('part 2 schemas', () => {
  it('parses bills with text quantities and a due date not before the bill date', () => {
    const bill = {
      vendorId: U(1),
      vendorBillNumber: 'V-9',
      billDate: '2026-12-04',
      lines: [{ description: 'Router', accountId: U(2), quantity: '1.5', unitPrice: '100' }],
    };
    expect(createBillSchema.parse(bill).lines[0]).toMatchObject({
      quantity: '1.5',
      taxRate: '0',
      purchaseOrderLineId: null,
    });
    expect(createBillSchema.safeParse({ ...bill, dueDate: '2026-12-01' }).success).toBe(false);
    expect(
      createBillSchema.safeParse({ ...bill, lines: [{ ...bill.lines[0], quantity: '0' }] }).success,
    ).toBe(false);
  });

  it('parses vendor payments and expenses', () => {
    expect(
      createVendorPaymentSchema.safeParse({
        vendorId: U(1),
        paymentDate: '2026-12-04',
        moneyAccountId: U(2),
        method: 'bank_transfer',
        amount: '10',
        allocations: [{ billId: U(3), amount: '10' }],
      }).success,
    ).toBe(true);
    const exp = createExpenseSchema.parse({
      expenseDate: '2026-12-04',
      moneyAccountId: U(2),
      payee: 'Fuel station',
      lines: [{ accountId: U(3), amount: '1500', taxRate: '18' }],
    });
    expect(exp).toMatchObject({ receiptFileId: null, lines: [{ amount: '1500', taxRate: '18' }] });
    expect(updateExpenseSchema.safeParse({ version: 1 }).success).toBe(false);
    expect(updateExpenseSchema.parse({ version: 1, payee: 'X' })).not.toHaveProperty('notes');
  });
});
