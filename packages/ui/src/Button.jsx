// Primary: black with white text. Secondary: white with black border. Link: looks like a text link.
// `busy` disables the button and says so in words, so the user knows something is happening.

const VARIANTS = {
  primary: 'bg-ink text-page border border-line hover:bg-ink-secondary',
  secondary: 'bg-page text-ink border border-line hover:bg-table-header',
  danger: 'bg-page text-error border border-error hover:bg-table-header',
  link: 'bg-transparent text-ink underline border border-transparent px-0',
};

/**
 * @param {{
 *   variant?: keyof typeof VARIANTS,
 *   busy?: boolean,
 *   busyText?: string,
 *   type?: 'button' | 'submit' | 'reset',
 *   className?: string,
 *   children: import('react').ReactNode,
 * } & import('react').ButtonHTMLAttributes<HTMLButtonElement>} props
 */
export function Button({
  variant = 'primary',
  busy = false,
  busyText = 'Please wait…',
  type = 'button',
  className = '',
  disabled,
  children,
  ...rest
}) {
  return (
    <button
      type={type}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      className={`inline-flex min-h-[44px] items-center justify-center px-4 text-base font-bold disabled:cursor-not-allowed disabled:opacity-60 ${VARIANTS[variant]} ${className}`}
      {...rest}
    >
      {busy ? busyText : children}
    </button>
  );
}
