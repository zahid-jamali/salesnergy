import { z } from 'zod';
import { deskEntryKind } from '@salesnergy/shared';

export const kindParams = z.object({ kind: deskEntryKind });
export const entryParams = kindParams.extend({ id: z.uuid() });
export const versionInput = z.object({ version: z.number().int().min(1).max(2147483646) });
export const listQuery = z.object({
  offset: z.coerce.number().int().min(0).max(100000).default(0),
  remindBy: z.iso.date().optional(),
});
