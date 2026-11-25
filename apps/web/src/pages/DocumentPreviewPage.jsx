import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router';
import { DOCUMENT_TYPES, DOCUMENT_TYPE_LABELS } from '@salesnergy/shared';
import { Button, MessageBar, PageHeader } from '@salesnergy/ui';
import { useAuth } from '../auth/AuthContext.jsx';
import { DocumentLayout } from '../documents/DocumentLayout.jsx';
import { errorMessage } from '../lib/forms.js';

/** Loads a private image (logo, signature) with the user's token; null when there is none. */
function usePrivateImage(fileId) {
  const { api } = useAuth();
  const [url, setUrl] = useState(/** @type {string | null} */ (null));
  useEffect(() => {
    if (!fileId) {
      setUrl(null);
      return undefined;
    }
    let made = null;
    let cancelled = false;
    api
      .fileBlob(fileId)
      .then((blob) => {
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

/** How a company's quotation, invoice ... will look, with sample lines. Print it with the browser. */
export function DocumentPreviewPage() {
  const { api } = useAuth();
  const navigate = useNavigate();
  const params = useParams();
  const docType = DOCUMENT_TYPES.includes(params.docType) ? params.docType : 'quotation';
  const preview = useQuery({
    queryKey: ['document-preview', docType],
    queryFn: () => api.documentPreview(docType).then((r) => r.data),
  });
  const logoUrl = usePrivateImage(preview.data?.company.logoFileId);
  const signatureUrl = usePrivateImage(preview.data?.template.signatureFileId);

  return (
    <>
      <div className="print:hidden">
        <PageHeader
          title="Document preview"
          breadcrumb={
            <>
              <Link to="/">Home</Link> / Document preview
            </>
          }
          actions={
            <Button onClick={() => window.print()} disabled={!preview.data}>
              Print
            </Button>
          }
        />
        <label className="mb-4 flex max-w-sm flex-col gap-1">
          <span className="font-bold">Document</span>
          <select
            className="min-h-[44px] border border-line bg-page px-2"
            value={docType}
            onChange={(e) => navigate(`/settings/documents/${e.target.value}/preview`)}
          >
            {DOCUMENT_TYPES.map((t) => (
              <option key={t} value={t}>
                {DOCUMENT_TYPE_LABELS[t]}
              </option>
            ))}
          </select>
        </label>
        <MessageBar kind="info" className="mb-4">
          This shows your layout with sample lines. Real documents use the same layout.
        </MessageBar>
      </div>
      {preview.isPending && <p role="status">Loading…</p>}
      {preview.isError && (
        <MessageBar kind="error">
          {errorMessage(preview.error)}{' '}
          <Button variant="link" onClick={() => preview.refetch()}>
            Try again
          </Button>
        </MessageBar>
      )}
      {preview.data && (
        <DocumentLayout
          docType={docType}
          template={preview.data.template}
          company={preview.data.company}
          doc={preview.data.sample}
          logoUrl={logoUrl}
          signatureUrl={signatureUrl}
        />
      )}
    </>
  );
}
