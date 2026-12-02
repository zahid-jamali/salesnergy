import { useCallback, useEffect, useRef, useState } from 'react';
import { CURRENCIES } from '@salesnergy/shared';
import { Button, MessageBar, PageHeader, TextField } from '@salesnergy/ui';
import { useAuth } from '../auth/AuthContext.jsx';
import { errorMessage } from '../lib/forms.js';
import { formatAmount } from '../lib/money.js';
import { useUiConfig } from '../ui-config/UiConfigContext.jsx';
import { BrandsPanel } from '../products/BrandsPanel.jsx';
import {
  buildProductPayload,
  emptyProductForm,
  fieldErrors,
  productToForm,
} from '../products/product-form.js';

const SELECT = 'min-h-[44px] w-full border border-line bg-page px-2 text-base text-ink';
const PAGE_SIZE = 25;
const STATUS_OPTIONS = [
  { id: 'active', name: 'Active' },
  { id: 'inactive', name: 'Archived' },
  { id: 'all', name: 'All' },
];

/** @param {{ label: string, id: string, value: string, onChange: (v: string) => void, options: { id: string, name: string }[], empty?: string, error?: string }} p */
function SelectField({ label, id, value, onChange, options, empty, error }) {
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="font-bold">
        {label}
      </label>
      <select
        id={id}
        className={`${SELECT} ${error ? 'border-2 border-error' : ''}`}
        value={value}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        onChange={(e) => onChange(e.target.value)}
      >
        {empty !== undefined && <option value="">{empty}</option>}
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.name}
          </option>
        ))}
      </select>
      {error && (
        <p id={`${id}-error`} className="text-sm font-bold text-error">
          {error}
        </p>
      )}
    </div>
  );
}

/** @param {string | null | undefined} amount @param {string} currency */
const price = (amount, currency) =>
  amount === null || amount === undefined || amount === ''
    ? 'Not set'
    : `${currency} ${formatAmount(amount)}`;

