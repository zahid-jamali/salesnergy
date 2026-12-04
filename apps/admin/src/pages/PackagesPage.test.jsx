import { describe, expect, it } from 'vitest';
import { enabledFeatureText, packageFeatureFlags } from './PackagesPage.jsx';

describe('package feature settings', () => {
  it('preserves the My Desk flags when editing another field on a package', () => {
    const features = { sales: true, deskTasks: true, deskAnnouncements: false };
    const text = enabledFeatureText(features);
    expect(text).toBe('sales, deskTasks');
    expect(packageFeatureFlags(text, features)).toEqual(features);
  });

  it('lets platform staff toggle individual flags and supports legacy arrays', () => {
    expect(
      packageFeatureFlags('sales, deskCalendar, deskCalendar', ['sales', 'deskTasks']),
    ).toEqual({
      sales: true,
      deskTasks: false,
      deskCalendar: true,
    });
  });
});
