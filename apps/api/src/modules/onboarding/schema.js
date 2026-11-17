// @ts-check
import { z } from 'zod';
import { getStepSchema, WIZARD_STEPS } from '@salesnergy/shared';

export { getStepSchema, WIZARD_STEPS };

export const stepParamSchema = z.object({
  stepNumber: z.coerce.number().int().min(1).max(10),
});
