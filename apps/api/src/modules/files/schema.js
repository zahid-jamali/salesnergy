// @ts-check
import { z } from 'zod';

export const listFilesQuerySchema = z.object({
  module: z.string().trim().max(50).optional(),
  recordId: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

export const fileIdParamSchema = z.object({
  id: z.string().uuid(),
});

export const uploadOptionsSchema = z.object({
  module: z.string().trim().max(50).optional(),
  recordId: z.string().uuid().optional(),
  visibility: z.enum(['company', 'private', 'platform']).default('company'),
});
