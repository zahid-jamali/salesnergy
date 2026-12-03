import { useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { defaultDocumentTemplate } from '@salesnergy/shared';
import { Button, MessageBar, PageHeader } from '@salesnergy/ui';
import { useAuth } from '../auth/AuthContext.jsx';
import { useUiConfig } from '../ui-config/UiConfigContext.jsx';
import { ApiError } from '../lib/api.js';
import { errorMessage } from '../lib/forms.js';
import { DocumentLayout } from '../documents/DocumentLayout.jsx';
import { toPrintDoc } from '../quotation-view/status.js';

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
 * The quotation as the customer sees it, in the company's quotation layout (goal 11).
 * "Save as PDF" is the browser's print dialog. Never shows cost or margin. ?v=2 prints version 2.
 */
export function QuotationPrintPage() {
  const { id = '' } = useParams();
  const [params] = useSearchParams();
  const { api, user } = useAuth();
  const word = useUiConfig().config.labels.quotation ?? 'Quotation';
  const asked = Number.parseInt(params.get('v') ?? '', 10);
  const versionNo = Number.isInteger(asked) && asked > 0 ? asked : null;

  const quotation = useQuery({
    queryKey: ['quotation', id],
    queryFn: () => api.getQuotation(id).then((/** @type {any} */ r) => r.data),
    enabled: Boolean(id),
    retry: (count, err) => !(err instanceof ApiError && err.status < 500) && count < 2,
  });
  const latest = quotation.data?.latestVersion;
  const wantsOld = versionNo !== null && latest !== undefined && versionNo !== latest;
  const oldVersion = useQuery({
    queryKey: ['quotation-version', id, versionNo],
    queryFn: () => api.getQuotationVersion(id, versionNo).then((/** @type {any} */ r) => r.data),
    enabled: wantsOld,
    retry: (count, err) => !(err instanceof ApiError && err.status < 500) && count < 2,
  });

  // Company details, the quotation template and the cost-free quotation, for everyone who may see
  // the quotation (no company settings permission needed).
  const layout = useQuery({
    queryKey: ['quotation-print', id, versionNo],
    queryFn: () => api.getQuotationPrint(id, versionNo).then((/** @type {any} */ r) => r.data),
    enabled: Boolean(id),
    retry: false,
  });
  const companyName = user?.companyName ?? '';
  const company = layout.data?.company ?? { name: companyName, legalName: companyName };
  const template = layout.data?.template ?? defaultDocumentTemplate('quotation');
  const logoUrl = usePrivateImage(layout.data?.company?.logoFileId);
  const signatureUrl = usePrivateImage(layout.data?.template?.signatureFileId);

  const back = (
    <>
      <Link to="/quotations">{`${word}s`}</Link>
      {' / '}
      <Link to={`/quotations/${id}`}>{quotation.data?.number ?? word}</Link>
    </>
  );

  const version =
    layout.data?.quotation?.current ?? (wantsOld ? oldVersion.data : quotation.data?.current);
  const pending = quotation.isPending || (wantsOld && oldVersion.isPending) || layout.isPending;
  // Drafts and quotations waiting for approval are not printed for customers.
  const notPrintable = layout.error instanceof ApiError && layout.error.code === 'NOT_PRINTABLE';
  const failed = notPrintable
    ? layout.error
    : quotation.isError
      ? quotation.error
      : wantsOld && oldVersion.isError
        ? oldVersion.error
        : null;
  const notFound = failed instanceof ApiError && (failed.status === 404 || failed.status === 403);

  return (
    <>
      <div className="print:hidden">
        <PageHeader
          title={`Print ${word.toLowerCase()}`}
          breadcrumb={back}
          actions={
            <Button onClick={() => window.print()} disabled={!version || pending}>
              Print
            </Button>
          }
        />
        <MessageBar kind="info" className="mb-4">
          Choose “Print”, then “Save as PDF” in the print window to make a PDF file.
        </MessageBar>
        {layout.isError &&
          !notPrintable &&
          !(layout.error instanceof ApiError && layout.error.status === 403) && (
            <MessageBar kind="warning" className="mb-4">
              Your company’s own {word.toLowerCase()} layout could not be loaded, so the standard
              layout is used.
            </MessageBar>
          )}
      </div>
      {pending && <p role="status">Loading…</p>}
      {failed && (
        <MessageBar kind={notFound ? 'info' : 'error'}>
          {notFound
            ? `This ${word.toLowerCase()} does not exist or is not shared with you.`
            : errorMessage(failed)}{' '}
          {!notFound && !notPrintable && (
            <Button
              variant="link"
              onClick={() => (quotation.isError ? quotation.refetch() : oldVersion.refetch())}
            >
              Try again
            </Button>
          )}
        </MessageBar>
      )}
      {!pending && !failed && version && quotation.data && (
        <DocumentLayout
          docType="quotation"
          template={template}
          company={company}
          doc={toPrintDoc(quotation.data, version)}
          logoUrl={logoUrl}
          signatureUrl={signatureUrl}
        />
      )}
    </>
  );
}
