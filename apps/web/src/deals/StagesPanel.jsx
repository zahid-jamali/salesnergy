// "Pipeline stages" editor for users with crm.pipeline.manage. Saves the whole list in order.
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, MessageBar, TextField } from '@salesnergy/ui';
import { pipelineStagesSchema } from '@salesnergy/shared';
import { useAuth } from '../auth/AuthContext.jsx';
import { ApiError } from '../lib/api.js';
import { errorMessage } from '../lib/forms.js';
import { SELECT } from '../customers/common.jsx';
import { moveItem, parseProbability, stageIssues } from './helpers.js';

let nextKey = 1;

/** @param {any} s */
function toRow(s) {
  return {
    key: s.id ?? `new-${nextKey++}`,
    id: /** @type {string | undefined} */ (s.id),
    name: String(s.name ?? ''),
    kind: /** @type {'open' | 'won' | 'lost'} */ (s.kind ?? 'open'),
    probability: String(s.probability ?? ''),
    dealCount: Number(s.dealCount ?? 0),
  };
}

/** @param {{ onClose: () => void, words: ReturnType<typeof import('./common.jsx').useDealWords> }} props */
export function StagesPanel({ onClose, words }) {
  const { api, user } = useAuth();
  const stages = useQuery({
    queryKey: ['pipeline-stages-all', user?.id],
    queryFn: () => api.listStages(true).then((/** @type {any} */ r) => r.data ?? []),
  });

  return (
    <section
      aria-labelledby="stages-title"
      className="mb-6 flex flex-col gap-4 border border-line p-4"
    >
      <h2 id="stages-title" className="text-lg font-bold">
        Pipeline stages
      </h2>
      {stages.isPending && <p className="text-ink-secondary">Loading stages…</p>}
      {stages.isError && (
        <MessageBar kind="error">
          {errorMessage(stages.error)}{' '}
          <Button variant="link" onClick={() => stages.refetch()}>
            Try again
          </Button>
        </MessageBar>
      )}
      {stages.isSuccess && (
        <StagesEditor
          initial={/** @type {any[]} */ (stages.data).filter((s) => s.isActive !== false)}
          words={words}
          onClose={onClose}
        />
      )}
    </section>
  );
}

/**
 * @param {{ initial: any[], words: ReturnType<typeof import('./common.jsx').useDealWords>, onClose: () => void }} props
 */
