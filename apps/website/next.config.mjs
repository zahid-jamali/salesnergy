import { fileURLToPath } from 'node:url';
import { marketingOrigin, origin } from './lib/site.js';

if (process.env.SALESNERGY_MARKETING_URL && !marketingOrigin()) {
  throw new Error('SALESNERGY_MARKETING_URL must be an HTTPS origin');
}
if (marketingOrigin() && !origin(process.env.SALESNERGY_COMPANY_URL)?.startsWith('https:')) {
  throw new Error('SALESNERGY_COMPANY_URL must be an HTTPS origin when publishing the site');
}

export default {
  poweredByHeader: false,
  devIndicators: false,
  agentRules: false,
  experimental: { agentUpgrade: false },
  turbopack: { root: fileURLToPath(new URL('../../', import.meta.url)) },
};
