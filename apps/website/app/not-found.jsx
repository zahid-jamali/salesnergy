import Link from 'next/link';
import { PageHeading } from '../components/editorial.jsx';

export default function NotFound() {
  return (
    <>
      <PageHeading
        section="Page not found"
        title="We couldn’t find that page."
        description="Check the address or use one of the links below."
      />
      <div className="wrap section action-row">
        <Link className="button button-dark" href="/">
          Return home
        </Link>
        <Link className="button button-outline" href="/help">
          Visit the help centre
        </Link>
      </div>
    </>
  );
}
