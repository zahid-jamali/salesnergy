import { describe, expect, it } from 'vitest';
import { defaultDocumentTemplate, documentTemplateSchema } from './document-templates.js';

describe('document templates', () => {
  it('builds a starting template per document type from the wizard answers', () => {
    const inv = defaultDocumentTemplate('invoice', {
      paymentTerms: 'Pay in 30 days.',
      bankDetails: 'Meezan 0102',
    });
    expect(inv).toMatchObject({
      headerTitle: 'SALES TAX INVOICE',
      terms: 'Pay in 30 days.',
      bankDetails: 'Meezan 0102',
    });
    // Bank details and payment terms do not belong on a delivery note.
    const dn = defaultDocumentTemplate('delivery_note', {
      paymentTerms: 'Pay in 30 days.',
      bankDetails: 'Meezan 0102',
    });
    expect(dn.bankDetails).toBe('');
    expect(dn.terms).toMatch(/sign on receipt/);
  });

  it('refuses unknown keys and over-long text', () => {
    expect(documentTemplateSchema.safeParse({ headerTitle: 'Q', html: '<b>x</b>' }).success).toBe(
      false,
    );
    expect(
      documentTemplateSchema.safeParse({ headerTitle: 'Q', terms: 'x'.repeat(2001) }).success,
    ).toBe(false);
    expect(documentTemplateSchema.safeParse({ headerTitle: '' }).success).toBe(false);
  });
});
