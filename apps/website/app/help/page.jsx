import Link from 'next/link';
import { PageHeading } from '../../components/editorial.jsx';
import { companyUrl, pageMetadata } from '../../lib/site.js';

export const metadata = pageMetadata({
  title: 'Salesnergy help centre',
  description: 'Find help with account access, setup and subscription billing.',
  path: '/help',
});

export default function Help() {
  return (
    <>
      <PageHeading
        section="Support"
        title="Help centre"
        description="Find the right place to get started, recover account access or review a subscription."
      />
      <div className="wrap section legal-list">
        <article>
          <h2>Account access</h2>
          <p>
            Use your company code and account details to sign in. If you have forgotten your
            password, use the company portal recovery flow.
          </p>
          <a className="text-link" href={companyUrl('/forgot-password')}>
            Reset your password →
          </a>
        </article>
        <article>
          <h2>Plans and invoices</h2>
          <p>
            The company billing page shows your subscription and invoices. Public pricing shows the
            current catalogue.
          </p>
          <a className="text-link" href={companyUrl('/billing')}>
            Open company billing →
          </a>
        </article>
        <article>
          <h2>Setting up a workspace</h2>
          <p>
            Start with company setup, then add your team and assign permissions for sales,
            operations or finance.
          </p>
          <Link className="text-link" href="/product">
            Explore the platform →
          </Link>
        </article>
        <Link className="text-link" href="/contact">
          More contact options →
        </Link>
      </div>
    </>
  );
}
