import { useState } from 'react';
import { Link, useLocation, useParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, MessageBar, PageHeader } from '@salesnergy/ui';
import { useAuth } from '../auth/AuthContext.jsx';
import { ApiError } from '../lib/api.js';
import { errorMessage } from '../lib/forms.js';
import { ContactForm } from '../customers/ContactForm.jsx';
import { CustomerForm } from '../customers/CustomerForm.jsx';
import {
  SELECT,
  useCrmAccess,
  useFieldRules,
  useOwnerChoices,
  useWords,
} from '../customers/common.jsx';

/** One customer: details, owner, archive/restore and contact people. */
export function CustomerDetailPage() {
  const { id = '' } = useParams();
  const { api } = useAuth();
  const location = useLocation();
  const queryClient = useQueryClient();
  const words = useWords();
  const rules = useFieldRules('customer');
  const access = useCrmAccess();
  const [mode, setMode] = useState(
    /** @type {null | 'edit' | 'owner' | 'new-contact' | { contact: string }} */ (null),
  );
  const [problem, setProblem] = useState('');
  const [notice, setNotice] = useState(
    /** @type {string} */ (/** @type {any} */ (location.state)?.notice ?? ''),
  );
  const [busy, setBusy] = useState(false);
  const [newOwner, setNewOwner] = useState('');

  const canView = access.can('crm.customer.view');
  const canManage = access.can('crm.customer.manage');
  const canAssign = access.can('crm.customer.assign');
  const owners = useOwnerChoices(canAssign && access.can('company.user.view'));

  const detail = useQuery({
    queryKey: ['customer', id],
    queryFn: () => api.getCustomer(id).then((/** @type {any} */ r) => r.data),
    enabled: canView && Boolean(id),
    retry: (count, err) => !(err instanceof ApiError && err.status < 500) && count < 2,
  });

  async function reload() {
    queryClient.invalidateQueries({ queryKey: ['customers'] });
    await detail.refetch();
  }

  /** Runs an action, shows its result, and reloads. @param {() => Promise<unknown>} fn @param {string} done */
  async function run(fn, done) {
    setBusy(true);
    setProblem('');
    setNotice('');
    try {
      await fn();
      setNotice(done);
      setMode(null);
    } catch (err) {
      setProblem(errorMessage(err));
    } finally {
      setBusy(false);
      await reload();
    }
  }

  const back = <Link to="/customers">{words.customers}</Link>;

  if (access.isPending || (canView && detail.isPending)) {
    return <p className="text-ink-secondary">Loading…</p>;
  }
  if (access.isError || !canView) {
    return (
      <>
        <PageHeader title={words.customer} breadcrumb={back} />
        <MessageBar kind={access.isError ? 'error' : 'info'}>
          {access.isError
            ? errorMessage(access.error)
            : `You do not have access to ${words.customersLc}.`}
        </MessageBar>
      </>
    );
  }
  if (detail.isError) {
    const notFound = detail.error instanceof ApiError && detail.error.status === 404;
    return (
      <>
        <PageHeader
          title={notFound ? `${words.customer} not found` : words.customer}
          breadcrumb={back}
        />
        <MessageBar kind={notFound ? 'info' : 'error'} className="mb-4">
          {notFound
            ? `This ${words.customerLc} does not exist or is not shared with you.`
            : errorMessage(detail.error)}
        </MessageBar>
        {notFound ? (
          <Link to="/customers">Back to {words.customersLc}</Link>
        ) : (
          <Button variant="secondary" onClick={() => detail.refetch()}>
            Try again
          </Button>
        )}
      </>
    );
  }

  const c = /** @type {any} */ (detail.data);
  const archived = c.status === 'archived';
  const contacts = /** @type {any[]} */ (c.contacts ?? []);
  const canEdit = canManage && !archived;

  /** @param {any} saved */
  const onSaved = (saved) => {
    setMode(null);
    setProblem('');
    setNotice(`Saved changes for ${saved.name}.`);
    reload();
  };

  const onConflict = () => {
    setMode(null);
    setNotice('');
    setProblem(
      `Someone else changed this ${words.customerLc} while you were editing. We loaded the latest details. Please make your changes again.`,
    );
    reload();
  };

  /** @type {[string, string, string | null][]} label, value, optional-field key */
  const details = [
    ['Phone', c.phone, null],
    ['Email', c.email, null],
    ['City', c.city, null],
    ['Address', c.address, null],
    ['NTN', c.ntn, 'ntn'],
    ['STRN', c.strn, 'strn'],
    ['Website', c.website, 'website'],
    ['Industry', c.industry, 'industry'],
    ['Owner', c.ownerName, null],
    ['Notes', c.notes, null],
  ];

  return (
    <>
      <PageHeader
        title={c.name}
        breadcrumb={back}
        actions={
          canEdit &&
          mode === null && (
            <Button variant="secondary" onClick={() => setMode('edit')}>
              Edit
            </Button>
          )
        }
      />

      {archived && (
        <MessageBar kind="info" className="mb-4">
          This {words.customerLc} is archived. Restore it to make changes.
        </MessageBar>
      )}
      {problem && (
        <MessageBar kind="error" className="mb-4">
          {problem}
        </MessageBar>
      )}
      {notice && (
        <MessageBar kind="success" className="mb-4">
          {notice}
        </MessageBar>
      )}

      {mode === 'edit' ? (
        <CustomerForm
          key={c.version}
          customer={c}
          onSaved={onSaved}
          onCancel={() => setMode(null)}
          onConflict={onConflict}
        />
      ) : (
        <dl className="mb-6 grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-2">
          {details
            .filter(([, , key]) => !key || rules.shown(key))
            .map(([label, value]) => (
              <div key={label} className="min-w-0">
                <dt className="font-bold">{label}</dt>
                <dd className="whitespace-pre-line break-words text-ink-secondary">
                  {value || 'Not set'}
                </dd>
              </div>
            ))}
        </dl>
      )}

      {mode === 'owner' && (
        <form
          noValidate
          className="mb-6 flex flex-col gap-4 border border-line p-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!newOwner) return;
            const name = owners.data?.find((o) => o.id === newOwner)?.name ?? 'the new owner';
            run(() => api.setCustomerOwner(c.id, newOwner), `${c.name} now belongs to ${name}.`);
          }}
        >
          <h2 className="text-lg font-bold">Change owner</h2>
          {owners.isPending && <p className="text-ink-secondary">Loading people…</p>}
          {owners.isError && (
            <MessageBar kind="error">
              The list of people could not be loaded. {errorMessage(owners.error)}
            </MessageBar>
          )}
          {owners.isSuccess && (
            <div>
              <label htmlFor="new-owner" className="mb-1 block font-bold">
                New owner
              </label>
              <select
                id="new-owner"
                className={SELECT}
                value={newOwner}
                onChange={(e) => setNewOwner(e.target.value)}
              >
                <option value="">Choose a person</option>
                {owners.data
                  .filter((o) => o.id !== c.ownerId)
                  .map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.name}
                    </option>
                  ))}
              </select>
            </div>
          )}
          <div className="flex flex-wrap gap-3">
            <Button type="submit" busy={busy} busyText="Saving…" disabled={!newOwner}>
              Save owner
            </Button>
            <Button type="button" variant="secondary" onClick={() => setMode(null)}>
              Cancel
            </Button>
          </div>
        </form>
      )}

      {mode === null && (canManage || canAssign) && (
        <div className="mb-8 flex flex-wrap gap-2">
          {canAssign && !archived && access.can('company.user.view') && (
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => {
                setNewOwner('');
                setMode('owner');
              }}
            >
              Change owner
            </Button>
          )}
          {canManage && !archived && (
            <Button
              variant="danger"
              disabled={busy}
              onClick={() =>
                window.confirm(
                  `Archive ${c.name}? It leaves the active list, but nothing is deleted. You can restore it later.`,
                ) && run(() => api.archiveCustomer(c.id), `${c.name} is archived.`)
              }
            >
              Archive
            </Button>
          )}
          {canManage && archived && (
            <Button
              variant="secondary"
              busy={busy}
              busyText="Restoring…"
              onClick={() =>
                window.confirm(`Restore ${c.name} to the active list?`) &&
                run(() => api.restoreCustomer(c.id), `${c.name} is active again.`)
              }
            >
              Restore
            </Button>
          )}
        </div>
      )}

      <section aria-labelledby="contacts-title" className="border-t border-separator pt-4">
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <h2 id="contacts-title" className="text-xl font-bold">
            {words.contact} people
          </h2>
          {canEdit && mode !== 'new-contact' && (
            <Button variant="secondary" className="ms-auto" onClick={() => setMode('new-contact')}>
              Add {words.contactLc}
            </Button>
          )}
        </div>

        {mode === 'new-contact' && (
          <div className="mb-4">
            <ContactForm
              customerId={c.id}
              onSaved={(msg) => run(async () => {}, msg)}
              onCancel={() => setMode(null)}
            />
          </div>
        )}

        {contacts.length === 0 && mode !== 'new-contact' && (
          <div className="border border-line p-4">
            <p>
              No {words.contactLc} people yet.
              {canEdit && ` Add the person you speak to at ${c.name}.`}
            </p>
          </div>
        )}

        {contacts.length > 0 && (
          <ul className="flex flex-col border-t border-line">
            {contacts.map((p) => (
              <li key={p.id} className="border-b border-line py-3">
                {typeof mode === 'object' && mode?.contact === p.id ? (
                  <ContactForm
                    customerId={c.id}
                    contact={p}
                    onSaved={(msg) => run(async () => {}, msg)}
                    onCancel={() => setMode(null)}
                  />
                ) : (
                  <div className="flex flex-wrap items-start gap-3">
                    <div className="min-w-0 flex-1">
                      <p className="font-bold">
                        {p.fullName}
                        {p.designation && <span className="font-normal"> · {p.designation}</span>}
                      </p>
                      <p className="break-all text-ink-secondary">
                        {[p.phone, p.email].filter(Boolean).join(' · ') || 'No phone or email'}
                      </p>
                      {p.notes && (
                        <p className="whitespace-pre-line break-words text-sm text-ink-secondary">
                          {p.notes}
                        </p>
                      )}
                    </div>
                    {p.isPrimary && (
                      <span className="border border-ink px-2 py-0.5 text-sm">Primary</span>
                    )}
                    {canEdit && (
                      <div className="flex w-full flex-wrap gap-2 sm:w-auto">
                        {!p.isPrimary && (
                          <Button
                            variant="secondary"
                            disabled={busy}
                            onClick={() =>
                              run(
                                () => api.updateContact(c.id, p.id, { isPrimary: true }),
                                `${p.fullName} is now the main ${words.contactLc}.`,
                              )
                            }
                          >
                            Make primary
                          </Button>
                        )}
                        <Button
                          variant="secondary"
                          disabled={busy}
                          onClick={() => setMode({ contact: p.id })}
                        >
                          Edit
                        </Button>
                        <Button
                          variant="danger"
                          disabled={busy}
                          onClick={() =>
                            window.confirm(
                              `Delete ${p.fullName} from ${c.name}? This cannot be undone.`,
                            ) &&
                            run(() => api.deleteContact(c.id, p.id), `${p.fullName} is deleted.`)
                          }
                        >
                          Delete
                        </Button>
                      </div>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
