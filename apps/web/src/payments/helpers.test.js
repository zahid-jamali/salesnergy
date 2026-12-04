import { describe, expect, it } from 'vitest';
import {
  allocationRow,
  approvalDocActions,
  billDraft,
  billLine,
  docFiltersToParams,
  docStatusLabel,
  expenseDraft,
  expenseLine,
  isPostDated,
  moneyAccountsForMethod,
  needsRate,
  paymentErrorText,
  readDocFilters,
  receiptActions,
  receiptDraft,
  transferDraft,
  vendorPaymentActions,
  vendorPaymentDraft,
} from './helpers.js';

const ID1 = '11111111-1111-4111-8111-111111111111';
const ID2 = '22222222-2222-4222-8222-222222222222';

describe('labels and errors', () => {
  it('labels statuses in plain words', () => {
    expect(docStatusLabel('submitted')).toBe('Waiting for approval');
    expect(docStatusLabel('partially_paid')).toBe('Partly paid');
    expect(docStatusLabel('odd')).toBe('odd');
  });
  it('explains money and approval errors', () => {
    expect(
      paymentErrorText({ code: 'NOT_ENOUGH_MONEY', message: 'Petty cash has 500.00.' }),
    ).toMatch(/^Petty cash has 500\.00\. Top it up/);
    expect(paymentErrorText({ code: 'APPROVAL_REQUIRED', message: '' })).toMatch(/approval/);
    expect(paymentErrorText({ code: 'X', message: 'Plain.' })).toBe('Plain.');
    expect(paymentErrorText(null)).toMatch(/went wrong/);
  });
});

describe('list filters', () => {
  it('reads and writes search, status and page', () => {
    const all = ['all', 'draft', 'posted'];
    const f = readDocFilters(new URLSearchParams('search= abc &status=posted&page=3'), all);
    expect(f).toEqual({ search: 'abc', status: 'posted', page: 3 });
    expect(readDocFilters(new URLSearchParams('status=bad&page=-1'), all)).toEqual({
      search: '',
      status: 'all',
      page: 1,
    });
    expect(docFiltersToParams({ search: '', status: 'all', page: 1 })).toEqual({});
    expect(docFiltersToParams(f)).toEqual({ search: 'abc', status: 'posted', page: '3' });
  });
});

describe('money accounts', () => {
  const accounts = [
    { id: 'a', kind: 'cash' },
    { id: 'b', kind: 'bank' },
    { id: 'c', kind: 'petty_cash' },
  ];
  it('offers only the accounts a method may use', () => {
    expect(moneyAccountsForMethod(accounts, 'cash').map((a) => a.id)).toEqual(['a', 'c']);
    expect(moneyAccountsForMethod(accounts, 'cheque').map((a) => a.id)).toEqual(['b']);
    expect(moneyAccountsForMethod(null, 'cash')).toEqual([]);
  });
  it('checks a transfer', () => {
    const base = {
      fromAccountId: 'a',
      toAccountId: 'b',
      amount: '1,500.5',
      date: '2026-12-04',
      memo: ' ',
    };
    const ok = transferDraft(base);
    expect(ok.ok).toBe(true);
    expect(ok.body).toMatchObject({ amount: '1500.5', memo: null });
    expect(transferDraft({ ...base, toAccountId: 'a' }).error).toMatch(/different/);
    expect(transferDraft({ ...base, amount: '0' }).ok).toBe(false);
    expect(transferDraft({ ...base, amount: '1.234' }).ok).toBe(false);
  });
});

describe('receipts', () => {
  const invoices = [
    { id: ID1, number: 'INV-1', currency: 'PKR', openAmount: '1000.00', baseRate: '1' },
    { id: ID2, number: 'INV-2', currency: 'USD', openAmount: '100.00', baseRate: '280.000000' },
  ];
  it('knows when an invoice needs a rate', () => {
    expect(needsRate(invoices[0])).toBe(false);
    expect(needsRate(invoices[1])).toBe(true);
    expect(allocationRow(invoices[1])).toEqual({
      selected: false,
      amount: '100.00',
      withholding: '',
      rate: '280.000000',
    });
  });
  it('works out what is settled, the tax and the advance exactly', () => {
    const rows = {
      [ID1]: { selected: true, amount: '1000', withholding: '45', rate: '' },
      [ID2]: { selected: true, amount: '0.10', withholding: '', rate: '280.333333' },
    };
    const d = receiptDraft('1,000', invoices, rows);
    // 1000 - 45 = 955 cash; 0.10 x 280.333333 = 28.03 cash
    expect(d).toMatchObject({
      ok: true,
      received: '1000.00',
      allocated: '983.03',
      withholding: '45.00',
      unallocated: '16.97',
    });
    expect(d.allocations).toEqual([
      { invoiceId: ID1, amount: '1000', rate: null, withholdingAmount: '45' },
      { invoiceId: ID2, amount: '0.10', rate: '280.333333', withholdingAmount: '0' },
    ]);
  });
  it('keeps the whole amount as an advance when nothing is ticked', () => {
    const d = receiptDraft('500', invoices, {});
    expect(d).toMatchObject({ ok: true, unallocated: '500.00', allocations: [] });
  });
  it('refuses over-allocation and bad input', () => {
    const one = (row) =>
      receiptDraft('100', invoices, {
        [ID1]: { selected: true, rate: '', withholding: '', ...row },
      });
    expect(one({ amount: '1500' }).error).toMatch(/more than what is still to be paid/);
    expect(one({ amount: '500' }).error).toMatch(/more than the amount received/);
    expect(one({ amount: '50', withholding: '60' }).error).toMatch(/Withholding/);
    expect(receiptDraft('', invoices, {}).ok).toBe(false);
  });
  it('offers cheque actions and waits for post-dated cheques', () => {
    expect(isPostDated({ date: '2026-12-10' }, '2026-12-04')).toBe(true);
    expect(isPostDated({ date: '2026-12-04' }, '2026-12-04')).toBe(false);
    const rc = {
      status: 'posted',
      method: 'cheque',
      cheque: { status: 'pending', date: '2026-12-10' },
    };
    expect(receiptActions(rc, true, '2026-12-04')).toEqual(['bounce', 'void']);
    expect(receiptActions(rc, true, '2026-12-10')).toEqual(['clear', 'bounce', 'void']);
    expect(receiptActions({ ...rc, cheque: { status: 'cleared' } }, true, '2026-12-10')).toEqual([
      'void',
    ]);
    expect(receiptActions({ status: 'draft' }, true, '2026-12-04')).toEqual(['post', 'void']);
    expect(receiptActions({ status: 'void' }, true, '2026-12-04')).toEqual([]);
    expect(receiptActions(rc, false, '2026-12-10')).toEqual([]);
  });
});

