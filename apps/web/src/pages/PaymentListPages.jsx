import { Link } from 'react-router';
import {
  BILL_STATUSES,
  EXPENSE_STATUSES,
  RECEIPT_STATUSES,
  VENDOR_PAYMENT_STATUSES,
} from '@salesnergy/shared';
import { useAuth } from '../auth/AuthContext.jsx';
import { formatDate } from '../lib/dates.js';
import { formatAmount } from '../lib/money.js';
import { docTotals } from '../invoices/helpers.js';
import { DocListPage } from '../payments/common.jsx';
import { chequeStatusLabel, docStatusLabel, methodLabel } from '../payments/helpers.js';

/** @param {any} v */
const money = (v) => formatAmount(v ?? '');

/** Customer receipts list (goal 20). */
export function ReceiptsPage() {
  const { api } = useAuth();
  return (
    <DocListPage
      title="Receipts"
      what="receipts"
      viewKey="finance.receipt.view"
      newKey="finance.receipt.manage"
      newTo="/receipts/new"
      newText="Record a receipt"
      queryKey="receipts"
      statuses={RECEIPT_STATUSES}
      searchHelp="Receipt number, customer or cheque number."
      emptyText="No receipts yet. Record money received from a customer."
      load={(q) => api.listReceipts(q)}
      renderRow={(r) => (
        <>
          <div className="min-w-0">
            <Link to={`/receipts/${r.id}`} className="font-bold">
              {r.number || 'Draft receipt'}
            </Link>
            <p className="break-words">{r.customerName}</p>
          </div>
          <div className="min-w-0">
            <p>{docStatusLabel(r.status)}</p>
            <p>
              {r.currency} {money(r.amount)}
            </p>
          </div>
          <div className="min-w-0 text-sm text-ink-secondary">
            {r.receiptDate && <p>{formatDate(r.receiptDate)}</p>}
            <p>
              {methodLabel(r.method)}
              {r.cheque?.status ? ` · ${chequeStatusLabel(r.cheque.status)}` : ''}
            </p>
          </div>
        </>
      )}
    />
  );
}

/** Vendor bills list (goal 20). */
export function BillsPage() {
  const { api } = useAuth();
  return (
    <DocListPage
      title="Bills"
      what="bills"
      viewKey="finance.payable.view"
      newKey="finance.payable.manage"
      newTo="/bills/new"
      newText="Enter a bill"
      queryKey="bills"
      statuses={BILL_STATUSES}
      searchHelp="Bill number, vendor bill number or vendor name."
      emptyText="No bills yet. Enter a bill when a vendor sends one."
      load={(q) => api.listBills(q)}
      renderRow={(b) => (
        <>
          <div className="min-w-0">
            <Link to={`/bills/${b.id}`} className="font-bold">
              {b.number || 'Draft bill'}
            </Link>
            <p className="break-words">{b.vendorName}</p>
            {b.vendorBillNumber && (
              <p className="text-sm text-ink-secondary">Vendor bill {b.vendorBillNumber}</p>
            )}
          </div>
          <div className="min-w-0">
            <p>{docStatusLabel(b.status)}</p>
            <p>
              {b.currency} {money(docTotals(b).total)}
            </p>
          </div>
          <div className="min-w-0 text-sm text-ink-secondary">
            {b.billDate && <p>Dated {formatDate(b.billDate)}</p>}
            {b.dueDate && <p>Due {formatDate(b.dueDate)}</p>}
          </div>
        </>
      )}
    />
  );
}

/** Vendor payments list (goal 20). */
export function VendorPaymentsPage() {
  const { api } = useAuth();
  return (
    <DocListPage
      title="Vendor payments"
      what="vendor payments"
      viewKey="finance.payable.view"
      newKey="finance.payable.manage"
      newTo="/vendor-payments/new"
      newText="Pay a vendor"
      queryKey="vendor-payments"
      statuses={VENDOR_PAYMENT_STATUSES}
      searchHelp="Payment number or vendor name."
      emptyText="No vendor payments yet."
      load={(q) => api.listVendorPayments(q)}
      renderRow={(p) => (
        <>
          <div className="min-w-0">
            <Link to={`/vendor-payments/${p.id}`} className="font-bold">
              {p.number || 'Draft payment'}
            </Link>
            <p className="break-words">{p.vendorName}</p>
          </div>
          <div className="min-w-0">
            <p>{docStatusLabel(p.status)}</p>
            <p>
              {p.currency} {money(p.amount)}
            </p>
          </div>
          <div className="min-w-0 text-sm text-ink-secondary">
            {p.paymentDate && <p>{formatDate(p.paymentDate)}</p>}
            <p>{methodLabel(p.method)}</p>
          </div>
        </>
      )}
    />
  );
}

/** Expenses list (goal 20). */
export function ExpensesPage() {
  const { api } = useAuth();
  return (
    <DocListPage
      title="Expenses"
      what="expenses"
      viewKey="finance.expense.view"
      newKey="finance.expense.manage"
      newTo="/expenses/new"
      newText="Record an expense"
      queryKey="expenses"
      statuses={EXPENSE_STATUSES}
      searchHelp="Expense number, payee or reference."
      emptyText="No expenses yet. Record spending paid from cash, bank or petty cash."
      load={(q) => api.listExpenses(q)}
      renderRow={(x) => (
        <>
          <div className="min-w-0">
            <Link to={`/expenses/${x.id}`} className="font-bold">
              {x.number || 'Draft expense'}
            </Link>
            <p className="break-words">{x.payee}</p>
          </div>
          <div className="min-w-0">
            <p>{docStatusLabel(x.status)}</p>
            <p>
              {x.currency} {money(docTotals(x).total)}
            </p>
          </div>
          <div className="min-w-0 text-sm text-ink-secondary">
            {x.expenseDate && <p>{formatDate(x.expenseDate)}</p>}
            {x.moneyAccountName && <p>{x.moneyAccountName}</p>}
          </div>
        </>
      )}
    />
  );
}
