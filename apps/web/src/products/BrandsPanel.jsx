import { useState } from 'react';
import { brandSchema } from '@salesnergy/shared';
import { Button, MessageBar, TextField } from '@salesnergy/ui';
import { errorMessage } from '../lib/forms.js';

/**
 * Brands list: add, rename, deactivate or activate, delete (only when no product uses it).
 * The parent owns the brand list so the product filter and form stay in step.
 * @param {{
 *   api: any,
 *   brands: any[],
 *   loading: boolean,
 *   loadProblem: string,
 *   canManage: boolean,
 *   productWord: string,
 *   onChanged: () => Promise<void>,
 * }} props
 */
export function BrandsPanel({
  api,
  brands,
  loading,
  loadProblem,
  canManage,
  productWord,
  onChanged,
}) {
  const [problem, setProblem] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [editingId, setEditingId] = useState(/** @type {string | null} */ (null));
  const [name, setName] = useState('');
  const [nameError, setNameError] = useState('');
  const word = productWord.toLowerCase();

  /** @param {() => Promise<unknown>} fn @param {string} done @param {boolean} [isForm] */
  async function run(fn, done, isForm = false) {
    setBusy(true);
    setProblem('');
    setNotice('');
    setNameError('');
    try {
      await fn();
      setNotice(done);
      setAdding(false);
      setEditingId(null);
    } catch (err) {
      const message = errorMessage(err);
      if (isForm && (err?.code === 'BRAND_EXISTS' || err?.code === 'VALIDATION_FAILED')) {
        setNameError(message);
      } else {
        setProblem(message);
      }
    } finally {
      setBusy(false);
      await onChanged();
    }
  }

  /** @param {any} [brand] */
  const submit = (brand) => (/** @type {React.FormEvent} */ e) => {
    e.preventDefault();
    const parsed = brandSchema.safeParse({ name });
    if (!parsed.success) {
      setNameError(parsed.error.issues[0]?.message ?? 'Enter the brand name.');
      return;
    }
    const clean = parsed.data.name;
    if (brand) {
      if (clean === brand.name) {
        setEditingId(null);
        return;
      }
      run(() => api.updateBrand(brand.id, { name: clean }), `Renamed to ${clean}.`, true);
    } else {
      run(() => api.createBrand(clean), `Brand ${clean} added.`, true);
    }
  };

  function openAdd() {
    setName('');
    setNameError('');
    setEditingId(null);
    setAdding(true);
  }

  /** @param {any} b */
  function openEdit(b) {
    setName(b.name);
    setNameError('');
    setAdding(false);
    setEditingId(b.id);
  }

  /** Plain function (not a component) so typing never remounts the field. @param {any} [brand] */
  const brandForm = (brand) => (
    <form
      onSubmit={submit(brand)}
      noValidate
      className="mb-4 flex flex-col gap-4 border border-line p-4"
    >
      <h3 className="text-lg font-bold">{brand ? `Rename ${brand.name}` : 'Add a brand'}</h3>
      <TextField
        label="Brand name"
        required
        autoFocus
        value={name}
        error={nameError}
        onChange={(e) => setName(e.target.value)}
      />
      <div className="flex flex-wrap gap-3">
        <Button type="submit" busy={busy} busyText="Saving…">
          {brand ? 'Save name' : 'Add brand'}
        </Button>
        <Button
          type="button"
          variant="secondary"
          onClick={() => {
            setAdding(false);
            setEditingId(null);
          }}
        >
          Cancel
        </Button>
      </div>
    </form>
  );

  return (
    <section aria-labelledby="brands-heading">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h2 id="brands-heading" className="text-xl font-bold">
          Brands
        </h2>
        {canManage && !adding && <Button onClick={openAdd}>Add a brand</Button>}
      </div>

      {(problem || loadProblem) && (
        <MessageBar kind="error" className="mb-4">
          {problem || loadProblem}
        </MessageBar>
      )}
      {notice && (
        <MessageBar kind="success" className="mb-4">
          {notice}
        </MessageBar>
      )}

      {adding && brandForm()}

      {loading && <p className="text-ink-secondary">Loading brands…</p>}

      {!loading && !loadProblem && brands.length === 0 && (
        <p className="text-ink-secondary">
          No brands yet.{' '}
          {canManage
            ? `Add your first brand, then pick it when you add a ${word}.`
            : 'Ask your manager to add brands.'}
        </p>
      )}

      {brands.length > 0 && (
        <ul className="flex flex-col border-t border-line">
          {brands.map((b) => (
            <li key={b.id} className="border-b border-line py-3">
              {editingId === b.id ? (
                brandForm(b)
              ) : (
                <div className="flex flex-wrap items-start gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="break-words font-bold">{b.name}</p>
                    <p className="text-sm text-ink-secondary">
                      {b.productCount === 1 ? `1 ${word}` : `${b.productCount ?? 0} ${word}s`}
                    </p>
                  </div>
                  <span
                    className={`border px-2 py-0.5 text-sm ${b.isActive ? 'border-ink' : 'border-line text-ink-secondary'}`}
                  >
                    {b.isActive ? 'Active' : 'Not in use'}
                  </span>
                  {canManage && (
                    <div className="flex w-full flex-wrap gap-2 sm:w-auto">
                      <Button variant="secondary" disabled={busy} onClick={() => openEdit(b)}>
                        Rename
                      </Button>
                      {b.isActive ? (
                        <Button
                          variant="secondary"
                          disabled={busy}
                          onClick={() =>
                            window.confirm(
                              `Stop using ${b.name}? It will not be offered for new ${word}s. Existing ${word}s keep it.`,
                            ) &&
                            run(
                              () => api.updateBrand(b.id, { isActive: false }),
                              `${b.name} is no longer offered.`,
                            )
                          }
                        >
                          Stop using
                        </Button>
                      ) : (
                        <Button
                          variant="secondary"
                          disabled={busy}
                          onClick={() =>
                            run(
                              () => api.updateBrand(b.id, { isActive: true }),
                              `${b.name} can be used again.`,
                            )
                          }
                        >
                          Use again
                        </Button>
                      )}
                      <Button
                        variant="danger"
                        disabled={busy}
                        onClick={() =>
                          window.confirm(`Delete the brand ${b.name}? This cannot be undone.`) &&
                          run(() => api.deleteBrand(b.id), `Brand ${b.name} deleted.`)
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
  );
}
