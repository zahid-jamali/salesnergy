// Team view: people arranged by who they report to, each with target, achieved and progress.
import { useState } from 'react';
import { Button, MessageBar } from '@salesnergy/ui';
import { targetProgress } from '@salesnergy/shared';
import { TargetForm } from './TargetForm.jsx';
import { barWidth, countBelow, money, percentText, splitWarningText } from './helpers.js';

/**
 * @typedef {{
 *   period: import('./helpers.js').Period,
 *   currency: string,
 *   today: string,
 *   canEdit: (userId: string) => boolean,
 *   editingId: string,
 *   setEditingId: (id: string) => void,
 *   onDone: (notice: string) => void,
 * }} Shared
 */

/**
 * @param {{ nodes: import('./helpers.js').TreeNode[], shared: Shared }} props
 */
export function TeamTree({ nodes, shared }) {
  return (
    <ul className="flex flex-col border-t border-line">
      {nodes.map((n) => (
        <PersonNode key={n.person.userId} node={n} shared={shared} />
      ))}
    </ul>
  );
}

/** @param {{ node: import('./helpers.js').TreeNode, shared: Shared }} props */
function PersonNode({ node, shared }) {
  const [open, setOpen] = useState(true);
  const below = countBelow(node);
  return (
    <li>
      <PersonRow
        person={node.person}
        shared={shared}
        toggle={
          below > 0 ? (
            <Button variant="secondary" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
              {open ? `Hide team (${below})` : `Show team (${below})`}
            </Button>
          ) : null
        }
      />
      {below > 0 && open && (
        <ul
          className="ms-2 flex flex-col border-s-2 border-line ps-2 sm:ms-4 sm:ps-4"
          aria-label={`Team of ${node.person.fullName}`}
        >
          {node.children.map((c) => (
            <PersonNode key={c.person.userId} node={c} shared={shared} />
          ))}
        </ul>
      )}
    </li>
  );
}

/**
 * @param {{
 *   person: any,
 *   shared: Shared,
 *   toggle: import('react').ReactNode,
 * }} props
 */
function PersonRow({ person, shared, toggle }) {
  const { period, currency, today, canEdit, editingId, setEditingId, onDone } = shared;
  const target = person.target;
  const progress =
    person.progress ??
    (target?.amount
      ? targetProgress({
          target: target.amount,
          achieved: person.achieved ?? '0',
          periodStart: period.start,
          periodEnd: period.end,
          today,
        })
      : null);
  const warning = splitWarningText(person.splitWarning, target?.amount, currency);
  const editing = editingId === person.userId;

  return (
    <div className="border-b border-line py-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="min-w-0 flex-1 basis-40 break-words text-lg font-bold">{person.fullName}</h3>
        {toggle}
        {canEdit(person.userId) && !editing && (
          <Button variant="secondary" onClick={() => setEditingId(person.userId)}>
            {target ? 'Change target' : 'Set target'}
          </Button>
        )}
      </div>

      {target ? (
        <>
          <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-5">
            <Stat label="Target" value={money(target.amount, currency)} />
            <Stat label="Achieved" value={money(person.achieved ?? '0', currency)} />
            <Stat label="Expected by today" value={money(progress?.expected, currency)} />
            <Stat
              label="Pace"
              value={progress ? (progress.onPace ? 'On pace' : 'Behind') : ''}
              strong={progress ? (progress.onPace ? 'text-success' : 'text-error') : ''}
            />
            <Stat label="Shortfall" value={money(progress?.shortfall, currency)} />
          </dl>
          <div className="mt-2 flex items-center gap-2">
            <div className="h-3 min-w-0 flex-1 border border-line" aria-hidden="true">
              <div className="h-full bg-ink" style={{ width: barWidth(progress?.percent) }} />
            </div>
            <span className="shrink-0 text-sm font-bold">
              {progress?.percent ? `${percentText(progress.percent)} done` : 'No percent'}
            </span>
          </div>
          {target.notes && (
            <p className="mt-1 break-words text-sm text-ink-secondary">Notes: {target.notes}</p>
          )}
        </>
      ) : (
        <p className="mt-1 text-ink-secondary">
          No target. Achieved {money(person.achieved ?? '0', currency)}.
        </p>
      )}

      {warning && (
        <MessageBar kind="warning" className="mt-2">
          {warning}
        </MessageBar>
      )}

      {editing && (
        <TargetForm
          person={person}
          period={period}
          currency={currency}
          onDone={(notice) => {
            setEditingId('');
            onDone(notice);
          }}
          onCancel={() => setEditingId('')}
        />
      )}
    </div>
  );
}

/** @param {{ label: string, value: string, strong?: string }} props */
function Stat({ label, value, strong = '' }) {
  return (
    <div className="min-w-0">
      <dt className="text-sm text-ink-secondary">{label}</dt>
      <dd className={`break-words font-bold ${strong}`}>{value || '—'}</dd>
    </div>
  );
}