describe('vendor payments', () => {
  const bills = [
    { id: ID1, number: 'BILL-1', openAmount: '1000.00' },
    { id: ID2, number: 'BILL-2', openAmount: '250.50' },
  ];
  it('pays the bills less the withholding tax kept', () => {
    const d = vendorPaymentDraft(bills, {
      [ID1]: { selected: true, amount: '1000', withholding: '55.5', rate: '' },
      [ID2]: { selected: true, amount: '250.50', withholding: '', rate: '' },
    });
    expect(d).toMatchObject({
      ok: true,
      settled: '1250.50',
      withholding: '55.50',
      amount: '1195.00',
    });
    expect(d.allocations[1]).toEqual({ billId: ID2, amount: '250.50', withholdingAmount: '0' });
  });
  it('needs at least one bill and never more than is owed', () => {
    expect(vendorPaymentDraft(bills, {}).error).toMatch(/at least one bill/);
    const over = vendorPaymentDraft(bills, {
      [ID2]: { selected: true, amount: '300', withholding: '', rate: '' },
    });
    expect(over.error).toMatch(/more than what is still owed/);
  });
  it('offers post and void', () => {
    expect(vendorPaymentActions('draft', true)).toEqual(['post', 'void']);
    expect(vendorPaymentActions('posted', true)).toEqual(['void']);
    expect(vendorPaymentActions('posted', false)).toEqual([]);
  });
});

describe('bills and expenses', () => {
  it('totals bill lines with input tax exactly', () => {
    const l = {
      ...billLine(),
      description: 'Toner',
      accountId: ID1,
      quantity: '3',
      unitPrice: '0.10',
      taxRate: '18',
    };
    const d = billDraft([l, { ...l, quantity: '1', unitPrice: '1,000.00' }]);
    // 3 x 0.10 = 0.30, tax 0.05; 1 x 1000.00 = 1000.00, tax 180.00
    expect(d).toMatchObject({ ok: true, net: '1000.30', tax: '180.05', total: '1180.35' });
    expect(d.lines[0]).toEqual({
      description: 'Toner',
      accountId: ID1,
      quantity: '3',
      unitPrice: '0.10',
      taxRate: '18',
    });
  });
  it('names the first problem on a bill line', () => {
    expect(billDraft([billLine()]).error).toMatch(/line 1/);
    expect(billDraft([]).error).toMatch(/at least one line/);
    const l = { ...billLine(), description: 'x', accountId: ID1, unitPrice: '5', taxRate: '120' };
    expect(billDraft([l]).error).toMatch(/tax rate/);
  });
  it('fills lines from a saved bill', () => {
    expect(
      billLine({
        description: 'A',
        accountId: ID1,
        quantity: '2.000',
        unitPrice: '5.00',
        taxRate: '0.00',
      }),
    ).toMatchObject({
      quantity: '2.000',
      unitPrice: '5.00',
    });
  });
  it('totals expense lines', () => {
    const d = expenseDraft([{ ...expenseLine(), accountId: ID1, amount: '1,200', taxRate: '16' }]);
    expect(d).toMatchObject({ ok: true, net: '1200.00', tax: '192.00', total: '1392.00' });
    expect(d.lines[0]).toEqual({
      accountId: ID1,
      description: null,
      amount: '1200',
      taxRate: '16',
    });
    expect(expenseDraft([expenseLine()]).ok).toBe(false);
  });
  it('offers the right steps for each status', () => {
    const all = { manage: true, approve: true };
    expect(approvalDocActions('draft', all)).toEqual(['post', 'submit', 'edit', 'void']);
    expect(approvalDocActions('submitted', { manage: false, approve: true })).toEqual(['approve']);
    expect(approvalDocActions('approved', all)).toEqual(['post', 'void']);
    expect(approvalDocActions('posted', all)).toEqual(['pay', 'void']);
    expect(approvalDocActions('partially_paid', all)).toEqual(['pay']);
    expect(approvalDocActions('paid', all)).toEqual([]);
    expect(approvalDocActions('draft', { manage: false, approve: false })).toEqual([]);
  });
});
