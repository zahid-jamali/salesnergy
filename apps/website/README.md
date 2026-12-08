# Salesnergy marketing website

The Next.js website renders the product, industry and pricing pages. The pricing page calls the existing Salesnergy API at `GET /api/v1/public/pricing`. Published package names, descriptions, prices, trial days, seats, storage and supported feature flags update on the next request after a platform admin saves them. The website has no database connection or CRM credentials.

## Local development

Run `pnpm dev` from the repository root, then open `http://localhost:5175`. To start only the marketing app, run `pnpm --filter @salesnergy/website dev`. When running it on its own, start the API separately for pricing and open the company portal on port 5173 for signup and login.

| Environment variable | Purpose |
|---|---|
| `SALESNERGY_MARKETING_URL` | Final public HTTPS origin. Set this before building to publish the canonical URLs and sitemap and allow indexing. The local default disables indexing. |
| `SALESNERGY_API_URL` | Server-to-server origin of the existing Express API. Local default is `http://127.0.0.1:4000`. |
| `SALESNERGY_COMPANY_URL` | Origin of the existing company portal. Local default is `http://localhost:5173`. Set it before building so generated pages point to the live portal. |
| `SALESNERGY_SUPPORT_EMAIL` | Verified public mailbox for sales, support and policy requests. Unset shows the existing self-service assistance links. |

Keep these values consistent at build and runtime. Set both HTTPS origins in the shell or deployment environment before running `pnpm --filter @salesnergy/website build` for publication. The local `dev` and `start` scripts can read these settings from the root `.env`. Run `pnpm --filter @salesnergy/website start` to serve a built site.

The pricing page renders on request and forwards no cookies or account credentials to the CRM. Visitors see a temporary-unavailable message if the catalogue cannot be loaded. [Next.js metadata and social images](https://nextjs.org/docs/app/getting-started/metadata-and-og-images)

The Legal Centre links to five policy drafts. Review and approve the operating entity, contact channels, deployment disclosures, commercial terms and effective dates before removing draft labels and linking them to signup acceptance. Drafts remain outside the sitemap and carry `noindex`.

The homepage photograph is by Tjaako Minnema. [Original photograph](https://unsplash.com/photos/a-group-of-people-standing-in-a-room-with-a-large-glass-door-GGOMo4QigM0) · [Unsplash licence](https://unsplash.com/license)
