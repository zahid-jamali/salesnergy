// @ts-check
// Deals, pipeline stages and the deal timeline (goal 14). Shared by the API and the web screens.
// Contract: docs/planning/goal-14-plan.md.
import { z } from 'zod';
import { moneyText } from './crm.js';
import { CURRENCIES } from './settings.js';

/** Stages a new company starts with (docs/product/sales-and-quotations.md). */
export const DEFAULT_PIPELINE_STAGES = Object.freeze([
  { name: 'New', kind: 'open', probability: 10 },
  { name: 'Qualified', kind: 'open', probability: 25 },
  { name: 'Requirement/Proposal', kind: 'open', probability: 40 },
  { name: 'Quotation Sent', kind: 'open', probability: 60 },
  { name: 'Negotiation', kind: 'open', probability: 80 },
  { name: 'Won', kind: 'won', probability: 100 },
  { name: 'Lost', kind: 'lost', probability: 0 },
]);

/** Suggestions for where a deal came from (free text is allowed too). */
export const DEAL_SOURCES = Object.freeze([
  'Referral',
  'Existing customer',
  'Website',
  'Phone call',
  'Email',
  'Walk-in',
  'Tender',
  'Exhibition',
  'Social media',
]);

export const STAGE_KINDS = Object.freeze(['open', 'won', 'lost']);
export const USER_ACTIVITY_TYPES = Object.freeze(['note', 'call', 'meeting', 'task']);

/**
 * Turns the setup wizard's stage names into stages: names "Won" and "Lost" become those kinds, missing
 * Won or Lost stages are added, probabilities spread evenly over the open stages.
 * @param {string[] | undefined} names
 * @returns {{ name: string, kind: 'open' | 'won' | 'lost', probability: number }[]}
 */
export function stagesFromNames(names) {
  const clean = [
    ...new Set((names ?? []).map((n) => String(n).trim().slice(0, 60)).filter(Boolean)),
  ];
  if (!clean.length) return DEFAULT_PIPELINE_STAGES.map((s) => ({ ...s }));
  const open = clean.filter((n) => !/^(won|lost)$/i.test(n));
  const openStages = (open.length ? open : ['New']).map((name, i, all) => ({
    name,
    kind: /** @type {const} */ ('open'),
    probability: Math.round(((i + 1) * 90) / (all.length + 1) / 5) * 5 || 5,
  }));
  return [
    ...openStages,
    { name: clean.find((n) => /^won$/i.test(n)) ?? 'Won', kind: 'won', probability: 100 },
    { name: clean.find((n) => /^lost$/i.test(n)) ?? 'Lost', kind: 'lost', probability: 0 },
  ];
}

const optional = (/** @type {number} */ max) =>
  z
    .string()
    .trim()
    .max(max, `Use at most ${max} characters.`)
    .nullish()
    .transform((v) => (v ? v : null));

/** Empty input means "not set". @param {z.ZodType} schema */
const blankIsNull = (schema) =>
  z.preprocess((v) => (v === '' || v === undefined ? null : v), schema.nullable());

const uuid = z.uuid();
const isoDate = z.iso.date({ error: 'Enter a date like 2026-12-31.' });
const probability = z.number().int().min(0).max(100);
const currency = z.enum(/** @type {[string, ...string[]]} */ (CURRENCIES));

// ---- Stages --------------------------------------------------------------------------------------

export const pipelineStagesSchema = z
  .object({
    stages: z
      .array(
        z.object({
          id: uuid.optional(),
          name: z.string().trim().min(1, 'Enter the stage name.').max(60),
          kind: z.enum(['open', 'won', 'lost']),
          probability,
        }),
      )
      .min(3)
      .max(20),
  })
  .superRefine((v, ctx) => {
    const count = (/** @type {string} */ k) => v.stages.filter((s) => s.kind === k).length;
    if (count('won') !== 1 || count('lost') !== 1 || count('open') < 1) {
      ctx.addIssue({
        code: 'custom',
        path: ['stages'],
        message: 'Keep exactly one Won stage, one Lost stage and at least one open stage.',
      });
    }
    const names = v.stages.map((s) => s.name.toLowerCase());
    if (new Set(names).size !== names.length) {
      ctx.addIssue({ code: 'custom', path: ['stages'], message: 'Each stage needs its own name.' });
    }
  });

// ---- Deals ---------------------------------------------------------------------------------------

const dealFields = {
  title: z.string().trim().min(1, 'Enter a title for the deal.').max(200),
  contactId: blankIsNull(uuid),
  value: blankIsNull(moneyText),
  currency: currency.default('PKR'),
  expectedCloseDate: blankIsNull(isoDate),
  probability: probability.optional(),
  source: optional(100),
  notes: optional(4000),
};

export const createDealSchema = z.object({
  ...dealFields,
  customerId: uuid,
  stageId: uuid.optional(),
  ownerId: uuid.optional(),
});

export const updateDealSchema = z
  .object({
    version: z.number().int().min(1),
    title: dealFields.title.optional(),
    contactId: dealFields.contactId.optional(),
    value: dealFields.value.optional(),
    currency: currency.optional(),
    expectedCloseDate: dealFields.expectedCloseDate.optional(),
    probability: probability.optional(),
    source: dealFields.source.optional(),
    notes: dealFields.notes.optional(),
  })
  .refine((v) => Object.keys(v).length > 1, 'Nothing to change.');

export const dealOwnerSchema = z.object({ ownerId: uuid });

export const moveDealStageSchema = z.object({
  stageId: uuid,
  version: z.number().int().min(1),
  lostReason: z.string().trim().min(3, 'Say briefly why the deal was lost.').max(500).optional(),
});

const page = z.coerce.number().int().min(1).max(1000).default(1);
const pageSize = z.coerce.number().int().min(1).max(100).default(25);

export const dealListQuerySchema = z.object({
  search: z.string().trim().max(100).optional(),
  stageId: uuid.optional(),
  ownerId: uuid.optional(),
  customerId: uuid.optional(),
  status: z.enum(['open', 'won', 'lost', 'all']).default('open'),
  page,
  pageSize,
});

export const dealBoardQuerySchema = z.object({
  search: z.string().trim().max(100).optional(),
  ownerId: uuid.optional(),
});

// ---- Timeline ------------------------------------------------------------------------------------

export const createActivitySchema = z
  .object({
    type: z.enum(['note', 'call', 'meeting', 'task']),
    body: z.string().trim().min(1, 'Write something.').max(4000),
    dueAt: blankIsNull(z.iso.datetime({ offset: true })).optional(),
  })
  .refine((v) => v.type === 'task' || !v.dueAt, {
    path: ['dueAt'],
    message: 'Only tasks have a due time.',
  });

export const updateActivitySchema = z.object({ done: z.boolean() });

export const linkDealFileSchema = z.object({ fileId: uuid });
