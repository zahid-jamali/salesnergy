import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { Button, Fieldset, MessageBar, PageHeader } from '@salesnergy/ui';
import { useAuth } from '../auth/AuthContext.jsx';
import { SELECT, LoadError, ConfirmBox } from '../finance/common.jsx';
import { errorMessage } from '../lib/forms.js';
import { retryReporting, useReportingAvailability } from '../reporting/common.jsx';

const LABELS = {
  customers: 'Customers',
  products: 'Products',
  vendors: 'Vendors',
  sales: 'Sales report',
};
const STATES = {
  preview: 'Ready to review',
  queued: 'Queued',
  complete: 'Complete',
  failed: 'Failed',
  rolled_back: 'Rolled back',
};
const fieldLabel = (key) =>
  ({ sku: 'SKU', ntn: 'NTN', strn: 'STRN' })[key] ??
  (key[0].toUpperCase() + key.slice(1)).replace(/([A-Z])/g, ' $1').trim();

export function defaultMapping(fields, headers) {
  const clean = (value) => value.toLowerCase().replace(/[^a-z0-9]/g, '');
  return Object.fromEntries(
    fields
      .map((field) => [field, headers.findIndex((head) => clean(head) === clean(field))])
      .filter(([, index]) => index >= 0),
  );
}

