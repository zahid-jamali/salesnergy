import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { expect, it, vi } from 'vitest';
import { resolvePlatformPermissions } from '@salesnergy/permissions';
import { usePlatformAuth } from '../auth/PlatformAuthContext.jsx';
import { DashboardPage } from '../pages/DashboardPage.jsx';
import { AppLayout } from './Layouts.jsx';
import { canSeePlatformMenu, platformMenu } from './platform-menu.js';

vi.mock('../auth/PlatformAuthContext.jsx', () => ({ usePlatformAuth: vi.fn() }));

it.each([
  ['support', ['/tenants', '/support']],
  ['billing', ['/payments', '/tenants', '/packages']],
  ['product', ['/tenants', '/packages']],
])('shows platform staff only their %s tools', (preset, paths) => {
  const permissions = resolvePlatformPermissions({ role: 'platform_manager', presets: [preset] });
  expect(
    platformMenu.filter((item) => canSeePlatformMenu(item, permissions)).map(({ to }) => to),
  ).toEqual(paths);
});

it('renders only support staff tools in the header and dashboard', () => {
  const role = { role: 'platform_manager', presets: ['support'] };
  vi.mocked(usePlatformAuth).mockReturnValue({
    user: { ...role, permissions: resolvePlatformPermissions(role) },
  });

  for (const View of [AppLayout, DashboardPage]) {
    const html = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(View)));
    expect(html).toContain('href="/support"');
    expect(html).toContain('href="/tenants"');
    expect(html).not.toMatch(/href="\/(?:payments|packages|team)"/);
  }
});
