import Link from 'next/link';
import { PageAction, PageHeading, TextSections } from '../../../components/editorial.jsx';
import { pageMetadata } from '../../../lib/site.js';

export const metadata = pageMetadata({
  title: 'Software for IT resellers and system integrators',
  description:
    'Coordinate multi-brand quotes, purchasing, delivery and accounts for IT resale and integration projects.',
  path: '/industries/it-resellers',
});

const steps = [
  [
    'Prepare multi-brand quotes',
    'Record the customer requirements, equipment and services together. Keep revisions with the opportunity.',
  ],
  [
    'Source and fulfil the order',
    'Raise vendor purchase orders, record incoming equipment and follow partial deliveries and serial numbers.',
  ],
  [
    'Invoice and collect',
    'Issue invoices, track what is still owed and keep the accounting records linked to the sales documents.',
  ],
];

export default function Industry() {
  return (
    <>
      <PageHeading
        section="Industries / IT resellers"
        title="Manage equipment and service orders in one place."
        description="Built around the handoffs between sales, procurement, fulfilment and accounts at IT resellers and system integrators."
      />
      <div className="wrap reading-grid">
        <aside>
          <Link href="/product" className="text-link">
            View the platform →
          </Link>
        </aside>
        <TextSections sections={steps} />
      </div>
      <PageAction />
    </>
  );
}
