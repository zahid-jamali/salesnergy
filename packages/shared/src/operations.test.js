import { describe, expect, it } from 'vitest';
import {
  computePurchaseOrderTotals,
  decIsZero,
  grCreateSchema,
  poCreateSchema,
  poSubmitSchema,
  purchaseSettingsSchema,
  stockAdjustSchema,
} from './operations.js';

describe('operations shared helpers', () => {
  it('computes exact purchase order line and order totals', () => {
    const result = computePurchaseOrderTotals([
      { quantity: '3', unitCost: '100.55', taxRate: '18' },
      { quantity: '2.5', unitCost: '40.00', taxRate: '0' },
    ]);
    expect(result.lines[0]).toEqual({
      netAmount: '301.65',
      taxAmount: '54.30',
      totalAmount: '355.95',
    });
    expect(result.lines[1]).toEqual({
      netAmount: '100.00',
      taxAmount: '0.00',
      totalAmount: '100.00',
    });
    expect(result.subtotal).toBe('401.65');
    expect(result.taxTotal).toBe('54.30');
    expect(result.grandTotal).toBe('455.95');
  });

  it('rejects zero stock adjustment and empty PO lines', () => {
    expect(
      stockAdjustSchema.safeParse({
        productId: crypto.randomUUID(),
        quantityDelta: '0',
        notes: 'test',
      }).success,
    ).toBe(false);
    expect(poCreateSchema.safeParse({ vendorId: crypto.randomUUID(), lines: [] }).success).toBe(
      false,
    );
  });

  it('trims and upper-cases serial numbers and needs the PO version on a receipt', () => {
    const line = {
      purchaseOrderLineId: crypto.randomUUID(),
      quantity: '1',
      serialNumbers: [' sn-a1 '],
    };
    const ok = grCreateSchema.parse({ version: 3, receivedDate: '2026-12-01', lines: [line] });
    expect(ok.lines[0].serialNumbers).toEqual(['SN-A1']);
    expect(grCreateSchema.safeParse({ receivedDate: '2026-12-01', lines: [line] }).success).toBe(
      false,
    );
    expect(
      grCreateSchema.safeParse({
        version: 1,
        receivedDate: '2026-12-01',
        lines: [{ ...line, serialNumbers: ['  '] }],
      }).success,
    ).toBe(false);
  });

  it('checks exchange rates, approval limits and zero quantities', () => {
    expect(poSubmitSchema.safeParse({ version: 1, baseRate: '278.123456' }).success).toBe(true);
    expect(poSubmitSchema.safeParse({ version: 1, baseRate: '0' }).success).toBe(false);
    expect(poSubmitSchema.safeParse({ version: 1, baseRate: '1.1234567' }).success).toBe(false);
    expect(purchaseSettingsSchema.parse({ version: 0, approvalLimit: null }).approvalLimit).toBe(
      null,
    );
    expect(purchaseSettingsSchema.safeParse({ version: 1, approvalLimit: '-1' }).success).toBe(
      false,
    );
    expect(decIsZero('0.000')).toBe(true);
    expect(decIsZero('0.001')).toBe(false);
  });
});
