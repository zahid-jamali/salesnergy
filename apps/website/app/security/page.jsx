import Link from 'next/link';
import { PageHeading, TextSections } from '../../components/editorial.jsx';
import { pageMetadata } from '../../lib/site.js';

export const metadata = pageMetadata({
  title: 'Security at Salesnergy',
  description:
    'How Salesnergy separates company workspaces, manages permissions and protects sign-in.',
  path: '/security',
});

export default function Security() {
  return (
    <>
      <PageHeading
        section="Company security"
        title="How Salesnergy protects company records"
        description="Access controls are applied in the application and at the database boundary."
      />
      <div className="wrap reading-grid">
        <aside>
          <Link className="text-link" href="/privacy">
            Read the privacy notice →
          </Link>
        </aside>
        <TextSections
          sections={[
            [
              'Separate company workspaces',
              'PostgreSQL row-level security restricts company records to the workspace in use. The API also checks permissions and record visibility before returning data.',
            ],
            [
              'Roles and platform access',
              'Company administrators assign roles and access for their own teams. Platform accounts are separate and use mandatory two-step verification.',
            ],
            [
              'Private files',
              'Uploaded company files are served through authorised application routes. Access follows the permissions for the relevant workspace and record.',
            ],
            [
              'Reporting a concern',
              'Use the contact options to report suspected unauthorised access. Share a short description and relevant timestamps, and keep credentials and customer data out of the initial message.',
            ],
          ]}
        />
      </div>
    </>
  );
}
