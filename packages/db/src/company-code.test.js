import { describe, expect, it } from 'vitest';
import { COMPANY_CODE_PATTERN, generateCompanyCode, normalizeCompanyCode } from './company-code.js';

describe('generateCompanyCode', () => {
  it('makes 4-character codes without look-alike characters', () => {
    for (let i = 0; i < 500; i += 1) {
      const code = generateCompanyCode();
      expect(code).toMatch(COMPANY_CODE_PATTERN);
      expect(code).not.toMatch(/[01OIL]/);
    }
  });
});

describe('normalizeCompanyCode', () => {
  it('trims and upper-cases', () => {
    expect(normalizeCompanyCode(' ab3k ')).toBe('AB3K');
  });

  it('rejects wrong length, symbols and non-strings', () => {
    expect(normalizeCompanyCode('ABC')).toBeNull();
    expect(normalizeCompanyCode('ABCDE')).toBeNull();
    expect(normalizeCompanyCode("A'--")).toBeNull();
    expect(normalizeCompanyCode(1234)).toBeNull();
  });
});
