import { describe, expect, it, vi } from 'vitest';
import { createMailer } from './mailer.js';

const mail = { to: 'a@b.test', subject: 'Reset', text: 'link #token=SECRET' };

describe('console mailer (no SMTP configured)', () => {
  it('prints the body for a local web app', async () => {
    const logger = { info: vi.fn() };
    await createMailer({ WEB_APP_URL: 'http://localhost:5173' }, logger).send(mail);
    expect(JSON.stringify(logger.info.mock.calls)).toContain('SECRET');
  });

  it('never prints the body on a shared server', async () => {
    const logger = { info: vi.fn() };
    await createMailer({ WEB_APP_URL: 'https://staging.example.test' }, logger).send(mail);
    expect(JSON.stringify(logger.info.mock.calls)).not.toContain('SECRET');
    expect(JSON.stringify(logger.info.mock.calls)).toContain('Reset');
  });
});
