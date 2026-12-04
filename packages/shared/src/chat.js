import { z } from 'zod';

export const chatFileModule = 'chat_attachment';
export const chatMessageLength = 4000;
export const maximumChannelMembers = 100;
export const chatPeerSchema = z.object({ userId: z.uuid() });
const members = z
  .array(z.uuid())
  .min(1)
  .max(maximumChannelMembers)
  .refine((ids) => new Set(ids).size === ids.length, 'Choose each person once.');
export const newChannelSchema = z.object({ name: z.string().trim().min(1).max(100), members });
export const channelMembersSchema = z.object({
  members,
  version: z.number().int().min(1).max(2147483646),
});
export const chatSequence = z
  .string()
  .regex(/^[1-9]\d{0,18}$/)
  .refine(
    (value) => value.length < 19 || value <= '9223372036854775807',
    'Invalid message number.',
  );
export const sendChatMessageSchema = z
  .object({
    body: z.string().trim().max(chatMessageLength).default(''),
    fileId: z.uuid().nullable().optional(),
    requestId: z.uuid(),
  })
  .refine(({ body, fileId }) => body || fileId, {
    path: ['body'],
    message: 'Write a message or attach a file.',
  });
export const notificationReadSchema = z.object({
  kind: z.enum(['chat', 'task', 'announcement']),
  id: z.uuid(),
  revision: chatSequence,
});
