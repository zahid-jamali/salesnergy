// @ts-check
// Data-driven step definitions and schemas for the Company Setup Wizard (Goal 6).
import { z } from 'zod';

export const BUSINESS_TYPES = [
  'Sole Proprietorship',
  'Partnership / AOP',
  'Private Limited (Pvt Ltd)',
  'Public Limited',
  'LLP',
  'Other',
];

export const INDUSTRIES = [
  'IT & System Integration',
  'Telecom & Networking',
  'Electronics & Hardware',
  'Trading & Distribution',
  'Services & Consulting',
  'Manufacturing',
  'Other',
];

export const COMPANY_SIZES = ['1-10', '11-50', '51-200', '201-500', '500+'];

export const PACKAGES = [
  {
    code: 'free',
    name: 'Free Forever',
    price: 0,
    seats: 2,
    description: 'Perfect for micro-businesses starting their digital journey.',
    features: ['CRM pipeline', 'Single quotation format', 'Up to 2 users', 'Community support'],
  },
  {
    code: 'starter',
    name: 'Starter',
    price: 5000,
    seats: 5,
    description: 'For growing IT resellers and trading companies.',
    features: [
      'Multi-brand quotations',
      'Purchase orders & stock',
      'Up to 5 users',
      'Standard reports',
    ],
  },
  {
    code: 'growth',
    name: 'Growth',
    price: 15000,
    seats: 15,
    description: 'Complete sales, operations, and basic accounting.',
    features: [
      'Full accounting core',
      'Custom roles & hierarchy',
      'Up to 15 users',
      'Priority support',
    ],
  },
  {
    code: 'enterprise',
    name: 'Enterprise',
    price: 35000,
    seats: 50,
    description: 'Advanced operations and financial reporting for larger system integrators.',
    features: [
      'Unlimited custom roles',
      'Audit trails & API',
      'Up to 50 users',
      'Dedicated manager',
    ],
  },
];

// Step 1: Company basics
export const companyBasicsSchema = z.object({
  legalName: z.string().trim().min(2, 'Enter legal company name.').max(200),
  brandName: z.string().trim().max(200).optional().default(''),
  businessType: z.enum(BUSINESS_TYPES).default('Private Limited (Pvt Ltd)'),
  industry: z.enum(INDUSTRIES).default('IT & System Integration'),
  companySize: z.enum(COMPANY_SIZES).default('11-50'),
  ntn: z.string().trim().max(30).optional().default(''),
  strn: z.string().trim().max(30).optional().default(''),
  registrationNumber: z.string().trim().max(50).optional().default(''),
  website: z.string().trim().max(200).optional().default(''),
});

// Step 2: Contact and addresses
export const contactAddressesSchema = z.object({
  headOfficeAddress: z.string().trim().min(3, 'Enter head office address.').max(300),
  city: z.string().trim().min(2, 'Enter city.').max(100).default('Karachi'),
  country: z.string().trim().default('Pakistan'),
  contactPhone: z.string().trim().max(30).optional().default(''),
  contactEmail: z
    .string()
    .trim()
    .email('Enter a valid email.')
    .or(z.literal(''))
    .optional()
    .default(''),
  billingAddress: z.string().trim().max(300).optional().default(''),
  shippingAddress: z.string().trim().max(300).optional().default(''),
});

// Step 3: Regional and tax
export const regionalTaxSchema = z.object({
  baseCurrency: z.string().trim().min(3).max(3).default('PKR'),
  extraCurrencies: z.array(z.string().trim().min(3).max(3)).default(['USD']),
  fiscalYearStartMonth: z.number().int().min(1).max(12).default(7), // July
  timezone: z.string().trim().default('Asia/Karachi'),
  dateFormat: z.string().trim().default('DD/MM/YYYY'),
  salesTaxRate: z.number().min(0).max(100).default(18),
  withholdingTaxRate: z.number().min(0).max(100).default(4.5),
});

// Step 4: Branding and look
export const brandingSchema = z.object({
  companyNameDisplay: z.string().trim().max(100).optional().default(''),
  textSize: z.enum(['normal', 'large']).default('normal'),
  density: z.enum(['comfortable', 'compact']).default('comfortable'),
  logoUrl: z.string().trim().max(500).optional().default(''),
});

