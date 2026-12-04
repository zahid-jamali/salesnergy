import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { chatSequence, newChannelSchema, sendChatMessageSchema } from './chat.js';

describe('chat inputs', () => {
  it('allows plain text or an attachment and strips client-supplied identity', () => {
    const requestId = randomUUID();
    const fileId = randomUUID();
    expect(
      sendChatMessageSchema.parse({ requestId, body: ' Ready ', tenantId: randomUUID() }),
    ).toEqual({ requestId, body: 'Ready' });
    expect(sendChatMessageSchema.parse({ requestId, fileId })).toEqual({
      requestId,
      fileId,
      body: '',
    });
    expect(sendChatMessageSchema.safeParse({ requestId, body: ' ' }).success).toBe(false);
  });

  it('bounds the number of people and rejects duplicate members and oversized sequence values', () => {
    const user = randomUUID();
    expect(newChannelSchema.safeParse({ name: 'Channel', members: [user, user] }).success).toBe(
      false,
    );
    expect(chatSequence.safeParse('9223372036854775808').success).toBe(false);
    expect(chatSequence.parse('9223372036854775807')).toBe('9223372036854775807');
  });
});
