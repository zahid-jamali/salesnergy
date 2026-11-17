/**
 * Breadcrumb, page title and actions on the right (ui-guidelines layout).
 * @param {{ title: string, breadcrumb?: import('react').ReactNode, actions?: import('react').ReactNode }} props
 */
export function PageHeader({ title, breadcrumb, actions }) {
  return (
    <div className="mb-6 border-b border-separator pb-3">
      {breadcrumb && (
        <nav aria-label="Breadcrumb" className="mb-1 text-sm text-ink-secondary">
          {breadcrumb}
        </nav>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-bold">{title}</h1>
        {actions && <div className="ms-auto flex gap-2">{actions}</div>}
      </div>
    </div>
  );
}
