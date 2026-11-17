// Placeholder screen until the first real screens arrive. Uses only token-based classes from @salesnergy/ui.
import logo from '@salesnergy/ui/assets/logo.png';
import logoMark from '@salesnergy/ui/assets/logo-mark.png';

export function App() {
  return (
    <div className="min-h-screen bg-page text-ink">
      <header className="flex items-center gap-3 border-b border-line px-6 py-3">
        <img src={logoMark} alt="" className="h-8 w-auto" />
        <span className="font-heading text-lg font-bold">Salesnergy</span>
        <span className="ms-auto text-ink-secondary">Platform admin</span>
      </header>
      <main className="flex flex-col items-center px-6 py-16 text-center">
        <img src={logo} alt="Salesnergy" className="h-40 w-auto" />
        <p className="mt-6 text-ink-secondary">Platform admin</p>
      </main>
    </div>
  );
}
