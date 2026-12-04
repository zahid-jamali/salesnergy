import { useState } from 'react';
import { calculateDeskValue } from '@salesnergy/shared';
import { Button, MessageBar, TextField } from '@salesnergy/ui';
import { selectClass } from './common.jsx';

const modes = {
  margin: { label: 'Margin', fields: { sellingPrice: 'Selling price', cost: 'Cost' } },
  tax: { label: 'Tax', fields: { subtotal: 'Amount before tax', rate: 'Tax rate (%)' } },
  currency: {
    label: 'Currency',
    fields: { amount: 'Amount', rate: 'Exchange rate (target units per source unit)' },
  },
};
const results = {
  profit: 'Gross profit',
  marginPercent: 'Margin (%)',
  tax: 'Tax amount',
  total: 'Total with tax',
  convertedAmount: 'Converted amount',
};

export function DeskCalculator() {
  const [mode, setMode] = useState('margin');
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  function clear() {
    setResult(null);
    setError('');
  }
  function calculate(event) {
    event.preventDefault();
    clear();
    try {
      setResult(
        calculateDeskValue({ ...Object.fromEntries(new FormData(event.currentTarget)), mode }),
      );
    } catch (err) {
      setError(err.issues?.[0]?.message ?? err.message);
    }
  }
  return (
    <div className="grid max-w-lg gap-3">
      <label className="grid gap-1 font-bold">
        Calculation
        <select
          className={selectClass}
          value={mode}
          onChange={(event) => {
            setMode(event.target.value);
            clear();
          }}
        >
          {Object.entries(modes).map(([key, value]) => (
            <option value={key} key={key}>
              {value.label}
            </option>
          ))}
        </select>
      </label>
      <form key={mode} className="grid gap-3" onChange={clear} onSubmit={calculate}>
        {Object.entries(modes[mode].fields).map(([key, label]) => (
          <TextField
            key={key}
            name={key}
            label={label}
            inputMode="decimal"
            maxLength={29}
            required
          />
        ))}
        <div>
          <Button type="submit">Calculate</Button>
        </div>
      </form>
      {error && <MessageBar kind="error">{error}</MessageBar>}
      <div aria-live="polite">
        {result && (
          <dl className="grid grid-cols-2 gap-2 border border-line p-3">
            {Object.entries(result).map(([key, value]) => (
              <div className="contents" key={key}>
                <dt>{results[key]}</dt>
                <dd className="break-all font-bold tabular-nums">{value}</dd>
              </div>
            ))}
          </dl>
        )}
      </div>
    </div>
  );
}
