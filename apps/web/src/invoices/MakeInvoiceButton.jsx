import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { Button, MessageBar } from '@salesnergy/ui';
import { useAuth } from '../auth/AuthContext.jsx';
import { errorMessage } from '../lib/forms.js';
import { useCrmAccess } from '../customers/common.jsx';
import { canInvoiceOrder } from './helpers.js';

/**
 * "Make invoice" on a sales order that is confirmed or later and not fully invoiced. Shown only with
 * `finance.invoice.manage` (the server checks again). The new draft invoice takes every quantity
 * still to invoice; it opens straight away so the user can check and post it.
 * @param {{ order: any }} props
 */
export function MakeInvoiceButton({ order }) {
  const { api } = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const access = useCrmAccess();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');

  if (!access.can('finance.invoice.manage') || !canInvoiceOrder(order)) return null;

  async function make() {
    setBusy(true);
    setProblem('');
    try {
      const r = /** @type {any} */ (await api.createSalesInvoice({ salesOrderId: order.id }));
      const invoice = r?.data ?? r;
      queryClient.invalidateQueries({ queryKey: ['invoices'] });
      queryClient.invalidateQueries({ queryKey: ['sales-order', order.id] });
      navigate(`/invoices/${invoice.id}`);
    } catch (err) {
      setProblem(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <div className="mb-6">
      <Button busy={busy} busyText="Making…" onClick={make}>
        Make invoice
      </Button>
      {problem && (
        <MessageBar kind="error" className="mt-3">
          {problem}{' '}
          <Link to={`/invoices?search=${encodeURIComponent(order.number ?? '')}`}>
            See invoices for this order
          </Link>
        </MessageBar>
      )}
    </div>
  );
}
