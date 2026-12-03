import { useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CURRENCIES, saveQuotationVersionSchema } from '@salesnergy/shared';
import { Button, Fieldset, MessageBar, PageHeader, TextField } from '@salesnergy/ui';
import { useAuth } from '../auth/AuthContext.jsx';
import { ApiError } from '../lib/api.js';
import { errorMessage } from '../lib/forms.js';
import { SELECT, TextArea, useCrmAccess, zodFieldErrors } from '../customers/common.jsx';
import { useUiConfig } from '../ui-config/UiConfigContext.jsx';
import { useQuotationWords } from '../quotations/common.jsx';
import { Amount, SectionEditor } from '../quotations/SectionEditor.jsx';
import {
  buildSavePayload,
  computeLive,
  emptySection,
  fieldErrorsFrom,
  foreignCurrencies,
  moveItem,
  rulesFromSettings,
  statusLabel,
  versionToForm,
} from '../quotations/helpers.js';

/** @typedef {import('../quotations/helpers.js').QuotationForm} QuotationForm */

/**
 * Edits the latest draft version of a quotation: currency, exchange rates, valid-until, notes, terms
 * and sections with their lines. Totals are worked out live with the shared engine (the server
 * recomputes and stores them on save). Contract: goal-15-plan.md.
 */
