import Link from 'next/link';
import { SignupLink } from './shell.jsx';
import { areas } from '../lib/sections.js';

export function PageHeading({ section, title, description }) {
  return (
    <section className="page-intro">
      <div className="wrap">
        <p className="eyebrow">{section}</p>
        <h1>{title}</h1>
        <p className="intro-copy">{description}</p>
      </div>
    </section>
  );
}

export function AreaLinks() {
  return (
    <div className="area-grid">
      {Object.entries(areas).map(([slug, area]) => (
        <article key={slug}>
          <h3>
            <Link href={`/product/${slug}`}>
              {area.title} <span aria-hidden="true">→</span>
            </Link>
          </h3>
          <p>{area.description}</p>
        </article>
      ))}
    </div>
  );
}

export function PageAction({ title = 'See which plan fits your team.' }) {
  return (
    <section className="wrap action-panel">
      <h2>{title}</h2>
      <div className="action-row">
        <Link className="button button-outline" href="/pricing">
          Compare plans
        </Link>
        <SignupLink />
      </div>
    </section>
  );
}

export function TextSections({ sections }) {
  return (
    <div className="text-sections">
      {sections.map(([title, copy]) => (
        <section key={title}>
          <h2>{title}</h2>
          {Array.isArray(copy) ? (
            <ul>
              {copy.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          ) : (
            <p>{copy}</p>
          )}
        </section>
      ))}
    </div>
  );
}
