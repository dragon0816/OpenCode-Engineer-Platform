export const dashboardViews = ['overview', 'evidence', 'types', 'domains'] as const;
export type DashboardView = typeof dashboardViews[number];

export function isDashboardLayout(value: unknown): value is DashboardView[] {
  return Array.isArray(value) && value.length <= dashboardViews.length && new Set(value).size === value.length &&
    Array.from(value).every(view => dashboardViews.some(id => id === view));
}
