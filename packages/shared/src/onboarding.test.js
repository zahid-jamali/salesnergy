// @ts-check
import { describe, expect, it } from 'vitest';
import {
  WIZARD_STEPS,
  companyBasicsSchema,
  contactAddressesSchema,
  getStepSchema,
  regionalTaxSchema,
} from './onboarding.js';

describe('onboarding wizard schemas', () => {
  it('defines exactly 10 wizard steps', () => {
    expect(WIZARD_STEPS).toHaveLength(10);
    expect(WIZARD_STEPS[0].title).toBe('Company basics');
    expect(WIZARD_STEPS[9].title).toBe('Review and finish');
  });

  it('validates Step 1: Company basics', () => {
    const valid = {
      legalName: 'Apex Systems (Pvt) Ltd',
      businessType: 'Private Limited (Pvt Ltd)',
      industry: 'IT & System Integration',
      companySize: '11-50',
    };
    const res = companyBasicsSchema.safeParse(valid);
    expect(res.success).toBe(true);

    const invalid = { legalName: '' };
    expect(companyBasicsSchema.safeParse(invalid).success).toBe(false);
  });

  it('validates Step 2: Contact and addresses', () => {
    const valid = {
      headOfficeAddress: 'Plot 123, I.I. Chundrigar Road',
      city: 'Karachi',
    };
    const res = contactAddressesSchema.safeParse(valid);
    expect(res.success).toBe(true);
  });

  it('validates Step 3: Regional and tax defaults', () => {
    const valid = {};
    const res = regionalTaxSchema.safeParse(valid);
    expect(res.success).toBe(true);
    if (res.success) {
      expect(res.data.baseCurrency).toBe('PKR');
      expect(res.data.timezone).toBe('Asia/Karachi');
      expect(res.data.fiscalYearStartMonth).toBe(7);
    }
  });

  it('retrieves schema by step number', () => {
    expect(getStepSchema(1)).toBe(companyBasicsSchema);
    expect(() => getStepSchema(11)).toThrow(/Invalid wizard step/);
  });
});
