// @ts-check
// Goal 18: delivery notes, proof of delivery and returns schemas.
import { z } from 'zod';

export const DELIVERY_NOTE_STATUSES = Object.freeze(['dispatched', 'delivered', 'cancelled']);

export const DELIVERY_NOTE_STATUS_LABELS = Object.freeze({
  dispatched: 'Dispatched',
  delivered: 'Delivered',
  cancelled: 'Cancelled',
});

const uuid = z.uuid();
const isoDate = z.iso.date({ error: 'Enter a date like 2026-12-31.' });
const optionalText = (/** @type {number} */ max) =>
  z
    .string()
    .trim()
    .max(max, `Use at most ${max} characters.`)
    .nullish()
    .transform((v) => (v ? v : null));

const qtyText = z
  .string({ error: 'Enter a quantity as text, for example "2".' })
  .trim()
  .refine((v) => /^\d{1,14}(\.\d{1,3})?$/.test(v) && !/^0+(\.0+)?$/.test(v), {
    message: 'Enter a quantity greater than 0.',
  });

/** Serial numbers are matched trimmed and in capital letters. */
const serialList = z
  .array(z.string().trim().toUpperCase().min(1, 'Enter a serial number.').max(120))
  .max(500)
  .optional()
  .default([])
  .refine((list) => new Set(list).size === list.length, {
    message: 'Each serial number can appear once.',
  });

/** True when no value repeats. @param {string[]} values */
const allDifferent = (values) => new Set(values).size === values.length;

/** True when no serial number repeats across all lines. @param {Array<{ serialNumbers: string[] }>} lines */
const serialsDifferentAcrossLines = (lines) => allDifferent(lines.flatMap((l) => l.serialNumbers));

export const dnLineInputSchema = z.object({
  salesOrderLineId: uuid,
  quantity: qtyText,
  serialNumbers: serialList,
});

export const dnCreateSchema = z.object({
  salesOrderId: uuid,
  deliveryDate: isoDate,
  deliveryAddress: optionalText(500),
  driverName: optionalText(120),
  vehicleNo: optionalText(60),
  notes: optionalText(2000),
  lines: z
    .array(dnLineInputSchema)
    .min(1, 'Deliver at least one line.')
    .max(200)
    .refine((lines) => allDifferent(lines.map((l) => l.salesOrderLineId)), {
      message: 'Each sales order line can appear once.',
    })
    .refine(serialsDifferentAcrossLines, { message: 'Each serial number can appear once.' }),
});

export const dnDeliverSchema = z.object({
  version: z.number().int().min(1),
  receiverName: z.string().trim().min(1, 'Enter who received the goods.').max(200),
  receiverPhone: optionalText(30),
  proofNotes: optionalText(1000),
  proofFileId: uuid.nullish().transform((v) => v ?? null),
});

export const dnCancelSchema = z.object({
  version: z.number().int().min(1),
  reason: z.string().trim().min(3, 'Say briefly why.').max(1000),
});

export const dnReturnLineInputSchema = z.object({
  deliveryNoteLineId: uuid,
  quantity: qtyText,
  serialNumbers: serialList,
});

export const dnReturnSchema = z.object({
  returnDate: isoDate,
  reason: z.string().trim().min(3, 'Say why the goods are returned.').max(1000),
  lines: z
    .array(dnReturnLineInputSchema)
    .min(1, 'Return at least one line.')
    .max(200)
    .refine((lines) => allDifferent(lines.map((l) => l.deliveryNoteLineId)), {
      message: 'Each delivered line can appear once.',
    })
    .refine(serialsDifferentAcrossLines, { message: 'Each serial number can appear once.' }),
});

export const dnListQuerySchema = z.object({
  search: z.string().trim().max(100).optional(),
  status: z.enum([...DELIVERY_NOTE_STATUSES, 'all']).default('all'),
  salesOrderId: uuid.optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
