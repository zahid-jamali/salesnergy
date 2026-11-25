import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LABELS,
  companyUiConfigSchema,
  missingRequiredFields,
  resolveUiConfig,
  roleUiConfigSchema,
  userUiConfigSchema,
} from './ui-config.js';

describe('UI config schemas', () => {
  it('accepts fixed choices and plain words', () => {
    const c = companyUiConfigSchema.parse({
      textSize: 'large',
      labels: { deal: 'Opportunity', customer: 'گاہک' },
      hiddenModules: ['chat', 'chat'],
    });
    expect(c.hiddenModules).toEqual(['chat']);
    expect(c.labels.customer).toBe('گاہک');
  });

  it.each([
    [{ labels: { deal: '<script>alert(1)</script>' } }],
    [{ labels: { deal: 'x;color:red' } }],
    [{ labels: { unknownKey: 'Hi' } }],
    [{ css: 'body{display:none}' }],
    [{ textSize: 'huge' }],
    [{ hiddenModules: ['admin'] }],
    [{ hiddenFields: ['customer.name'] }],
    [{ hiddenFields: ['deal.source'], requiredFields: ['deal.source'] }],
  ])('refuses %j', (input) => {
    expect(companyUiConfigSchema.safeParse(input).success).toBe(false);
  });

  it('keeps roles and users to their own keys', () => {
    expect(roleUiConfigSchema.safeParse({ textSize: 'large' }).success).toBe(false);
    expect(userUiConfigSchema.safeParse({ labels: { deal: 'X' } }).success).toBe(false);
  });
});

describe('resolveUiConfig', () => {
  it('uses defaults when nothing is set', () => {
    expect(resolveUiConfig()).toMatchObject({
      textSize: 'normal',
      density: 'comfortable',
      labels: DEFAULT_LABELS,
      hiddenModules: [],
    });
  });

  it('applies company, then roles, then the user', () => {
    const r = resolveUiConfig({
      company: { textSize: 'large', labels: { deal: 'Opportunity' }, hiddenModules: ['chat'] },
      roles: [{ hiddenModules: ['finance'] }],
      user: { textSize: 'normal', density: 'compact' },
    });
    expect(r).toMatchObject({
      textSize: 'normal',
      density: 'compact',
      hiddenModules: ['finance', 'chat'],
    });
    expect(r.labels.deal).toBe('Opportunity');
    expect(r.labels.customer).toBe('Customer');
  });

  it('with several roles hides only what every role hides, and requires what any role requires', () => {
    const r = resolveUiConfig({
      roles: [
        { hiddenModules: ['finance', 'reports'], requiredFields: ['deal.source'] },
        { hiddenModules: ['finance'] },
      ],
    });
    expect(r.hiddenModules).toEqual(['finance']);
    expect(r.requiredFields).toEqual(['deal.source']);
  });

  it('never requires a hidden field', () => {
    const r = resolveUiConfig({
      company: { hiddenFields: ['deal.source'] },
      roles: [{ requiredFields: ['deal.source'] }],
    });
    expect(r.requiredFields).toEqual([]);
  });
});

describe('missingRequiredFields', () => {
  it('lists empty required fields of one entity', () => {
    const eff = resolveUiConfig({ company: { requiredFields: ['customer.ntn', 'deal.source'] } });
    expect(missingRequiredFields(eff, 'customer', { ntn: '  ' })).toEqual([
      { path: 'ntn', message: 'This field is required by your company.' },
    ]);
    expect(missingRequiredFields(eff, 'customer', { ntn: '1234567-8' })).toEqual([]);
  });
});
