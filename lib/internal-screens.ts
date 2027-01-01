// Engineering and release screens (commit and migration details, go-live gates, recovery drills).
// They are hidden from every user. Set this to true to show them again; no other change is needed.
export const SHOW_INTERNAL_SCREENS: boolean = false;

const INTERNAL_SCREEN_PATHS = ["/settings/about", "/settings/go-live", "/settings/continuity"] as const;
// The owner's weekly pen drive copy is everyday work, so it stays open.
const WEEKLY_COPY_PATH = "/settings/continuity/weekly";

export function isInternalScreen(href: string): boolean {
  const path = href.split(/[?#]/)[0];
  return !SHOW_INTERNAL_SCREENS && path !== WEEKLY_COPY_PATH && INTERNAL_SCREEN_PATHS.some((p) => path === p || path.startsWith(`${p}/`));
}

export function hideInternal<T extends { href: string }>(items: T[]): T[] {
  return items.filter((item) => !isInternalScreen(item.href));
}
