import { Link } from 'react-router';
import { MessageBar, PageHeader } from '@salesnergy/ui';
import { errorMessage } from '../lib/forms.js';
import { useFinanceAccess } from '../finance/common.jsx';
import { financeSections } from '../finance/helpers.js';

/** Finance hub (goal 19): links to the finance sections this person may open. */
export function FinancePage() {
  const access = useFinanceAccess();
  if (access.isPending) return <p className="text-ink-secondary">Loading…</p>;
  const sections = financeSections(access.can);
  return (
    <>
      <PageHeader title="Finance" />
      {access.isError ? (
        <MessageBar kind="error">{errorMessage(access.error)}</MessageBar>
      ) : sections.length === 0 ? (
        <MessageBar kind="info">
          You do not have access to finance. Ask your company manager if you need it.
        </MessageBar>
      ) : (
        <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {sections.map((s) => (
            <li key={s.to} className="border border-line p-4">
              <Link to={s.to} className="text-lg font-bold">
                {s.title}
              </Link>
              <p className="text-ink-secondary">{s.text}</p>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
