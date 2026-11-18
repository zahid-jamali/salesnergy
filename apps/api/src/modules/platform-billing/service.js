// @ts-check
// Payment review for Salesnergy billing staff. Runs on the separate platform database role, which is the
// only role allowed to run the review functions; the database re-checks the reviewer and the state.
import { AppError } from '../../lib/errors.js';

/** @typedef {{ ip?: string, userAgent?: string, requestId?: string }} RequestMeta */

const STATUS_BY_DECISION = {
  approve: 'approved',
  reject: 'rejected',
  need_more_info: 'need_more_info',
};

/** Turns database refusals into plain answers. @param {any} err */
function mapReviewError(err) {
  switch (err?.code) {
    case '42501':
      return new AppError('FORBIDDEN', 403, 'You do not have permission to do this.');
    case 'P0002':
      return new AppError('NOT_FOUND', 404, 'This payment was not found.');
    case '55000':
      return new AppError('ALREADY_REVIEWED', 409, 'This payment was already reviewed.');
    case '22023':
      return new AppError('REASON_REQUIRED', 400, 'Write a short reason the company will see.');
    default:
      return err;
  }
}

/** @param {any} row */
const toQueueItem = (row) => ({
  id: row.id,
  tenantId: row.tenant_id,
  companyCode: row.company_code,
  companyName: row.company_name,
  invoiceId: row.invoice_id,
  invoiceNumber: row.invoice_number,
  paymentReference: row.payment_reference,
  packageCode: row.package_code,
  packageName: row.package_name,
  // Exact decimal text from PostgreSQL numeric.
  amount: String(row.amount),
  invoiceAmount: String(row.invoice_amount),
  currency: row.currency,
  bankName: row.bank_name,
  transactionReference: row.transaction_reference,
  paymentDate: row.payment_date,
  payerName: row.payer_name,
  notes: row.notes,
  status: row.status,
  submittedAt: row.created_at,
  warnings: [
    ...(row.amount_mismatch ? ['The amount paid is different from the invoice amount.'] : []),
    ...(row.duplicate_reference ? ['This transaction reference was used in another payment.'] : []),
  ],
});

/** @param {{ platformDb?: import('knex').Knex | null }} deps */
export function createPlatformBillingService({ platformDb }) {
  const db = () => {
    if (!platformDb) {
      throw new AppError(
        'NOT_CONFIGURED',
        503,
        'Payment review is not set up on this server (DATABASE_PLATFORM_URL).',
      );
    }
    return platformDb;
  };

  return {
    /** Submissions waiting for review, oldest first, with mismatch and duplicate warnings. */
    async listQueue() {
      const r = await db().raw('select * from platform_list_verification_queue()');
      return r.rows.map(toQueueItem);
    },

    /**
     * @param {{ id: string }} reviewer platform user (from authenticatePlatform)
     * @param {string} submissionId
     * @param {{ decision: 'approve' | 'reject' | 'need_more_info', reason?: string, acknowledgeWarnings?: boolean }} input
     * @param {RequestMeta} meta
     */
    async review(reviewer, submissionId, input, meta) {
      const pdb = db();
      const auditRow = (action, values) => ({
        actor_platform_id: reviewer.id,
        action,
        entity_type: 'payment_submission',
        entity_id: submissionId,
        new_values: values,
        ip: meta.ip ?? null,
        user_agent: meta.userAgent?.slice(0, 300) ?? null,
        request_id: meta.requestId ?? null,
      });
      try {
        const queue = await pdb.raw('select * from platform_list_verification_queue()');
        const row = queue.rows.find((q) => q.id === submissionId);
        const item = row ? toQueueItem(row) : null;
        // A wrong amount or a reused reference must be confirmed on purpose before approving.
        if (input.decision === 'approve' && item?.warnings.length && !input.acknowledgeWarnings) {
          throw new AppError(
            'WARNINGS_NOT_ACKNOWLEDGED',
            409,
            'Check the warnings for this payment and confirm before approving.',
            { warnings: item.warnings },
          );
        }
        const status = await pdb.transaction(async (trx) => {
          let result;
          try {
            const r = await trx.raw('select platform_review_payment(?, ?, ?, ?) as status', [
              submissionId,
              reviewer.id,
              input.decision,
              input.reason ?? null,
            ]);
            result = r.rows[0].status;
          } catch (err) {
            throw mapReviewError(err);
          }
          await trx('platform_audit_log').insert(
            auditRow(`platform.payment_${input.decision}`, {
              status: result,
              reason: input.reason ?? null,
              amount: item?.amount ?? null,
              invoiceAmount: item?.invoiceAmount ?? null,
              warnings: item?.warnings ?? [],
              warningsAcknowledged: Boolean(input.acknowledgeWarnings),
            }),
          );
          return result;
        });
        if (status !== STATUS_BY_DECISION[input.decision]) {
          throw new AppError('INTERNAL_ERROR', 500, 'The review could not be saved.');
        }
        return { id: submissionId, status };
      } catch (err) {
        // Refused attempts are recorded too (outside the rolled-back transaction).
        if (err instanceof AppError) {
          await pdb('platform_audit_log')
            .insert(
              auditRow('platform.payment_review_refused', {
                decision: input.decision,
                code: err.code,
              }),
            )
            .catch(() => {});
        }
        throw err;
      }
    },
  };
}

/** @typedef {ReturnType<typeof createPlatformBillingService>} PlatformBillingService */
