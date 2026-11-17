// Bordered message bar at the top of a form or page (no toasts). The status word is always written out,
// so the meaning never depends on colour alone.

const KINDS = {
  error: { word: 'Problem:', className: 'border-error text-error', role: 'alert' },
  success: { word: 'Done:', className: 'border-success text-success', role: 'status' },
  warning: { word: 'Please note:', className: 'border-warning text-warning', role: 'status' },
  info: { word: 'Note:', className: 'border-line text-ink', role: 'status' },
};

/**
 * @param {{ kind?: keyof typeof KINDS, className?: string, children: import('react').ReactNode }} props
 */
export function MessageBar({ kind = 'info', className = '', children }) {
  const k = KINDS[kind];
  return (
    <div role={k.role} className={`border-2 bg-page px-3 py-2 ${k.className} ${className}`}>
      <strong className="me-1">{k.word}</strong>
      <span className="text-ink">{children}</span>
    </div>
  );
}
