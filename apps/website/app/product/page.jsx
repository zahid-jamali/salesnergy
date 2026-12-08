import { AreaLinks, PageAction, PageHeading } from '../../components/editorial.jsx';
import { pageMetadata } from '../../lib/site.js';

export const metadata = pageMetadata({
  title: 'Sales, operations and finance platform',
  description:
    'Manage customer relationships, purchasing, inventory, invoicing and accounts with Salesnergy.',
  path: '/product',
});

export default function Product() {
  return (
    <>
      <PageHeading
        section="Platform overview"
        title="A shared order record for sales, operations and accounts."
        description="Follow an enquiry from the first conversation through quoting, procurement, delivery and collection."
      />
      <section className="wrap section">
        <h2>Explore the platform</h2>
        <AreaLinks />
      </section>
      <PageAction />
    </>
  );
}
