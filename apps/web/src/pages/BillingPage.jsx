// @ts-check
import { useCallback, useEffect, useState } from 'react';
import { Button, MessageBar, PageHeader, TextField } from '@salesnergy/ui';
import { useAuth } from '../auth/AuthContext.jsx';
import { errorMessage } from '../lib/forms.js';
import { formatAmount } from '../lib/money.js';

export function BillingPage() {
  const { api } = useAuth();

  const [loading, setLoading] = useState(true);
  const [globalError, setGlobalError] = useState('');
  const [globalSuccess, setGlobalSuccess] = useState('');

  const [entitlements, setEntitlements] = useState(/** @type {any} */ (null));
  const [bankAccounts, setBankAccounts] = useState(/** @type {any[]} */ ([]));
  const [invoices, setInvoices] = useState(/** @type {any[]} */ ([]));
  const [packages, setPackages] = useState(/** @type {any[]} */ ([]));

  // Payment submission modal/form state
  const [selectedInvoice, setSelectedInvoice] = useState(/** @type {any} */ (null));
  const [submittingPayment, setSubmittingPayment] = useState(false);
  const [paymentForm, setPaymentForm] = useState({
    amount: '',
    bankName: 'Meezan Bank Limited',
    transactionReference: '',
    paymentDate: new Date().toISOString().slice(0, 10),
    payerName: '',
    notes: '',
  });

  // New invoice generation form state
  const [showUpgradeModal, setShowUpgradeModal] = useState(false);
  const [generatingInvoice, setGeneratingInvoice] = useState(false);
  const [upgradeForm, setUpgradeForm] = useState({
    packageCode: 'starter',
    billingCycle: 'monthly',
  });

  const loadData = useCallback(async () => {
    try {
      setLoading(true);
      const [entRes, bankRes, invRes, pkgRes] = await Promise.all([
        api.getEntitlements(),
        api.getPlatformBankAccounts(),
        api.getInvoices(),
        api.getPackages(),
      ]);
      setEntitlements(entRes);
      setBankAccounts(bankRes.bankAccounts || []);
      setInvoices(invRes.invoices || []);
      setPackages(pkgRes.packages || []);
    } catch (err) {
      setGlobalError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  async function handleCreateInvoice(e) {
    e.preventDefault();
    setGlobalError('');
    setGlobalSuccess('');
    setGeneratingInvoice(true);
    try {
      const res = await api.createInvoice({
        packageCode: upgradeForm.packageCode,
        billingCycle: upgradeForm.billingCycle,
      });
      setShowUpgradeModal(false);
      setGlobalSuccess(`Invoice ${res.invoice.invoice_number} created successfully.`);
      await loadData();
    } catch (err) {
      setGlobalError(errorMessage(err));
    } finally {
      setGeneratingInvoice(false);
    }
  }

  async function handleSubmitPayment(e) {
    e.preventDefault();
    if (!selectedInvoice) return;
    setGlobalError('');
    setGlobalSuccess('');
    setSubmittingPayment(true);
    try {
      await api.submitPaymentProof(selectedInvoice.id, {
        amount: String(paymentForm.amount || selectedInvoice.amount).trim(),
        bankName: paymentForm.bankName,
        transactionReference: paymentForm.transactionReference,
        paymentDate: paymentForm.paymentDate,
        payerName: paymentForm.payerName,
        notes: paymentForm.notes,
      });
      setSelectedInvoice(null);
      setGlobalSuccess(
        'Payment proof submitted successfully! Our billing team will verify it shortly.',
      );
      await loadData();
    } catch (err) {
      setGlobalError(errorMessage(err));
    } finally {
      setSubmittingPayment(false);
    }
  }

  if (loading) {
    return (
      <div className="p-8 text-center text-ink-secondary" role="status">
        Loading billing details…
      </div>
    );
  }

  const pkg = entitlements?.package;
  const sub = entitlements?.subscription;
  const usage = entitlements?.usage;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-line pb-4">
        <PageHeader
          title="Subscription & Billing"
          intro="Manage your company subscription plan, view bank transfer instructions, and submit payment proofs."
        />
        <Button variant="primary" onClick={() => setShowUpgradeModal(true)}>
          Upgrade / Renew Plan
        </Button>
      </div>

      {globalError && <MessageBar kind="error">{globalError}</MessageBar>}
      {globalSuccess && <MessageBar kind="success">{globalSuccess}</MessageBar>}

      {/* 1. Current Plan Card */}
      <div className="border border-line p-6 bg-page">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-3">
          <div>
            <span className="text-xs uppercase tracking-wide text-ink-secondary font-bold">
              Current Plan
            </span>
            <h2 className="text-xl font-bold">{pkg?.name || 'Free Forever'}</h2>
          </div>
          <span
            className={`px-3 py-1 text-xs font-bold uppercase border ${
              sub?.isSuspended
                ? 'border-error text-error'
                : sub?.status === 'active'
                  ? 'border-ink bg-line/20'
                  : 'border-line text-ink-secondary'
            }`}
          >
            {sub?.status || 'Active'}
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-4 text-sm">
          <div>
            <span className="text-ink-secondary block">Billing Cycle</span>
            <strong className="capitalize">{sub?.billingCycle || 'Monthly'}</strong>
          </div>
          <div>
            <span className="text-ink-secondary block">User Seats</span>
            <strong>
              {usage?.activeUsers} used of {entitlements?.limits?.maxUsers || 2} included
            </strong>
          </div>
          <div>
            <span className="text-ink-secondary block">Current Period Renewal</span>
            <strong>
              {sub?.currentPeriodEndsAt
                ? new Date(sub.currentPeriodEndsAt).toLocaleDateString()
                : 'Free Tier (No Expiry)'}
            </strong>
          </div>
        </div>
      </div>

      {/* 2. Official Bank Accounts for Deposit */}
      <div className="border border-line p-6 bg-page space-y-4">
        <div>
          <h2 className="text-lg font-bold">Official Bank Transfer Accounts</h2>
          <p className="text-sm text-ink-secondary">
            {bankAccounts.length
              ? 'Use one of the verified accounts below for a subscription payment.'
              : 'Bank transfer instructions are currently unavailable. Wait for verified account details before paying.'}
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {bankAccounts.map((acc) => (
            <div key={acc.id} className="border border-line p-4 space-y-1.5 text-sm">
              <strong className="text-base block text-ink">{acc.bank_name}</strong>
              <div>
                <span className="text-ink-secondary">Account Title: </span>
                <strong>{acc.account_title}</strong>
              </div>
              <div>
                <span className="text-ink-secondary">Account Number: </span>
                <span className="font-mono font-bold">{acc.account_number}</span>
              </div>
              <div>
                <span className="text-ink-secondary">IBAN: </span>
                <span className="font-mono font-bold text-xs">{acc.iban}</span>
              </div>
            </div>
          ))}
        </div>
        <p className="text-xs text-ink-secondary">
          * Please include your unique <strong>Payment Reference</strong> (from the invoice table
          below) in the transaction note or remarks when transferring funds.
        </p>
      </div>

      {/* 3. Invoices Table */}
      <div className="border border-line p-6 bg-page space-y-4">
        <h2 className="text-lg font-bold">Invoices & Payment History</h2>
        {invoices.length === 0 ? (
          <p className="text-sm text-ink-secondary italic">No invoices issued yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm border-collapse">
              <thead>
                <tr className="border-b border-line text-xs uppercase text-ink-secondary">
                  <th className="py-2 px-3">Invoice #</th>
                  <th className="py-2 px-3">Package</th>
                  <th className="py-2 px-3">Reference Code</th>
                  <th className="py-2 px-3">Amount</th>
                  <th className="py-2 px-3">Due Date</th>
                  <th className="py-2 px-3">Status</th>
                  <th className="py-2 px-3">Action</th>
                </tr>
              </thead>
              <tbody>
                {invoices.map((inv) => (
                  <tr key={inv.id} className="border-b border-line/60">
                    <td className="py-2 px-3 font-mono font-bold">{inv.invoice_number}</td>
                    <td className="py-2 px-3">{inv.package_name}</td>
                    <td className="py-2 px-3 font-mono font-bold">{inv.payment_reference}</td>
                    <td className="py-2 px-3 font-bold">PKR {formatAmount(inv.amount)}</td>
                    <td className="py-2 px-3">{new Date(inv.due_date).toLocaleDateString()}</td>
                    <td className="py-2 px-3">
                      <span
                        className={`px-2 py-0.5 text-xs font-bold uppercase border ${
                          inv.status === 'paid'
                            ? 'border-ink bg-line/20'
                            : inv.status === 'submitted'
                              ? 'border-line bg-page text-ink'
                              : 'border-line text-ink-secondary'
                        }`}
                      >
                        {inv.status}
                      </span>
                    </td>
                    <td className="py-2 px-3">
                      {inv.status === 'pending' && (
                        <Button
                          variant="primary"
                          size="sm"
                          onClick={() => {
                            setSelectedInvoice(inv);
                            setPaymentForm((prev) => ({
                              ...prev,
                              amount: inv.amount,
                            }));
                          }}
                        >
                          Submit Proof
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Payment Proof Modal / Form */}
      {selectedInvoice && (
        <div className="border-2 border-ink p-6 bg-page space-y-4">
          <div className="flex justify-between items-center border-b border-line pb-2">
            <h3 className="font-bold text-lg">
              Submit Payment Proof for Invoice {selectedInvoice.invoice_number}
            </h3>
            <Button variant="secondary" size="sm" onClick={() => setSelectedInvoice(null)}>
              Cancel
            </Button>
          </div>
          <p className="text-sm text-ink-secondary">
            Payment Reference:{' '}
            <strong className="font-mono">{selectedInvoice.payment_reference}</strong> | Amount Due:{' '}
            <strong>PKR {formatAmount(selectedInvoice.amount)}</strong>
          </p>

          <form onSubmit={handleSubmitPayment} className="space-y-4 max-w-xl">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <TextField
                label="Amount Paid (PKR)"
                required
                type="number"
                value={paymentForm.amount}
                onChange={(e) => setPaymentForm({ ...paymentForm, amount: e.target.value })}
              />
              <TextField
                label="Deposited Bank Name"
                required
                value={paymentForm.bankName}
                onChange={(e) => setPaymentForm({ ...paymentForm, bankName: e.target.value })}
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <TextField
                label="Transaction / Reference ID"
                required
                placeholder="e.g. 260384729"
                value={paymentForm.transactionReference}
                onChange={(e) =>
                  setPaymentForm({ ...paymentForm, transactionReference: e.target.value })
                }
                helper="The unique receipt number from your bank transfer."
              />
              <TextField
                label="Payment Date"
                required
                type="date"
                value={paymentForm.paymentDate}
                onChange={(e) => setPaymentForm({ ...paymentForm, paymentDate: e.target.value })}
              />
            </div>
            <TextField
              label="Payer / Account Title"
              required
              placeholder="Name on sending bank account"
              value={paymentForm.payerName}
              onChange={(e) => setPaymentForm({ ...paymentForm, payerName: e.target.value })}
            />
            <TextField
              label="Notes (Optional)"
              value={paymentForm.notes}
              onChange={(e) => setPaymentForm({ ...paymentForm, notes: e.target.value })}
            />

            <div className="pt-2 flex gap-2">
              <Button variant="primary" type="submit" disabled={submittingPayment}>
                {submittingPayment ? 'Submitting…' : 'Submit Bank Transfer Proof'}
              </Button>
              <Button variant="secondary" type="button" onClick={() => setSelectedInvoice(null)}>
                Cancel
              </Button>
            </div>
          </form>
        </div>
      )}

      {/* Upgrade / Renew Plan Modal */}
      {showUpgradeModal && (
        <div className="border-2 border-ink p-6 bg-page space-y-4">
          <div className="flex justify-between items-center border-b border-line pb-2">
            <h3 className="font-bold text-lg">Generate Plan Invoice</h3>
            <Button variant="secondary" size="sm" onClick={() => setShowUpgradeModal(false)}>
              Cancel
            </Button>
          </div>
          <p className="text-sm text-ink-secondary">
            Select a plan tier and cycle to create an invoice with an official bank payment
            reference.
          </p>

          <form onSubmit={handleCreateInvoice} className="space-y-4 max-w-xl">
            <div className="flex flex-col gap-1">
              <label htmlFor="selectPlan" className="font-bold text-sm">
                Choose Plan
              </label>
              <select
                id="selectPlan"
                className="min-h-[44px] border border-line bg-page px-2 text-base text-ink"
                value={upgradeForm.packageCode}
                onChange={(e) => setUpgradeForm({ ...upgradeForm, packageCode: e.target.value })}
              >
                {packages
                  .filter((p) => p.code !== 'free')
                  .map((p) => (
                    <option key={p.code} value={p.code}>
                      {p.name} — PKR {p.price_monthly.toLocaleString()}/mo ({p.limits?.maxUsers}{' '}
                      users)
                    </option>
                  ))}
              </select>
            </div>

            <div className="flex flex-col gap-1">
              <label htmlFor="selectCycle" className="font-bold text-sm">
                Billing Cycle
              </label>
              <select
                id="selectCycle"
                className="min-h-[44px] border border-line bg-page px-2 text-base text-ink"
                value={upgradeForm.billingCycle}
                onChange={(e) =>
                  setUpgradeForm({
                    ...upgradeForm,
                    billingCycle: /** @type {'monthly' | 'yearly'} */ (e.target.value),
                  })
                }
              >
                <option value="monthly">Monthly</option>
                <option value="yearly">Yearly (Save 15%)</option>
              </select>
            </div>

            <div className="pt-2 flex gap-2">
              <Button variant="primary" type="submit" disabled={generatingInvoice}>
                {generatingInvoice ? 'Generating…' : 'Generate Invoice'}
              </Button>
              <Button variant="secondary" type="button" onClick={() => setShowUpgradeModal(false)}>
                Cancel
              </Button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
