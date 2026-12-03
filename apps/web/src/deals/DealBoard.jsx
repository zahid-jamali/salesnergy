// Board view: one column per stage. Cards move by drag and drop (desktop) or the "Move to" control
// on each card (everywhere, keyboard friendly). The server checks permission and version again.
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, MessageBar, TextField } from '@salesnergy/ui';
import { moveDealStageSchema } from '@salesnergy/shared';
import { useAuth } from '../auth/AuthContext.jsx';
import { ApiError } from '../lib/api.js';
import { errorMessage } from '../lib/forms.js';
import { formatDate } from '../lib/dates.js';
import { SELECT, zodFieldErrors } from '../customers/common.jsx';
import { formatDealValue, formatTotals } from './helpers.js';

/**
 * @param {{
 *   search: string,
 *   ownerId: string,
 *   canManage: boolean,
 *   words: ReturnType<typeof import('./common.jsx').useDealWords>,
 *   onAdd: (() => void) | null,
 *   listLink: (stageId: string) => string,
 * }} props
 */
export function DealBoard({ search, ownerId, canManage, words, onAdd, listLink }) {
  const { api } = useAuth();
  const queryClient = useQueryClient();
  const [phoneStageId, setPhoneStageId] = useState('');
  const [lostFor, setLostFor] = useState(/** @type {{ deal: any, stage: any } | null} */ (null));
  const [message, setMessage] = useState(
    /** @type {{ kind: 'error' | 'success' | 'warning', text: string } | null} */ (null),
  );
  const [movingId, setMovingId] = useState('');
  const [dropStageId, setDropStageId] = useState('');
  const dragged = useRef(/** @type {any} */ (null));

  const board = useQuery({
    queryKey: ['deal-board', { search, ownerId }],
    queryFn: () => api.getDealBoard({ search, ownerId }),
  });

  const columns = /** @type {{ stage: any, deals: any[], count: number, totals: any[] }[]} */ (
    board.data?.data ?? []
  );
  const stages = columns.map((c) => c.stage);
  const shownStageId = columns.some((c) => c.stage.id === phoneStageId)
    ? phoneStageId
    : (columns[0]?.stage.id ?? '');

  /** @param {any} deal @param {any} stage @param {string} [lostReason] */
  async function move(deal, stage, lostReason) {
    setMessage(null);
    setMovingId(deal.id);
    try {
      /** @type {{ stageId: string, version: number, lostReason?: string }} */
      const body = { stageId: stage.id, version: deal.version };
      if (lostReason) body.lostReason = lostReason;
      await api.moveDealStage(deal.id, body);
      setLostFor(null);
      setMessage({ kind: 'success', text: `${deal.title} moved to ${stage.name}.` });
      await queryClient.invalidateQueries({ queryKey: ['deal-board'] });
      queryClient.invalidateQueries({ queryKey: ['deals'] });
      queryClient.invalidateQueries({ queryKey: ['deal', deal.id] });
      return true;
    } catch (err) {
      if (err instanceof ApiError && err.code === 'VERSION_CONFLICT') {
        setLostFor(null);
        setMessage({
          kind: 'warning',
          text: `Someone else changed ${deal.title} just now. The board has been reloaded; please check it and try again.`,
        });
        board.refetch();
      } else {
        setMessage({ kind: 'error', text: errorMessage(err) });
      }
      return false;
    } finally {
      setMovingId('');
    }
  }

  /** Lost needs a reason first; other stages move straight away. @param {any} deal @param {any} stage */
  function requestMove(deal, stage) {
    if (!stage || stage.id === deal.stageId) return;
    if (stage.kind === 'lost') {
      setMessage(null);
      setLostFor({ deal, stage });
      return;
    }
    move(deal, stage);
  }

  if (board.isPending) return <p className="text-ink-secondary">Loading the board…</p>;
  if (board.isError) {
    return (
      <MessageBar kind="error">
        {errorMessage(board.error)}{' '}
        <Button variant="link" onClick={() => board.refetch()}>
          Try again
        </Button>
      </MessageBar>
    );
  }
  if (columns.length === 0) {
    return (
      <div className="border border-line p-4">
        <p>The pipeline has no stages yet. Ask your company manager to set up the stages.</p>
      </div>
    );
  }

  const total = columns.reduce((n, c) => n + (c.count ?? 0), 0);

  return (
    <div className="min-w-0" aria-busy={board.isFetching || undefined}>
      {message && (
        <MessageBar kind={message.kind} className="mb-4">
          {message.text}
        </MessageBar>
      )}

      {lostFor && (
        <LostReasonPanel
          key={lostFor.deal.id}
          deal={lostFor.deal}
          stage={lostFor.stage}
          busy={movingId === lostFor.deal.id}
          onSave={(reason) => move(lostFor.deal, lostFor.stage, reason)}
          onCancel={() => setLostFor(null)}
        />
      )}

      {total === 0 && (
        <div className="mb-4 border border-line p-4">
          <p>
            {search || ownerId
              ? `No ${words.dealsLc} match these filters. Clear the search to see all.`
              : `No ${words.dealsLc} yet.${onAdd ? ` Add your first ${words.dealLc}.` : ''}`}
          </p>
          {onAdd && !search && !ownerId && (
            <Button className="mt-3" onClick={onAdd}>
              Add {words.dealLc}
            </Button>
          )}
        </div>
      )}

      {/* Phone: one stage at a time. */}
      <div className="mb-4 md:hidden">
        <label htmlFor="board-stage" className="mb-1 block font-bold">
          Stage
        </label>
        <select
          id="board-stage"
          className={SELECT}
          value={shownStageId}
          onChange={(e) => setPhoneStageId(e.target.value)}
        >
          {columns.map((c) => (
            <option key={c.stage.id} value={c.stage.id}>
              {c.stage.name} ({c.count})
            </option>
          ))}
        </select>
      </div>

      <div className="overflow-x-auto pb-2" role="region" aria-label="Board" tabIndex={0}>
        <div className="flex gap-3">
          {columns.map((c) => {
            const totals = formatTotals(c.totals);
            const isDrop = dropStageId === c.stage.id;
            return (
              <section
                key={c.stage.id}
                aria-labelledby={`stage-${c.stage.id}`}
                className={`w-full shrink-0 flex-col p-2 md:flex md:w-64 ${
                  c.stage.id === shownStageId ? 'flex' : 'hidden'
                } ${isDrop ? 'border-2 border-ink' : 'border border-line'}`}
                onDragOver={(e) => {
                  if (!dragged.current) return;
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'move';
                  if (dropStageId !== c.stage.id) setDropStageId(c.stage.id);
                }}
                onDragLeave={(e) => {
                  if (!e.currentTarget.contains(/** @type {Node | null} */ (e.relatedTarget)))
                    setDropStageId('');
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  setDropStageId('');
                  const deal = dragged.current;
                  dragged.current = null;
                  if (deal) requestMove(deal, c.stage);
                }}
              >
                <header className="mb-2 border-b border-separator pb-2">
                  <h2 id={`stage-${c.stage.id}`} className="font-bold">
                    {c.stage.name}{' '}
                    <span className="font-normal text-ink-secondary">({c.count})</span>
                  </h2>
                  <p className="text-sm text-ink-secondary">
                    {c.stage.kind === 'open'
                      ? `${c.stage.probability}% chance`
                      : 'Closed in the last 30 days'}
                  </p>
                  {totals && <p className="break-words text-sm">{totals}</p>}
                </header>
                {c.deals.length === 0 ? (
                  <p className="text-sm text-ink-secondary">No {words.dealsLc} here.</p>
                ) : (
                  <ul className="flex flex-col gap-2">
                    {c.deals.map((d) => (
                      <DealCard
                        key={d.id}
                        deal={d}
                        stages={stages}
                        canManage={canManage}
                        busy={movingId === d.id}
                        onDragStart={() => {
                          dragged.current = d;
                        }}
                        onDragEnd={() => {
                          dragged.current = null;
                          setDropStageId('');
                        }}
                        onMove={(stage) => requestMove(d, stage)}
                      />
                    ))}
                  </ul>
                )}
                {c.count > c.deals.length && (
                  <p className="mt-2 text-sm">
                    Showing {c.deals.length} of {c.count}.{' '}
                    <Link to={listLink(c.stage.id)}>See all in the list</Link>
                  </p>
                )}
              </section>
            );
          })}
        </div>
      </div>
      {canManage && (
        <p className="mt-2 hidden text-sm text-ink-secondary md:block">
          Drag a card to another stage, or use “Move to” on the card.
        </p>
      )}
    </div>
  );
}

