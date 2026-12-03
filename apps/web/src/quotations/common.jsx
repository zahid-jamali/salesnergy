// Small hooks and pickers shared by the quotations list and editor (goal 15).
import { useEffect, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Button, MessageBar, TextField } from '@salesnergy/ui';
import { useAuth } from '../auth/AuthContext.jsx';
import { useUiConfig } from '../ui-config/UiConfigContext.jsx';
import { errorMessage } from '../lib/forms.js';
import { formatAmount } from '../lib/money.js';

/** The company's word for quotation (Settings > UI can rename it, e.g. "Proposal"). */
export function useQuotationWords() {
  const { labels } = useUiConfig().config;
  const quotation = labels.quotation ?? 'Quotation';
  const deal = labels.deal ?? 'Deal';
  const customer = labels.customer ?? 'Customer';
  return {
    quotation,
    quotations: `${quotation}s`,
    quotationLc: quotation.toLowerCase(),
    quotationsLc: `${quotation.toLowerCase()}s`,
    deal,
    dealLc: deal.toLowerCase(),
    customer,
  };
}

/** Text typed into a search box, passed on after a short pause. @param {string} value */
export function useDebounced(value, ms = 300) {
  const [out, setOut] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setOut(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return out;
}

/**
 * Search the catalogue and pick one product.
 * @param {{
 *   brandId?: string, brandName?: string,
 *   onPick: (product: any) => void, onCancel: () => void,
 * }} props
 */
export function ProductPicker({ brandId, brandName, onPick, onCancel }) {
  const { api } = useAuth();
  const [typed, setTyped] = useState('');
  const [onlyBrand, setOnlyBrand] = useState(Boolean(brandId));
  const search = useDebounced(typed.trim());
  const brandFilter = onlyBrand && brandId ? brandId : undefined;
  const products = useQuery({
    queryKey: ['quotation-product-search', search, brandFilter],
    queryFn: () =>
      api.listProducts({ search, brandId: brandFilter, status: 'active', page: 1, pageSize: 10 }),
    placeholderData: keepPreviousData,
  });
  const rows = /** @type {any[]} */ (products.data?.data ?? []);

  return (
    <div className="mt-2 border border-line p-3">
      <TextField
        label="Find a product"
        type="search"
        autoFocus
        helper="Name or code."
        value={typed}
        onChange={(e) => setTyped(e.target.value)}
      />
      {brandId && brandName && (
        <label className="mt-2 flex min-h-[44px] items-center gap-2">
          <input
            type="checkbox"
            checked={onlyBrand}
            onChange={(e) => setOnlyBrand(e.target.checked)}
          />
          Only {brandName} products
        </label>
      )}
      {products.isError && (
        <MessageBar kind="error" className="mt-2">
          {errorMessage(products.error)}
        </MessageBar>
      )}
      {products.isPending && <p className="mt-2 text-ink-secondary">Loading…</p>}
      {!products.isPending && !products.isError && rows.length === 0 && (
        <p className="mt-2 text-ink-secondary">No products match. Try other words.</p>
      )}
      {rows.length > 0 && (
        <ul className="mt-2 border-t border-line" aria-busy={products.isFetching || undefined}>
          {rows.map((p) => (
            <li key={p.id} className="border-b border-line">
              <button
                type="button"
                className="flex min-h-[44px] w-full flex-wrap items-center gap-x-3 px-2 py-1 text-start hover:bg-table-header"
                onClick={() => onPick(p)}
              >
                <span className="min-w-0 break-words font-bold">{p.name}</span>
                <span className="text-ink-secondary">
                  {[p.sku, p.brandName, `${p.currency} ${formatAmount(p.salePrice)}`]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <Button variant="secondary" className="mt-3" onClick={onCancel}>
        Close
      </Button>
    </div>
  );
}

/**
 * Search open deals and pick one.
 * @param {{ dealWord: string, selected: any | null, onSelect: (deal: any | null) => void }} props
 */
export function DealPicker({ dealWord, selected, onSelect }) {
  const { api } = useAuth();
  const [typed, setTyped] = useState('');
  const search = useDebounced(typed.trim());
  const deals = useQuery({
    queryKey: ['quotation-deal-search', search],
    queryFn: () => api.listDeals({ search, status: 'open', page: 1, pageSize: 10 }),
    placeholderData: keepPreviousData,
    enabled: !selected,
  });
  const rows = /** @type {any[]} */ (deals.data?.data ?? []);

  if (selected) {
    return (
      <div className="flex flex-wrap items-center gap-3 border border-line p-3">
        <div className="min-w-0">
          <p className="break-words font-bold">{selected.title}</p>
          {selected.customerName && (
            <p className="break-words text-ink-secondary">{selected.customerName}</p>
          )}
        </div>
        <Button variant="secondary" className="ms-auto" onClick={() => onSelect(null)}>
          Change
        </Button>
      </div>
    );
  }

  return (
    <div>
      <TextField
        label={`Find an open ${dealWord.toLowerCase()}`}
        type="search"
        autoFocus
        helper="Title or customer name."
        value={typed}
        onChange={(e) => setTyped(e.target.value)}
      />
      {deals.isError && (
        <MessageBar kind="error" className="mt-2">
          {errorMessage(deals.error)}
        </MessageBar>
      )}
      {deals.isPending && <p className="mt-2 text-ink-secondary">Loading…</p>}
      {!deals.isPending && !deals.isError && rows.length === 0 && (
        <p className="mt-2 text-ink-secondary">
          No open {dealWord.toLowerCase()}s match. Try other words.
        </p>
      )}
      {rows.length > 0 && (
        <ul className="mt-2 border-t border-line" aria-busy={deals.isFetching || undefined}>
          {rows.map((d) => (
            <li key={d.id} className="border-b border-line">
              <button
                type="button"
                className="flex min-h-[44px] w-full flex-wrap items-center gap-x-3 px-2 py-1 text-start hover:bg-table-header"
                onClick={() => onSelect(d)}
              >
                <span className="min-w-0 break-words font-bold">{d.title}</span>
                <span className="text-ink-secondary">{d.customerName}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
