import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { Button, MessageBar } from '@salesnergy/ui';
import { useAuth } from '../auth/AuthContext.jsx';
import { ApiError } from '../lib/api.js';
import { errorMessage } from '../lib/forms.js';
import { useCrmAccess } from '../customers/common.jsx';
import { useOrderWords } from './words.js';

/**
 * "Make sales order" on an accepted quotation. Shown only with `sales.order.manage` (the server
 * checks again). One order per quotation: on 409 ORDER_EXISTS it links to the existing order.
 * @param {{ quotationId: string, quotationNumber?: string }} props
 */
export function MakeOrderButton({ quotationId, quotationNumber = '' }) {
  const { api } = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const words = useOrderWords();
  const access = useCrmAccess();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [exists, setExists] = useState(false);

  if (!access.can('sales.order.manage')) return null;

  async function make() {
    setBusy(true);
    setProblem('');
    setExists(false);
    try {
      const r = /** @type {any} */ (await api.createSalesOrder(quotationId));
      const order = r?.data ?? r;
      queryClient.invalidateQueries({ queryKey: ['sales-orders'] });
      navigate(`/sales-orders/${order.id}`);
    } catch (err) {
      setExists(err instanceof ApiError && err.code === 'ORDER_EXISTS');
      setProblem(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <div className="mb-4">
      <Button busy={busy} busyText="Making…" onClick={make}>
        Make {words.orderLc}
      </Button>
      {problem && (
        <MessageBar kind={exists ? 'info' : 'error'} className="mt-3">
          {problem}
          {exists && (
            <>
              {' '}
              <Link to={`/sales-orders?search=${encodeURIComponent(quotationNumber)}`}>
                Find the {words.orderLc}
              </Link>
            </>
          )}
        </MessageBar>
      )}
    </div>
  );
}
