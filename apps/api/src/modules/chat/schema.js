import { z } from 'zod';
import { chatSequence } from '@salesnergy/shared';

export const conversationParams = z.object({ id: z.uuid() });
export const historyQuery = z.object({ before: chatSequence.optional() });
export const peopleQuery = z.object({ search: z.string().trim().max(100).default('') });
export const conversationsQuery = z.object({
  offset: z.coerce.number().int().min(0).max(100000).default(0),
});
export const chatReadInput = z.object({ sequence: chatSequence });
