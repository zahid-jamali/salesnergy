import { describe, expect, it } from 'vitest';
import {
  checkJournalBalance,
  createGlAccountSchema,
  createJournalSchema,
  ledgerQuerySchema,
  updateGlAccountSchema,
} from './accounting.js';

const A = '0f5d1c1e-8a4e-4c55-9c5a-1a2b3c4d5e6f';
const B = '1f5d1c1e-8a4e-4c55-9c5a-1a2b3c4d5e6f';

describe('checkJournalBalance', () => {
  it('accepts balanced lines exactly (no float drift)', () => {
    const r = checkJournalBalance([{ debit: '0.10' }, { debit: '0.20' }, { credit: '0.30' }]);
    expect(r).toEqual({ ok: true, debit: '0.30', credit: '0.30', error: null });
  });

  it('refuses unbalanced, one-line, both-sided, zero and negative lines', () => {
    expect(checkJournalBalance([{ debit: '100' }, { credit: '99.99' }]).error).toMatch(/equal/);
    expect(checkJournalBalance([{ debit: '100' }]).ok).toBe(false);
    expect(checkJournalBalance([{ debit: '1', credit: '1' }, { credit: '0' }]).ok).toBe(false);
    expect(checkJournalBalance([{ debit: '0' }, { credit: '0' }]).ok).toBe(false);
    expect(checkJournalBalance([{ debit: '-5' }, { credit: '-5' }]).ok).toBe(false);
    expect(checkJournalBalance([{ debit: '1.005' }, { credit: '1.005' }]).ok).toBe(false);
    expect(checkJournalBalance([{ debit: 'abc' }, { credit: '1' }]).ok).toBe(false);
  });

  it('handles large amounts exactly', () => {
    const r = checkJournalBalance([
      { debit: '9999999999999999.99' },
      { debit: '0.01' },
      { credit: '10000000000000000.00' },
    ]);
    expect(r.ok).toBe(true);
    expect(r.debit).toBe('10000000000000000.00');
  });
});

describe('journal schema', () => {
  const base = { date: '2026-12-03', memo: 'Opening balances' };

  it('parses money text, strips commas and needs exactly one side per line', () => {
    const v = createJournalSchema.parse({
      ...base,
      lines: [
        { accountId: A, debit: '1,500.50' },
        { accountId: B, credit: '1500.5' },
      ],
    });
    expect(v.lines[0]).toMatchObject({ debit: '1500.50', credit: '0', memo: null });
    expect(
      createJournalSchema.safeParse({
        ...base,
        lines: [
          { accountId: A, debit: '10', credit: '10' },
          { accountId: B, credit: '10' },
        ],
      }).success,
    ).toBe(false);
  });

  it('refuses unbalanced journals and numbers instead of text', () => {
    expect(
      createJournalSchema.safeParse({
        ...base,
        lines: [
          { accountId: A, debit: '10' },
          { accountId: B, credit: '9' },
        ],
      }).success,
    ).toBe(false);
    expect(
      createJournalSchema.safeParse({
        ...base,
        lines: [
          { accountId: A, debit: 10 },
          { accountId: B, credit: '10' },
        ],
      }).success,
    ).toBe(false);
  });
});

describe('account and ledger schemas', () => {
  it('checks codes, types and updates', () => {
    expect(createGlAccountSchema.parse({ code: '6600', name: 'Fuel', type: 'expense' })).toEqual({
      code: '6600',
      name: 'Fuel',
      type: 'expense',
      parentId: null,
    });
    expect(
      createGlAccountSchema.safeParse({ code: '6 6', name: 'X', type: 'expense' }).success,
    ).toBe(false);
    expect(createGlAccountSchema.safeParse({ code: '66', name: 'X', type: 'cost' }).success).toBe(
      false,
    );
    expect(updateGlAccountSchema.safeParse({ version: 1 }).success).toBe(false);
  });

  it('needs from before to', () => {
    expect(
      ledgerQuerySchema.safeParse({ accountId: A, from: '2026-12-31', to: '2026-12-01' }).success,
    ).toBe(false);
    expect(ledgerQuerySchema.parse({ accountId: A }).pageSize).toBe(100);
  });
});
