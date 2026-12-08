import Link from 'next/link';
import { BottomAction } from '../../../components/product.jsx';
import { SignupLink } from '../../../components/shell.jsx';
import { pageMetadata } from '../../../lib/site.js';

export const metadata = pageMetadata({
  title: 'Business software for IT resellers and system integrators',
  description:
    'Bring IT quotations, vendor purchasing, delivery, inventory, and financial reporting into one Salesnergy workspace.',
  path: '/industries/it-resellers',
});

const steps = [
  [
    'Quote across brands',
    'Build quotations with products and services from the brands you sell. Keep customer details and follow-ups with the deal.',
  ],
  [
    'Coordinate purchasing and delivery',
    'Track vendor orders, goods receipts and customer deliveries against the sales order.',
  ],
  [
    'Follow the money',
    'Invoice completed work, record payments and see outstanding receivables in the same workspace.',
  ],
];

export default function IndustryPage() {
  return (
    <>
      <section className="hero">
        <div className="wrap hero-inner industry-hero">
          <div className="hero-copy">
            <p className="eyebrow">
              <span /> IT resellers & system integrators
            </p>
            <h1>Connect the work behind every IT order.</h1>
            <p className="lead">
              Give sales, procurement and accounts the same record as orders move between customers,
              vendors and your team.
            </p>
            <div className="action-row">
              <SignupLink />
              <Link href="/pricing" className="button button-ghost">
                View pricing <span aria-hidden="true">→</span>
              </Link>
            </div>
          </div>
          <div className="industry-steps">
            {steps.map(([title, description]) => (
              <article key={title}>
                <span aria-hidden="true">→</span>
                <div>
                  <h2>{title}</h2>
                  <p>{description}</p>
                </div>
              </article>
            ))}
          </div>
        </div>
      </section>
      <BottomAction />
    </>
  );
}
