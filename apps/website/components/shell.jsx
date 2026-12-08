import Image from 'next/image';
import Link from 'next/link';
import { companyUrl } from '../lib/site.js';

const links = [
  ['Product', '/product'],
  ['Solutions', '/industries/it-resellers'],
  ['Pricing', '/pricing'],
];

export function Brand() {
  return (
    <Link href="/" className="brand" aria-label="Salesnergy home">
      <Image src="/brand.png" width={33} height={33} alt="" />
      <span>
        Salesnergy<span className="brand-period">.</span>
      </span>
    </Link>
  );
}

export function Header() {
  return (
    <header className="header">
      <div className="wrap header-inner">
        <Brand />
        <nav className="desktop-nav" aria-label="Main navigation">
          {links.map(([text, href]) => (
            <Link key={href} href={href}>
              {text}
            </Link>
          ))}
        </nav>
        <div className="header-actions">
          <a href={companyUrl('/login')}>Log in</a>
          <a href={companyUrl('/signup')} className="button button-dark">
            Get started <span aria-hidden="true">↗</span>
          </a>
        </div>
        <details className="mobile-nav">
          <summary>
            Menu <span aria-hidden="true">☰</span>
          </summary>
          <nav aria-label="Mobile navigation">
            {links.map(([text, href]) => (
              <a key={href} href={href}>
                {text}
              </a>
            ))}
            <a href={companyUrl('/login')}>Log in</a>
            <a href={companyUrl('/signup')}>
              Get started <span aria-hidden="true">↗</span>
            </a>
          </nav>
        </details>
      </div>
    </header>
  );
}

export function Footer() {
  return (
    <footer className="footer">
      <div className="wrap footer-main">
        <div>
          <Brand />
          <p>Business software for growing teams in Pakistan.</p>
        </div>
        <nav aria-label="Footer navigation">
          {links.map(([text, href]) => (
            <Link key={href} href={href}>
              {text}
            </Link>
          ))}
          <a href={companyUrl('/login')}>Company login</a>
        </nav>
      </div>
      <div className="wrap footer-bottom">© {new Date().getFullYear()} Salesnergy</div>
    </footer>
  );
}

export function SignupLink({ children = 'Get started', className = 'button button-accent' }) {
  return (
    <a href={companyUrl('/signup')} className={className}>
      {children} <span aria-hidden="true">↗</span>
    </a>
  );
}
