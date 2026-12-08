import Image from 'next/image';
import Link from 'next/link';
import { AreaLinks, PageAction } from '../components/editorial.jsx';
import { SignupLink } from '../components/shell.jsx';
import { pageMetadata, siteDescription } from '../lib/site.js';

export const metadata = pageMetadata({
  title: 'CRM, operations and accounting for Pakistani businesses',
  description: siteDescription,
  path: '/',
});

const phases = [
  ['Quote', 'Customer and deal records'],
  ['Order', 'Sales and vendor commitments'],
  ['Deliver', 'Stock, receiving and dispatch'],
  ['Invoice', 'Receivables and accounting'],
];

export default function Home() {
  return (
    <>
      <section className="hero" itemScope itemType="https://schema.org/SoftwareApplication">
        <meta itemProp="name" content="Salesnergy" />
        <meta itemProp="applicationCategory" content="BusinessApplication" />
        <div className="wrap hero-grid">
          <div className="hero-copy">
            <p className="eyebrow">CRM, operations & accounting</p>
            <h1>Sales, inventory and accounts in one system.</h1>
            <p itemProp="description">
              Salesnergy links quotations, purchasing, deliveries and invoices for Pakistani IT
              resellers and businesses that buy from vendors.
            </p>
            <div className="action-row">
              <SignupLink />
              <Link href="/product" className="button button-outline">
                Explore the platform
              </Link>
            </div>
          </div>
          <div className="hero-visual">
            <Image
              src="/workplace.webp"
              alt="People standing beside a boardroom window"
              fill
              sizes="(max-width: 760px) 100vw, 46vw"
              preload
            />
          </div>
        </div>
      </section>
      <section className="workflow" aria-label="Order workflow">
        <ol className="wrap">
          {phases.map(([title, detail]) => (
            <li key={title}>
              <strong>{title}</strong>
              <span>{detail}</span>
            </li>
          ))}
        </ol>
      </section>
      <section className="wrap section">
        <div className="section-heading">
          <div>
            <p className="eyebrow">The platform</p>
            <h2>Follow an order across departments</h2>
          </div>
          <p>
            When an order moves to purchasing or accounts, the information your team already entered
            goes with it.
          </p>
        </div>
        <AreaLinks />
      </section>
      <section className="industry-band">
        <div className="wrap industry-grid">
          <div>
            <p className="eyebrow">IT resellers and system integrators</p>
            <h2>Know what you quoted, bought and delivered.</h2>
          </div>
          <div>
            <p>
              Manage multi-brand quotes, vendor orders, serial numbers and collections with a record
              of how each customer order was fulfilled.
            </p>
            <Link className="text-link" href="/industries/it-resellers">
              Explore the reseller workflow <span aria-hidden="true">→</span>
            </Link>
          </div>
        </div>
      </section>
      <PageAction />
    </>
  );
}
