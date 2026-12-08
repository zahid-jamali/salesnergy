import { marketingOrigin } from '../lib/site.js';
import { indexablePaths } from '../lib/sections.js';

export default function sitemap() {
  const origin = marketingOrigin();
  return origin
    ? indexablePaths.map((path) => ({
        url: new URL(path, origin).href,
      }))
    : [];
}
