export const siteName = 'Salesnergy';
export const tagline = 'Sales, operations and finance in one workspace';
export const siteDescription =
  'Salesnergy connects CRM, quotations, inventory, invoicing and accounting for Pakistani SMEs, IT resellers and system integrators.';

export function origin(value, fallback) {
  try {
    const url = new URL(value || fallback);
    if (
      ['http:', 'https:'].includes(url.protocol) &&
      !url.username &&
      !url.password &&
      url.pathname === '/' &&
      !url.search &&
      !url.hash
    ) {
      return url.origin;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export function marketingOrigin() {
  const base = origin(process.env.SALESNERGY_MARKETING_URL);
  return base?.startsWith('https:') ? base : undefined;
}

export function companyUrl(path) {
  const configured = origin(process.env.SALESNERGY_COMPANY_URL, 'http://localhost:5173');
  return new URL(path, configured || 'http://localhost:5173').href;
}

export function supportEmail(value = process.env.SALESNERGY_SUPPORT_EMAIL) {
  return /^[a-z0-9._+-]+@[a-z0-9]+(?:[.-][a-z0-9]+)*\.[a-z]{2,}$/i.test(value || '')
    ? value
    : undefined;
}

export function pageMetadata({ title, description, path }) {
  const base = marketingOrigin();
  const url = base ? new URL(path, base).href : undefined;
  const brandedTitle = `${title} | ${siteName}`;
  return {
    title: { absolute: brandedTitle },
    description,
    ...(url ? { alternates: { canonical: url } } : {}),
    openGraph: {
      title: brandedTitle,
      description,
      siteName,
      locale: 'en_PK',
      type: 'website',
      url,
    },
    twitter: { card: 'summary_large_image', title: brandedTitle, description },
  };
}