/**
 * @param {{
 *   deal: any,
 *   stages: any[],
 *   canManage: boolean,
 *   busy: boolean,
 *   onDragStart: () => void,
 *   onDragEnd: () => void,
 *   onMove: (stage: any) => void,
 * }} props
 */
function DealCard({ deal, stages, canManage, busy, onDragStart, onDragEnd, onMove }) {
  const [target, setTarget] = useState('');
  const others = stages.filter((s) => s.id !== deal.stageId);
  const selectId = `move-${deal.id}`;
  return (
    <li
      className="border border-line bg-page p-2"
      draggable={canManage && !busy}
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', deal.id);
        onDragStart();
      }}
      onDragEnd={onDragEnd}
    >
      <Link to={`/deals/${deal.id}`} className="break-words font-bold">
        {deal.title}
      </Link>
      {deal.customerName && <p className="break-words text-sm">{deal.customerName}</p>}
      <p className="text-sm">{formatDealValue(deal)}</p>
      <p className="break-words text-sm text-ink-secondary">
        {[
          deal.ownerName,
          deal.expectedCloseDate && `Close by ${formatDate(deal.expectedCloseDate)}`,
        ]
          .filter(Boolean)
          .join(' · ')}
      </p>
      {canManage && others.length > 0 && (
        <form
          className="mt-2 flex items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const stage = others.find((s) => s.id === target);
            if (stage) {
              onMove(stage);
              setTarget('');
            }
          }}
        >
          <div className="min-w-0 flex-1">
            <label htmlFor={selectId} className="sr-only">
              Move {deal.title} to
            </label>
            <select
              id={selectId}
              className={SELECT}
              value={target}
              onChange={(e) => setTarget(e.target.value)}
            >
              <option value="">Move to…</option>
              {others.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>
          <Button
            type="submit"
            variant="secondary"
            className="px-3"
            disabled={!target}
            busy={busy}
            busyText="Moving…"
          >
            Move
          </Button>
        </form>
      )}
    </li>
  );
}

