import { useState } from 'react';
import { Link } from 'react-router';
import { Button } from '@salesnergy/ui';
import { ConfirmBox } from '../finance/common.jsx';
import { ReasonBox } from './common.jsx';

/**
 * Buttons and in-page confirmations for a bill or an expense: post, send for approval, approve,
 * change, void and (bills) pay.
 * @param {{
 *   actions: ('edit' | 'submit' | 'approve' | 'post' | 'void' | 'pay')[], name: string, status: string,
 *   busy: boolean, editTo: string, payTo?: string, onOpen: () => void,
 *   onAction: (action: 'submit' | 'approve' | 'post' | 'void', extra: object, done: string, close: () => void) => void,
 * }} p
 */
export function ApprovalActions({ actions, name, status, busy, editTo, payTo, onOpen, onAction }) {
  const [dialog, setDialog] = useState(
    /** @type {null | 'submit' | 'approve' | 'post' | 'void'} */ (null),
  );
  const lower = name.toLowerCase();
  const close = () => setDialog(null);
  /** @param {null | 'submit' | 'approve' | 'post' | 'void'} next */
  const open = (next) => {
    onOpen();
    setDialog(next);
  };
  if (actions.length === 0) return null;

  if (dialog === 'post') {
    return (
      <ConfirmBox
        title={`Post ${lower}?`}
        confirmText="Post"
        busy={busy}
        onCancel={close}
        onConfirm={() => onAction('post', {}, `${name} is posted.`, close)}
      >
        It is recorded in the accounts. To undo it later you will need to void it. Amounts above
        your company's approval limit must be approved by someone else first.
      </ConfirmBox>
    );
  }
  if (dialog === 'submit') {
    return (
      <ConfirmBox
        title={`Send ${lower} for approval?`}
        confirmText="Send for approval"
        busy={busy}
        onCancel={close}
        onConfirm={() => onAction('submit', {}, `${name} is waiting for approval.`, close)}
      >
        A manager who can approve payables will see it. It cannot be changed while it waits.
      </ConfirmBox>
    );
  }
  if (dialog === 'approve') {
    return (
      <ConfirmBox
        title={`Approve ${lower}?`}
        confirmText="Approve"
        busy={busy}
        onCancel={close}
        onConfirm={() => onAction('approve', {}, `${name} is approved and can be posted.`, close)}
      >
        You cannot approve something you entered yourself.
      </ConfirmBox>
    );
  }
  if (dialog === 'void') {
    return (
      <ReasonBox
        title={`Void ${lower}?`}
        confirmText="Void"
        busy={busy}
        onCancel={close}
        onConfirm={(reason) => onAction('void', { reason }, `${name} is void.`, close)}
      >
        {status === 'posted'
          ? 'A reversal is posted in the accounts. This cannot be undone.'
          : 'It is cancelled. This cannot be undone.'}
      </ReasonBox>
    );
  }

  return (
    <div className="mb-6 flex flex-wrap gap-2">
      {actions.includes('approve') && (
        <Button onClick={() => open('approve')} disabled={busy}>
          Approve
        </Button>
      )}
      {actions.includes('post') && (
        <Button onClick={() => open('post')} disabled={busy}>
          Post
        </Button>
      )}
      {actions.includes('pay') && payTo && (
        <Link to={payTo} className="self-center font-bold">
          Pay this bill
        </Link>
      )}
      {actions.includes('submit') && (
        <Button variant="secondary" onClick={() => open('submit')} disabled={busy}>
          Send for approval
        </Button>
      )}
      {actions.includes('edit') && (
        <Link to={editTo} className="self-center font-bold">
          Change
        </Link>
      )}
      {actions.includes('void') && (
        <Button variant="danger" onClick={() => open('void')} disabled={busy}>
          Void
        </Button>
      )}
    </div>
  );
}
