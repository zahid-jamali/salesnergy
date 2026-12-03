// One quotation section in the editor: title, brand, mode, its lines and its totals (goal 15).
// Lines are stacked cards (one column on a phone, a compact grid on wider screens).
import { useId } from 'react';
import { CURRENCIES } from '@salesnergy/shared';
import { Button, MessageBar, TextField } from '@salesnergy/ui';
import { SELECT } from '../customers/common.jsx';
import { formatAmount } from '../lib/money.js';
import { ProductPicker } from './common.jsx';
import { brandTitle, emptyLine, errorsUnder, moveItem, productToLine } from './helpers.js';

const MODE_WORDS = {
  included: 'Included',
  optional: 'Optional (customer may add it)',
};

/**
 * @typedef {import('./helpers.js').FormSection} FormSection
 * @typedef {import('./helpers.js').FormLine} FormLine
 */

/**
 * @param {{
 *   section: FormSection,
 *   index: number,
 *   count: number,
 *   currency: string,
 *   brands: { id: string, name: string, isActive?: boolean }[],
 *   canCost: boolean,
 *   showModes: boolean,
 *   errors: Record<string, string>,
 *   live: ReturnType<typeof import('./helpers.js').computeLive>,
 *   sectionTotals: { subtotal: string, discount: string, tax: string, total: string, cost: string } | null,
 *   picker: string | null,
 *   setPicker: (target: string | null) => void,
 *   onChange: (fn: (s: FormSection) => FormSection) => void,
 *   onRemove: () => void,
 *   onMove: (delta: number) => void,
 * }} props
 */
