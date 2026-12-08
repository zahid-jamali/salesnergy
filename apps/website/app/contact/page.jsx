import Link from 'next/link';
import { PageHeading } from '../../components/editorial.jsx';
import { companyUrl, pageMetadata, supportEmail } from '../../lib/site.js';

export const metadata = pageMetadata({
  title: 'Contact Salesnergy',
  description: 'Contact options for product enquiries, account access and billing questions.',
  path: '/contact',
});

export default function Contact() {
  const email = supportEmail();
  return (
    <>
      <PageHeading
        section="Company and support"
        title="Contact Salesnergy"
        description="Find the right contact option for your question."
      />
      <div className="wrap section legal-list">
        {email && (
          <article>
            <h2>Sales, support and policy enquiries</h2>
            <p>Include your company name and a short description of what you need.</p>
            <a className="text-link" href={`mailto:${email}`}>
              {email}
            </a>
          </article>
        )}
        <article>
          <h2>Account access</h2>
          <p>Use the company portal to sign in or recover access to your account.</p>
          <a className="text-link" href={companyUrl('/forgot-password')}>
            Open password recovery →
          </a>
        </article>
        <article>
          <h2>Billing and product help</h2>
          <p>
            For existing workspaces, your company administrator can help with access and billing.
            The help centre has links to common account actions.
          </p>
          <Link className="text-link" href="/help">
            Visit the help centre →
          </Link>
        </article>
      </div>
    </>
  );
}
