import Link from 'next/link';
import { BottomAction, DashboardPreview, WorkflowCards } from '../components/product.jsx';
import { SignupLink } from '../components/shell.jsx';
import { pageMetadata, siteDescription } from '../lib/site.js';

export const metadata = pageMetadata({
  title: 'CRM, operations and accounting for Pakistani SMEs',
  description: siteDescription,
  path: '/',
});

const steps = ['Enquiry', 'Quotation', 'Sales order', 'Delivery', 'Invoice', 'Payment'];

export default function HomePage() {
  return (
    <>
      <section className="hero" itemScope itemType="https://schema.org/SoftwareApplication">
        <meta itemProp="name" content="Salesnergy" />
        <meta itemProp="applicationCategory" content="BusinessApplication" />
        <meta itemProp="operatingSystem" content="Web browser" />
        <div className="wrap hero-inner">
          <div className="hero-copy">
            <p className="eyebrow">
              <span /> Business software for Pakistani SMEs
            </p>
            <h1>
              Run your business
              <br />
              from quote <em>to cash.</em>
            </h1>
            <p className="lead" itemProp="description">
              Connect sales, operations and finance in one workspace. Give every team the same view
              of customers, orders and payments.
            </p>
            <div className="action-row">
              <SignupLink />
              <Link href="/product" className="button button-ghost">
                Explore the product <span aria-hidden="true">→</span>
              </Link>
            </div>
            <p className="hero-note">
              Built for IT resellers, system integrators and growing teams.
            </p>
          </div>
          <DashboardPreview />
        </div>
      </section>
      <div className="process-strip">
        <ol className="wrap" aria-label="The sales workflow">
          {steps.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
      </div>
      <section className="wrap section">
        <div className="section-title">
          <div>
            <p className="eyebrow">
              <span /> The platform
            </p>
            <h2>
              Three teams.
              <br />
              One connected workflow.
            </h2>
          </div>
          <p>
            Move a deal from the first conversation to the final payment without copying the same
            information between tools.
          </p>
        </div>
        <WorkflowCards />
      </section>
      <section className="industry-band">
        <div className="wrap industry-inner">
          <div>
            <p className="eyebrow">
              <span /> Built for your industry
            </p>
            <h2>Designed around the way IT resellers work.</h2>
          </div>
          <div>
            <p>
              Keep multi-brand quotations, vendor purchases, stock, deliveries and receivables in
              view as each order moves through your business.
            </p>
            <Link href="/industries/it-resellers" className="text-link">
              Explore solutions for IT resellers <span aria-hidden="true">→</span>
            </Link>
          </div>
        </div>
      </section>
      <BottomAction />
    </>
  );
}
