import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { Button, MessageBar, PageHeader, TextField } from '@salesnergy/ui';
import { errorMessage } from '../lib/forms.js';
import { SELECT, useCrmAccess, useOwnerChoices, useWords } from '../customers/common.jsx';
import { useDealWords, useStages } from '../deals/common.jsx';
import { DealBoard } from '../deals/DealBoard.jsx';
import { DealList } from '../deals/DealList.jsx';
import { DealForm } from '../deals/DealForm.jsx';
import { StagesPanel } from '../deals/StagesPanel.jsx';
import { filtersToParams, readFilters } from '../deals/helpers.js';

/**
 * Deals: board (one column per stage) or list, with filters kept in the page address so a view can
 * be bookmarked, plus "Add deal" and the pipeline stages editor. Contract: goal-14-plan.md.
 */
export function DealsPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const words = useDealWords();
  const customerWords = useWords();
  const access = useCrmAccess();
  const [params, setParams] = useSearchParams();
  const filters = readFilters(params);
  const [typed, setTyped] = useState(filters.search);
  const [panel, setPanel] = useState(/** @type {'' | 'add' | 'stages'} */ (''));

  const canView = access.can('crm.deal.view');
  const canManage = access.can('crm.deal.manage');
  const canAssign = access.can('crm.deal.assign');
  const canPipeline = access.can('crm.pipeline.manage');
  const canSeeUsers = access.can('company.user.view');
  const viewScope = /** @type {string[] | null | undefined} */ (
    access.access?.permissions['crm.deal.view']
  );
  // The owner filter only helps someone who sees other people's deals.
  const seesOthers = Boolean(viewScope && viewScope.some((s) => s !== 'own'));
  const owners = useOwnerChoices((canAssign || seesOthers) && canSeeUsers);
  const stages = useStages(canView);

  /** @param {Partial<import('../deals/helpers.js').DealFilters>} change */
  const setFilters = (change) => {
    setParams((prev) => filtersToParams({ ...readFilters(prev), page: 1, ...change }), {
      replace: true,
    });
  };

  // Search after a short pause in typing; keep the box in step when the address changes.
  useEffect(() => {
    const timer = setTimeout(() => {
      const value = typed.trim();
      if (value !== filters.search) setFilters({ search: value });
    }, 300);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [typed]);
  useEffect(() => {
    setTyped((t) => (t.trim() === filters.search ? t : filters.search));
  }, [filters.search]);

  if (access.isPending) return <p className="text-ink-secondary">Loading…</p>;
  if (access.isError) {
    return (
      <>
        <PageHeader title={words.deals} />
        <MessageBar kind="error">{errorMessage(access.error)}</MessageBar>
      </>
    );
  }
  if (!canView) {
    return (
      <>
        <PageHeader title={words.deals} />
        <MessageBar kind="info">You do not have access to {words.dealsLc}.</MessageBar>
      </>
    );
  }

  const stageList = /** @type {any[]} */ (stages.data ?? []);
  const ownerList = owners.data ?? [];
  const onAdd = canManage ? () => setPanel('add') : null;

  /** @param {any} saved */
  const onSaved = (saved) => {
    queryClient.invalidateQueries({ queryKey: ['deal-board'] });
    queryClient.invalidateQueries({ queryKey: ['deals'] });
    navigate(`/deals/${saved.id}`, { state: { notice: `${saved.title} is saved.` } });
  };

  return (
    <>
      <PageHeader
        title={words.deals}
        actions={
          <>
            {canPipeline && panel !== 'stages' && (
              <Button variant="secondary" onClick={() => setPanel('stages')}>
                Pipeline stages
              </Button>
            )}
            {canManage && panel !== 'add' && (
              <Button onClick={() => setPanel('add')}>Add {words.dealLc}</Button>
            )}
          </>
        }
      />

      {panel === 'add' && (
        <DealForm
          stages={stageList}
          owners={canAssign && canSeeUsers ? ownerList : null}
          words={words}
          onSaved={onSaved}
          onCancel={() => setPanel('')}
        />
      )}
      {panel === 'stages' && <StagesPanel words={words} onClose={() => setPanel('')} />}

      <div className="mb-4 flex flex-wrap items-end gap-3">
        <div role="group" aria-label="View" className="mb-6 flex">
          {
            /** @type {const} */ (['board', 'list']).map((v) => (
              <Button
                key={v}
                variant={filters.view === v ? 'primary' : 'secondary'}
                aria-pressed={filters.view === v}
                onClick={() => setFilters({ view: v })}
              >
                {v === 'board' ? 'Board' : 'List'}
              </Button>
            ))
          }
        </div>
        <TextField
          label="Search"
          type="search"
          className="min-w-0 flex-1 basis-60"
          helper={`Title or ${customerWords.customerLc} name.`}
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
        />
        {filters.view === 'list' && (
          <>
            <FilterSelect
              id="deal-status"
              label="Status"
              value={filters.status}
              onChange={(v) =>
                setFilters({ status: /** @type {'open' | 'won' | 'lost' | 'all'} */ (v) })
              }
              options={[
                { value: 'open', label: 'Open' },
                { value: 'won', label: 'Won' },
                { value: 'lost', label: 'Lost' },
                { value: 'all', label: 'All' },
              ]}
            />
            <FilterSelect
              id="deal-stage-filter"
              label="Stage"
              value={filters.stageId}
              onChange={(v) => setFilters({ stageId: v })}
              options={[
                { value: '', label: 'All stages' },
                ...stageList.map((s) => ({ value: s.id, label: s.name })),
              ]}
            />
          </>
        )}
        {seesOthers && canSeeUsers && ownerList.length > 0 && (
          <FilterSelect
            id="deal-owner-filter"
            label="Owner"
            value={filters.ownerId}
            onChange={(v) => setFilters({ ownerId: v })}
            options={[
              { value: '', label: 'Everyone' },
              ...ownerList.map((o) => ({ value: o.id, label: o.name })),
            ]}
          />
        )}
      </div>

      {filters.view === 'board' ? (
        <DealBoard
          search={filters.search}
          ownerId={filters.ownerId}
          canManage={canManage}
          words={words}
          onAdd={panel === 'add' ? null : onAdd}
          listLink={(stageId) =>
            `/deals?${new URLSearchParams(
              filtersToParams({ ...filters, view: 'list', status: 'all', stageId, page: 1 }),
            )}`
          }
        />
      ) : (
        <DealList
          filters={filters}
          words={words}
          onAdd={panel === 'add' ? null : onAdd}
          onPage={(page) => setFilters({ page })}
        />
      )}
    </>
  );
}

/**
 * @param {{
 *   id: string,
 *   label: string,
 *   value: string,
 *   onChange: (value: string) => void,
 *   options: { value: string, label: string }[],
 * }} props
 */
function FilterSelect({ id, label, value, onChange, options }) {
  return (
    <div className="mb-6 min-w-0 basis-40">
      <label htmlFor={id} className="mb-1 block font-bold">
        {label}
      </label>
      <select id={id} className={SELECT} value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </div>
  );
}
