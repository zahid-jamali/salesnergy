import { marketingOrigin } from '../lib/site.js';

export default function robots() {
  const origin = marketingOrigin();
  return origin
    ? { rules: { userAgent: '*', allow: '/' }, sitemap: `${origin}/sitemap.xml` }
    : { rules: { userAgent: '*', disallow: '/' } };
}
