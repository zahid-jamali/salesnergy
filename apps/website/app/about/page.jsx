import Link from 'next/link';
import { PageHeading, TextSections } from '../../components/editorial.jsx';
import { pageMetadata } from '../../lib/site.js';

export const metadata = pageMetadata({
  title: 'About Salesnergy',
  description:
    'Salesnergy builds business software for Pakistani companies that sell, source and deliver.',
  path: '/about',
});

export default function About() {
  return (
    <>
      <PageHeading
        section="Company"
        title="About Salesnergy"
        description="Business software for Pakistani teams managing sales, operations and accounts."
      />
      <div className="wrap reading-grid">
        <aside>
          <Link className="text-link" href="/contact">
            Contact Salesnergy →
          </Link>
        </aside>
        <TextSections
          sections={[
            [
              'Who it is for',
              'Salesnergy is designed for teams that quote equipment or services, purchase from vendors and track delivery and payment. The first focus is IT resellers and system integrators in Pakistan.',
            ],
            [
              'What we build',
              'We bring customer records, quotations, vendor purchases, delivery notes, invoices and accounting into one workspace. Company administrators can manage which records their teams are allowed to use.',
            ],
          ]}
        />
      </div>
    </>
  );
}