export function SectionEditor({
  section,
  index,
  count,
  currency,
  brands,
  canCost,
  showModes,
  errors,
  live,
  sectionTotals,
  picker,
  setPicker,
  onChange,
  onRemove,
  onMove,
}) {
  const id = useId();
  const prefix = `sections.${index}.`;
  const sectionErrors = errorsUnder(errors, prefix);
  const brand = brands.find((b) => b.id === section.brandId);
  const brandChoices = brands.filter((b) => b.isActive !== false || b.id === section.brandId);
  const optional = section.mode === 'optional';

  /** @param {number} li @param {Partial<FormLine>} patch */
  const setLine = (li, patch) =>
    onChange((s) => ({ ...s, lines: s.lines.map((l, i) => (i === li ? { ...l, ...patch } : l)) }));

  /** @param {any} product */
  const pickProduct = (product) => {
    const target = picker;
    setPicker(null);
    const filled = productToLine(product, { canCost, currency });
    onChange((s) => {
      const at = s.lines.findIndex((l) => `line:${l.key}` === target);
      if (at >= 0) {
        // Keep the quantity already typed.
        return {
          ...s,
          lines: s.lines.map((l, i) => (i === at ? { ...l, ...filled, quantity: l.quantity } : l)),
        };
      }
      return { ...s, lines: [...s.lines, { ...emptyLine(currency), ...filled }] };
    });
  };

  return (
    <fieldset className="mb-6 min-w-0 border border-line p-3 sm:p-4">
      <legend className="px-1 text-lg font-bold">
        Section {index + 1}
        {optional && <span className="font-normal"> (optional, not added to the total)</span>}
      </legend>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
        <TextField
          label="Title"
          required
          value={section.title}
          error={sectionErrors.title}
          onChange={(e) => onChange((s) => ({ ...s, title: e.target.value, titleTouched: true }))}
        />
        <div className="flex min-w-0 flex-col gap-1">
          <label htmlFor={`${id}-brand`} className="font-bold">
            Brand
          </label>
          <select
            id={`${id}-brand`}
            className={SELECT}
            value={section.brandId}
            onChange={(e) => {
              const brandId = e.target.value;
              const picked = brands.find((b) => b.id === brandId);
              onChange((s) => ({
                ...s,
                brandId,
                title: picked && !s.titleTouched ? brandTitle(picked.name) : s.title,
              }));
            }}
          >
            <option value="">No brand</option>
            {brandChoices.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
          {sectionErrors.brandId && (
            <p className="text-sm font-bold text-error">{sectionErrors.brandId}</p>
          )}
        </div>
        {showModes && (
          <div className="flex min-w-0 flex-col gap-1">
            <label htmlFor={`${id}-mode`} className="font-bold">
              Counts in the total?
            </label>
            <select
              id={`${id}-mode`}
              className={SELECT}
              value={section.mode}
              onChange={(e) => onChange((s) => ({ ...s, mode: e.target.value }))}
            >
              {Object.entries(MODE_WORDS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
            {sectionErrors.mode && (
              <p className="text-sm font-bold text-error">{sectionErrors.mode}</p>
            )}
          </div>
        )}
      </div>

      <h3 className="mb-2 mt-4 font-bold">Items</h3>
      {section.lines.length === 0 && (
        <p className="mb-2 text-ink-secondary">No items yet. Add an item or pick a product.</p>
      )}
      {sectionErrors.lines && (
        <p className="mb-2 text-sm font-bold text-error">{sectionErrors.lines}</p>
      )}
      <ol className="flex flex-col gap-3">
        {section.lines.map((line, li) => (
          <LineEditor
            key={line.key}
            line={line}
            number={li + 1}
            last={li === section.lines.length - 1}
            canCost={canCost}
            errors={errorsUnder(errors, `${prefix}lines.${li}.`)}
            problem={live.lineProblems[line.key] ?? ''}
            amount={live.lineResults[line.key]?.total ?? null}
            currency={currency}
            pickerOpen={picker === `line:${line.key}`}
            brandId={section.brandId}
            brandName={brand?.name}
            onPickerOpen={() => setPicker(`line:${line.key}`)}
            onPickerClose={() => setPicker(null)}
            onPick={pickProduct}
            onChange={(patch) => setLine(li, patch)}
            onRemove={() => {
              if (line.description.trim() && !window.confirm(`Remove "${line.description}"?`)) {
                return;
              }
              onChange((s) => ({ ...s, lines: s.lines.filter((_, i) => i !== li) }));
            }}
            onMove={(delta) => onChange((s) => ({ ...s, lines: moveItem(s.lines, li, delta) }))}
          />
        ))}
      </ol>

      {picker === `new:${section.key}` ? (
        <ProductPicker
          brandId={section.brandId}
          brandName={brand?.name}
          onPick={pickProduct}
          onCancel={() => setPicker(null)}
        />
      ) : (
        <div className="mt-3 flex flex-wrap gap-2">
          <Button
            variant="secondary"
            onClick={() => onChange((s) => ({ ...s, lines: [...s.lines, emptyLine(currency)] }))}
          >
            Add item
          </Button>
          <Button variant="secondary" onClick={() => setPicker(`new:${section.key}`)}>
            Add from products
          </Button>
        </div>
      )}

      <div className="mt-4 border-t border-separator pt-3">
        <h3 className="font-bold">
          Section {index + 1} totals ({currency})
          {optional && <span className="font-normal"> - Not added to the total</span>}
        </h3>
        {sectionTotals ? (
          <dl className="mt-1 grid grid-cols-2 gap-x-4 sm:grid-cols-4">
            <Amount label="Subtotal" value={sectionTotals.subtotal} />
            <Amount label="Discount" value={sectionTotals.discount} />
            <Amount label="Tax" value={sectionTotals.tax} />
            <Amount label="Total" value={sectionTotals.total} bold />
          </dl>
        ) : (
          <p className="text-ink-secondary">Fix the problems above to see the totals.</p>
        )}
      </div>

      <div className="mt-4 flex flex-wrap gap-2 border-t border-separator pt-3">
        <Button variant="secondary" disabled={index === 0} onClick={() => onMove(-1)}>
          Move section up
        </Button>
        <Button variant="secondary" disabled={index === count - 1} onClick={() => onMove(1)}>
          Move section down
        </Button>
        {count > 1 && (
          <Button variant="danger" className="ms-auto" onClick={onRemove}>
            Remove section
          </Button>
        )}
      </div>
    </fieldset>
  );
}

/** @param {{ label: string, value: string, bold?: boolean }} props */
export function Amount({ label, value, bold = false }) {
  return (
    <div className="min-w-0">
      <dt className="text-sm text-ink-secondary">{label}</dt>
      <dd className={`break-words ${bold ? 'font-bold' : ''}`}>{formatAmount(value)}</dd>
    </div>
  );
}

/**
 * @param {{
 *   line: FormLine, number: number, last: boolean, canCost: boolean,
 *   errors: Record<string, string>, problem: string, amount: string | null, currency: string,
 *   pickerOpen: boolean, brandId: string, brandName?: string,
 *   onPickerOpen: () => void, onPickerClose: () => void, onPick: (product: any) => void,
 *   onChange: (patch: Partial<FormLine>) => void, onRemove: () => void, onMove: (delta: number) => void,
 * }} props
 */
function LineEditor({
  line,
  number,
  last,
  canCost,
  errors,
  problem,
  amount,
  currency,
  pickerOpen,
  brandId,
  brandName,
  onPickerOpen,
  onPickerClose,
  onPick,
  onChange,
  onRemove,
  onMove,
}) {
  const id = useId();
  const decimal = { inputMode: /** @type {const} */ ('decimal'), autoComplete: 'off' };
  return (
    <li className="min-w-0 border border-line p-3" aria-label={`Item ${number}`}>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <span className="font-bold">Item {number}</span>
        <span className="ms-auto font-bold">
          {amount !== null ? `${currency} ${formatAmount(amount)}` : '—'}
        </span>
      </div>

      <TextField
        label="Description"
        required
        value={line.description}
        error={errors.description}
        onChange={(e) => onChange({ description: e.target.value })}
      />
      <div className="mt-2 grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-7">
        <TextField
          label="Quantity"
          required
          {...decimal}
          value={line.quantity}
          error={errors.quantity}
          onChange={(e) => onChange({ quantity: e.target.value })}
        />
        <TextField
          label="Unit"
          value={line.unit}
          error={errors.unit}
          onChange={(e) => onChange({ unit: e.target.value })}
        />
        <TextField
          label="Unit price"
          required
          {...decimal}
          value={line.unitPrice}
          error={errors.unitPrice}
          onChange={(e) => onChange({ unitPrice: e.target.value })}
        />
        <div className="flex min-w-0 flex-col gap-1">
          <label htmlFor={`${id}-cur`} className="font-bold">
            Currency
          </label>
          <select
            id={`${id}-cur`}
            className={SELECT}
            value={line.currency}
            onChange={(e) => onChange({ currency: e.target.value })}
          >
            {CURRENCIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
          {errors.currency && <p className="text-sm font-bold text-error">{errors.currency}</p>}
        </div>
        <TextField
          label="Discount %"
          {...decimal}
          value={line.discountPercent}
          error={errors.discountPercent}
          onChange={(e) => onChange({ discountPercent: e.target.value })}
        />
        <TextField
          label="Tax %"
          {...decimal}
          value={line.taxRate}
          error={errors.taxRate}
          onChange={(e) => onChange({ taxRate: e.target.value })}
        />
        {canCost && (
          <TextField
            label="Cost price"
            {...decimal}
            helper="Each, not shown to the customer."
            value={line.costPrice}
            error={errors.costPrice}
            onChange={(e) => onChange({ costPrice: e.target.value })}
          />
        )}
      </div>

      {problem && (
        <MessageBar kind="warning" className="mt-2">
          {problem}
        </MessageBar>
      )}

      {pickerOpen ? (
        <ProductPicker
          brandId={brandId}
          brandName={brandName}
          onPick={onPick}
          onCancel={onPickerClose}
        />
      ) : (
        <div className="mt-3 flex flex-wrap gap-2">
          <Button variant="secondary" onClick={onPickerOpen}>
            {line.productId ? 'Change product' : 'Pick product'}
          </Button>
          <Button
            variant="secondary"
            disabled={number === 1}
            aria-label={`Move item ${number} up`}
            onClick={() => onMove(-1)}
          >
            Up
          </Button>
          <Button
            variant="secondary"
            disabled={last}
            aria-label={`Move item ${number} down`}
            onClick={() => onMove(1)}
          >
            Down
          </Button>
          <Button variant="danger" className="ms-auto" onClick={onRemove}>
            Remove item
          </Button>
        </div>
      )}
    </li>
  );
}
