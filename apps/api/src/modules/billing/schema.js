// @ts-check
import { z } from 'zod';

export const packageCodeSchema = z.enum(['free', 'starter', 'growth', 'enterprise']);

export const billingCycleSchema = z.enum(['monthly', 'yearly']);

export const createInvoiceSchema = z.object({
  packageCode: packageCodeSchema,
  billingCycle: billingCycleSchema,
});

export const submitPaymentSchema = z.object({
  // Exact decimal as text, e.g. '4999.00' (never a float).
  amount: z
    .union([z.string(), z.number()])
    .transform((v) => String(v).trim())
    .refine(
      (v) => /^\d{1,10}(\.\d{1,2})?$/.test(v) && /[1-9]/.test(v),
      'Enter the amount you paid, for example 4999.00.',
    ),
  bankName: z.string().trim().min(2, 'Enter bank name.').max(100),
  transactionReference: z.string().trim().min(3, 'Enter transaction reference.').max(100),
  paymentDate: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter date in YYYY-MM-DD format.'),
  payerName: z.string().trim().min(2, 'Enter payer name.').max(100),
  proofFilePath: z.string().trim().optional(),
  notes: z.string().trim().max(500).optional(),
});

export const reviewPaymentSchema = z.object({
  action: z.enum(['approve', 'reject']),
  reason: z.string().trim().max(500).optional(),
});
