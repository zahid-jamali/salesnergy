import { origin } from './site.js';

export const featureNames = {
  sales: 'Sales pipeline and quotations',
  operations: 'Purchasing and inventory',
  finance: 'Invoicing and accounting',
  multiBrandQuotations: 'Multi-brand quotations',
  advancedReports: 'Advanced reports',
  customRoles: 'Custom roles',
  importExport: 'Import and export',
  chat: 'Internal messaging',
  deskCalendar: 'Work calendar',
  deskFiles: 'Shared files',
  deskTasks: 'Task reminders',
  deskNotes: 'Personal notes',
  deskAnnouncements: 'Company announcements',
  companyUiSettings: 'Company workspace settings',
  notifications: 'In-app notifications',
  auditLog: 'Audit log',
};

const decimal = /^(?:0|[1-9]\d{0,9})\.\d{2}$/;
const text = (value) => typeof value === 'string';
const quantity = (value) => value === null || (Number.isFinite(value) && value >= 0);

export function parsePlans(data) {
  if (data?.currency !== 'PKR' || !Array.isArray(data.plans))
    throw new Error('Invalid pricing response');
  return data.plans.map((plan) => {
    if (
      !plan ||
      !text(plan.code) ||
      !text(plan.name) ||
      !(plan.description === null || text(plan.description)) ||
      !text(plan.monthly) ||
      !decimal.test(plan.monthly) ||
      !text(plan.yearly) ||
      !decimal.test(plan.yearly) ||
      !Number.isSafeInteger(plan.trialDays) ||
      plan.trialDays < 0 ||
      !quantity(plan.maxUsers) ||
      !quantity(plan.storageGb) ||
      !Array.isArray(plan.features)
    ) {
      throw new Error('Invalid package in pricing response');
    }
    const { code, name, description, monthly, yearly, trialDays, maxUsers, storageGb, features } =
      plan;
    return {
      code,
      name,
      description,
      monthly,
      yearly,
      trialDays,
      maxUsers,
      storageGb,
      features: features.filter(
        (key) => typeof key === 'string' && Object.hasOwn(featureNames, key),
      ),
    };
  });
}

export async function loadPricing({
  fetchFn = fetch,
  apiOrigin = process.env.SALESNERGY_API_URL,
} = {}) {
  try {
    const base = origin(apiOrigin, 'http://127.0.0.1:4000');
    if (!base) throw new Error('Invalid API origin');
    const response = await fetchFn(new URL('/api/v1/public/pricing', base), {
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(3000),
      headers: { accept: 'application/json' },
    });
    if (!response.ok) throw new Error('Pricing unavailable');
    return { status: 'ok', plans: parsePlans(await response.json()) };
  } catch {
    return { status: 'unavailable', plans: [] };
  }
}

export function formatPrice(amount) {
  const [rupees, paisa] = amount.split('.');
  return `${rupees.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}${paisa === '00' ? '' : `.${paisa}`}`;
}
