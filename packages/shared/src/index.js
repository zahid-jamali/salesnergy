// @ts-check
// Shared Zod schemas and constants used by both the API and the web apps.

/** Default tenant timezone (docs/rules/database.md). */
export const DEFAULT_TIMEZONE = 'Asia/Karachi';

export * from './auth.js';
export * from './onboarding.js';
export * from './settings.js';
export * from './ui-config.js';
export * from './document-templates.js';
export * from './crm.js';
export * from './deals.js';
export * from './quotation-totals.js';
export * from './quotations.js';
export * from './sales-orders.js';
export * from './operations.js';
export * from './delivery-notes.js';
export * from './accounting.js';
export * from './invoices.js';
export * from './payments.js';
export * from './reporting.js';
export * from './desk-calculator.js';
export * from './desk.js';
export * from './chat.js';
