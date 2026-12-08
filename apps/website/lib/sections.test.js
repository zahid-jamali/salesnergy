import { describe, expect, it } from 'vitest';
import { legalContent } from './policies.js';
import { areas, indexablePaths, nav, policies, resources } from './sections.js';
import { supportEmail } from './site.js';

describe('public site navigation', () => {
  it('includes all public navigation and product areas in the sitemap inventory', () => {
    expect(indexablePaths).toEqual(
      expect.arrayContaining([
        '/',
        ...[...nav, ...resources].map(([, href]) => href),
        ...Object.keys(areas).map((key) => `/product/${key}`),
      ]),
    );
    expect(new Set(indexablePaths).size).toBe(indexablePaths.length);
  });

  it('links every policy and excludes all drafts from the sitemap inventory', () => {
    expect(policies.map(([, href]) => href.slice(1)).sort()).toEqual(
      Object.keys(legalContent).sort(),
    );
    expect(indexablePaths).not.toContain('/legal');
    for (const [, href] of policies) expect(indexablePaths).not.toContain(href);
  });

  it('accepts a plain support address and rejects mailto parameters or header injections', () => {
    expect(supportEmail('support+test@example.test')).toBe('support+test@example.test');
    for (const address of [
      '',
      'support@example.test?bcc=x',
      'support@example.test\r\nBcc:x',
      'mailto:support@example.test',
    ]) {
      expect(supportEmail(address)).toBeUndefined();
    }
  });
});
