import { ApiError } from './api.js';

/**
 * Plain-language message for any error from the API.
 * @param {unknown} err
 */
export function errorMessage(err) {
  if (err instanceof ApiError) return err.message;
  return 'Something went wrong. Please try again.';
}

const COMPANY_CODE_KEY = 'sn.companyCode';

/** The company code is not secret; remembering it saves typing on the next sign-in. */
export function rememberedCompanyCode() {
  try {
    return localStorage.getItem(COMPANY_CODE_KEY) ?? '';
  } catch {
    return '';
  }
}

/** @param {string} code */
export function rememberCompanyCode(code) {
  try {
    localStorage.setItem(COMPANY_CODE_KEY, code.trim().toUpperCase());
  } catch {
    // Storage blocked (private mode): nothing to remember.
  }
}

/**
 * Short, readable device name from a browser user-agent string.
 * @param {string | null | undefined} ua
 */
export function deviceName(ua) {
  if (!ua) return 'Unknown device';
  const browser =
    (/Edg\//.test(ua) && 'Edge') ||
    (/OPR\//.test(ua) && 'Opera') ||
    (/Chrome\//.test(ua) && 'Chrome') ||
    (/Firefox\//.test(ua) && 'Firefox') ||
    (/Safari\//.test(ua) && 'Safari') ||
    'Browser';
  const os =
    (/Windows/.test(ua) && 'Windows') ||
    (/Android/.test(ua) && 'Android') ||
    (/iPhone|iPad/.test(ua) && 'iPhone/iPad') ||
    (/Mac OS X/.test(ua) && 'Mac') ||
    (/Linux/.test(ua) && 'Linux') ||
    '';
  return os ? `${browser} on ${os}` : browser;
}
