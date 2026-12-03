import { useState } from 'react';
import { Button } from '@salesnergy/ui';
import { formatAmount } from '../lib/money.js';
import { acceptedGrandTotal } from './status.js';

/**
 * "Customer accepted": tick the optional sections the customer chose; the grand total updates as
 * the boxes are ticked (shared totals engine). The server recomputes and stores the real totals.
 * @param {{ version: any, busy: boolean, word: string,
 *   onConfirm: (selectedSectionIds: string[]) => void, onCancel: () => void }} props
 */
export function AcceptDialog({ version, busy, word, onConfirm, onCancel }) {
  const optional = (version.sections ?? []).filter((/** @type {any} */ s) => s.mode === 'optional');
  const [chosen, setChosen] = useState(/** @type {string[]} */ ([]));
  const total = acceptedGrandTotal(version, chosen);

  return (
    <form
      noValidate
      className="mb-6 flex flex-col gap-4 border border-line p-4"
      onSubmit={(e) => {
        e.preventDefault();
        onConfirm(chosen);
      }}
    >
      <h2 className="text-lg font-bold">Customer accepted</h2>
      {optional.length > 0 ? (
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 font-bold">Which optional items did the customer choose?</legend>
          {optional.map((/** @type {any} */ s, i) => (
            <label key={s.id} className="flex min-h-[44px] items-center gap-3">
              <input
                type="checkbox"
                className="size-5"
                checked={chosen.includes(s.id)}
                onChange={(e) =>
                  setChosen((c) => (e.target.checked ? [...c, s.id] : c.filter((x) => x !== s.id)))
                }
              />
              <span>
                {s.title || `Optional section ${i + 1}`}
                {s.brandName ? ` (${s.brandName})` : ''} — {version.currency}{' '}
                {formatAmount(s.totals?.total)}
              </span>
            </label>
          ))}
          <p className="text-sm text-ink-secondary">
            Items you do not tick are marked as declined.
          </p>
        </fieldset>
      ) : (
        <p>This {word.toLowerCase()} has no optional items.</p>
      )}
      <p className="text-lg" aria-live="polite">
        Grand total:{' '}
        <strong>
          {total === null
            ? 'worked out when you confirm'
            : `${version.currency} ${formatAmount(total)}`}
        </strong>
      </p>
      <p className="text-sm text-ink-secondary">
        After this the {word.toLowerCase()} is final and cannot be changed.
      </p>
      <div className="flex flex-wrap gap-3">
        <Button type="submit" busy={busy} busyText="Saving…">
          Confirm acceptance
        </Button>
        <Button type="button" variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
