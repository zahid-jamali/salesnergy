import Link from 'next/link';
import { PageHeading } from '../../components/editorial.jsx';
import { legalContent } from '../../lib/policies.js';
import { policies } from '../../lib/sections.js';
import { pageMetadata } from '../../lib/site.js';

export const metadata = {
  ...pageMetadata({
    title: 'Legal centre',
    description: 'Terms and policy documents for Salesnergy.',
    path: '/legal',
  }),
  robots: { index: false, follow: true },
};

export default function Legal() {
  return (
    <>
      <PageHeading
        section="Company"
        title="Legal centre"
        description="Account terms and policies for Salesnergy customers."
      />
      <section className="wrap section legal-list" aria-label="Policy documents">
        <p className="document-status">These drafts are available for review before publication.</p>
        {policies.map(([title, href]) => (
          <article key={href}>
            <h2>
              <Link className="text-link" href={href}>
                {title} →
              </Link>
            </h2>
            <p>{legalContent[href.slice(1)].intro}</p>
          </article>
        ))}
      </section>
    </>
  );
}
