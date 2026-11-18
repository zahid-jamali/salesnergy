// Formats an exact decimal amount (string from the API) without turning it into a float.

/**
 * '1234567.5' -> '1,234,567.50'. Unknown input is returned as it came.
 * @param {string | number | null | undefined} value
 */
export function formatAmount(value) {
  const text = String(value ?? '').trim();
  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(text);
  if (!match) return text;
  const [, sign, whole, frac = ''] = match;
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${sign}${grouped}.${frac.padEnd(2, '0')}`;
}
