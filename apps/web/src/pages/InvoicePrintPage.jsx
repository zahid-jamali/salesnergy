import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { defaultDocumentTemplate } from '@salesnergy/shared';
import { Button, MessageBar, PageHeader } from '@salesnergy/ui';
import { useAuth } from '../auth/AuthContext.jsx';
import { ApiError } from '../lib/api.js';
import { errorMessage } from '../lib/forms.js';
import { DocumentLayout } from '../documents/DocumentLayout.jsx';
import { toInvoicePrintDoc } from '../invoices/helpers.js';

/** Loads a private image (the logo) with the user's token; null when there is none. */
function usePrivateImage(/** @type {string | null | undefined} */ fileId) {
  const { api } = useAuth();
  const [url, setUrl] = useState(/** @type {string | null} */ (null));
  useEffect(() => {
    if (!fileId) {
      setUrl(null);
      return undefined;
    }
    /** @type {string | null} */
    let made = null;
    let cancelled = false;
    api
      .fileBlob(fileId)
      .then((/** @type {Blob} */ blob) => {
        if (cancelled) return;
        made = URL.createObjectURL(blob);
        setUrl(made);
      })
      .catch(() => setUrl(null));
    return () => {
      cancelled = true;
      if (made) URL.revokeObjectURL(made);
    };
  }, [api, fileId]);
  return url;
}

/**
 * A posted invoice in the company's invoice layout (goal 11 templates). "Save as PDF" is the
 * browser's print dialog. Drafts are not printable (the server answers NOT_PRINTABLE).
 */
export function InvoicePrintPage() {
  const { id = '' } = useParams();
  const { api, user } = useAuth();

  const print = useQuery({
    queryKey: ['invoice-print', id],
    queryFn: () => api.getSalesInvoicePrint(id).then((/** @type {any} */ r) => r.data),
    enabled: Boolean(id),
    retry: (count, err) => !(err instanceof ApiError && err.status < 500) && count < 2,
  });

  const companyName = user?.companyName ?? '';
  const company = print.data?.company ?? { name: companyName, legalName: companyName };
  const template = print.data?.template ?? defaultDocumentTemplate('invoice');
  const invoice = print.data?.invoice;
  const logoUrl = usePrivateImage(print.data?.company?.logoFileId);
  const signatureUrl = usePrivateImage(print.data?.template?.signatureFileId);

  const err = print.error;
  const notPrintable = err instanceof ApiError && err.code === 'NOT_PRINTABLE';
  const notFound = err instanceof ApiError && (err.status === 404 || err.status === 403);

  const back = (
    <>
      <Link to="/invoices">Invoices</Link>
      {' / '}
      <Link to={`/invoices/${id}`}>{invoice?.number ?? 'Invoice'}</Link>
    </>
  );

  return (
    <>
      <div className="print:hidden">
        <PageHeader
          title="Print invoice"
          breadcrumb={back}
          actions={
            <Button onClick={() => window.print()} disabled={!invoice}>
              Print
            </Button>
          }
        />
        <MessageBar kind="info" className="mb-4">
          Choose “Print”, then “Save as PDF” in the print window to make a PDF file.
        </MessageBar>
      </div>
      {print.isPending && <p role="status">Loading…</p>}
      {print.isError && (
        <MessageBar kind={notFound || notPrintable ? 'info' : 'error'}>
          {notFound
            ? 'This invoice does not exist or you cannot see it.'
            : notPrintable
              ? 'Only posted invoices can be printed. Post the invoice first.'
              : errorMessage(err)}{' '}
          {!notFound && !notPrintable && (
            <Button variant="link" onClick={() => print.refetch()}>
              Try again
            </Button>
          )}
        </MessageBar>
      )}
      {invoice && (
        <DocumentLayout
          docType="invoice"
          template={template}
          company={company}
          doc={toInvoicePrintDoc(invoice)}
          logoUrl={logoUrl}
          signatureUrl={signatureUrl}
        />
      )}
    </>
  );
}