function StagesEditor({ initial, words, onClose }) {
  const { api } = useAuth();
  const queryClient = useQueryClient();
  const [rows, setRows] = useState(() => initial.map(toRow));
  const [rowErrors, setRowErrors] = useState(
    /** @type {Record<number, Record<string, string>>} */ ({}),
  );
  const [problems, setProblems] = useState(/** @type {string[]} */ ([]));
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  const removed = initial.filter((s) => !rows.some((r) => r.id === s.id));

  /** @param {number} i @param {Partial<ReturnType<typeof toRow>>} patch */
  const update = (i, patch) => {
    setSaved(false);
    setRows((list) => list.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  };

  /** @param {number} i @param {number} delta */
  const shift = (i, delta) => {
    setSaved(false);
    setRows((list) => moveItem(list, i, delta));
    setRowErrors({});
  };

  async function save() {
    setProblems([]);
    setSaved(false);
    const body = {
      stages: rows.map((r) => ({
        ...(r.id ? { id: r.id } : {}),
        name: r.name,
        kind: r.kind,
        probability: parseProbability(r.probability),
      })),
    };
    /** @type {Record<number, Record<string, string>>} */
    const perRow = {};
    rows.forEach((r, i) => {
      const p = parseProbability(r.probability);
      if (Number.isNaN(p) || p > 100)
        perRow[i] = { probability: 'Enter a whole number from 0 to 100.' };
    });
    const result = pipelineStagesSchema.safeParse(body);
    const { general, rows: schemaRows } = result.success
      ? { general: [], rows: {} }
      : stageIssues(result.error.issues);
    for (const [i, errs] of Object.entries(schemaRows)) {
      perRow[Number(i)] = { ...errs, ...perRow[Number(i)] };
    }
    setRowErrors(perRow);
    if (!result.success || Object.keys(perRow).length) {
      setProblems(general.length ? general : ['Please fix the stages marked below.']);
      return;
    }
    setBusy(true);
    try {
      const r = /** @type {any} */ (await api.saveStages(result.data.stages));
      if (Array.isArray(r?.data)) setRows(r.data.filter((s) => s.isActive !== false).map(toRow));
      setSaved(true);
      queryClient.invalidateQueries({ queryKey: ['pipeline-stages'] });
      queryClient.invalidateQueries({ queryKey: ['pipeline-stages-all'] });
      queryClient.invalidateQueries({ queryKey: ['deal-board'] });
      queryClient.invalidateQueries({ queryKey: ['deals'] });
    } catch (err) {
      if (err instanceof ApiError && err.code === 'STAGE_IN_USE') {
        setProblems([
          `${err.message} Move the open ${words.dealsLc} to another stage first, then remove it.`,
        ]);
      } else {
        setProblems([errorMessage(err)]);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      noValidate
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <p className="text-ink-secondary">
        Stages run from top to bottom. Keep exactly one Won stage and one Lost stage. Chance is how
        likely a {words.dealLc} in that stage is to be won (0 to 100).
      </p>
      {problems.length > 0 && (
        <MessageBar kind="error">
          {problems.map((p) => (
            <span key={p} className="block">
              {p}
            </span>
          ))}
        </MessageBar>
      )}
      {saved && <MessageBar kind="success">The stages are saved.</MessageBar>}

      <ol className="flex flex-col border-t border-line">
        {rows.map((r, i) => {
          const errs = rowErrors[i] ?? {};
          return (
            <li key={r.key} className="flex flex-col gap-2 border-b border-line py-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-[2fr_1fr_1fr]">
                <TextField
                  label={`Stage ${i + 1} name`}
                  required
                  maxLength={60}
                  value={r.name}
                  onChange={(e) => update(i, { name: e.target.value })}
                  error={errs.name}
                />
                <div>
                  <label htmlFor={`stage-kind-${r.key}`} className="mb-1 block font-bold">
                    Type
                  </label>
                  <select
                    id={`stage-kind-${r.key}`}
                    className={SELECT}
                    value={r.kind}
                    onChange={(e) =>
                      update(i, { kind: /** @type {'open' | 'won' | 'lost'} */ (e.target.value) })
                    }
                  >
                    <option value="open">Open</option>
                    <option value="won">Won</option>
                    <option value="lost">Lost</option>
                  </select>
                  {errs.kind && <p className="text-sm font-bold text-error">{errs.kind}</p>}
                </div>
                <TextField
                  label="Chance (%)"
                  inputMode="numeric"
                  value={r.probability}
                  onChange={(e) => update(i, { probability: e.target.value })}
                  error={errs.probability}
                />
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="secondary"
                  disabled={i === 0}
                  onClick={() => shift(i, -1)}
                  aria-label={`Move ${r.name || `stage ${i + 1}`} up`}
                >
                  Up
                </Button>
                <Button
                  variant="secondary"
                  disabled={i === rows.length - 1}
                  onClick={() => shift(i, 1)}
                  aria-label={`Move ${r.name || `stage ${i + 1}`} down`}
                >
                  Down
                </Button>
                <Button
                  variant="danger"
                  onClick={() => {
                    setSaved(false);
                    setRows((list) => list.filter((_, j) => j !== i));
                    setRowErrors({});
                  }}
                  aria-label={`Remove ${r.name || `stage ${i + 1}`}`}
                >
                  Remove
                </Button>
                {r.dealCount > 0 && (
                  <span className="text-sm text-ink-secondary">
                    {r.dealCount} {r.dealCount === 1 ? words.dealLc : words.dealsLc} here
                  </span>
                )}
              </div>
            </li>
          );
        })}
      </ol>

      <div>
        <Button
          variant="secondary"
          disabled={rows.length >= 20}
          onClick={() => {
            setSaved(false);
            // New open stages go before Won and Lost.
            setRows((list) => {
              const at = list.findIndex((r) => r.kind !== 'open');
              const row = toRow({ name: '', kind: 'open', probability: 50 });
              return at === -1 ? [...list, row] : [...list.slice(0, at), row, ...list.slice(at)];
            });
          }}
        >
          Add stage
        </Button>
      </div>

      {removed.length > 0 && (
        <MessageBar kind="warning">
          These stages will be removed when you save: {removed.map((s) => s.name).join(', ')}.
          Closed {words.dealsLc} keep their history. A stage that still has open {words.dealsLc}{' '}
          cannot be removed.
        </MessageBar>
      )}

      <div className="flex flex-wrap gap-3">
        <Button type="submit" busy={busy} busyText="Saving…">
          Save stages
        </Button>
        <Button variant="secondary" onClick={onClose}>
          Close
        </Button>
      </div>
    </form>
  );
}
