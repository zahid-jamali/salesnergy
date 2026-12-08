import { marketingOrigin } from '../lib/site.js';

export default function sitemap() {
  const origin = marketingOrigin();
  return origin
    ? ['/', '/product', '/industries/it-resellers', '/pricing'].map((path) => ({
        url: new URL(path, origin).href,
      }))
    : [];
}
