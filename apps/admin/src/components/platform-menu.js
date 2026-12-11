export const platformMenu = [
  {
    to: '/payments',
    label: 'Payments',
    permission: 'platform.payment.verify',
    countLabel: 'Pending transfers',
    load: (api) => api.getPaymentQueue().then((r) => r.queue.length),
  },
  {
    to: '/tenants',
    label: 'Companies',
    permission: 'platform.tenant.view',
    countLabel: 'Active companies',
    load: (api) => api.getTenants({ status: 'active' }).then((r) => r.tenants.length),
  },
  {
    to: '/packages',
    label: 'Packages',
    permission: 'platform.package.manage',
    countLabel: 'Packages',
    load: (api) => api.getPackages().then((r) => r.packages.length),
  },
  {
    to: '/team',
    label: 'Team',
    permission: 'platform.user.manage',
    countLabel: 'Platform staff',
    load: (api) => api.getPlatformUsers().then((r) => r.users.length),
  },
  {
    to: '/support',
    label: 'Support',
    permission: 'platform.support.access',
    countLabel: 'Support grants',
    load: (api) => api.getSupportSessions().then((r) => r.sessions.length),
  },
];

export function canSeePlatformMenu(item, permissions) {
  return permissions?.includes(item.permission) === true;
}