/**
 * Asks why a deal was lost before moving it to the Lost stage.
 * @param {{ deal: any, stage: any, busy: boolean, onSave: (reason: string) => Promise<boolean>, onCancel: () => void }} props
 */
function LostReasonPanel({ deal, stage, busy, onSave, onCancel }) {
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const inputRef = useRef(/** @type {HTMLInputElement | null} */ (null));

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  return (
    <form
      noValidate
      className="mb-4 flex flex-col gap-3 border-2 border-ink p-4"
      aria-label={`Why was ${deal.title} lost?`}
      onSubmit={(e) => {
        e.preventDefault();
        const result = moveDealStageSchema
          .pick({ lostReason: true })
          .required()
          .safeParse({ lostReason: reason });
        if (!result.success) {
          setError(zodFieldErrors(result).lostReason ?? 'Say briefly why the deal was lost.');
          return;
        }
        setError('');
        onSave(result.data.lostReason);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') onCancel();
      }}
    >
      <h2 className="text-lg font-bold">
        Move {deal.title} to {stage.name}
      </h2>
      <TextField
        ref={inputRef}
        label="Why was it lost?"
        required
        maxLength={500}
        helper="For example: price too high, chose another supplier, project cancelled."
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        error={error}
      />
      <div className="flex flex-wrap gap-3">
        <Button type="submit" busy={busy} busyText="Saving…">
          Mark as lost
        </Button>
        <Button variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
