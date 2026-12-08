import Link from 'next/link';
import { notFound } from 'next/navigation';
import { PageHeading, TextSections } from '../../components/editorial.jsx';
import { legalContent } from '../../lib/policies.js';
import { policies } from '../../lib/sections.js';
import { pageMetadata } from '../../lib/site.js';

export const dynamicParams = false;
export function generateStaticParams() {
  return Object.keys(legalContent).map((policy) => ({ policy }));
}

export async function generateMetadata({ params }) {
  const { policy } = await params;
  if (!Object.hasOwn(legalContent, policy)) notFound();
  const { title, intro } = legalContent[policy];
  return {
    ...pageMetadata({ title, description: intro, path: `/${policy}` }),
    robots: { index: false, follow: true },
  };
}

export default async function PolicyPage({ params }) {
  const { policy } = await params;
  if (!Object.hasOwn(legalContent, policy)) notFound();
  const { title, intro, sections } = legalContent[policy];
  return (
    <>
      <PageHeading section="Legal centre" title={title} description={intro} />
      <div className="wrap reading-grid">
        <aside>
          <nav aria-label="Policies">
            {policies.map(([name, href]) => (
              <Link
                key={href}
                href={href}
                aria-current={href === `/${policy}` ? 'page' : undefined}
              >
                {name}
              </Link>
            ))}
          </nav>
        </aside>
        <div>
          <p className="document-status">
            <strong>Draft for review.</strong> The published agreement and final policy details
            require approval before public launch.
          </p>
          <TextSections sections={sections} />
          <Link className="text-link" href="/contact">
            View contact options →
          </Link>
        </div>
      </div>
    </>
  );
}
