import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router';
import { Button, Fieldset, MessageBar, PageHeader, TextField } from '@salesnergy/ui';
import { salesReportFiltersSchema } from '@salesnergy/shared';
import { useAuth } from '../auth/AuthContext.jsx';
import { SELECT, LoadError } from '../finance/common.jsx';
import { errorMessage } from '../lib/forms.js';
import { money } from '../reports/helpers.js';
import { ReportTable } from '../reports/ReportTable.jsx';
import { currentMonth, retryReporting, useReportingAvailability } from '../reporting/common.jsx';

const pickers = [
  ['teamId', 'Team leader', 'teams'],
  ['ownerId', 'Salesperson', 'owners'],
  ['brandId', 'Brand', 'brands'],
  ['customerId', 'Customer', 'customers'],
];
const columns = [
  { key: 'date', label: 'Confirmed', type: 'date' },
  { key: 'number', label: 'Order' },
  { key: 'customer', label: 'Customer' },
  { key: 'owner', label: 'Salesperson' },
  { key: 'currency', label: 'Currency' },
  { key: 'netTotal', label: 'Net sales', type: 'amount' },
];

export function SalesReportPage() {
  const { api, user } = useAuth();
  const navigate = useNavigate();
  const access = useReportingAvailability();
  const [draft, setDraft] = useState(currentMonth);
  const [filters, setFilters] = useState(currentMonth);
  const [page, setPage] = useState(1);
  const [format, setFormat] = useState('csv');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const enabled = Boolean(access.data?.salesReport);
  const report = useQuery({
    queryKey: ['sales-report', user?.id, filters, page],
    enabled,
    retry: retryReporting,
    queryFn: () => api.getSalesReport({ ...filters, page }).then((r) => r.data),
  });
  const options = useQuery({
    queryKey: ['sales-report-options', user?.id],
    enabled,
    retry: retryReporting,
    queryFn: () => api.getSalesReportOptions().then((r) => r.data),
  });
  async function exportReport() {
    setBusy(true);
    setMessage('');
    try {
      const { data } = await api.startDataExport({ dataset: 'sales', format, filters });
      navigate(`/data-exchange?job=${data.id}`);
    } catch (error) {
      setMessage(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <PageHeader title="Sales report" breadcrumb={<Link to="/">Home</Link>} />
      {access.isPending && <p>Checking access…</p>}
      {access.isError && <LoadError error={access.error} onRetry={() => access.refetch()} />}
      {access.isSuccess && !enabled && (
        <MessageBar kind="info">
          Your access or company plan does not include this report.
        </MessageBar>
      )}
      {enabled && (
        <>
          <form
            className="mb-5 print:hidden"
            onSubmit={(event) => {
              event.preventDefault();
              const result = salesReportFiltersSchema.safeParse(
                Object.fromEntries(Object.entries(draft).filter(([, value]) => value !== '')),
              );
              if (!result.success) {
                setMessage(result.error.issues[0].message);
                return;
              }
              setMessage('');
              setFilters(result.data);
              setPage(1);
            }}
          >
            <Fieldset legend="Filters">
              <div className="grid gap-3 sm:grid-cols-2">
                <TextField
                  label="From"
                  type="date"
                  required
                  value={draft.from}
                  onChange={(e) => setDraft({ ...draft, from: e.target.value })}
                />
                <TextField
                  label="To"
                  type="date"
                  required
                  value={draft.to}
                  onChange={(e) => setDraft({ ...draft, to: e.target.value })}
                />
                {pickers.map(([key, label, list]) => (
                  <label className="block" key={key}>
                    <span className="mb-1 block font-bold">{label}</span>
                    <select
                      className={SELECT}
                      value={draft[key] ?? ''}
                      onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
                    >
                      <option value="">All</option>
                      {options.data?.[list]?.map((option) => (
                        <option key={option.id} value={option.id}>
                          {option.name}
                        </option>
                      ))}
                    </select>
                  </label>
                ))}
              </div>
              {options.isError && (
                <LoadError error={options.error} onRetry={() => options.refetch()} />
              )}
              <Button type="submit" className="mt-3">
                Apply filters
              </Button>
            </Fieldset>
          </form>
          {message && (
            <MessageBar kind="error" className="mb-3">
              {message}
            </MessageBar>
          )}
          {report.isPending && <p>Loading confirmed sales…</p>}
          {report.isError && <LoadError error={report.error} onRetry={() => report.refetch()} />}
          {report.isSuccess && (
            <>
              <p className="mb-2">
                Confirmed from {filters.from} to {filters.to}
              </p>
              {!report.data.total && <p>No confirmed orders match these filters.</p>}
              {report.data.total > 0 && (
                <>
                  <ReportTable columns={columns} rows={report.data.rows} />
                  <ul className="my-3 font-bold" aria-label="Report totals">
                    {report.data.totals.map((x) => (
                      <li key={x.currency}>
                        {x.currency} {money(x.amount)}
                      </li>
                    ))}
                  </ul>
                </>
              )}
              <div className="flex flex-wrap items-center gap-3 print:hidden">
                {page > 1 && (
                  <Button variant="secondary" onClick={() => setPage(page - 1)}>
                    Previous
                  </Button>
                )}
                {page * 25 < report.data.total && (
                  <Button variant="secondary" onClick={() => setPage(page + 1)}>
                    Next
                  </Button>
                )}
                <Button variant="secondary" onClick={() => window.print()}>
                  Print
                </Button>
                {access.data?.export && (
                  <>
                    <label>
                      File format{' '}
                      <select
                        className="border border-line p-2"
                        value={format}
                        onChange={(e) => setFormat(e.target.value)}
                      >
                        <option value="csv">CSV</option>
                        <option value="xlsx">Excel</option>
                        <option value="pdf">PDF</option>
                      </select>
                    </label>
                    <Button variant="secondary" busy={busy} onClick={exportReport}>
                      Prepare download
                    </Button>
                  </>
                )}
              </div>
            </>
          )}
        </>
      )}
    </>
  );
}
