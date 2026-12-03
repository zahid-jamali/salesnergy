import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { DELIVERY_NOTE_STATUS_LABELS } from '@salesnergy/shared';
import { Button, MessageBar, PageHeader } from '@salesnergy/ui';
import { useAuth } from '../auth/AuthContext.jsx';
import { errorMessage } from '../lib/forms.js';

/** Today's date in Pakistan as YYYY-MM-DD. */
const todayInPakistan = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(new Date());

/** @param {string} text serial numbers separated by commas or new lines */
const splitSerials = (text) =>
  text
    .split(/[\n,]+/)
    .map((s) => s.trim())
    .filter(Boolean);

export function DeliveryNotePage() {
  const { id } = useParams();
  const { api } = useAuth();
  const [dn, setDn] = useState(null);
  const [podOpen, setPodOpen] = useState(false);
  const [pod, setPod] = useState({ receiverName: '', receiverPhone: '', proofNotes: '' });
  const [proofFile, setProofFile] = useState(null);
  const [saving, setSaving] = useState(false);
  const [retOpen, setRetOpen] = useState(false);
  const [retReason, setRetReason] = useState('');
  const [retDate, setRetDate] = useState(todayInPakistan());
  const [retLines, setRetLines] = useState([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    try {
      const { data } = await api.getDeliveryNote(id);
      setDn(data);
      setRetLines(
        data.lines.map((l) => ({
          deliveryNoteLineId: l.id,
          description: l.description,
          max: Number(l.quantity) - Number(l.returnedQuantity),
          hasSerials: l.serials.length > 0,
          quantity: '0',
          serialsText: '',
        })),
      );
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [api, id]);

  useEffect(() => {
    load();
  }, [load]);

  async function handleDeliver(e) {
    e.preventDefault();
    setError('');
    setSaving(true);
    try {
      let proofFileId = null;
      if (proofFile) {
        const { file } = await api.uploadFile(proofFile, {
          module: 'delivery_note',
          recordId: id,
          visibility: 'private',
        });
        proofFileId = file.id;
      }
      await api.deliverNote(id, { version: dn.version, ...pod, proofFileId });
      setPodOpen(false);
      setProofFile(null);
      setNotice('Proof of delivery saved.');
      await load();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  async function downloadProof() {
    setError('');
    try {
      const blob = await api.fileBlob(dn.proofFileId);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = dn.proofFileName ?? 'proof-of-delivery';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  async function handleReturn(e) {
    e.preventDefault();
    setError('');
    try {
      const lines = retLines
        .filter((l) => Number(l.quantity) > 0)
        .map((l) => ({
          deliveryNoteLineId: l.deliveryNoteLineId,
          quantity: l.quantity,
          serialNumbers: splitSerials(l.serialsText),
        }));
      await api.returnDeliveryNote(id, { returnDate: retDate, reason: retReason, lines });
      setRetOpen(false);
      setRetReason('');
      setNotice('Return recorded and stock restored.');
      await load();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  if (!dn) return <p className="text-ink-secondary">{error || 'Loading…'}</p>;

  return (
    <div className="space-y-6">
      <PageHeader
        title={`${dn.number} · ${DELIVERY_NOTE_STATUS_LABELS[dn.status] ?? dn.status}`}
        actions={
          <div className="flex flex-wrap gap-2 print:hidden">
            <Link
              to="/delivery-notes"
              className="border border-line px-3 py-1.5 text-sm no-underline"
            >
              Back
            </Link>
            <Button variant="secondary" onClick={() => window.print()}>
              Print
            </Button>
            {dn.status === 'dispatched' && (
              <>
                <Button onClick={() => setPodOpen((v) => !v)}>Mark delivered (POD)</Button>
                <Button
                  variant="secondary"
                  onClick={() => {
                    const reason = window.prompt('Reason for cancelling?');
                    if (reason)
                      api
                        .cancelDeliveryNote(id, { version: dn.version, reason })
                        .then(load)
                        .catch((e) => setError(errorMessage(e)));
                  }}
                >
                  Cancel
                </Button>
              </>
            )}
            {dn.status === 'delivered' && (
              <Button variant="secondary" onClick={() => setRetOpen((v) => !v)}>
                Record return
              </Button>
            )}
          </div>
        }
      />

      {error && <MessageBar tone="error">{error}</MessageBar>}
      {notice && <MessageBar tone="success">{notice}</MessageBar>}

      <div className="grid gap-2 border border-line p-4 text-sm sm:grid-cols-3">
        <div>
          <strong>Customer:</strong> {dn.customerName}
        </div>
        <div>
          <strong>Sales order:</strong> {dn.salesOrderNumber}
        </div>
        <div>
          <strong>Date:</strong> {dn.deliveryDate}
        </div>
        {dn.receiverName && (
          <div className="sm:col-span-3">
            <strong>Received by:</strong> {dn.receiverName} {dn.receiverPhone ?? ''}
          </div>
        )}
        {dn.proofNotes && (
          <div className="sm:col-span-3">
            <strong>Proof notes:</strong> {dn.proofNotes}
          </div>
        )}
        {dn.proofFileId && (
          <div className="sm:col-span-3 print:hidden">
            <strong>Proof file:</strong>{' '}
            <button type="button" className="underline" onClick={downloadProof}>
              {dn.proofFileName ?? 'Download'}
            </button>
          </div>
        )}
      </div>

      {podOpen && (
        <form
          onSubmit={handleDeliver}
          className="grid gap-2 border border-line p-4 text-sm sm:grid-cols-3 print:hidden"
        >
          <input
            className="border border-line bg-page px-2 py-1"
            placeholder="Receiver name"
            value={pod.receiverName}
            onChange={(e) => setPod({ ...pod, receiverName: e.target.value })}
            required
          />
          <input
            className="border border-line bg-page px-2 py-1"
            placeholder="Receiver phone"
            value={pod.receiverPhone}
            onChange={(e) => setPod({ ...pod, receiverPhone: e.target.value })}
          />
          <input
            className="border border-line bg-page px-2 py-1"
            placeholder="Proof notes"
            value={pod.proofNotes}
            onChange={(e) => setPod({ ...pod, proofNotes: e.target.value })}
          />
          <label className="flex flex-col gap-1 sm:col-span-3">
            <span>Signed delivery note or photo (optional)</span>
            <input
              type="file"
              accept="image/png,image/jpeg,application/pdf"
              onChange={(e) => setProofFile(e.target.files?.[0] ?? null)}
            />
          </label>
          <div className="sm:col-span-3">
            <Button type="submit" disabled={saving}>
              {saving ? 'Saving…' : 'Confirm delivery'}
            </Button>
          </div>
        </form>
      )}

      {retOpen && (
        <form
          onSubmit={handleReturn}
          className="space-y-2 border border-line p-4 text-sm print:hidden"
        >
          <input
            className="w-full border border-line bg-page px-2 py-1"
            placeholder="Reason for return"
            value={retReason}
            onChange={(e) => setRetReason(e.target.value)}
            required
          />
          <label className="flex items-center gap-2">
            <span>Return date</span>
            <input
              type="date"
              className="border border-line bg-page px-2 py-1"
              value={retDate}
              min={dn.deliveryDate}
              max={todayInPakistan()}
              onChange={(e) => setRetDate(e.target.value)}
              required
            />
          </label>
          {retLines.map((l, i) => (
            <div key={l.deliveryNoteLineId} className="flex flex-wrap items-center gap-2">
              <span className="grow">
                {l.description} (max: {l.max})
              </span>
              <input
                className="w-28 border border-line bg-page px-2 py-1"
                aria-label={`Quantity returned of ${l.description}`}
                value={l.quantity}
                onChange={(e) => {
                  const next = [...retLines];
                  next[i] = { ...next[i], quantity: e.target.value };
                  setRetLines(next);
                }}
              />
              {l.hasSerials && (
                <input
                  className="w-64 border border-line bg-page px-2 py-1"
                  placeholder="Serial numbers returned, separated by commas"
                  value={l.serialsText}
                  onChange={(e) => {
                    const next = [...retLines];
                    next[i] = { ...next[i], serialsText: e.target.value };
                    setRetLines(next);
                  }}
                />
              )}
            </div>
          ))}
          <Button type="submit">Save return</Button>
        </form>
      )}

      <table className="w-full border-collapse border border-line text-sm">
        <thead>
          <tr className="border-b border-line text-left">
            <th className="p-2">Description</th>
            <th className="p-2 text-right">Delivered</th>
            <th className="p-2 text-right">Returned</th>
            <th className="p-2">Serials</th>
          </tr>
        </thead>
        <tbody>
          {dn.lines.map((l) => (
            <tr key={l.id} className="border-b border-line">
              <td className="p-2">{l.description}</td>
              <td className="p-2 text-right">
                {l.quantity} {l.unit}
              </td>
              <td className="p-2 text-right">{l.returnedQuantity}</td>
              <td className="p-2 font-mono text-xs">
                {l.serials.map((s) => s.serialNumber).join(', ') || '—'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
