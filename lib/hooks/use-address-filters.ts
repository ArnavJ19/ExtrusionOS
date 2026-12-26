"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { useCallback } from "react";

/**
 * Register filters kept in the address, so a filtered list can be bookmarked, shared and saved as a view.
 * Changing any filter returns to the first page.
 */
export function useAddressFilters<K extends string>(defaults: Record<K, string>) {
  const pathname = usePathname(), params = useSearchParams();
  const values = Object.fromEntries(Object.keys(defaults).map(name => [name, params.get(name) ?? defaults[name as K]])) as Record<K, string>;
  const page = Math.max(1, Math.min(100000, Number.parseInt(params.get("page") ?? "1", 10) || 1));
  const write = useCallback((change: Record<string, string | null>) => {
    // Read the live address: two quick changes must not undo each other.
    const next = new URLSearchParams(window.location.search);
    for (const [name, value] of Object.entries(change)) if (value === null) next.delete(name); else next.set(name, value);
    window.history.replaceState(null, "", next.size ? `${pathname}?${next}` : pathname);
  }, [pathname]);
  const set = useCallback((name: K, value: string) => write({ [name]: value === defaults[name] ? null : value, page: null }), [write]);
  const setPage = useCallback((value: number) => write({ page: value > 1 ? String(value) : null }), [write]);
  return { values, page, set, setPage };
}
