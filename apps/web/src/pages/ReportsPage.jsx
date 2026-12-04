import { useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { MessageBar, PageHeader, TextField } from '@salesnergy/ui';
import { useAuth } from '../auth/AuthContext.jsx';
import { formatDate } from '../lib/dates.js';
import { errorMessage } from '../lib/forms.js';
import {
  LoadError,
  SELECT,
  accessState,
  financeCrumb,
  noRetryOn4xx,
  useFinanceAccess,
} from '../finance/common.jsx';
import { PartyPicker } from '../payments/common.jsx';
import { moneyAccountLabel, moneyKindLabel } from '../payments/helpers.js';
import {
  REPORTS,
  csvFileName,
  findReport,
  money,
  readReportFilters,
  reportFilterProblem,
  reportFiltersToParams,
  reportQuery,
  reportRows,
  reportSections,
  summaryLines,
} from '../reports/helpers.js';
import {
  ReportActions,
  ReportSections,
  ReportTable,
  SummaryList,
} from '../reports/ReportTable.jsx';

const reportsCrumb = (
  <>
    {financeCrumb} / <Link to="/finance/reports">Reports</Link>
  </>
);

/** Reports hub (goal 21): every financial report, one link each. */
export function ReportsPage() {
  const access = useFinanceAccess();
  const gate = accessState({
    access,
    allowed: access.can('finance.report.view'),
    title: 'Reports',
    what: 'financial reports',
  });
  if (gate) return gate;
  return (
    <>
      <PageHeader title="Reports" breadcrumb={financeCrumb} />
      <p className="mb-4 text-ink-secondary">
        Every report uses posted entries only. You can download each one as a CSV file or print it.
      </p>
      <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <li className="border border-line p-4">
          <Link to="/finance/trial-balance" className="text-lg font-bold">
            Trial balance
          </Link>
          <p className="text-ink-secondary">Balances of every account on a date.</p>
        </li>
        {REPORTS.map((r) => (
          <li key={r.name} className="border border-line p-4">
            <Link to={`/finance/reports/${r.name}`} className="text-lg font-bold">
              {r.title}
            </Link>
            <p className="text-ink-secondary">{r.text}</p>
          </li>
        ))}
      </ul>
    </>
  );
}

/** One financial report (goal 21): filters in the address bar, table, CSV download and print. */
export function ReportPage() {
  const { name } = useParams();
  const { api } = useAuth();
  const access = useFinanceAccess();
  const [params, setParams] = useSearchParams();
  const report = findReport(name);
  const canView = access.can('finance.report.view');
  const filters = readReportFilters(params);
  const problem = report ? reportFilterProblem(filters, report) : null;
  const query = report ? reportQuery(filters, report) : {};
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState('');
  const [partyName, setPartyName] = useState('');
  const moneyAccounts = useQuery({
    queryKey: ['report-options', 'money'],
    queryFn: () => api.listReportOptions('money').then((r) => r.data),
    enabled: canView && Boolean(report?.moneyAccount),
    retry: noRetryOn4xx,
  });

  const result = useQuery({
    queryKey: ['report', name, query],
    queryFn: () =>
      api
        .getReport(/** @type {string} */ (name), query)
        .then((/** @type {any} */ r) => r?.data ?? r),
    enabled: canView && Boolean(report) && !problem,
    placeholderData: keepPreviousData,
    retry: noRetryOn4xx,
  });

  const gate = accessState({
    access,
    allowed: canView,
    title: report?.title ?? 'Report',
    what: 'financial reports',
    breadcrumb: reportsCrumb,
  });
  if (gate) return gate;
  if (!report) {
    return (
      <>
        <PageHeader title="Report not found" breadcrumb={reportsCrumb} />
        <MessageBar kind="info">
          This report does not exist. <Link to="/finance/reports">See all reports</Link>.
        </MessageBar>
      </>
    );
  }

  /** @param {Partial<import('../reports/helpers.js').ReportFilters>} change */
  const setFilters = (change) =>
    setParams((prev) => reportFiltersToParams({ ...readReportFilters(prev), ...change }, report), {
      replace: true,
    });

  async function download() {
    if (!report) return;
    setDownloading(true);
    setDownloadError('');
    try {
      await api.downloadReportCsv(report.name, query, csvFileName(report, filters));
    } catch (err) {
      setDownloadError(errorMessage(err));
    } finally {
      setDownloading(false);
    }
  }

  const data = /** @type {any} */ (result.data);
  const ready = !problem && result.isSuccess && !result.isPlaceholderData && data;
  const compareOn = Boolean(report.compare && filters.compareFrom && filters.compareTo);
  const shownPartyName =
    data?.party?.name ?? data?.customer?.name ?? data?.vendor?.name ?? partyName;
  const accounts = /** @type {any[]} */ (moneyAccounts.data ?? []);

  return (
    <>
      <PageHeader
        title={report.title}
        breadcrumb={<span className="print:hidden">{reportsCrumb}</span>}
        actions={
          <ReportActions onDownload={download} downloading={downloading} disabled={!ready} />
        }
      />

      <div className="mb-4 flex flex-wrap items-end gap-3 print:hidden">
        {report.party && (
          <div className="mb-2 min-w-0 flex-1 basis-64">
            <PartyPicker
              label={report.party === 'customer' ? 'Customer' : 'Vendor'}
              party={
                filters.partyId ? { id: filters.partyId, name: shownPartyName || 'Chosen' } : null
              }
              onPick={(p) => {
                setPartyName(p?.name ?? '');
                setFilters({ partyId: p?.id ?? '' });
              }}
              queryKey={`report-options-${report.party}`}
              search={(q) => api.listReportOptions(report.party, q)}
            />
          </div>
        )}
        {report.moneyAccount && (
          <div className="mb-2 min-w-0 flex-1 basis-64">
            <label htmlFor="report-account" className="mb-1 block font-bold">
              Cash or bank account
            </label>
            <select
              id="report-account"
              className={SELECT}
              value={filters.accountId}
              onChange={(e) => setFilters({ accountId: e.target.value })}
            >
              <option value="">Choose an account</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {moneyAccountLabel(a)} ({moneyKindLabel(a.kind)})
                </option>
              ))}
            </select>
          </div>
        )}
        {report.dates === 'asOf' ? (
          <TextField
            label="On date"
            type="date"
            className="mb-2 basis-40"
            value={filters.asOf}
            onChange={(e) => setFilters({ asOf: e.target.value })}
          />
        ) : (
          <>
            <TextField
              label="From"
              type="date"
              className="mb-2 basis-40"
              value={filters.from}
              onChange={(e) => setFilters({ from: e.target.value })}
            />
            <TextField
              label="To"
              type="date"
              className="mb-2 basis-40"
              value={filters.to}
              onChange={(e) => setFilters({ to: e.target.value })}
            />
          </>
        )}
        {report.compare && (
          <>
            <TextField
              label="Compare from"
              type="date"
              className="mb-2 basis-40"
              helper="Optional"
              value={filters.compareFrom}
              onChange={(e) => setFilters({ compareFrom: e.target.value })}
            />
            <TextField
              label="Compare to"
              type="date"
              className="mb-2 basis-40"
              helper="Optional"
              value={filters.compareTo}
              onChange={(e) => setFilters({ compareTo: e.target.value })}
            />
          </>
        )}
      </div>

      {moneyAccounts.isError && (
        <LoadError
          className="mb-4"
          error={moneyAccounts.error}
          onRetry={() => moneyAccounts.refetch()}
        />
      )}
      {downloadError && (
        <MessageBar kind="error" className="mb-4">
          {downloadError}
        </MessageBar>
      )}

      {problem ? (
        <p className="border border-line p-4">{problem}</p>
      ) : result.isError ? (
        <LoadError error={result.error} onRetry={() => result.refetch()} />
      ) : result.isPending ? (
        <p className="text-ink-secondary">Loading the report…</p>
      ) : (
        <ReportBody
          report={report}
          data={data}
          filters={filters}
          compare={compareOn}
          partyName={shownPartyName}
          busy={result.isFetching}
        />
      )}
    </>
  );
}

