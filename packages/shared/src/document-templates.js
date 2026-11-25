// @ts-check
// Company document templates (goal 11): what appears around the lines of a quotation, sales order,
// invoice, delivery note or purchase order. Plain text only; the app shows it as text, never as HTML.
import { z } from 'zod';
import { DOCUMENT_TYPES } from './settings.js';

const text = (max) => z.string().trim().max(max).default('');

export const documentTemplateSchema = z
  .object({
    headerTitle: z.string().trim().min(1, 'Enter a title.').max(60),
    showLogo: z.boolean().default(true),
    showCompanyTaxNumbers: z.boolean().default(true),
    introNote: text(500),
    terms: text(2000),
    bankDetails: text(500),
    footerNote: text(300),
    signatoryName: text(100),
    signatoryTitle: text(100),
    signatureFileId: z.string().uuid().nullable().default(null),
  })
  .strict();

const DEFAULT_TITLES = Object.freeze({
  quotation: 'QUOTATION',
  sales_order: 'SALES ORDER',
  invoice: 'SALES TAX INVOICE',
  delivery_note: 'DELIVERY NOTE',
  purchase_order: 'PURCHASE ORDER',
});

const DEFAULT_TERMS = Object.freeze({
  quotation: 'Prices are valid for 15 days. Delivery 2 to 3 weeks after confirmed order.',
  sales_order: 'Delivery as agreed in the quotation.',
  invoice: 'Payment due within 15 days of invoice date.',
  delivery_note: 'Please check the goods and sign on receipt.',
  purchase_order: 'Please confirm the order and expected delivery date.',
});

/**
 * Starting template for a document type, using what the owner entered in the setup wizard (step 5).
 * @param {string} docType
 * @param {{ headerTitle?: string, footerNote?: string, paymentTerms?: string, bankDetails?: string, signatoryName?: string }} [wizard]
 */
export function defaultDocumentTemplate(docType, wizard = {}) {
  const usesPaymentTerms = docType === 'invoice' || docType === 'quotation';
  return documentTemplateSchema.parse({
    headerTitle: DEFAULT_TITLES[docType] ?? 'DOCUMENT',
    terms: (usesPaymentTerms && wizard.paymentTerms) || DEFAULT_TERMS[docType] || '',
    bankDetails: docType === 'invoice' || docType === 'quotation' ? (wizard.bankDetails ?? '') : '',
    footerNote: wizard.footerNote ?? 'Thank you for your business!',
    signatoryName: wizard.signatoryName ?? 'Authorized Signatory',
  });
}

export const documentTypeSchema = z.enum(
  /** @type {[string, ...string[]]} */ ([...DOCUMENT_TYPES]),
);
