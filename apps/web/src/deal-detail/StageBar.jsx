// The pipeline stages in order with the deal's current stage marked, and moving to another stage.
import { useId, useState } from 'react';
import { Button, MessageBar } from '@salesnergy/ui';
import { moveDealStageSchema } from '@salesnergy/shared';
import { TextArea, zodFieldErrors } from '../customers/common.jsx';

/**
 * @param {{
 *   deal: any,
 *   stages: { id: string, name: string, kind: string, probability: number }[] | undefined,
 *   stagesError: string,
 *   canMove: boolean,
 *   busy: boolean,
 *   dealWord: string,
 *   onMove: (data: { stageId: string, version: number, lostReason?: string }, stageName: string) => void,
 * }} props
 */
export function StageBar({ deal, stages, stagesError, canMove, busy, dealWord, onMove }) {
  const titleId = useId();
  const [lostStage, setLostStage] = useState(
    /** @type {{ id: string, name: string } | null} */ (null),
  );
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState('');

  const list = stages ?? [];
  const currentKnown = list.some((s) => s.id === deal.stageId);
  const lower = dealWord.toLowerCase();

  /** @param {{ id: string, name: string, kind: string }} s */
  function pick(s) {
    if (s.kind === 'lost') {
      setReason('');
      setReasonError('');
      setLostStage(s);
      return;
    }
    if (s.kind === 'won' && !window.confirm(`Mark this ${lower} as won (${s.name})?`)) return;
    onMove({ stageId: s.id, version: deal.version }, s.name);
  }

  function submitLost() {
    if (!lostStage) return;
    const result = moveDealStageSchema.safeParse({
      stageId: lostStage.id,
      version: deal.version,
      lostReason: reason,
    });
    if (!result.success) {
      setReasonError(zodFieldErrors(result).lostReason ?? 'Say briefly why it was lost.');
      return;
    }
    setLostStage(null);
    onMove(result.data, lostStage.name);
  }

  return (
    <section aria-labelledby={titleId} className="mb-6 border-t border-separator pt-4">
      <h2 id={titleId} className="mb-3 text-xl font-bold">
        Stage
      </h2>

      {stagesError && (
        <MessageBar kind="error" className="mb-3">
          The stages could not be loaded. {stagesError}
        </MessageBar>
      )}

      {!currentKnown && (
        <p className="mb-3">
          Current stage: <strong>{deal.stageName}</strong>
        </p>
      )}

      {list.length > 0 && (
        <ol className="flex flex-wrap gap-2">
          {list.map((s, i) => {
            const current = s.id === deal.stageId;
            const label = `${i + 1}. ${s.name}`;
            return (
              <li key={s.id}>
                {current || !canMove ? (
                  <span
                    aria-current={current ? 'step' : undefined}
                    className={`inline-flex min-h-[44px] items-center border px-3 ${
                      current ? 'border-2 border-ink bg-ink font-bold text-page' : 'border-line'
                    }`}
                  >
                    {label}
                    {current && <span className="ms-2">(current)</span>}
                  </span>
                ) : (
                  <Button
                    variant="secondary"
                    disabled={busy}
                    onClick={() => pick(s)}
                    aria-label={`Move to ${s.name}`}
                  >
                    {label}
                  </Button>
                )}
              </li>
            );
          })}
        </ol>
      )}

      {canMove && list.length > 0 && (
        <p className="mt-2 text-sm text-ink-secondary">
          Choose a stage to move this {lower} there.
        </p>
      )}

      {lostStage && (
        <form
          noValidate
          className="mt-4 flex flex-col gap-4 border border-line p-4"
          onSubmit={(e) => {
            e.preventDefault();
            submitLost();
          }}
        >
          <h3 className="text-lg font-bold">Mark as lost</h3>
          <TextArea
            label="Why was it lost?"
            required
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            error={reasonError}
            helper="For example: price too high, customer chose another supplier."
          />
          <div className="flex flex-wrap gap-3">
            <Button type="submit" busy={busy} busyText="Saving…">
              Mark as lost
            </Button>
            <Button type="button" variant="secondary" onClick={() => setLostStage(null)}>
              Cancel
            </Button>
          </div>
        </form>
      )}
    </section>
  );
}
