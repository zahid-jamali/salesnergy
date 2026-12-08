import { BottomAction, DashboardPreview, WorkflowCards } from '../../components/product.jsx';
import { SignupLink } from '../../components/shell.jsx';
import { pageMetadata } from '../../lib/site.js';

export const metadata = pageMetadata({
  title: 'Sales CRM, operations and finance software',
  description: 'Manage customers, quotations, stock, invoicing and accounting in Salesnergy.',
  path: '/product',
});

export default function ProductPage() {
  return (
    <>
      <section className="hero sub-hero">
        <div className="wrap hero-inner">
          <div className="hero-copy">
            <p className="eyebrow">
              <span /> Salesnergy platform
            </p>
            <h1>From the first deal to the final payment.</h1>
            <p className="lead">
              Manage your sales pipeline, coordinate fulfilment and keep the books in the same
              workspace.
            </p>
            <SignupLink />
          </div>
          <DashboardPreview />
        </div>
      </section>
      <section className="wrap section">
        <div className="section-title">
          <div>
            <p className="eyebrow">
              <span /> How it works
            </p>
            <h2>One workspace for every team.</h2>
          </div>
          <p>Give each team access to the tools and information they need to do their work.</p>
        </div>
        <WorkflowCards detailed />
      </section>
      <BottomAction />
    </>
  );
}