export function QuotationEditPage() {
  const { id = '' } = useParams();
  const { api } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();
  const words = useQuotationWords();
  const { hiddenFields = [], requiredFields = [] } = useUiConfig().config;
  const access = useCrmAccess();

  const canView = access.can('sales.quotation.view');
  const canManage = access.can('sales.quotation.manage');
  const canCost = access.can('sales.quotation.cost');
  const canReadSettings = access.can('company.settings.view');
  const notesShown = !hiddenFields.includes('quotation.notes');
  const notesRequired = requiredFields.includes('quotation.notes');

  const [form, setForm] = useState(/** @type {QuotationForm | null} */ (null));
  const [base, setBase] = useState({ versionNo: 0, lockVersion: 0 });
  const [dirty, setDirty] = useState(false);
  const [errors, setErrors] = useState(/** @type {Record<string, string>} */ ({}));
  const [problem, setProblem] = useState('');
  const [notice, setNotice] = useState(
    /** @type {string} */ (/** @type {any} */ (location.state)?.notice ?? ''),
  );
  const [busy, setBusy] = useState(/** @type {'' | 'save' | 'submit'} */ (''));
  const [multiBlocked, setMultiBlocked] = useState(false);
  const [picker, setPicker] = useState(/** @type {string | null} */ (null));

  const fetchQuotation = () => api.getQuotation(id).then((/** @type {any} */ r) => r.data);
  const detail = useQuery({
    queryKey: ['quotation', id],
    queryFn: fetchQuotation,
    enabled: canView && Boolean(id),
    retry: (count, err) => !(err instanceof ApiError && err.status < 500) && count < 2,
  });
  const brands = useQuery({
    queryKey: ['quotation-brands'],
    queryFn: () => api.listBrands().then((/** @type {any} */ r) => r.data ?? []),
    enabled: canManage,
    staleTime: 60 * 1000,
  });
  // Approval rules are only for warnings; without access (403) the warnings are skipped.
  const settings = useQuery({
    queryKey: ['quotation-settings'],
    queryFn: () => api.getQuotationSettings().then((/** @type {any} */ r) => r.data ?? r),
    enabled: canManage && canReadSettings,
    retry: false,
    staleTime: 60 * 1000,
  });
  const rules = settings.isSuccess ? rulesFromSettings(settings.data) : null;

  /** @param {any} q */
  const resetFrom = (q) => {
    setForm(versionToForm(q.current));
    setBase({ versionNo: q.current.versionNo, lockVersion: q.current.lockVersion });
    setDirty(false);
    setErrors({});
    setPicker(null);
  };

  useEffect(() => {
    if (detail.data?.current && form === null) resetFrom(detail.data);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail.data]);

  // Warn before closing or reloading the tab with unsaved changes.
  useEffect(() => {
    if (!dirty) return undefined;
    /** @param {BeforeUnloadEvent} e */
    const warn = (e) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const live = useMemo(
    () => (form ? computeLive(form, { canCost, rules }) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [form, canCost, settings.data],
  );

  if (access.isPending || (canView && detail.isPending)) {
    return <p className="text-ink-secondary">Loading…</p>;
  }
  const loadError = access.error ?? detail.error;
  if (loadError) {
    return (
      <>
        <PageHeader title={`Edit ${words.quotationLc}`} />
        <MessageBar kind="error">
          {loadError instanceof ApiError && loadError.status === 404
            ? `This ${words.quotationLc} was not found, or you do not have access to it.`
            : errorMessage(loadError)}
        </MessageBar>
        <p className="mt-3">
          <Link to="/quotations">Back to {words.quotationsLc}</Link>
        </p>
      </>
    );
  }
  if (!canView) {
    return (
      <>
        <PageHeader title={`Edit ${words.quotationLc}`} />
        <MessageBar kind="info">You do not have access to {words.quotationsLc}.</MessageBar>
      </>
    );
  }

  const q = /** @type {any} */ (detail.data);
  const current = q.current;
  const editable =
    canManage && current?.status === 'draft' && current.versionNo === q.latestVersion;
  const title = `Edit ${words.quotationLc} ${q.number}`;
  const breadcrumb = (
    <>
      <Link to="/quotations">{words.quotations}</Link> /{' '}
      <Link to={`/quotations/${id}`}>{q.number}</Link>
    </>
  );

  if (!editable) {
    return (
      <>
        <PageHeader title={title} breadcrumb={breadcrumb} />
        <MessageBar kind="info">
          {!canManage
            ? `You can look at this ${words.quotationLc} but not change it.`
            : `Only a draft can be changed. This ${words.quotationLc} is ${statusLabel(current?.status ?? q.status).toLowerCase()}.`}{' '}
          <Link to={`/quotations/${id}`}>Open the {words.quotationLc}</Link>
        </MessageBar>
      </>
    );
  }
  if (!form || !live) return <p className="text-ink-secondary">Loading…</p>;

  const sectionsInUse =
    form.sections.length > 1 || form.sections.some((s) => s.mode !== 'included');
  const showModes = !multiBlocked || sectionsInUse;
  const foreign = foreignCurrencies(form);
  const result = live.result;
  const brandList = /** @type {any[]} */ (brands.data ?? []);
  const blockLowMargin =
    settings.data?.lowMarginAction === 'block' && Boolean(result?.approval.marginTooLow);
  const otherErrors = ['_', 'sections', 'currency', 'exchangeRates', 'lockVersion']
    .map((k) => errors[k])
    .filter(Boolean);

  /** @param {(f: QuotationForm) => QuotationForm} fn */
  const update = (fn) => {
    setForm((f) => (f ? fn(f) : f));
    setDirty(true);
    setNotice('');
  };

  const reload = async () => {
    const fresh = await queryClient.fetchQuery({
      queryKey: ['quotation', id],
      queryFn: fetchQuotation,
      staleTime: 0,
    });
    resetFrom(fresh);
    return fresh;
  };

  /** @param {unknown} err */
  const onSaveError = async (err) => {
    const code = err instanceof ApiError ? err.code : '';
    if (code === 'VERSION_CONFLICT') {
      try {
        await reload();
        setProblem(
          `Someone else changed this ${words.quotationLc} while you were working. The latest copy is now shown; your changes were not saved. Make them again and save.`,
        );
      } catch (e) {
        setProblem(errorMessage(e));
      }
      return;
    }
    if (code === 'NOT_EDITABLE') {
      setDirty(false);
      queryClient.invalidateQueries({ queryKey: ['quotation', id] });
      navigate(`/quotations/${id}`, {
        state: { notice: `This ${words.quotationLc} can no longer be changed.` },
      });
      return;
    }
    if (code === 'MULTI_BRAND_NOT_IN_PACKAGE') {
      setMultiBlocked(true);
      setProblem(
        `${errorMessage(err)} Your package allows one section that is always included. Remove the extra sections, or ask your manager about a bigger package.`,
      );
      return;
    }
    const fieldErrors = fieldErrorsFrom(err);
    setErrors(fieldErrors);
    setProblem(
      Object.keys(fieldErrors).length
        ? `${errorMessage(err)} Look for the marked fields.`
        : errorMessage(err),
    );
  };

  /** @param {boolean} submit */
  const save = async (submit) => {
    setProblem('');
    setNotice('');
    setErrors({});
    const payload = buildSavePayload(form, { lockVersion: base.lockVersion, canCost });
    const parsed = saveQuotationVersionSchema.safeParse(payload);
    /** @type {Record<string, string>} */
    const localErrors = parsed.success ? {} : zodFieldErrors(parsed);
    if (notesShown && notesRequired && !payload.notes) {
      localErrors.notes = 'This field is required by your company.';
    }
    for (const c of foreign) {
      if (!payload.exchangeRates[/** @type {keyof typeof payload.exchangeRates} */ (c)]) {
        localErrors[`exchangeRates.${c}`] ??= `Add the rate for ${c}.`;
      }
    }
    if (Object.keys(localErrors).length || Object.keys(live.lineProblems).length) {
      setErrors(localErrors);
      setProblem('Some fields need fixing. Look for the marked fields and the notes under items.');
      return;
    }
    setBusy(submit ? 'submit' : 'save');
    try {
      await api.saveQuotationVersion(id, base.versionNo, payload);
    } catch (err) {
      await onSaveError(err);
      setBusy('');
      return;
    }
    setDirty(false);
    queryClient.invalidateQueries({ queryKey: ['quotations'] });
    if (submit) {
      try {
        await api.quotationAction(id, 'submit');
        queryClient.invalidateQueries({ queryKey: ['quotation', id] });
        navigate(`/quotations/${id}`, { state: { notice: 'Saved and submitted.' } });
        return;
      } catch (err) {
        try {
          await reload();
        } catch {
          // The save worked; a failed reload only means the page shows what was typed.
        }
        setProblem(`Your changes are saved, but not submitted. ${errorMessage(err)}`);
        setBusy('');
        return;
      }
    }
    try {
      await reload();
      setNotice('Saved.');
    } catch (err) {
      setProblem(`Saved, but the page could not be refreshed. ${errorMessage(err)}`);
    }
    setBusy('');
  };

  const cancel = () => {
    if (dirty && !window.confirm('Leave without saving your changes?')) return;
    setDirty(false);
    navigate(`/quotations/${id}`);
  };

  return (
    <>
      <PageHeader title={title} breadcrumb={breadcrumb} />
      <p className="mb-4 text-ink-secondary">
        {words.deal}: {q.dealTitle} · {words.customer}: {q.customerName} · Version{' '}
        {current.versionNo}
      </p>

      {notice && (
        <MessageBar kind="success" className="mb-4">
          {notice}
        </MessageBar>
      )}
      {problem && (
        <MessageBar kind="error" className="mb-4">
          {problem}
          {otherErrors.length > 0 && ` ${otherErrors.join(' ')}`}
        </MessageBar>
      )}

      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          save(false);
        }}
      >
        <Fieldset legend="Main details" className="mb-6 min-w-0">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <div className="flex min-w-0 flex-col gap-1">
              <label htmlFor="quotation-currency" className="font-bold">
                Currency
              </label>
              <select
                id="quotation-currency"
                className={SELECT}
                value={form.currency}
                onChange={(e) => update((f) => ({ ...f, currency: e.target.value }))}
              >
                {CURRENCIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
              <p className="text-sm text-ink-secondary">
                All totals are in this currency. Items in another currency need a rate below.
              </p>
            </div>
            <TextField
              label="Valid until"
              type="date"
              value={form.validUntil}
              error={errors.validUntil}
              onChange={(e) => update((f) => ({ ...f, validUntil: e.target.value }))}
            />
          </div>
          {foreign.length > 0 && (
            <div className="mt-4">
              <h3 className="mb-2 font-bold">Exchange rates</h3>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3">
                {foreign.map((c) => (
                  <TextField
                    key={c}
                    label={`1 ${c} = how many ${form.currency}?`}
                    required
                    inputMode="decimal"
                    autoComplete="off"
                    helper="For example 280.50"
                    value={form.exchangeRates[c] ?? ''}
                    error={errors[`exchangeRates.${c}`]}
                    onChange={(e) =>
                      update((f) => ({
                        ...f,
                        exchangeRates: { ...f.exchangeRates, [c]: e.target.value },
                      }))
                    }
                  />
                ))}
              </div>
            </div>
          )}
        </Fieldset>

        {form.sections.map((section, si) => (
          <SectionEditor
            key={section.key}
            section={section}
            index={si}
            count={form.sections.length}
            currency={form.currency}
            brands={brandList}
            canCost={canCost}
            showModes={showModes}
            errors={errors}
            live={live}
            sectionTotals={result?.sections[si]?.totals ?? null}
            picker={picker}
            setPicker={setPicker}
            onChange={(fn) =>
              update((f) => ({
                ...f,
                sections: f.sections.map((s, i) => (i === si ? fn(s) : s)),
              }))
            }
            onRemove={() => {
              const lines = section.lines.length;
              if (
                !window.confirm(
                  `Remove "${section.title || `Section ${si + 1}`}"${lines ? ` and its ${lines} item${lines === 1 ? '' : 's'}` : ''}?`,
                )
              ) {
                return;
              }
              update((f) => ({ ...f, sections: f.sections.filter((_, i) => i !== si) }));
            }}
            onMove={(delta) => update((f) => ({ ...f, sections: moveItem(f.sections, si, delta) }))}
          />
        ))}

        {!multiBlocked && form.sections.length < 20 && (
          <div className="mb-6">
            <Button
              variant="secondary"
              onClick={() =>
                update((f) => ({
                  ...f,
                  sections: [...f.sections, emptySection(f.sections.length + 1, f.currency)],
                }))
              }
            >
              Add section
            </Button>
            <p className="mt-1 text-sm text-ink-secondary">
              Use one section per brand, for example an HP option and a Dell option.
            </p>
          </div>
        )}

        <Fieldset legend={`${words.quotation} total (${form.currency})`} className="mb-6 min-w-0">
          {live.problem && (
            <MessageBar kind="warning" className="mb-3">
              {live.problem}
            </MessageBar>
          )}
          {result ? (
            <dl className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-4">
              <Amount label="Subtotal" value={result.totals.subtotal} />
              <Amount label="Discount" value={result.totals.discount} />
              <Amount label="Tax" value={result.totals.tax} />
              <Amount label="Grand total" value={result.totals.grandTotal} bold />
              {canCost && <Amount label="Cost" value={result.totals.cost} />}
              {canCost && (
                <div className="min-w-0">
                  <dt className="text-sm text-ink-secondary">Margin</dt>
                  <dd>
                    {result.totals.margin === null ? 'No cost entered' : `${result.totals.margin}%`}
                  </dd>
                </div>
              )}
            </dl>
          ) : null}
          <p className="mt-2 text-sm text-ink-secondary">
            Optional sections are not added to the grand total.
          </p>
          {result && !live.partial && result.approval.needed && (
            <MessageBar kind={blockLowMargin ? 'error' : 'warning'} className="mt-3">
              {blockLowMargin
                ? 'The margin is below the company minimum, so this cannot be submitted. '
                : 'This will need approval before it can be sent. '}
              {result.approval.reasons.join(' ')}
            </MessageBar>
          )}
        </Fieldset>

        <Fieldset legend="Notes and terms" className="min-w-0">
          {notesShown && (
            <TextArea
              label="Notes"
              required={notesRequired}
              helper="Shown on the printed copy."
              value={form.notes}
              error={errors.notes}
              onChange={(e) => update((f) => ({ ...f, notes: e.target.value }))}
              className="mb-3"
            />
          )}
          <TextArea
            label="Terms"
            rows={5}
            helper="Payment, delivery and warranty terms."
            value={form.terms}
            error={errors.terms}
            onChange={(e) => update((f) => ({ ...f, terms: e.target.value }))}
          />
        </Fieldset>

        <div className="mt-6 flex flex-wrap gap-2 border-t border-separator pt-4">
          <Button type="submit" busy={busy === 'save'} busyText="Saving…" disabled={busy !== ''}>
            Save
          </Button>
          <Button
            variant="secondary"
            busy={busy === 'submit'}
            busyText="Submitting…"
            disabled={busy !== '' || blockLowMargin}
            onClick={() => save(true)}
          >
            Save and submit
          </Button>
          <Button variant="secondary" disabled={busy !== ''} onClick={cancel}>
            Cancel
          </Button>
          {dirty && <p className="self-center text-ink-secondary">You have unsaved changes.</p>}
        </div>
      </form>
    </>
  );
}
