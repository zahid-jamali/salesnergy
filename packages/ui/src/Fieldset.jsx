/**
 * Groups related fields under a legend.
 * @param {{ legend: string, description?: import('react').ReactNode, className?: string, children: import('react').ReactNode }} props
 */
export function Fieldset({ legend, description, className = '', children }) {
  return (
    <fieldset className={`border border-separator p-4 ${className}`}>
      <legend className="px-1 font-heading text-lg font-bold">{legend}</legend>
      {description && <p className="mb-3 text-ink-secondary">{description}</p>}
      <div className="flex flex-col gap-4">{children}</div>
    </fieldset>
  );
}