export function ProductsPage() {
  const { api } = useAuth();
  const { config } = useUiConfig();
  const word = config.labels.product ?? 'Product';
  const lower = word.toLowerCase();

  const [access, setAccess] = useState(/** @type {any} */ (null));
  const [accessProblem, setAccessProblem] = useState('');
  const [tab, setTab] = useState(/** @type {'products' | 'brands'} */ ('products'));

  const [brands, setBrands] = useState(/** @type {any[]} */ ([]));
  const [brandsLoading, setBrandsLoading] = useState(true);
  const [brandsProblem, setBrandsProblem] = useState('');

  const [searchText, setSearchText] = useState('');
  const [search, setSearch] = useState('');
  const [brandId, setBrandId] = useState('');
  const [status, setStatus] = useState('active');
  const [page, setPage] = useState(1);

  const [products, setProducts] = useState(/** @type {any[]} */ ([]));
  const [total, setTotal] = useState(0);
  const [listLoading, setListLoading] = useState(true);
  const [listProblem, setListProblem] = useState('');

  const [problem, setProblem] = useState('');
  const [notice, setNotice] = useState('');
  const [mode, setMode] = useState(/** @type {null | 'add' | string} */ (null));
  const [form, setForm] = useState(emptyProductForm);
  const [errors, setErrors] = useState(/** @type {Record<string, string>} */ ({}));
  const [busy, setBusy] = useState(false);
  const requestNo = useRef(0);

  const can = (/** @type {string} */ key) => Boolean(access && key in access.permissions);
  const canView = can('catalog.product.view');
  const canManage = can('catalog.product.manage');
  const canCost = can('catalog.product.cost');

  useEffect(() => {
    api
      .getAccess()
      .then((/** @type {any} */ a) => setAccess(a))
      .catch((/** @type {unknown} */ err) => setAccessProblem(errorMessage(err)));
  }, [api]);

  const loadBrands = useCallback(async () => {
    try {
      const r = await api.listBrands();
      setBrands(r.data);
      setBrandsProblem('');
    } catch (err) {
      setBrandsProblem(errorMessage(err));
    } finally {
      setBrandsLoading(false);
    }
  }, [api]);

  const loadProducts = useCallback(async () => {
    const no = ++requestNo.current;
    setListLoading(true);
    try {
      const r = await api.listProducts({ search, brandId, status, page, pageSize: PAGE_SIZE });
      if (no !== requestNo.current) return;
      setProducts(r.data);
      setTotal(r.page?.total ?? r.data.length);
      setListProblem('');
    } catch (err) {
      if (no === requestNo.current) setListProblem(errorMessage(err));
    } finally {
      if (no === requestNo.current) setListLoading(false);
    }
  }, [api, search, brandId, status, page]);

  useEffect(() => {
    if (canView) loadBrands();
  }, [canView, loadBrands]);

  useEffect(() => {
    if (canView) loadProducts();
  }, [canView, loadProducts]);

  // Wait until typing pauses before searching.
  useEffect(() => {
    const t = setTimeout(() => {
      setSearch(searchText.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [searchText]);

  function clearMessages() {
    setProblem('');
    setNotice('');
  }

  /** Shows a failed save in plain words, on the right field when possible. @param {any} err */
  async function showSaveError(err) {
    if (err?.code === 'SKU_TAKEN') {
      setErrors({ sku: errorMessage(err) });
    } else if (err?.code === 'VALIDATION_FAILED' && Array.isArray(err.details)) {
      setErrors(fieldErrors(err.details));
      setProblem('Please check the highlighted fields.');
    } else if (err?.code === 'VERSION_CONFLICT') {
      setMode(null);
      setProblem(
        `Someone else changed this ${lower} while you were working. We loaded the latest details; please make your change again.`,
      );
      await loadProducts();
    } else {
      setProblem(errorMessage(err));
    }
  }

  function openAdd() {
    clearMessages();
    setErrors({});
    setForm(emptyProductForm);
    setMode('add');
  }

  /** @param {any} p */
  function openEdit(p) {
    clearMessages();
    setErrors({});
    setForm(productToForm(p));
    setMode(p.id);
  }

  /** @param {any} [product] */
  const save = (product) => async (/** @type {React.FormEvent} */ e) => {
    e.preventDefault();
    clearMessages();
    const built = buildProductPayload(form, { canCost, version: product?.version });
    if (!built.ok) {
      setErrors(built.errors);
      return;
    }
    setErrors({});
    setBusy(true);
    try {
      if (product) await api.updateProduct(product.id, built.data);
      else await api.createProduct(built.data);
      setNotice(product ? `Saved changes to ${form.name.trim()}.` : `${form.name.trim()} added.`);
      setMode(null);
      await Promise.all([loadProducts(), loadBrands()]);
    } catch (err) {
      await showSaveError(err);
    } finally {
      setBusy(false);
    }
  };

  /** Archives or restores. @param {any} p @param {boolean} isActive */
  async function setActive(p, isActive) {
    clearMessages();
    setBusy(true);
    try {
      await api.updateProduct(p.id, { version: p.version, isActive });
      setNotice(
        isActive ? `${p.name} is back in use.` : `${p.name} is archived. You can restore it later.`,
      );
    } catch (err) {
      if (err?.code === 'VERSION_CONFLICT') {
        setProblem(
          `Someone else changed ${p.name} just now. We loaded the latest details; please try again.`,
        );
      } else {
        setProblem(errorMessage(err));
      }
    } finally {
      setBusy(false);
      await Promise.all([loadProducts(), loadBrands()]);
    }
  }

  const set = (/** @type {keyof typeof emptyProductForm} */ k) => (/** @type {any} */ e) =>
    setForm((f) => ({ ...f, [k]: e?.target ? e.target.value : e }));

  if (accessProblem) {
    return (
      <>
        <PageHeader title={`${word}s`} />
        <MessageBar kind="error">{accessProblem}</MessageBar>
      </>
    );
  }

  if (!access) return <p className="text-ink-secondary">Loading {lower}s…</p>;

  if (!canView) {
    return (
      <>
        <PageHeader title={`${word}s`} />
        <MessageBar kind="info">
          You do not have access to the {lower} list. Ask your manager if you need it.
        </MessageBar>
      </>
    );
  }

  /** The add or edit form (a plain function, so typing never remounts it). @param {any} [product] */
  const productForm = (product) => {
    const brandOptions = brands
      .filter((b) => b.isActive || b.id === product?.brandId)
      .map((b) => ({ id: b.id, name: b.isActive ? b.name : `${b.name} (not in use)` }));
    const idBase = product ? `p-${product.id}` : 'p-new';
    return (
      <form
        onSubmit={save(product)}
        noValidate
        className="mb-6 flex flex-col gap-4 border border-line p-4"
      >
        <h2 className="text-lg font-bold">{product ? `Edit ${product.name}` : `Add a ${lower}`}</h2>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <TextField
            label="Name"
            required
            value={form.name}
            error={errors.name}
            onChange={set('name')}
          />
          <TextField
            label="SKU / item code (optional)"
            autoComplete="off"
            helper="Your own code for this item. Each code can be used once."
            value={form.sku}
            error={errors.sku}
            onChange={set('sku')}
          />
          <SelectField
            label="Brand"
            id={`${idBase}-brand`}
            value={form.brandId}
            onChange={set('brandId')}
            options={brandOptions}
            empty="No brand"
            error={errors.brandId}
          />
          <TextField
            label="Unit"
            required
            helper="For example pcs, box, licence, hour."
            value={form.unit}
            error={errors.unit}
            onChange={set('unit')}
          />
          <TextField
            label="Sale price"
            required
            inputMode="decimal"
            autoComplete="off"
            helper="For example 1500 or 1500.50."
            value={form.salePrice}
            error={errors.salePrice}
            onChange={set('salePrice')}
          />
          {canCost && (
            <TextField
              label="Cost price (optional)"
              inputMode="decimal"
              autoComplete="off"
              helper="Only people allowed to see costs can see this."
              value={form.costPrice}
              error={errors.costPrice}
              onChange={set('costPrice')}
            />
          )}
          <SelectField
            label="Currency"
            id={`${idBase}-currency`}
            value={form.currency}
            onChange={set('currency')}
            options={CURRENCIES.map((c) => ({ id: c, name: c }))}
            error={errors.currency}
          />
          <TextField
            label="Tax rate % (optional)"
            inputMode="decimal"
            autoComplete="off"
            helper="Leave empty to use the company rate."
            value={form.taxRate}
            error={errors.taxRate}
            onChange={set('taxRate')}
          />
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor={`${idBase}-description`} className="font-bold">
            Description (optional)
          </label>
          <textarea
            id={`${idBase}-description`}
            rows={3}
            className={`border bg-page px-2 py-2 text-base text-ink ${errors.description ? 'border-2 border-error' : 'border-line'}`}
            value={form.description}
            onChange={set('description')}
          />
          {errors.description && (
            <p className="text-sm font-bold text-error">{errors.description}</p>
          )}
        </div>
        <div className="flex flex-wrap gap-3">
          <Button type="submit" busy={busy} busyText="Saving…">
            {product ? 'Save changes' : `Add ${lower}`}
          </Button>
          <Button type="button" variant="secondary" onClick={() => setMode(null)}>
            Cancel
          </Button>
        </div>
      </form>
    );
  };

  const filtered = Boolean(search || brandId || status !== 'active');
  const from = total === 0 ? 0 : (page - 1) * PAGE_SIZE + 1;
  const to = Math.min(page * PAGE_SIZE, total);
  const lastPage = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const tabClass = (/** @type {boolean} */ on) =>
    `min-h-[44px] border px-4 ${on ? 'border-ink bg-ink font-bold text-page' : 'border-line bg-page text-ink'}`;

  return (
    <>
      <PageHeader
        title={`${word}s`}
        actions={
          canManage &&
          tab === 'products' &&
          mode !== 'add' && <Button onClick={openAdd}>Add a {lower}</Button>
        }
      />

      <div role="tablist" aria-label={`${word}s and brands`} className="mb-4 flex flex-wrap gap-2">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'products'}
          className={tabClass(tab === 'products')}
          onClick={() => setTab('products')}
        >
          {word}s
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'brands'}
          className={tabClass(tab === 'brands')}
          onClick={() => {
            setMode(null);
            setTab('brands');
          }}
        >
          Brands
        </button>
      </div>

      {tab === 'brands' ? (
        <BrandsPanel
          api={api}
          brands={brands}
          loading={brandsLoading}
          loadProblem={brandsProblem}
          canManage={canManage}
          productWord={word}
          onChanged={async () => {
            await Promise.all([loadBrands(), loadProducts()]);
          }}
        />
      ) : (
        <>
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

          {mode === 'add' && productForm()}

          <div className="mb-4 grid grid-cols-1 gap-4 sm:grid-cols-3">
            <TextField
              label="Search"
              type="search"
              placeholder="Name, SKU or brand"
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
            />
            <SelectField
              label="Brand"
              id="filter-brand"
              value={brandId}
              onChange={(v) => {
                setBrandId(v);
                setPage(1);
              }}
              options={brands}
              empty="All brands"
            />
            <SelectField
              label="Show"
              id="filter-status"
              value={status}
              onChange={(v) => {
                setStatus(v);
                setPage(1);
              }}
              options={STATUS_OPTIONS}
            />
          </div>

          {listProblem && (
            <MessageBar kind="error" className="mb-4">
              {listProblem}{' '}
              <button type="button" className="underline" onClick={() => loadProducts()}>
                Try again
              </button>
            </MessageBar>
          )}

          {listLoading && products.length === 0 && !listProblem && (
            <p className="text-ink-secondary">Loading {lower}s…</p>
          )}

          {!listLoading && !listProblem && products.length === 0 && (
            <p className="text-ink-secondary">
              {filtered
                ? `No ${lower}s match. Try another search or filter.`
                : canManage
                  ? `No ${lower}s yet. Add your first ${lower}.`
                  : `No ${lower}s yet.`}
            </p>
          )}

          {products.length > 0 && (
            <ul
              className={`flex flex-col border-t border-line ${listLoading ? 'opacity-60' : ''}`}
              aria-busy={listLoading}
            >
              {products.map((p) => (
                <li key={p.id} className="border-b border-line py-3">
                  {mode === p.id ? (
                    productForm(p)
                  ) : (
                    <div className="flex flex-wrap items-start gap-3">
                      <div className="min-w-0 flex-1">
                        <p className="break-words font-bold">{p.name}</p>
                        <p className="break-all text-ink-secondary">
                          {[p.sku && `SKU ${p.sku}`, p.brandName, p.unit]
                            .filter(Boolean)
                            .join(' · ')}
                        </p>
                        <p>
                          Sale price: <strong>{price(p.salePrice, p.currency)}</strong>
                          {canCost && (
                            <span className="text-ink-secondary">
                              {' '}
                              · Cost price: {price(p.costPrice, p.currency)}
                            </span>
                          )}
                        </p>
                        <p className="text-sm text-ink-secondary">
                          Tax:{' '}
                          {p.taxRate === null || p.taxRate === undefined || p.taxRate === ''
                            ? 'company rate'
                            : `${p.taxRate}%`}
                        </p>
                      </div>
                      <span
                        className={`border px-2 py-0.5 text-sm ${p.isActive ? 'border-ink' : 'border-line text-ink-secondary'}`}
                      >
                        {p.isActive ? 'Active' : 'Archived'}
                      </span>
                      {canManage && (
                        <div className="flex w-full flex-wrap gap-2 sm:w-auto">
                          {p.isActive && (
                            <Button variant="secondary" disabled={busy} onClick={() => openEdit(p)}>
                              Edit
                            </Button>
                          )}
                          {p.isActive ? (
                            <Button
                              variant="danger"
                              disabled={busy}
                              onClick={() =>
                                window.confirm(
                                  `Archive ${p.name}? It will not be offered on new quotations. You can restore it later.`,
                                ) && setActive(p, false)
                              }
                            >
                              Archive
                            </Button>
                          ) : (
                            <Button
                              variant="secondary"
                              disabled={busy}
                              onClick={() =>
                                window.confirm(`Restore ${p.name} so it can be used again?`) &&
                                setActive(p, true)
                              }
                            >
                              Restore
                            </Button>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}

          {total > PAGE_SIZE && (
            <nav
              aria-label="Pages"
              className="mt-4 flex flex-wrap items-center justify-between gap-3"
            >
              <p className="text-ink-secondary">
                Showing {from} to {to} of {total}
              </p>
              <div className="flex gap-2">
                <Button
                  variant="secondary"
                  disabled={page <= 1 || listLoading}
                  onClick={() => setPage((n) => n - 1)}
                >
                  Previous
                </Button>
                <Button
                  variant="secondary"
                  disabled={page >= lastPage || listLoading}
                  onClick={() => setPage((n) => n + 1)}
                >
                  Next
                </Button>
              </div>
            </nav>
          )}
        </>
      )}
    </>
  );
}
