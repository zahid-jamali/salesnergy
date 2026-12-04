import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, MessageBar, TextField } from '@salesnergy/ui';
import { deskFileModule } from '@salesnergy/shared';
import { useAuth } from '../auth/AuthContext.jsx';
import { errorMessage } from '../lib/forms.js';
import { ConfirmBox } from '../finance/common.jsx';
import { DeskPages, QueryStatus } from './common.jsx';

export function DeskFiles({ access }) {
  const { api, user } = useAuth();
  const client = useQueryClient();
  const [offset, setOffset] = useState(0);
  const [removing, setRemoving] = useState(null);
  const [message, setMessage] = useState('');
  const list = useQuery({
    queryKey: ['desk', user?.id, 'files', offset],
    queryFn: () => api.deskFiles(deskFileModule, offset).then((response) => response.files),
  });
  const mutation = useMutation({
    mutationFn: ({ upload, remove, download }) => {
      if (upload) return api.uploadFile(upload, { module: deskFileModule, visibility: 'company' });
      if (remove) return api.removeDeskFile(remove);
      return api.downloadDeskFile(download.id, download.originalName);
    },
    onSuccess: async (_response, { upload, remove, form }) => {
      if (form) form.reset();
      setRemoving(null);
      setMessage(upload ? 'File uploaded.' : remove ? 'File removed.' : 'Download ready.');
      if (upload) setOffset(0);
      if (remove && offset && list.data?.length === 1) setOffset(offset - 50);
      if (upload || remove)
        await client.invalidateQueries({ queryKey: ['desk', user?.id, 'files'] });
    },
  });
  function submit(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const upload = new FormData(form).get('upload');
    if (upload?.name) mutation.mutate({ upload, form });
  }
  return (
    <div className="grid gap-3">
      {message && <MessageBar kind="success">{message}</MessageBar>}
      {mutation.isError && <MessageBar kind="error">{errorMessage(mutation.error)}</MessageBar>}
      {access.writable && access.upload && (
        <form className="grid max-w-md gap-2" onSubmit={submit}>
          <TextField label="Choose a file to share" type="file" name="upload" required />
          <div>
            <Button type="submit" disabled={mutation.isPending}>
              Upload
            </Button>
          </div>
        </form>
      )}
      <QueryStatus query={list} />
      {list.data?.length === 0 && <p>No shared files yet.</p>}
      <ul>
        {list.data?.slice(0, 50).map((file) => (
          <li key={file.id} className="flex flex-wrap items-center gap-3 border-b border-line py-3">
            <span className="min-w-0 break-all font-bold">{file.originalName}</span>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="secondary"
                disabled={mutation.isPending}
                onClick={() => mutation.mutate({ download: file })}
              >
                Download
              </Button>
              {access.writable && file.canDelete && (
                <Button
                  variant="secondary"
                  disabled={mutation.isPending}
                  onClick={() => setRemoving(file)}
                >
                  Remove
                </Button>
              )}
            </div>
          </li>
        ))}
      </ul>
      <DeskPages offset={offset} hasMore={list.data?.length > 50} onChange={setOffset} />
      {removing && (
        <ConfirmBox
          title="Remove shared file?"
          confirmText="Remove"
          busy={mutation.isPending}
          onCancel={() => setRemoving(null)}
          onConfirm={() => mutation.mutate({ remove: removing.id })}
        >
          {removing.originalName}
        </ConfirmBox>
      )}
    </div>
  );
}
