import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { Button, MessageBar, PageHeader, TextField } from '@salesnergy/ui';
import { useAuth } from '../auth/AuthContext.jsx';
import { errorMessage } from '../lib/forms.js';

const SELECT = 'min-h-[44px] w-full border border-line bg-page px-2 text-base text-ink';
const STATUS = { active: 'Active', invited: 'Invited', disabled: 'Deactivated' };

/**
 * Same rule as the server, only to decide which fields to show (the server checks again).
 * @param {{ isOwner: boolean, permissions: Record<string, string[] | null> } | null} access
 */
function companyWide(access) {
  if (!access) return false;
  return (
    access.isOwner ||
    Object.values(access.permissions).every((v) => v === null || v.includes('all'))
  );
}

/** @param {{ label: string, id: string, value: string, onChange: (v: string) => void, options: { id: string, name: string }[], empty: string }} p */
function SelectField({ label, id, value, onChange, options, empty }) {
  return (
    <div>
      <label htmlFor={id} className="mb-1 block font-medium text-ink">
        {label}
      </label>
      <select id={id} className={SELECT} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{empty}</option>
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.name}
          </option>
        ))}
      </select>
    </div>
  );
}

const emptyForm = {
  fullName: '',
  email: '',
  phone: '',
  roleId: '',
  reportsToId: '',
  departmentId: '',
};

