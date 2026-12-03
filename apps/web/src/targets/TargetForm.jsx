// Inline form to set, change or remove one person's target for the chosen period.
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Button, MessageBar, TextField } from '@salesnergy/ui';
import { setTargetSchema } from '@salesnergy/shared';
import { useAuth } from '../auth/AuthContext.jsx';
import { ApiError } from '../lib/api.js';
import { errorMessage } from '../lib/forms.js';
import { targetIssues } from './helpers.js';

/**
 * @param {{
 *   person: { userId: string, fullName: string, target: any },
 *   period: import('./helpers.js').Period,
 *   currency: string,
 *   onDone: (notice: string) => void,
 *   onCancel: () => void,
 * }} props
 */
export function TargetForm({ person, period, currency, onDone, onCancel }) {
  const { api } = useAuth();
  const queryClient = useQueryClient();
  const target = person.target;
  const [amount, setAmount] = useState(target?.amount ?? '');
  const [notes, setNotes] = useState(target?.notes ?? '');
  const [issues, setIssues] = useState(/** @type {Record<string, string>} */ ({}));

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['targets'] });
    queryClient.invalidateQueries({ queryKey: ['targets-leaderboard'] });
  };
  /** A stale copy (someone else saved first) is reloaded so the next try uses the new version. */
  const onFail = (/** @type {unknown} */ err) => {
    if (err instanceof ApiError && err.status === 409) refresh();
  };

  const save = useMutation({
    mutationFn: (/** @type {any} */ body) => api.setTarget(body),
    onSuccess: () => {
      refresh();
      onDone(`The target for ${person.fullName} is saved.`);
    },
    onError: onFail,
  });
  const remove = useMutation({
    mutationFn: () => api.deleteTarget(target.id),
    onSuccess: () => {
      refresh();
      onDone(`The target for ${person.fullName} is removed.`);
    },
    onError: onFail,
  });

  /** @param {import('react').FormEvent} e */
  const onSubmit = (e) => {
    e.preventDefault();
    const parsed = setTargetSchema.safeParse({
      userId: person.userId,
      periodKind: period.kind,
      periodStart: period.start,
      periodEnd: period.end,
      amount,
      notes,
      ...(target?.version ? { version: target.version } : {}),
    });
    if (!parsed.success) {
      setIssues(targetIssues(parsed.error.issues));
      return;
    }
    setIssues({});
    save.mutate(parsed.data);
  };

  const busy = save.isPending || remove.isPending;
  const failed = save.error ?? remove.error;
  const fieldId = `target-${person.userId}`;

  return (
    <form
      noValidate
      onSubmit={onSubmit}
      className="mt-3 border border-line p-3"
      aria-label={`Target for ${person.fullName}`}
    >
      {failed && (
        <MessageBar kind="error" className="mb-3">
          {errorMessage(failed)}
        </MessageBar>
      )}
      {issues.general && (
        <MessageBar kind="error" className="mb-3">
          {issues.general}
        </MessageBar>
      )}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <TextField
          id={`${fieldId}-amount`}
          label={`Target amount (${currency})`}
          required
          inputMode="decimal"
          autoComplete="off"
          helper="For example 5000000. Net value before tax."
          error={issues.amount}
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
        />
        <div className="flex flex-col gap-1">
          <label htmlFor={`${fieldId}-notes`} className="font-bold">
            Notes
          </label>
          <textarea
            id={`${fieldId}-notes`}
            rows={2}
            maxLength={1000}
            aria-invalid={issues.notes ? true : undefined}
            className="border border-line bg-page px-2 py-2 text-base text-ink"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
          />
          {issues.notes && <p className="text-sm font-bold text-error">{issues.notes}</p>}
        </div>
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button type="submit" disabled={busy}>
          {save.isPending ? 'Saving…' : 'Save target'}
        </Button>
        <Button type="button" variant="secondary" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
        {target?.id && (
          <Button
            type="button"
            variant="danger"
            className="sm:ms-auto"
            disabled={busy}
            onClick={() =>
              window.confirm(`Remove the target for ${person.fullName} for this period?`) &&
              remove.mutate()
            }
          >
            {remove.isPending ? 'Removing…' : 'Remove target'}
          </Button>
        )}
      </div>
    </form>
  );
}
