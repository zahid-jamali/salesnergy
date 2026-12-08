import Image from 'next/image';
import Link from 'next/link';
import { companyUrl } from '../lib/site.js';
import { nav, resources, policies } from '../lib/sections.js';

export function Brand() {
  return (
    <Link href="/" className="brand" aria-label="Salesnergy home">
      <Image src="/brand.png" width={30} height={30} alt="" />
      <span>Salesnergy</span>
    </Link>
  );
}

export function Header() {
  return (
    <header className="header">
      <div className="wrap header-inner">
        <Brand />
        <nav className="desktop-nav" aria-label="Main navigation">
          {nav.map(([name, path]) => (
            <Link key={path} href={path}>
              {name}
            </Link>
          ))}
        </nav>
        <div className="header-actions">
          <a href={companyUrl('/login')}>Sign in</a>
          <SignupLink />
        </div>
        <details className="mobile-nav">
          <summary>Menu</summary>
          <nav aria-label="Mobile navigation">
            {[...nav, ...resources].map(([name, path]) => (
              <a key={path} href={path}>
                {name}
              </a>
            ))}
            <a href={companyUrl('/login')}>Sign in</a>
            <a href={companyUrl('/signup')}>Create an account</a>
          </nav>
        </details>
      </div>
    </header>
  );
}

export function Footer() {
  const columns = [
    ['Platform', nav],
    ['Company and support', resources],
    ['Legal centre', policies],
  ];
  return (
    <footer className="footer">
      <div className="wrap footer-main">
        <div>
          <Brand />
          <p>CRM, operations and finance for Pakistani businesses.</p>
        </div>
        {columns.map(([title, items]) => (
          <nav aria-label={title} key={title}>
            <h2>{title}</h2>
            {items.map(([name, path]) => (
              <Link key={path} href={path}>
                {name}
              </Link>
            ))}
          </nav>
        ))}
      </div>
      <div className="wrap footer-bottom">
        <span>© {new Date().getFullYear()} Salesnergy</span>
        <Link href="/legal">Legal centre</Link>
      </div>
    </footer>
  );
}

export function SignupLink({ children = 'Create an account', className = 'button button-dark' }) {
  return (
    <a href={companyUrl('/signup')} className={className}>
      {children}
    </a>
  );
}
