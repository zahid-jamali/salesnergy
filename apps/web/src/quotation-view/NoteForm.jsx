import { useState } from 'react';
import { Button } from '@salesnergy/ui';
import { TextArea } from '../customers/common.jsx';

/**
 * A small form with one text box: approve (optional note), send back or rejected (reason needed).
 * @param {{ title: string, label: string, helper?: string, required: boolean, submitText: string,
 *   busy: boolean, onConfirm: (text: string) => void, onCancel: () => void }} props
 */
export function NoteForm({
  title,
  label,
  helper,
  required,
  submitText,
  busy,
  onConfirm,
  onCancel,
  // Text of the button that closes the form without doing anything.
  closeText = 'Cancel',
}) {
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  return (
    <form
      noValidate
      className="mb-6 flex flex-col gap-4 border border-line p-4"
      onSubmit={(e) => {
        e.preventDefault();
        const value = text.trim();
        if (required && value.length < 3) {
          setError('Write the reason in a few words (at least 3 letters).');
          return;
        }
        setError('');
        onConfirm(value);
      }}
    >
      <h2 className="text-lg font-bold">{title}</h2>
      <TextArea
        label={label}
        required={required}
        value={text}
        onChange={(e) => setText(e.target.value)}
        error={error}
        helper={helper}
      />
      <div className="flex flex-wrap gap-3">
        <Button type="submit" busy={busy} busyText="Saving…">
          {submitText}
        </Button>
        <Button type="button" variant="secondary" onClick={onCancel}>
          {closeText}
        </Button>
      </div>
    </form>
  );
}