export function TeamPage() {
  const { api, user } = useAuth();
  const [access, setAccess] = useState(/** @type {any} */ (null));
  const [people, setPeople] = useState(/** @type {any[]} */ ([]));
  const [seats, setSeats] = useState(/** @type {any} */ (null));
  const [roles, setRoles] = useState(/** @type {any[]} */ ([]));
  const [departments, setDepartments] = useState(/** @type {any[]} */ ([]));
  const [loading, setLoading] = useState(true);
  const [problem, setProblem] = useState('');
  const [notice, setNotice] = useState('');
  const [mode, setMode] = useState(/** @type {null | 'invite' | string} */ (null));
  const [form, setForm] = useState(emptyForm);
  const [busy, setBusy] = useState(false);

  const can = (/** @type {string} */ key) => Boolean(access && key in access.permissions);
  const wide = companyWide(access);

  const load = useCallback(async () => {
    try {
      const a = await api.getAccess();
      const { permissions } = a;
      setAccess(a);
      const [u, s, r, h] = await Promise.all([
        'company.user.view' in permissions ? api.getUsers() : { data: [] },
        'company.user.view' in permissions ? api.getSeatUsage() : { data: null },
        'company.role.view' in permissions ? api.getRoles() : { data: [] },
        'company.hierarchy.view' in permissions
          ? api.getHierarchy()
          : { data: { departments: [] } },
      ]);
      setPeople(u.data);
      setSeats(s.data);
      setRoles(r.data.filter((/** @type {any} */ x) => !x.isOwner || a.isOwner));
      setDepartments(h.data.departments);
    } catch (err) {
      setProblem(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    load();
  }, [load]);

  const nameOf = (/** @type {string | null} */ id) => people.find((p) => p.id === id)?.fullName;
  const roleNames = (/** @type {string[]} */ ids) =>
    (ids ?? [])
      .map((id) => roles.find((r) => r.id === id)?.name)
      .filter(Boolean)
      .join(', ');

  /** Runs an action, shows its result, and reloads the list. @param {() => Promise<unknown>} fn @param {string} done */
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
      await load();
    }
  }

  function openInvite() {
    setForm(emptyForm);
    setMode('invite');
  }

  /** @param {any} p */
  function openEdit(p) {
    setForm({
      fullName: p.fullName,
      email: p.email ?? '',
      phone: p.phone ?? '',
      roleId: p.roleIds?.[0] ?? '',
      reportsToId: p.reportsToId ?? '',
      departmentId: p.departmentId ?? '',
    });
    setMode(p.id);
  }

  const set = (/** @type {keyof typeof emptyForm} */ k) => (/** @type {any} */ e) =>
    setForm((f) => ({ ...f, [k]: e?.target ? e.target.value : e }));

  const sendInvite = (/** @type {React.FormEvent} */ e) => {
    e.preventDefault();
    run(
      () =>
        api.inviteUser({
          fullName: form.fullName,
          email: form.email,
          phone: form.phone.trim() || null,
          roleIds: form.roleId ? [form.roleId] : [],
          ...(wide && {
            reportsToId: form.reportsToId || null,
            departmentId: form.departmentId || null,
          }),
        }),
      `Invitation sent to ${form.email.trim().toLowerCase()}.`,
    );
  };

  /** @param {any} p */
  const saveEdit = (p) => (/** @type {React.FormEvent} */ e) => {
    e.preventDefault();
    run(async () => {
      /** @type {Record<string, string | null>} */
      const details = {};
      if (form.fullName !== p.fullName) details.fullName = form.fullName;
      if (form.email.trim().toLowerCase() !== (p.email ?? ''))
        details.email = form.email.trim() || null;
      if (form.phone.trim() !== (p.phone ?? '')) details.phone = form.phone.trim() || null;
      if (Object.keys(details).length) await api.updateUser(p.id, details);
      if (can('company.role.manage') && form.roleId !== (p.roleIds?.[0] ?? '')) {
        await api.setUserRoles(p.id, form.roleId ? [form.roleId] : []);
      }
      if (
        can('company.hierarchy.manage') &&
        (form.reportsToId !== (p.reportsToId ?? '') || form.departmentId !== (p.departmentId ?? ''))
      ) {
        await api.setUserPosition(p.id, {
          reportsToId: form.reportsToId || null,
          departmentId: form.departmentId || null,
        });
      }
    }, `Saved changes for ${form.fullName}.`);
  };

  if (loading) return <p className="text-ink-secondary">Loading your team…</p>;

  if (!can('company.user.view')) {
    return (
      <>
        <PageHeader title="Team" />
        <MessageBar kind="info">You do not have access to the team list.</MessageBar>
      </>
    );
  }

  const canManage = can('company.user.manage');
  const full = seats && seats.availableSeats === 0;

  /** The form for inviting or editing (a plain function, so typing never remounts it). @param {any} [person] */
  const personForm = (person) => {
    const managers = people.filter((x) => x.status === 'active' && x.id !== person?.id);
    const showRole = can('company.role.manage');
    const showPosition = person ? can('company.hierarchy.manage') : wide;
    return (
      <form
        onSubmit={person ? saveEdit(person) : sendInvite}
        noValidate
        className="mb-6 flex flex-col gap-4 border border-line p-4"
      >
        <h2 className="text-lg font-bold">
          {person ? `Edit ${person.fullName}` : 'Invite a person'}
        </h2>
        {!person && (
          <p className="text-ink-secondary">
            They get an email with a link to choose their own password. The link works for 7 days.
          </p>
        )}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <TextField label="Full name" required value={form.fullName} onChange={set('fullName')} />
          <TextField
            label="Email"
            type="email"
            required={!person}
            autoComplete="off"
            value={form.email}
            onChange={set('email')}
          />
          <TextField
            label="Mobile number (optional)"
            type="tel"
            helper="With country code, for example +923001234567."
            value={form.phone}
            onChange={set('phone')}
          />
          {showRole && (
            <SelectField
              label="Role"
              id="person-role"
              value={form.roleId}
              onChange={set('roleId')}
              options={roles}
              empty="No role yet"
            />
          )}
          {showPosition && (
            <>
              <SelectField
                label="Reports to"
                id="person-manager"
                value={form.reportsToId}
                onChange={set('reportsToId')}
                options={managers.map((m) => ({ id: m.id, name: m.fullName }))}
                empty="Nobody"
              />
              <SelectField
                label="Department"
                id="person-department"
                value={form.departmentId}
                onChange={set('departmentId')}
                options={departments}
                empty="No department"
              />
            </>
          )}
        </div>
        {!person && !wide && <p className="text-ink-secondary">This person will report to you.</p>}
        <div className="flex flex-wrap gap-3">
          <Button type="submit" busy={busy} busyText="Saving…">
            {person ? 'Save changes' : 'Send invitation'}
          </Button>
          <Button type="button" variant="secondary" onClick={() => setMode(null)}>
            Cancel
          </Button>
        </div>
      </form>
    );
  };

  return (
    <>
      <PageHeader
        title="Team"
        actions={
          canManage &&
          mode !== 'invite' && (
            <Button onClick={openInvite} disabled={full}>
              Invite a person
            </Button>
          )
        }
      />

      {seats && (
        <p className="mb-4 text-ink-secondary">
          {seats.usedSeats} of {seats.maxUsers} places used (people and open invitations).
        </p>
      )}
      {canManage && full && (
        <MessageBar kind="info" className="mb-4">
          All places in your package are in use. Deactivate someone or{' '}
          <Link to="/billing">upgrade your package</Link> to invite more people.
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

      {mode === 'invite' && personForm()}

      <ul className="flex flex-col border-t border-line">
        {people.map((p) => (
          <li key={p.id} className="border-b border-line py-3">
            {mode === p.id ? (
              personForm(p)
            ) : (
              <div className="flex flex-wrap items-start gap-3">
                <div className="min-w-0 flex-1">
                  <p className="font-bold">
                    {p.fullName}
                    {p.id === user?.id && <span className="font-normal"> (you)</span>}
                  </p>
                  <p className="break-all text-ink-secondary">
                    {[p.email, p.phone].filter(Boolean).join(' · ')}
                  </p>
                  <p className="text-sm text-ink-secondary">
                    {[
                      roleNames(p.roleIds),
                      p.reportsToId && `Reports to ${nameOf(p.reportsToId)}`,
                      departments.find((d) => d.id === p.departmentId)?.name,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                </div>
                <span
                  className={`border px-2 py-0.5 text-sm ${p.status === 'active' ? 'border-ink' : 'border-line text-ink-secondary'}`}
                >
                  {STATUS[/** @type {keyof typeof STATUS} */ (p.status)] ?? p.status}
                </span>
                {canManage && p.id !== user?.id && (
                  <div className="flex w-full flex-wrap gap-2 sm:w-auto">
                    {p.status === 'invited' && (
                      <>
                        <Button
                          variant="secondary"
                          disabled={busy}
                          onClick={() =>
                            run(
                              () => api.resendInvitation(p.id),
                              `Invitation sent again to ${p.email}.`,
                            )
                          }
                        >
                          Send again
                        </Button>
                        <Button
                          variant="danger"
                          disabled={busy}
                          onClick={() =>
                            window.confirm(
                              `Cancel the invitation for ${p.fullName}? Their link will stop working.`,
                            ) && run(() => api.cancelInvitation(p.id), 'Invitation cancelled.')
                          }
                        >
                          Cancel invitation
                        </Button>
                      </>
                    )}
                    {p.status !== 'invited' && (
                      <Button variant="secondary" disabled={busy} onClick={() => openEdit(p)}>
                        Edit
                      </Button>
                    )}
                    {p.status === 'active' && (
                      <Button
                        variant="danger"
                        disabled={busy}
                        onClick={() =>
                          window.confirm(
                            `Deactivate ${p.fullName}? They are signed out at once and can no longer sign in. Their records stay.`,
                          ) &&
                          run(
                            () => api.setUserStatus(p.id, 'disabled'),
                            `${p.fullName} is deactivated.`,
                          )
                        }
                      >
                        Deactivate
                      </Button>
                    )}
                    {p.status === 'disabled' && (
                      <Button
                        variant="secondary"
                        disabled={busy || full}
                        onClick={() =>
                          run(
                            () => api.setUserStatus(p.id, 'active'),
                            `${p.fullName} can sign in again.`,
                          )
                        }
                      >
                        Reactivate
                      </Button>
                    )}
                  </div>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}