export function DataExchangePage() {
  const { api, user } = useAuth();
  const access = useReportingAvailability();
  const [search, setSearch] = useSearchParams();
  const [dataset, setDataset] = useState('');
  const [file, setFile] = useState(null);
  const [headers, setHeaders] = useState([]);
  const [mapping, setMapping] = useState({});
  const [preview, setPreview] = useState(null);
  const [exportSet, setExportSet] = useState('');
  const [format, setFormat] = useState('csv');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [rollback, setRollback] = useState(null);
  const enabled = Boolean(access.data?.files);
  const options = useQuery({
    queryKey: ['data-options', user?.id],
    enabled,
    retry: retryReporting,
    queryFn: () => api.exchangeOptions().then((r) => r.data),
  });
  const jobs = useQuery({
    queryKey: ['data-jobs', user?.id],
    enabled,
    retry: retryReporting,
    queryFn: () => api.exchangeJobs().then((r) => r.data),
    refetchInterval: (q) => (q.state.data?.some((j) => j.status === 'queued') ? 1200 : false),
  });
  const exportJobs = jobs.data ?? [];
  const spec = options.data?.[dataset];
  const imports = Object.keys(options.data ?? {}).filter((key) => options.data[key].importAllowed);
  const exports = Object.keys(options.data ?? {}).filter(
    (key) => key !== 'sales' && options.data[key].exportAllowed,
  );
  async function perform(work) {
    setBusy(true);
    setMessage('');
    try {
      await work();
    } catch (err) {
      setMessage(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }
  function selectJob(job) {
    setSearch({ job: job.id });
    jobs.refetch();
  }
  return (
    <>
      <PageHeader title="Import and export" breadcrumb={<Link to="/">Home</Link>} />
      {message && (
        <MessageBar kind="error" className="mb-3">
          {message}
        </MessageBar>
      )}
      {(access.isPending || (enabled && options.isPending)) && <p>Loading file tools…</p>}
      {access.isError && <LoadError error={access.error} onRetry={() => access.refetch()} />}
      {access.isSuccess && !enabled && (
        <MessageBar kind="info">Your access or company plan does not include file jobs.</MessageBar>
      )}
      {enabled && options.isError && (
        <LoadError error={options.error} onRetry={() => options.refetch()} />
      )}
      {enabled && (
        <div className="space-y-5">
          {imports.length > 0 && (
            <Fieldset legend="Import records">
              <label className="block">
                Records to import{' '}
                <select
                  className={SELECT}
                  value={dataset}
                  onChange={(e) => {
                    setDataset(e.target.value);
                    setFile(null);
                    setHeaders([]);
                    setPreview(null);
                  }}
                >
                  <option value="">Choose a dataset</option>
                  {imports.map((key) => (
                    <option key={key} value={key}>
                      {LABELS[key]}
                    </option>
                  ))}
                </select>
              </label>
              {spec && (
                <div className="mt-3 space-y-3">
                  <div className="flex flex-wrap gap-2">
                    {['csv', 'xlsx'].map((type) => (
                      <Button
                        key={type}
                        variant="secondary"
                        disabled={busy}
                        onClick={() => perform(() => api.downloadDataTemplate(dataset, type))}
                      >
                        {type === 'csv' ? 'CSV template' : 'Excel template'}
                      </Button>
                    ))}
                  </div>
                  <label className="block">
                    Spreadsheet{' '}
                    <input
                      key={dataset}
                      className="block w-full py-2"
                      type="file"
                      accept=".csv,.xlsx"
                      onChange={(e) => {
                        setFile(e.target.files?.[0] ?? null);
                        setHeaders([]);
                        setPreview(null);
                      }}
                    />
                  </label>
                  {!headers.length && (
                    <Button
                      disabled={!file}
                      busy={busy}
                      onClick={() =>
                        perform(async () => {
                          const { data } = await api.previewImport(dataset, file);
                          setHeaders(data.headers);
                          setMapping(defaultMapping(spec.fields, data.headers));
                        })
                      }
                    >
                      Read column headings
                    </Button>
                  )}
                  {!!headers.length && !preview && (
                    <>
                      <div className="grid gap-3 sm:grid-cols-2">
                        {spec.fields.map((field) => (
                          <label key={field} className="block">
                            {fieldLabel(field)}
                            {spec.required.includes(field) ? ' (required)' : ''}
                            <select
                              className={SELECT}
                              value={mapping[field] ?? ''}
                              onChange={(e) => {
                                const next = { ...mapping };
                                if (e.target.value === '') delete next[field];
                                else next[field] = Number(e.target.value);
                                setMapping(next);
                              }}
                            >
                              <option value="">Skip this field</option>
                              {headers.map((head, index) => (
                                <option key={index} value={index}>
                                  {head || `Column ${index + 1}`}
                                </option>
                              ))}
                            </select>
                          </label>
                        ))}
                      </div>
                      <Button
                        busy={busy}
                        disabled={!spec.required.every((key) => key in mapping)}
                        onClick={() =>
                          perform(async () =>
                            setPreview((await api.previewImport(dataset, file, mapping)).data),
                          )
                        }
                      >
                        Preview import
                      </Button>
                    </>
                  )}
                  {preview && (
                    <div aria-live="polite" className="space-y-2">
                      <p>
                        {preview.result.ready} of {preview.result.count} rows are ready to import.
                      </p>
                      {preview.result.errors.length > 0 && (
                        <ul
                          className="max-h-64 overflow-auto border border-line p-3"
                          aria-label="Import row issues"
                        >
                          {preview.result.errors.map((issue) => (
                            <li key={issue.row}>
                              Row {issue.row} · {issue.message}
                            </li>
                          ))}
                        </ul>
                      )}
                      <div className="flex flex-wrap gap-2">
                        <Button variant="secondary" onClick={() => setPreview(null)}>
                          Back to columns
                        </Button>
                        <Button
                          busy={busy}
                          disabled={
                            !preview.result.ready ||
                            preview.result.errors.some((e) => e.code === 'invalid')
                          }
                          onClick={() =>
                            perform(async () => {
                              selectJob((await api.batchAction(preview.id, 'commit')).data);
                              setPreview(null);
                              setHeaders([]);
                              setFile(null);
                              setDataset('');
                            })
                          }
                        >
                          Import these rows
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </Fieldset>
          )}
          {exports.length > 0 && (
            <Fieldset legend="Export records">
              <div className="flex flex-wrap items-end gap-3">
                <label className="flex-1">
                  Records to export
                  <select
                    className={SELECT}
                    value={exportSet}
                    onChange={(e) => setExportSet(e.target.value)}
                  >
                    <option value="">Choose a dataset</option>
                    {exports.map((key) => (
                      <option key={key} value={key}>
                        {LABELS[key]}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  File format
                  <select
                    className={SELECT}
                    value={format}
                    onChange={(e) => setFormat(e.target.value)}
                  >
                    <option value="csv">CSV</option>
                    <option value="xlsx">Excel</option>
                  </select>
                </label>
                <Button
                  disabled={!exportSet}
                  busy={busy}
                  onClick={() =>
                    perform(async () =>
                      selectJob((await api.startDataExport({ dataset: exportSet, format })).data),
                    )
                  }
                >
                  Prepare download
                </Button>
              </div>
            </Fieldset>
          )}
          {options.data?.sales?.exportAllowed && (
            <Link to="/reports/sales">Export a sales report</Link>
          )}
          <section aria-labelledby="file-jobs">
            <h2 id="file-jobs" className="mb-2 text-lg font-bold">
              Recent file jobs
            </h2>
            {jobs.isPending && <p>Loading file jobs…</p>}
            {jobs.isError && <LoadError error={jobs.error} onRetry={() => jobs.refetch()} />}
            {jobs.isSuccess && !exportJobs.length && <p>Imports and downloads will appear here.</p>}
            <ul aria-live="polite" className="space-y-2">
              {exportJobs.map((job) => (
                <li
                  key={job.id}
                  className={`border p-3 ${search.get('job') === job.id ? 'border-ink' : 'border-line'}`}
                >
                  <p className="font-bold">
                    {LABELS[job.dataset]} · {job.kind === 'import' ? 'Import' : 'Export'} ·{' '}
                    {job.kind === 'export' &&
                    job.status === 'complete' &&
                    Date.parse(job.expiresAt) <= Date.now()
                      ? 'Expired'
                      : STATES[job.status]}
                  </p>
                  {job.result.error && <p>{job.result.error}</p>}
                  {job.result.imported !== undefined && (
                    <p>
                      {job.result.imported} imported · {job.result.skipped} skipped
                    </p>
                  )}
                  {job.kind === 'export' &&
                    job.status === 'complete' &&
                    Date.parse(job.expiresAt) > Date.now() && (
                      <Button
                        variant="secondary"
                        disabled={busy}
                        onClick={() =>
                          perform(() =>
                            api.downloadDataExport(job.id, `${job.dataset}.${job.result.format}`),
                          )
                        }
                      >
                        Download file
                      </Button>
                    )}
                  {job.status === 'complete' &&
                    job.kind === 'import' &&
                    job.result.imported > 0 &&
                    options.data?.[job.dataset]?.importAllowed && (
                      <Button variant="secondary" disabled={busy} onClick={() => setRollback(job)}>
                        Roll back batch
                      </Button>
                    )}
                </li>
              ))}
            </ul>
          </section>
          {rollback && (
            <ConfirmBox
              title="Roll back this batch?"
              confirmText="Roll back batch"
              busy={busy}
              onCancel={() => setRollback(null)}
              onConfirm={() =>
                perform(async () => {
                  selectJob((await api.batchAction(rollback.id, 'rollback')).data);
                  setRollback(null);
                })
              }
            >
              This archives the imported records if they are unchanged and unused.
            </ConfirmBox>
          )}
        </div>
      )}
    </>
  );
}
