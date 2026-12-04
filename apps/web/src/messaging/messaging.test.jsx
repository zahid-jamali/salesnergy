import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ChatMessage } from './Conversation.jsx';
import { notificationLink } from '../pages/NotificationsPage.jsx';

const message = {
  author: { name: 'Coworker' },
  createdAt: '2026-12-04T12:00:00Z',
  body: '<img src=example>',
  file: { id: 'example', name: 'Project brief.pdf' },
};

describe('Goal 24 messaging UI', () => {
  it('renders chat content as text and labels an authorised attachment button', () => {
    const html = renderToStaticMarkup(<ChatMessage message={message} own={false} />);
    expect(html).toContain('Coworker');
    expect(html).toContain('&lt;img src=example&gt;');
    expect(html).toContain('Download Project brief.pdf');
    expect(html).not.toContain('<img');
  });

  it('handles an unavailable attachment without offering a download', () => {
    const html = renderToStaticMarkup(
      <ChatMessage message={{ ...message, body: '', file: null }} own />,
    );
    expect(html).toContain('You');
    expect(html).toContain('Attachment unavailable.');
    expect(html).not.toContain('<button');
  });

  it('links to the correct source screen and encodes the conversation id', () => {
    expect(notificationLink({ kind: 'chat', id: 'some?id' })).toBe('/chat?conversation=some%3Fid');
    expect(notificationLink({ kind: 'task' })).toBe('/desk?tool=tasks');
    expect(notificationLink({ kind: 'announcement' })).toBe('/desk?tool=announcements');
  });
});
