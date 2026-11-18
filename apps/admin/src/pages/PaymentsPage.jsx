// @ts-check
import { useCallback, useEffect, useState } from 'react';
import { Button, MessageBar, PageHeader, TextField } from '@salesnergy/ui';
import { usePlatformAuth } from '../auth/PlatformAuthContext.jsx';

export function PaymentsPage() {
  const { api } = usePlatformAuth();
  const [queue, setQueue] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(/** @type {string | null} */ (null));
  const [successMsg, setSuccessMsg] = useState(/** @type {string | null} */ (null));

  // Modal review state
  const [activeItem, setActiveItem] = useState(/** @type {any | null} */ (null));
  const [decision, setDecision] = useState(
    /** @type {'approve' | 'reject' | 'need_more_info' | null} */ (null),
  );
  const [reason, setReason] = useState('');
  const [ackWarnings, setAckWarnings] = useState(false);
  const [reviewBusy, setReviewBusy] = useState(false);
  const [modalError, setModalError] = useState(/** @type {string | null} */ (null));

  const fetchQueue = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const res = await api.getPaymentQueue();
      setQueue(res.queue ?? []);
    } catch (err) {
      setError(err?.message ?? 'Failed to load verification queue.');
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    fetchQueue();
  }, [fetchQueue]);

  function openReview(item, selectedDecision) {
    setActiveItem(item);
    setDecision(selectedDecision);
    setReason('');
    setAckWarnings(false);
    setModalError(null);
  }

  function closeModal() {
    setActiveItem(null);
    setDecision(null);
    setReason('');
    setAckWarnings(false);
    setModalError(null);
  }

  async function handleConfirmReview(e) {
    e.preventDefault();
    if (!activeItem || !decision) return;

    const submissionId = activeItem.submission_id ?? activeItem.id;
    const hasWarnings = activeItem.warnings && activeItem.warnings.length > 0;

    if (decision === 'approve' && hasWarnings && !ackWarnings) {
      setModalError('You must acknowledge the fraud/mismatch warning before approving.');
      return;
    }

    if ((decision === 'reject' || decision === 'need_more_info') && reason.trim().length < 5) {
      setModalError('Please provide a reason of at least 5 characters for the company.');
      return;
    }

    setReviewBusy(true);
    setModalError(null);

    try {
      await api.reviewPayment(submissionId, {
        decision,
        reason: reason.trim() || undefined,
        acknowledgeWarnings: hasWarnings ? ackWarnings : undefined,
      });

      setSuccessMsg(
        `Payment submission ${submissionId.slice(0, 8)} successfully ${
          decision === 'approve'
            ? 'approved and subscription activated'
            : decision === 'reject'
              ? 'rejected'
              : 'marked as needing more info'
        }.`,
      );
      closeModal();
      await fetchQueue();
    } catch (err) {
      setModalError(err?.message ?? 'Failed to complete review.');
    } finally {
      setReviewBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Payment Review Queue"
        actions={
          <Button variant="secondary" onClick={() => fetchQueue()} busy={loading}>
            Refresh Queue
          </Button>
        }
      />

      {error && <MessageBar kind="error">{error}</MessageBar>}
      {successMsg && <MessageBar kind="success">{successMsg}</MessageBar>}

      <div className="border border-line bg-page">
        <div className="border-b border-separator p-4 bg-table-header">
          <p className="text-sm font-bold">Pending Bank Proofs ({queue.length})</p>
          <p className="text-xs text-ink-secondary">
            Cross-tenant payment proofs submitted by customers. Verify reference numbers and exact
            amounts against Salesnergy bank account statements before approving.
          </p>
        </div>

        {loading ? (
          <div className="p-8 text-center text-ink-secondary" role="status">
            Loading verification queue…
          </div>
        ) : queue.length === 0 ? (
          <div className="p-8 text-center text-ink-secondary">
            Queue is clear. No pending payment proofs require review.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm border-collapse">
              <thead>
                <tr className="border-b border-separator bg-table-header">
                  <th className="p-3 font-bold">Date</th>
                  <th className="p-3 font-bold">Company</th>
                  <th className="p-3 font-bold">Invoice #</th>
                  <th className="p-3 font-bold">Amount (PKR)</th>
                  <th className="p-3 font-bold">Method / Ref</th>
                  <th className="p-3 font-bold">Warnings</th>
                  <th className="p-3 font-bold text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {queue.map((item) => {
                  const id = item.submission_id ?? item.id;
                  const warnings = item.warnings ?? [];
                  const hasDuplicateRef = warnings.includes('duplicate_reference');
                  const hasAmountMismatch = warnings.includes('amount_mismatch');

                  return (
                    <tr key={id} className="border-b border-separator hover:bg-table-header/50">
                      <td className="p-3 whitespace-nowrap">
                        {item.payment_date
                          ? new Date(item.payment_date).toLocaleDateString()
                          : item.created_at
                            ? new Date(item.created_at).toLocaleDateString()
                            : '—'}
                      </td>
                      <td className="p-3">
                        <div className="font-bold">
                          {item.tenant_name ?? item.company_name ?? '—'}
                        </div>
                        <div className="text-xs text-ink-secondary">
                          {item.tenant_code ?? item.company_code}
                        </div>
                      </td>
                      <td className="p-3 font-mono text-xs">
                        {item.invoice_number ?? item.invoice_id ?? '—'}
                      </td>
                      <td className="p-3 font-mono font-bold">
                        ₨ {Number(item.amount_pkr ?? 0).toLocaleString()}
                      </td>
                      <td className="p-3">
                        <div className="font-mono text-xs font-bold">
                          {item.reference_number ?? '—'}
                        </div>
                        <div className="text-xs text-ink-secondary">
                          {item.payer_bank_name ? `${item.payer_bank_name} • ` : ''}
                          {item.payer_account_name ?? ''}
                        </div>
                      </td>
                      <td className="p-3">
                        {warnings.length === 0 ? (
                          <span className="text-xs text-success font-bold">None</span>
                        ) : (
                          <div className="flex flex-col gap-1">
                            {hasDuplicateRef && (
                              <span className="inline-block border border-error bg-page px-1.5 py-0.5 text-xs font-bold text-error">
                                Duplicate Ref!
                              </span>
                            )}
                            {hasAmountMismatch && (
                              <span className="inline-block border border-warning bg-page px-1.5 py-0.5 text-xs font-bold text-warning">
                                Amount Mismatch!
                              </span>
                            )}
                            {!hasDuplicateRef && !hasAmountMismatch && (
                              <span className="inline-block border border-warning bg-page px-1.5 py-0.5 text-xs font-bold text-warning">
                                {warnings.join(', ')}
                              </span>
                            )}
                          </div>
                        )}
                      </td>
                      <td className="p-3 text-right whitespace-nowrap">
                        <div className="inline-flex gap-2 justify-end">
                          <Button
                            variant="primary"
                            className="min-h-[32px] px-2.5 py-1 text-xs"
                            onClick={() => openReview(item, 'approve')}
                          >
                            Approve
                          </Button>
                          <Button
                            variant="secondary"
                            className="min-h-[32px] px-2.5 py-1 text-xs"
                            onClick={() => openReview(item, 'need_more_info')}
                          >
                            Need Info
                          </Button>
                          <Button
                            variant="danger"
                            className="min-h-[32px] px-2.5 py-1 text-xs"
                            onClick={() => openReview(item, 'reject')}
                          >
                            Reject
                          </Button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Review Confirmation Modal */}
      {activeItem && decision && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
        >
          <div className="w-full max-w-lg border-2 border-line bg-page p-6 text-ink shadow-lg">
            <h2 className="text-xl font-bold mb-3">
              {decision === 'approve'
                ? 'Approve Payment Proof'
                : decision === 'reject'
                  ? 'Reject Payment Proof'
                  : 'Request More Information'}
            </h2>

            <div className="mb-4 text-sm text-ink-secondary border-b border-separator pb-3">
              <p>
                <strong>Company:</strong> {activeItem.tenant_name ?? activeItem.company_name}
              </p>
              <p>
                <strong>Amount:</strong> ₨ {Number(activeItem.amount_pkr ?? 0).toLocaleString()}
              </p>
              <p>
                <strong>Reference:</strong> {activeItem.reference_number ?? '—'}
              </p>
            </div>

            {modalError && (
              <MessageBar kind="error" className="mb-4">
                {modalError}
              </MessageBar>
            )}

            <form onSubmit={handleConfirmReview} className="flex flex-col gap-4">
              {decision === 'approve' && activeItem.warnings?.length > 0 && (
                <div className="border-2 border-warning p-3 bg-page">
                  <p className="font-bold text-warning text-sm mb-2">
                    Warning: This submission flagged anomalies!
                  </p>
                  <ul className="list-disc list-inside text-xs text-ink mb-3">
                    {activeItem.warnings.map((w) => (
                      <li key={w}>{w}</li>
                    ))}
                  </ul>
                  <label className="flex items-center gap-2 text-xs font-bold cursor-pointer">
                    <input
                      type="checkbox"
                      checked={ackWarnings}
                      onChange={(e) => setAckWarnings(e.target.checked)}
                      className="h-4 w-4"
                    />
                    I have verified this transfer manually and acknowledge the warnings.
                  </label>
                </div>
              )}

              {(decision === 'reject' || decision === 'need_more_info') && (
                <TextField
                  label="Reason for Customer"
                  required
                  placeholder={
                    decision === 'reject'
                      ? 'e.g. Reference number not found on bank statement.'
                      : 'e.g. Deposit slip image is unreadable, please re-upload clear proof.'
                  }
                  helper="This reason will be visible to the company owner on their billing screen."
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                />
              )}

              <div className="mt-2 flex justify-end gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  disabled={reviewBusy}
                  onClick={closeModal}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  variant={decision === 'reject' ? 'danger' : 'primary'}
                  busy={reviewBusy}
                  busyText="Submitting…"
                >
                  Confirm{' '}
                  {decision === 'approve'
                    ? 'Approval'
                    : decision === 'reject'
                      ? 'Rejection'
                      : 'Request'}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
