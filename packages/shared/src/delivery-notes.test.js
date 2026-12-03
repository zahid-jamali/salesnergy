import { describe, expect, it } from 'vitest';
import {
  dnCreateSchema,
  dnDeliverSchema,
  dnListQuerySchema,
  dnReturnSchema,
} from './delivery-notes.js';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';

describe('delivery note schemas', () => {
  it('accepts a delivery and cleans serial numbers', () => {
    const r = dnCreateSchema.parse({
      salesOrderId: A,
      deliveryDate: '2026-12-01',
      lines: [{ salesOrderLineId: B, quantity: '2', serialNumbers: [' sn-1 ', 'Sn-2'] }],
    });
    expect(r.lines[0].serialNumbers).toEqual(['SN-1', 'SN-2']);
    expect(r.driverName).toBeNull();
  });

  it('refuses a repeated sales order line', () => {
    const r = dnCreateSchema.safeParse({
      salesOrderId: A,
      deliveryDate: '2026-12-01',
      lines: [
        { salesOrderLineId: B, quantity: '1' },
        { salesOrderLineId: B, quantity: '1' },
      ],
    });
    expect(r.success).toBe(false);
  });

  it('refuses a serial number repeated on a line or across lines (any case)', () => {
    expect(
      dnCreateSchema.safeParse({
        salesOrderId: A,
        deliveryDate: '2026-12-01',
        lines: [{ salesOrderLineId: B, quantity: '2', serialNumbers: ['x1', 'X1'] }],
      }).success,
    ).toBe(false);
    expect(
      dnCreateSchema.safeParse({
        salesOrderId: A,
        deliveryDate: '2026-12-01',
        lines: [
          { salesOrderLineId: A, quantity: '1', serialNumbers: ['X1'] },
          { salesOrderLineId: B, quantity: '1', serialNumbers: ['x1'] },
        ],
      }).success,
    ).toBe(false);
  });

  it('refuses zero, negative, float numbers and bad dates', () => {
    for (const quantity of ['0', '-1', '0.000', '1.2345', 'abc']) {
      expect(
        dnCreateSchema.safeParse({
          salesOrderId: A,
          deliveryDate: '2026-12-01',
          lines: [{ salesOrderLineId: B, quantity }],
        }).success,
      ).toBe(false);
    }
    expect(
      dnCreateSchema.safeParse({
        salesOrderId: A,
        deliveryDate: '2026-13-01',
        lines: [{ salesOrderLineId: B, quantity: '1' }],
      }).success,
    ).toBe(false);
    expect(
      dnCreateSchema.safeParse({
        salesOrderId: A,
        deliveryDate: '2026-12-01',
        lines: [{ salesOrderLineId: B, quantity: 1 }],
      }).success,
    ).toBe(false);
  });

  it('refuses a repeated delivered line on a return', () => {
    const r = dnReturnSchema.safeParse({
      returnDate: '2026-12-01',
      reason: 'Damaged',
      lines: [
        { deliveryNoteLineId: A, quantity: '1' },
        { deliveryNoteLineId: A, quantity: '1' },
      ],
    });
    expect(r.success).toBe(false);
    expect(
      dnReturnSchema.safeParse({
        returnDate: '2026-12-01',
        reason: 'Damaged',
        lines: [{ deliveryNoteLineId: A, quantity: '1' }],
      }).success,
    ).toBe(true);
  });

  it('needs a receiver name and strips unknown fields on proof of delivery', () => {
    expect(dnDeliverSchema.safeParse({ version: 1, receiverName: '  ' }).success).toBe(false);
    const r = dnDeliverSchema.parse({ version: 1, receiverName: 'Ali', status: 'cancelled' });
    expect(r).toEqual({
      version: 1,
      receiverName: 'Ali',
      receiverPhone: null,
      proofNotes: null,
      proofFileId: null,
    });
  });

  it('limits list paging', () => {
    expect(dnListQuerySchema.safeParse({ pageSize: '101' }).success).toBe(false);
    expect(dnListQuerySchema.parse({})).toMatchObject({ status: 'all', page: 1, pageSize: 25 });
  });
});
