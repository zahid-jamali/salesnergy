import Link from 'next/link';
import { notFound } from 'next/navigation';
import { PageAction, PageHeading, TextSections } from '../../../components/editorial.jsx';
import { areas } from '../../../lib/sections.js';
import { pageMetadata } from '../../../lib/site.js';

export const dynamicParams = false;
export function generateStaticParams() {
  return Object.keys(areas).map((area) => ({ area }));
}

export async function generateMetadata({ params }) {
  const { area } = await params;
  if (!Object.hasOwn(areas, area)) notFound();
  return pageMetadata({
    title: areas[area].title,
    description: areas[area].description,
    path: `/product/${area}`,
  });
}

export default async function AreaPage({ params }) {
  const { area } = await params;
  if (!Object.hasOwn(areas, area)) notFound();
  const content = areas[area];
  return (
    <>
      <PageHeading
        section={content.title}
        title={content.headline}
        description={content.description}
      />
      <div className="wrap reading-grid">
        <aside>
          <Link className="text-link" href="/product">
            ← Platform overview
          </Link>
        </aside>
        <TextSections sections={content.steps} />
      </div>
      <PageAction />
    </>
  );
}
