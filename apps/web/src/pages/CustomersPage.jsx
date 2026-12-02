import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, MessageBar, PageHeader, TextField } from '@salesnergy/ui';
import { useAuth } from '../auth/AuthContext.jsx';
import { errorMessage } from '../lib/forms.js';
import { CustomerForm } from '../customers/CustomerForm.jsx';
import { useCrmAccess, useOwnerChoices, useWords } from '../customers/common.jsx';

const PAGE_SIZE = 25;

/** Customer list with search, Active/Archived switch, paging and the "Add customer" form. */
export function CustomersPage() {
  const { api } = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const words = useWords();
  const access = useCrmAccess();
  const [typed, setTyped] = useState('');
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState(/** @type {'active' | 'archived'} */ ('active'));
  const [page, setPage] = useState(1);
  const [adding, setAdding] = useState(false);

  // Search after a short pause in typing, starting again from page 1.
  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(typed.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [typed]);

  const canView = access.can('crm.customer.view');
  const canManage = access.can('crm.customer.manage');
  const canAssign = access.can('crm.customer.assign');
  const owners = useOwnerChoices(canAssign && access.can('company.user.view'));

  const list = useQuery({
    queryKey: ['customers', { search, status, page }],
    queryFn: () => api.listCustomers({ search, status, page, pageSize: PAGE_SIZE }),
    enabled: canView,
    placeholderData: keepPreviousData,
  });

  if (access.isPending) return <p className="text-ink-secondary">Loading…</p>;
  if (access.isError) {
    return (
      <>
        <PageHeader title={words.customers} />
        <MessageBar kind="error">{errorMessage(access.error)}</MessageBar>
      </>
    );
  }
  if (!canView) {
    return (
      <>
        <PageHeader title={words.customers} />
        <MessageBar kind="info">You do not have access to the {words.customersLc} list.</MessageBar>
      </>
    );
  }

  const rows = /** @type {any[]} */ (list.data?.data ?? []);
  const total = /** @type {number} */ (list.data?.page?.total ?? 0);
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const first = total === 0 ? 0 : (page - 1) * PAGE_SIZE + 1;
  const last = Math.min(page * PAGE_SIZE, total);

  /** @param {'active' | 'archived'} s */
  const switchTo = (s) => {
    setStatus(s);
    setPage(1);
  };

  /** @param {any} saved */
  const onSaved = (saved) => {
    queryClient.invalidateQueries({ queryKey: ['customers'] });
    navigate(`/customers/${saved.id}`, { state: { notice: `${saved.name} is saved.` } });
  };

  const emptyText = () => {
    if (search)
      return `No ${words.customersLc} match "${search}". Check the spelling or clear the search.`;
    if (status === 'archived') return `No archived ${words.customersLc}.`;
    return canManage
      ? `No ${words.customersLc} yet. Add your first ${words.customerLc}.`
      : `No ${words.customersLc} yet.`;
  };

  return (
    <>
      <PageHeader
        title={words.customers}
        actions={
          canManage &&
          !adding && <Button onClick={() => setAdding(true)}>Add {words.customerLc}</Button>
        }
      />

      {adding && (
        <CustomerForm
          owners={canAssign ? (owners.data ?? null) : null}
          onSaved={onSaved}
          onCancel={() => setAdding(false)}
        />
      )}

      <div className="mb-4 flex flex-wrap items-end gap-3">
        <TextField
          label="Search"
          type="search"
          className="min-w-0 flex-1 basis-60"
          helper="Name, NTN, phone, email or city."
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
        />
        <div role="group" aria-label="Show" className="mb-6 flex">
          {
            /** @type {const} */ (['active', 'archived']).map((s) => (
              <Button
                key={s}
                variant={status === s ? 'primary' : 'secondary'}
                aria-pressed={status === s}
                onClick={() => switchTo(s)}
              >
                {s === 'active' ? 'Active' : 'Archived'}
              </Button>
            ))
          }
        </div>
      </div>

      {list.isError && (
        <MessageBar kind="error" className="mb-4">
          {errorMessage(list.error)}{' '}
          <Button variant="link" onClick={() => list.refetch()}>
            Try again
          </Button>
        </MessageBar>
      )}

      {list.isPending && !list.isError && (
        <p className="text-ink-secondary">Loading {words.customersLc}…</p>
      )}

      {list.isSuccess && rows.length === 0 && (
        <div className="border border-line p-4">
          <p>{emptyText()}</p>
          {canManage && !search && status === 'active' && !adding && (
            <Button className="mt-3" onClick={() => setAdding(true)}>
              Add {words.customerLc}
            </Button>
          )}
        </div>
      )}

      {rows.length > 0 && (
        <>
          <ul
            className="flex flex-col border-t border-line"
            aria-busy={list.isFetching || undefined}
          >
            {rows.map((c) => (
              <li key={c.id} className="border-b border-line py-3">
                <Link to={`/customers/${c.id}`} className="font-bold">
                  {c.name}
                </Link>
                <p className="break-words text-ink-secondary">
                  {[c.city, c.phone].filter(Boolean).join(' · ') || 'No city or phone yet'}
                </p>
                <p className="break-words text-sm text-ink-secondary">
                  {[
                    c.ownerName && `Owner: ${c.ownerName}`,
                    c.primaryContact &&
                      `${words.contact}: ${[c.primaryContact.fullName, c.primaryContact.phone]
                        .filter(Boolean)
                        .join(', ')}`,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              </li>
            ))}
          </ul>
          <nav aria-label="Pages" className="mt-4 flex flex-wrap items-center gap-3">
            <p className="text-ink-secondary">
              Showing {first} to {last} of {total}
            </p>
            {pages > 1 && (
              <div className="ms-auto flex gap-2">
                <Button
                  variant="secondary"
                  disabled={page <= 1 || list.isFetching}
                  onClick={() => setPage((p) => p - 1)}
                >
                  Previous
                </Button>
                <span className="self-center">
                  Page {page} of {pages}
                </span>
                <Button
                  variant="secondary"
                  disabled={page >= pages || list.isFetching}
                  onClick={() => setPage((p) => p + 1)}
                >
                  Next
                </Button>
              </div>
            )}
          </nav>
        </>
      )}
    </>
  );
}
