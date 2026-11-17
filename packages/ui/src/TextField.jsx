import { useId } from 'react';

/**
 * Label above the field (bold), required mark, helper text and error text below.
 * Works with React Hook Form: spread `register('name')` into it (React 19 passes `ref` as a prop).
 * @param {{
 *   label: string,
 *   required?: boolean,
 *   helper?: import('react').ReactNode,
 *   error?: string,
 *   className?: string,
 * } & import('react').InputHTMLAttributes<HTMLInputElement> & { ref?: import('react').Ref<HTMLInputElement> }} props
 */
export function TextField({
  label,
  required = false,
  helper,
  error,
  className = '',
  id,
  ...input
}) {
  const autoId = useId();
  const fieldId = id ?? autoId;
  const helperId = helper ? `${fieldId}-help` : undefined;
  const errorId = error ? `${fieldId}-error` : undefined;
  return (
    <div className={`flex flex-col gap-1 ${className}`}>
      <label htmlFor={fieldId} className="font-bold">
        {label}
        {required && (
          <span aria-hidden="true" className="ms-1">
            *
          </span>
        )}
        {required && <span className="sr-only"> (required)</span>}
      </label>
      <input
        id={fieldId}
        required={required}
        aria-invalid={error ? true : undefined}
        aria-describedby={[helperId, errorId].filter(Boolean).join(' ') || undefined}
        className={`min-h-[44px] border bg-page px-2 text-base text-ink ${error ? 'border-error border-2' : 'border-line'}`}
        {...input}
      />
      {helper && (
        <p id={helperId} className="text-sm text-ink-secondary">
          {helper}
        </p>
      )}
      {error && (
        <p id={errorId} className="text-sm font-bold text-error">
          {error}
        </p>
      )}
    </div>
  );
}