/**
 * @param {{ report: import('../reports/helpers.js').ReportDef, data: any, filters: import('../reports/helpers.js').ReportFilters, compare: boolean, partyName: string, busy: boolean }} p
 */
function ReportBody({ report, data, filters, compare, partyName, busy }) {
  const when =
    report.dates === 'asOf'
      ? `On ${formatDate(filters.asOf)}`
      : `From ${formatDate(filters.from)} to ${formatDate(filters.to)}`;
  const heading = (
    <p className="mb-2">
      {partyName && <strong className="me-2">{partyName}</strong>}
      {when}
      {compare &&
        ` (compared with ${formatDate(filters.compareFrom)} to ${formatDate(filters.compareTo)})`}
      {data?.currency && ` · ${data.currency}`}
    </p>
  );

  if (report.layout === 'sections') {
    const sections = reportSections(data);
    return (
      <>
        {heading}
        {data?.balanced === false && (
          <MessageBar kind="warning" className="mb-4">
            The balance sheet does not balance. Tell your Salesnergy support team.
          </MessageBar>
        )}
        {sections.length === 0 ? (
          <p className="border border-line p-4">Nothing has been posted in these dates.</p>
        ) : (
          <ReportSections sections={sections} compare={compare} busy={busy} />
        )}
        <SummaryList lines={summaryLines(data)} compare={compare} />
      </>
    );
  }

  const rows = reportRows(data);
  const columns = report.columns ?? [];
  const opening = data?.openingBalance;
  const closing = data?.closingBalance;
  const totals = data?.totals ?? {
    debit: data?.totalDebit,
    credit: data?.totalCredit,
    moneyIn: data?.totalIn ?? data?.totalInflow,
    moneyOut: data?.totalOut ?? data?.totalOutflow,
    net: data?.netChange,
  };
  return (
    <>
      {heading}
      {report.layout === 'statement' && opening !== undefined && (
        <p className="mb-2">
          Opening balance: <strong>{money(opening)}</strong>
        </p>
      )}
      {rows.length === 0 ? (
        <p className="border border-line p-4">Nothing to show for these dates. Change the dates.</p>
      ) : (
        <ReportTable columns={columns} rows={rows} totals={totals} busy={busy} />
      )}
      {report.layout === 'statement' && closing !== undefined && (
        <p className="mt-2">
          Closing balance: <strong>{money(closing)}</strong>
        </p>
      )}
      {['withholding', 'cash-flow'].includes(report.name) && (
        <SummaryList lines={summaryLines(data)} />
      )}
    </>
  );
}
