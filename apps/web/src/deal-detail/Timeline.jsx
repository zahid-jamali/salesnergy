// The deal's timeline (newest first): system entries, notes, calls, meetings, tasks and files.
import { useId, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, MessageBar, TextField } from '@salesnergy/ui';
import { createActivitySchema } from '@salesnergy/shared';
import { useAuth } from '../auth/AuthContext.jsx';
import { ApiError } from '../lib/api.js';
import { errorMessage } from '../lib/forms.js';
import { TextArea, apiFieldErrors, zodFieldErrors } from '../customers/common.jsx';
import {
  ACTIVITY_TYPES,
  activityFile,
  activityLostReason,
  describeActivity,
  formatDateTime,
  isSystemActivity,
  localToIso,
} from './words.js';

/** Plain words for a failed upload. @param {unknown} err */
function uploadProblem(err) {
  if (err instanceof ApiError) {
    if (err.status === 413) return 'The file is too large. Please choose a smaller file.';
    if (err.status === 415)
      return 'This type of file is not allowed. Try a PDF, image or Office file.';
    return err.message;
  }
  return 'The file could not be sent. Check your internet connection and try again.';
}

/**
 * @param {{ deal: any, canManage: boolean, dealWord: string }} props
 */
export function Timeline({ deal, canManage, dealWord }) {
  const { api, user } = useAuth();
  const queryClient = useQueryClient();
  const titleId = useId();
  const fileInput = useRef(/** @type {HTMLInputElement | null} */ (null));
  const [type, setType] = useState('note');
  const [body, setBody] = useState('');
  const [due, setDue] = useState('');
  const [errors, setErrors] = useState(/** @type {Record<string, string>} */ ({}));
  const [problem, setProblem] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(/** @type {string} */ (''));

  const activities = useQuery({
    queryKey: ['deal-activities', deal.id],
    queryFn: () => api.listDealActivities(deal.id).then((/** @type {any} */ r) => r.data),
    retry: (count, err) => !(err instanceof ApiError && err.status < 500) && count < 2,
  });

  const reload = () => queryClient.invalidateQueries({ queryKey: ['deal-activities', deal.id] });

  /** @param {string} key @param {() => Promise<unknown>} fn @param {string} done */
  async function run(key, fn, done) {
    setBusy(key);
    setProblem('');
    setNotice('');
    try {
      await fn();
      setNotice(done);
    } catch (err) {
      setProblem(errorMessage(err));
    } finally {
      setBusy('');
      reload();
    }
  }

  async function add() {
    setProblem('');
    setNotice('');
    const dueAt = type === 'task' ? localToIso(due) : null;
    const result = createActivitySchema.safeParse({ type, body, dueAt: dueAt ?? undefined });
    if (!result.success) {
      setErrors(zodFieldErrors(result));
      return;
    }
    setErrors({});
    setBusy('add');
    try {
      await api.addDealActivity(deal.id, /** @type {any} */ (result.data));
      setBody('');
      setDue('');
      const word = ACTIVITY_TYPES.find((t) => t.value === type)?.label ?? 'Entry';
      setNotice(`${word} added.`);
      reload();
    } catch (err) {
      const fieldErrors = apiFieldErrors(err);
      setErrors(fieldErrors);
      if (!Object.keys(fieldErrors).length) setProblem(errorMessage(err));
    } finally {
      setBusy('');
    }
  }

  /** @param {File} file */
  async function attach(file) {
    setProblem('');
    setNotice('');
    setBusy('file');
    try {
      let uploaded;
      try {
        uploaded = /** @type {any} */ (
          await api.uploadFile(file, { module: 'deal', recordId: deal.id, visibility: 'private' })
        );
      } catch (err) {
        setProblem(`${file.name} was not added. ${uploadProblem(err)}`);
        return;
      }
      try {
        await api.linkDealFile(deal.id, uploaded.file.id);
      } catch (err) {
        setProblem(
          `${file.name} was uploaded but could not be added to this ${dealWord.toLowerCase()}. ${errorMessage(err)}`,
        );
        return;
      }
      setNotice(`File added: ${file.name}.`);
      reload();
    } finally {
      setBusy('');
      if (fileInput.current) fileInput.current.value = '';
    }
  }

  /** @param {{ id: string, originalName: string }} f */
  async function download(f) {
    setProblem('');
    setBusy(`dl-${f.id}`);
    try {
      const blob = await api.fileBlob(f.id);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = f.originalName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      setProblem(
        err instanceof ApiError && (err.status === 404 || err.status === 403)
          ? `${f.originalName} is no longer available.`
          : `${f.originalName} could not be downloaded. Please try again.`,
      );
    } finally {
      setBusy('');
    }
  }

  const items = /** @type {any[]} */ (activities.data ?? []);

  return (
    <section aria-labelledby={titleId} className="border-t border-separator pt-4">
      <h2 id={titleId} className="mb-4 text-xl font-bold">
        Timeline
      </h2>

      {problem && (
        <MessageBar kind="error" className="mb-4">
          {problem}
        </MessageBar>
      )}
      {notice && (
        <MessageBar kind="success" className="mb-4">
          {notice}
        </MessageBar>
      )}

      {canManage && (
        <form
          noValidate
          className="mb-6 flex flex-col gap-4 border border-line p-4"
          onSubmit={(e) => {
            e.preventDefault();
            add();
          }}
        >
          <h3 className="text-lg font-bold">Add to the timeline</h3>
          <fieldset className="flex flex-wrap gap-x-4 gap-y-2">
            <legend className="mb-1 font-bold">What is it?</legend>
            {ACTIVITY_TYPES.map((t) => (
              <label key={t.value} className="inline-flex min-h-[44px] items-center gap-2">
                <input
                  type="radio"
                  name="activity-type"
                  value={t.value}
                  checked={type === t.value}
                  onChange={() => setType(t.value)}
                  className="h-5 w-5"
                />
                {t.label}
              </label>
            ))}
          </fieldset>
          <TextArea
            label={type === 'task' ? 'What needs to be done?' : 'What happened?'}
            required
            value={body}
            onChange={(e) => setBody(e.target.value)}
            error={errors.body}
          />
          {type === 'task' && (
            <TextField
              label="Due date and time"
              type="datetime-local"
              value={due}
              onChange={(e) => setDue(e.target.value)}
              error={errors.dueAt}
              helper="Optional."
              className="sm:max-w-xs"
            />
          )}
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" busy={busy === 'add'} busyText="Adding…" disabled={Boolean(busy)}>
              Add
            </Button>
            <label className="inline-flex min-h-[44px] cursor-pointer items-center border border-line bg-page px-4 font-bold text-ink hover:bg-table-header has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-ink">
              {busy === 'file' ? 'Sending file…' : 'Attach a file'}
              <input
                ref={fileInput}
                type="file"
                className="sr-only"
                disabled={Boolean(busy)}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) attach(f);
                }}
              />
            </label>
          </div>
        </form>
      )}

      {activities.isPending && <p className="text-ink-secondary">Loading the timeline…</p>}
      {activities.isError && (
        <div className="flex flex-col items-start gap-3">
          <MessageBar kind="error">
            The timeline could not be loaded. {errorMessage(activities.error)}
          </MessageBar>
          <Button variant="secondary" onClick={() => activities.refetch()}>
            Try again
          </Button>
        </div>
      )}
      {activities.isSuccess && items.length === 0 && (
        <div className="border border-line p-4">
          <p>
            Nothing here yet.
            {canManage && ' Add a note about your last call or meeting, or a task to follow up.'}
          </p>
        </div>
      )}

      {items.length > 0 && (
        <ol className="flex flex-col border-t border-line">
          {items.map((a) => {
            const system = isSystemActivity(a);
            const file = a.type === 'file' ? activityFile(a) : null;
            const lostReason = activityLostReason(a);
            const mine = Boolean(user?.id) && a.createdBy === user?.id;
            const isTask = a.type === 'task';
            const done = Boolean(a.doneAt);
            return (
              <li key={a.id} className="flex flex-wrap items-start gap-3 border-b border-line py-3">
                {isTask && canManage && (
                  <input
                    type="checkbox"
                    checked={done}
                    disabled={Boolean(busy)}
                    aria-label={done ? 'Mark task as not done' : 'Mark task as done'}
                    className="mt-1 h-5 w-5"
                    onChange={() =>
                      run(
                        `task-${a.id}`,
                        () => api.setDealTaskDone(deal.id, a.id, !done),
                        done ? 'Task marked as not done.' : 'Task marked as done.',
                      )
                    }
                  />
                )}
                <div className="min-w-0 flex-1">
                  <p className="font-bold">{describeActivity(a, dealWord)}</p>
                  {!system && a.body && (
                    <p className={`whitespace-pre-line break-words ${done ? 'line-through' : ''}`}>
                      {a.body}
                    </p>
                  )}
                  {lostReason && <p className="break-words">Reason: {lostReason}</p>}
                  {isTask && a.dueAt && (
                    <p className="text-sm">
                      Due {formatDateTime(a.dueAt)}
                      {done && ` · Done ${formatDateTime(a.doneAt)}`}
                    </p>
                  )}
                  {isTask && !a.dueAt && done && (
                    <p className="text-sm">Done {formatDateTime(a.doneAt)}</p>
                  )}
                  <p className="text-sm text-ink-secondary">
                    {[a.createdByName, formatDateTime(a.createdAt)].filter(Boolean).join(' · ')}
                  </p>
                </div>
                <div className="flex w-full flex-wrap gap-2 sm:w-auto">
                  {file && (
                    <Button
                      variant="secondary"
                      busy={busy === `dl-${file.id}`}
                      busyText="Downloading…"
                      disabled={Boolean(busy)}
                      onClick={() => download(file)}
                    >
                      Download
                    </Button>
                  )}
                  {canManage && !system && mine && (
                    <Button
                      variant="danger"
                      disabled={Boolean(busy)}
                      onClick={() =>
                        window.confirm(
                          'Delete this entry from the timeline? This cannot be undone.',
                        ) &&
                        run(
                          `del-${a.id}`,
                          () => api.deleteDealActivity(deal.id, a.id),
                          'Entry deleted.',
                        )
                      }
                    >
                      Delete
                    </Button>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
