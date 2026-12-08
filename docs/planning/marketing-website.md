# Salesnergy marketing website

- Build a public Next.js App Router site in `apps/website` with a product overview, role-based workflows, live pricing, and links to existing company sign-in and signup.
- Add a read-only pricing endpoint to the existing billing API. Reuse the public active package query, return explicit public fields, and keep decimal prices as strings. No new database, tables, package flags, or private tenant access.
- Render pricing on the server on each request. Keep product and industry pages indexable with canonical URLs, sitemap, metadata and social previews when the public site origin is configured.
- Test the API against PostgreSQL, DTO filtering and price updates, server-side price rendering, pricing failure and empty states, and desktop and mobile navigation.
- The final public marketing and portal origins are deployment configuration. Start locally on port 5175.

## Enterprise design and site coverage

- Replace the illustrated sales dashboard and promotional layout with editorial photography, straightforward product copy and a shared navigation system.
- Add detailed product pages, company information, security, help, contact and a legal centre. Keep CRM pricing and the account workflows on their existing paths.
- Draft privacy, terms, cookies, billing and acceptable-use pages from documented product behaviour. Keep drafts discoverable from the website and excluded from indexing pending approval of the operator identity, policy contacts and commercial terms.
- Verify desktop and phone layouts, route and footer coverage, draft metadata and live prices.

## Security review

| Area | Verification |
|---|---|
| Public exposure | `apps/api/src/modules/billing/routes.js` applies the existing IP limiter. The route uses the existing active/public package query and returns only approved catalogue fields. |
| Price integrity | Monthly and yearly PKR prices stay decimal strings through the API and website. The website forwards no caller cookies and fetches the catalogue afresh on every price-page request. |
| Publication | The marketing build requires an HTTPS site and company portal origin when indexing is enabled. The local preview disallows crawlers. |

Repository review verdict is safe to merge. The final public origin remains a deployment decision.
