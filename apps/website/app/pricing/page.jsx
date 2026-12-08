import Link from 'next/link';
import { SignupLink } from '../../components/shell.jsx';
import { featureNames, formatPrice, loadPricing } from '../../lib/pricing.js';
import { pageMetadata } from '../../lib/site.js';

export const metadata = pageMetadata({
  title: 'Pricing and plans in PKR',
  description:
    'Compare current Salesnergy plans, monthly and annual prices, included features, and team limits.',
  path: '/pricing',
});

const questions = [
  [
    'Which currency are plans billed in?',
    'Salesnergy plans are priced in Pakistani rupees (PKR). The amount shown for yearly billing is the total for the year.',
  ],
  [
    'How do I sign up or switch plans?',
    'Start with company signup. If you already use Salesnergy, sign in to manage your plan in company billing.',
  ],
  [
    'What happens when our team grows?',
    'Compare each plan’s user limit and included features. You can choose a plan that fits the way your team works.',
  ],
];

function PlanCard({ plan, period }) {
  const amount = formatPrice(plan[period]);
  return (
    <article className="plan-card" itemScope itemType="https://schema.org/Offer">
      <h2 itemProp="name">{plan.name}</h2>
      {plan.description && (
        <p className="plan-description" itemProp="description">
          {plan.description}
        </p>
      )}
      <meta itemProp="priceCurrency" content="PKR" />
      <meta itemProp="price" content={plan[period]} />
      <p className="plan-price">
        <span>PKR</span> {amount}
      </p>
      <p className="plan-period">
        per {period === 'yearly' ? 'year' : 'month'}
        {plan.trialDays > 0 && ` · ${plan.trialDays}-day trial`}
      </p>
      <SignupLink className="button button-dark">Choose {plan.name}</SignupLink>
      <ul className="check-list">
        {plan.maxUsers !== null && (
          <li>
            Up to {plan.maxUsers} {plan.maxUsers === 1 ? 'user' : 'users'}
          </li>
        )}
        {plan.storageGb !== null && <li>{plan.storageGb} GB storage</li>}
        {plan.features.map((key) => (
          <li key={key}>{featureNames[key]}</li>
        ))}
      </ul>
    </article>
  );
}

export default async function PricingPage({ searchParams }) {
  const query = await searchParams;
  const period = query?.billing === 'yearly' ? 'yearly' : 'monthly';
  const { plans, status } = await loadPricing();
  return (
    <>
      <section className="page-intro">
        <div className="wrap intro-inner">
          <p className="eyebrow">
            <span /> Plans & pricing
          </p>
          <h1>Find the right plan for your team.</h1>
          <p>
            Compare the features and limits that matter to your business. All prices are in PKR.
          </p>
        </div>
      </section>
      <section className="wrap pricing-section" aria-label="Salesnergy plans">
        <nav className="pricing-switch" aria-label="Billing period">
          <Link
            href="/pricing"
            aria-current={period === 'monthly' ? 'page' : undefined}
            prefetch={false}
          >
            Monthly
          </Link>
          <Link
            href="/pricing?billing=yearly"
            aria-current={period === 'yearly' ? 'page' : undefined}
            prefetch={false}
          >
            Yearly
          </Link>
        </nav>
        {plans.length ? (
          <div className="plan-grid">
            {plans.map((plan) => (
              <PlanCard key={plan.code} plan={plan} period={period} />
            ))}
          </div>
        ) : (
          <div className="pricing-message">
            <h2>
              {status === 'unavailable'
                ? 'Pricing is temporarily unavailable.'
                : 'There are no public plans at the moment.'}
            </h2>
            {status === 'unavailable' && (
              <a
                className="text-link"
                href={period === 'yearly' ? '/pricing?billing=yearly' : '/pricing'}
              >
                Try again <span aria-hidden="true">→</span>
              </a>
            )}
          </div>
        )}
      </section>
      <section className="wrap faq">
        <h2>Pricing questions</h2>
        <div>
          {questions.map(([question, answer]) => (
            <details key={question}>
              <summary>{question}</summary>
              <p>{answer}</p>
            </details>
          ))}
        </div>
      </section>
    </>
  );
}
