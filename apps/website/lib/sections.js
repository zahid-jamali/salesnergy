export const areas = {
  sales: {
    title: 'Sales and CRM',
    headline: 'Follow every enquiry through to an order.',
    description:
      'Keep customer records, opportunities and quotations together so the team can see what was discussed and what comes next.',
    steps: [
      [
        'Customer records',
        'See contacts, past quotes and open deals in the context of each customer.',
      ],
      ['Quotations', 'Build quotations from the product catalogue and keep a record of revisions.'],
      [
        'Sales orders',
        'Carry an accepted quotation forward to the order the operations team will fulfil.',
      ],
    ],
  },
  operations: {
    title: 'Purchasing and inventory',
    headline: 'See what has been ordered, received and delivered.',
    description:
      'Track vendor purchases, receiving and customer deliveries against the sales order that started the work.',
    steps: [
      ['Purchasing', 'Prepare purchase orders and follow vendor commitments.'],
      [
        'Receiving and stock',
        'Record goods receipts and see stock movements and serial numbers where applicable.',
      ],
      ['Delivery', 'Create delivery notes and track quantities still to be delivered.'],
    ],
  },
  finance: {
    title: 'Finance and accounting',
    headline: 'Keep invoices, receipts and the ledger connected.',
    description:
      'Follow what customers owe, record money received and see how transactions reach the books.',
    steps: [
      ['Invoicing and receivables', 'Issue invoices and see outstanding customer balances.'],
      [
        'Payments and banking',
        'Record receipts, expenses and transfers, and reconcile bank activity.',
      ],
      [
        'Accounting reports',
        'Review journals and ledger reports with document references that make transactions easier to trace.',
      ],
    ],
  },
};

export const nav = [
  ['Platform', '/product'],
  ['Industries', '/industries/it-resellers'],
  ['Pricing', '/pricing'],
  ['Security', '/security'],
];
export const resources = [
  ['Help centre', '/help'],
  ['Contact', '/contact'],
  ['About Salesnergy', '/about'],
];
export const policies = [
  ['Terms of Service', '/terms'],
  ['Privacy Notice', '/privacy'],
  ['Cookie Notice', '/cookies'],
  ['Billing and Refunds', '/refunds'],
  ['Acceptable Use', '/acceptable-use'],
];

export const indexablePaths = [
  '/',
  ...nav.map(([, path]) => path),
  ...resources.map(([, path]) => path),
  ...Object.keys(areas).map((area) => `/product/${area}`),
];
