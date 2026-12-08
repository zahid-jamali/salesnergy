import Link from 'next/link';
import { SignupLink } from './shell.jsx';

export const workflows = [
  {
    name: 'Sales & CRM',
    icon: 'sales',
    title: 'Turn enquiries into orders.',
    description:
      'Track customers, deals and follow-ups. Create quotations and carry the information through to sales orders.',
    features: [
      'Customer and deal management',
      'Quotations and sales orders',
      'Sales targets and pipeline reports',
    ],
  },
  {
    name: 'Operations',
    icon: 'operations',
    title: 'See every order through.',
    description:
      'Coordinate vendor purchases, goods receipts and deliveries with the sales order that started the work.',
    features: [
      'Purchase orders and vendors',
      'Goods receipt and stock tracking',
      'Delivery notes and returns',
    ],
  },
  {
    name: 'Finance',
    icon: 'finance',
    title: 'Close the loop with finance.',
    description:
      'Create invoices, record receipts and follow transactions through to journals, ledgers and financial reports.',
    features: [
      'Invoicing and payment records',
      'Receipts, expenses and bank accounts',
      'Journals, ledgers and reporting',
    ],
  },
];

const bars = [37, 52, 44, 66, 58, 71, 64, 83, 75, 94, 85, 100];
const deals = [
  ['Northstar Systems', 'Network infrastructure', 'Quoted', 'PKR 840,000'],
  ['Forma Technologies', 'Workstation rollout', 'Confirmed', 'PKR 612,000'],
  ['Atlas Office Group', 'Annual IT supplies', 'In progress', 'PKR 325,000'],
];

export function DashboardPreview() {
  return (
    <figure className="preview" aria-label="Illustrative Salesnergy dashboard with sample data">
      <div className="preview-browser">
        <span className="window-dots" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
        <span>Salesnergy workspace</span>
        <span className="preview-label">Product preview</span>
      </div>
      <div className="preview-body" aria-hidden="true">
        <aside className="preview-sidebar">
          <div className="preview-logo">S</div>
          <span className="selected" title="Overview">
            ▦
          </span>
          <span>▤</span>
          <span>▱</span>
          <span>◷</span>
        </aside>
        <div className="preview-content">
          <div className="preview-heading">
            <div>
              <span>Workspace</span>
              <strong>Sales overview</strong>
            </div>
            <span className="preview-date">Last 12 months</span>
          </div>
          <div className="preview-stats">
            <div>
              <span>Pipeline value</span>
              <strong>PKR 4.28M</strong>
            </div>
            <div>
              <span>Open deals</span>
              <strong>24</strong>
            </div>
            <div>
              <span>Orders confirmed</span>
              <strong>18</strong>
            </div>
          </div>
          <div className="preview-chart">
            <div>
              <strong>Sales activity</strong>
              <span>
                <i /> Confirmed orders
              </span>
            </div>
            <div className="bars">
              {bars.map((height) => (
                <span key={height} style={{ '--bar-height': `${height}%` }} />
              ))}
            </div>
            <div className="chart-months">
              <span>Jan</span>
              <span>Mar</span>
              <span>May</span>
              <span>Jul</span>
              <span>Sep</span>
              <span>Dec</span>
            </div>
          </div>
          <div className="preview-table">
            <strong>Recent deals</strong>
            {deals.map(([company, deal, status, amount]) => (
              <div key={company}>
                <span>
                  {company}
                  <small>{deal}</small>
                </span>
                <span className="preview-status">{status}</span>
                <span>{amount}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </figure>
  );
}

export function WorkflowCards({ detailed = false }) {
  return (
    <div className="workflow-grid">
      {workflows.map(({ name, icon, title, description, features }) => (
        <article className="workflow-card" key={name}>
          <span className={`feature-icon icon-${icon}`} aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
          <p className="card-label">{name}</p>
          <h3>{title}</h3>
          <p>{description}</p>
          {detailed && (
            <ul className="check-list">
              {features.map((feature) => (
                <li key={feature}>{feature}</li>
              ))}
            </ul>
          )}
        </article>
      ))}
    </div>
  );
}

export function BottomAction() {
  return (
    <section className="wrap bottom-wrap">
      <div className="bottom-action">
        <div>
          <h2>Give your teams one place to work.</h2>
          <p>Set up your company and bring sales, operations and finance together.</p>
        </div>
        <div className="action-row">
          <SignupLink />
          <Link href="/pricing" className="button button-ghost">
            Compare plans <span aria-hidden="true">→</span>
          </Link>
        </div>
      </div>
    </section>
  );
}