// Step 5: Document templates
export const documentTemplatesSchema = z.object({
  headerTitle: z.string().trim().max(100).optional().default(''),
  footerNote: z.string().trim().max(500).optional().default('Thank you for your business!'),
  paymentTerms: z
    .string()
    .trim()
    .max(500)
    .optional()
    .default('Payment due within 15 days of invoice date.'),
  bankDetails: z.string().trim().max(500).optional().default(''),
  signatoryName: z.string().trim().max(100).optional().default('Authorized Signatory'),
});

// Step 6: CRM settings
export const crmSettingsSchema = z.object({
  pipelineStages: z
    .array(z.string().trim())
    .default(['Lead', 'Qualified', 'Quotation Sent', 'Negotiation', 'Won', 'Lost']),
  quotationValidityDays: z.number().int().min(1).max(365).default(15),
  discountApprovalThreshold: z.number().min(0).max(100).default(10),
});

// Step 7: Hierarchy and roles
export const hierarchyRolesSchema = z.object({
  hierarchyTemplate: z.enum(['standard', 'flat', 'enterprise']).default('standard'),
});

// Step 8: Invite users
// Starting roles the wizard may give (template keys from @salesnergy/permissions). Never Owner:
// more owners are added later, on purpose, from the Team page.
export const WIZARD_INVITE_ROLES = Object.freeze([
  'company_manager',
  'sales_director',
  'sales_manager',
  'sales_executive',
  'operations_manager',
  'operations_executive',
  'finance_manager',
  'accountant',
  'auditor',
]);

export const inviteUserItemSchema = z.object({
  email: z.string().trim().toLowerCase().email('Enter a valid email.').max(254),
  role: z.enum(/** @type {[string, ...string[]]} */ ([...WIZARD_INVITE_ROLES]), {
    error: 'Select a role.',
  }),
  reportsTo: z.string().trim().max(254).optional(),
});

export const inviteUsersSchema = z.object({
  invites: z.array(inviteUserItemSchema).max(50, 'Invite at most 50 people here.').default([]),
});

// Step 9: Package and billing
export const packageBillingSchema = z.object({
  packageCode: z.enum(['free', 'starter', 'growth', 'enterprise']).default('free'),
  billingCycle: z.enum(['monthly', 'yearly']).default('monthly'),
});

// Step 10: Review and finish
export const reviewFinishSchema = z.object({
  confirmed: z.boolean().default(true),
});

/**
 * 10-step wizard definition metadata.
 */
export const WIZARD_STEPS = [
  {
    number: 1,
    title: 'Company basics',
    description: 'Legal name, industry, size and registration details.',
    schema: companyBasicsSchema,
  },
  {
    number: 2,
    title: 'Contact and addresses',
    description: 'Head office location and address details.',
    schema: contactAddressesSchema,
  },
  {
    number: 3,
    title: 'Regional and tax',
    description: 'Currency, fiscal year, timezone and tax defaults.',
    schema: regionalTaxSchema,
  },
  {
    number: 4,
    title: 'Branding and look',
    description: 'Company name styling and UI display options.',
    schema: brandingSchema,
  },
  {
    number: 5,
    title: 'Document templates',
    description: 'Headers, footers, terms and bank details for quotations.',
    schema: documentTemplatesSchema,
  },
  {
    number: 6,
    title: 'CRM settings',
    description: 'Pipeline stages, quotation validity and approval thresholds.',
    schema: crmSettingsSchema,
  },
  {
    number: 7,
    title: 'Hierarchy and roles',
    description: 'Review your company organization structure.',
    schema: hierarchyRolesSchema,
  },
  {
    number: 8,
    title: 'Invite users',
    description: 'Invite key team members (can be skipped).',
    schema: inviteUsersSchema,
  },
  {
    number: 9,
    title: 'Package and billing',
    description: 'Choose your Salesnergy plan and billing cycle.',
    schema: packageBillingSchema,
  },
  {
    number: 10,
    title: 'Review and finish',
    description: 'Confirm your setup and activate your company account.',
    schema: reviewFinishSchema,
  },
];

/**
 * Returns the schema for a specific step number (1 to 10).
 * @param {number} stepNumber
 */
export function getStepSchema(stepNumber) {
  const step = WIZARD_STEPS.find((s) => s.number === stepNumber);
  if (!step) {
    throw new Error(`Invalid wizard step number: ${stepNumber}`);
  }
  return step.schema;
}
