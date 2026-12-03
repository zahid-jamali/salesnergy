import { describe, expect, it } from 'vitest';
import {
  acceptedGrandTotal,
  availableActions,
  isNonZero,
  rateSentences,
  sectionModeLabel,
  shownStatus,
  todayIn,
  toPrintDoc,
} from './status.js';

const all = { isLatest: true, canManage: true, canApprove: true };

describe('availableActions', () => {
  it('offers edit and submit on a draft to people who manage quotations', () => {
    expect(availableActions({ ...all, status: 'draft' })).toEqual(['edit', 'submit']);
    expect(availableActions({ ...all, status: 'draft', canManage: false })).toEqual([]);
  });

  it('offers approve and send back to approvers, and a new version to managers', () => {
    expect(availableActions({ ...all, status: 'pending_approval' })).toEqual([
      'approve',
      'return',
      'revise',
    ]);
    expect(availableActions({ ...all, status: 'pending_approval', canManage: false })).toEqual([
      'approve',
      'return',
    ]);
    expect(availableActions({ ...all, status: 'pending_approval', canApprove: false })).toEqual([
      'revise',
    ]);
  });

  it('follows approved -> sent -> accepted or rejected', () => {
    expect(availableActions({ ...all, status: 'approved' })).toEqual(['send', 'revise']);
    expect(availableActions({ ...all, status: 'sent' })).toEqual(['accept', 'reject', 'revise']);
    expect(availableActions({ ...all, status: 'rejected' })).toEqual(['revise']);
  });

  it('only allows a new version once expired, and nothing once accepted', () => {
    expect(availableActions({ ...all, status: 'expired' })).toEqual(['revise']);
    expect(availableActions({ ...all, status: 'accepted' })).toEqual([]);
    expect(availableActions({ ...all, status: 'revised' })).toEqual([]);
  });

  it('never offers actions on an older version', () => {
    expect(availableActions({ ...all, status: 'draft', isLatest: false })).toEqual([]);
    expect(availableActions({ ...all, status: 'sent', isLatest: false })).toEqual([]);
  });
});

describe('shownStatus', () => {
  it('shows approved or sent past the valid-until date as expired', () => {
    expect(shownStatus({ status: 'sent', validUntil: '2026-12-01' }, '2026-12-03')).toBe('expired');
    expect(shownStatus({ status: 'approved', validUntil: '2026-12-02' }, '2026-12-03')).toBe(
      'expired',
    );
    expect(shownStatus({ status: 'sent', validUntil: '2026-12-03' }, '2026-12-03')).toBe('sent');
    expect(shownStatus({ status: 'draft', validUntil: '2026-01-01' }, '2026-12-03')).toBe('draft');
    expect(shownStatus({ status: 'expired' }, '2026-12-03')).toBe('expired');
  });

  it('works out today in Pakistan time', () => {
    // 20:00 UTC on 2 December is already 3 December in Karachi (UTC+5).
    expect(todayIn(new Date('2026-12-02T20:00:00Z'))).toBe('2026-12-03');
  });
});

const version = {
  versionNo: 2,
  currency: 'PKR',
  exchangeRates: { USD: '280.50' },
  validUntil: '2026-12-31',
  createdAt: '2026-12-03T10:00:00Z',
  notes: '',
  terms: 'Payment 30 days',
  totals: { subtotal: '1000.00', discount: '0.00', tax: '180.00', grandTotal: '1180.00' },
  sections: [
    {
      id: 's1',
      title: 'Laptops',
      brandName: 'Dell',
      mode: 'included',
      totals: { subtotal: '1000.00', discount: '0.00', tax: '180.00', total: '1180.00' },
      lines: [
        {
          description: 'Laptop',
          quantity: '2',
          unit: 'pcs',
          unitPrice: '500.00',
          currency: 'PKR',
          discountPercent: '0',
          taxRate: '18',
          costPrice: '400.00',
          amounts: { gross: '1000.00', discount: '0.00', net: '1000.00', tax: '180.00' },
        },
      ],
    },
    {
      id: 's2',
      title: 'Warranty',
      brandName: null,
      mode: 'optional',
      totals: { subtotal: '280.50', discount: '0.00', tax: '0.00', total: '280.50' },
      lines: [
        {
          description: 'Extra year',
          quantity: '1',
          unitPrice: '1.00',
          currency: 'USD',
          discountPercent: null,
          taxRate: null,
          amounts: { gross: '280.50' },
        },
      ],
    },
    {
      id: 's3',
      title: 'Bags',
      mode: 'optional',
      totals: { subtotal: '99.99', discount: '0.00', tax: '0.00', total: '99.99' },
      lines: [{ description: 'Bag', quantity: '1', unitPrice: '99.99', currency: 'PKR' }],
    },
  ],
};

describe('acceptedGrandTotal', () => {
  it('adds only the optional sections the customer chose', () => {
    expect(acceptedGrandTotal(version, [])).toBe('1180.00');
    expect(acceptedGrandTotal(version, ['s2'])).toBe('1460.50');
    expect(acceptedGrandTotal(version, ['s2', 's3'])).toBe('1560.49');
  });

  it('gives null instead of a wrong number when a rate is missing', () => {
    expect(acceptedGrandTotal({ ...version, exchangeRates: {} }, ['s2'])).toBeNull();
  });
});

describe('words', () => {
  it('names section modes in plain words', () => {
    expect(sectionModeLabel('optional')).toBe('Optional – not added to the total');
    expect(sectionModeLabel(undefined)).toBe('Included');
  });

  it('writes exchange rates as sentences', () => {
    expect(rateSentences({ USD: '280.50' }, 'PKR')).toEqual(['1 USD = 280.50 PKR']);
    expect(rateSentences(null, 'PKR')).toEqual([]);
  });

  it('tells zero text from non-zero text', () => {
    expect(isNonZero('0')).toBe(false);
    expect(isNonZero('0.00')).toBe(false);
    expect(isNonZero(null)).toBe(false);
    expect(isNonZero('5')).toBe(true);
  });
});

describe('toPrintDoc', () => {
  const doc = toPrintDoc({ number: 'QT-2026-0001', customerName: 'Acme' }, version);

  it('never passes cost or margin to the printed document', () => {
    expect(JSON.stringify(doc)).not.toMatch(/cost|margin|400\.00/i);
  });

  it('marks optional sections and shows foreign-currency lines', () => {
    expect(doc.number).toBe('QT-2026-0001 (V2)');
    expect(doc.date).toBe('2026-12-03');
    expect(doc.sections[0].title).toBe('Laptops — Dell');
    expect(doc.sections[0].counted).toBe(true);
    expect(doc.sections[1].modeLabel).toBe('Optional — not included in the total');
    expect(doc.sections[1].counted).toBe(false);
    expect(doc.sections[1].lines[0].currency).toBe('USD');
    expect(doc.sections[0].lines[0].currency).toBe('');
    expect(doc.rates).toEqual(['1 USD = 280.50 PKR']);
  });

  it('leaves out declined sections', () => {
    const accepted = {
      ...version,
      sections: version.sections.map((s) => ({ ...s, mode: s.id === 's3' ? 'declined' : s.mode })),
    };
    expect(toPrintDoc({ number: 'QT-1' }, accepted).sections).toHaveLength(2);
  });
});
