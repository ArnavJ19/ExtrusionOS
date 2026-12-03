import { z } from "zod";
import { entityLink } from "../entities/registry.ts";

export const manifestPageSize = 10;

export function manifestPage(value: unknown) {
  if (typeof value !== "string" || !/^\d{1,5}$/.test(value)) return 1;
  return Math.max(1, Number(value));
}

export function dispatchBundleHref(dispatchId: string, bundleId: string) {
  const dispatch = entityLink("dispatch", dispatchId);
  if (!dispatch || !z.string().uuid().safeParse(bundleId).success) return null;
  return `${dispatch.href}?bundle=${bundleId}#physical-bundle-manifest`;
}

export function indexPackedSources<T extends { id: string; dispatch_id: string }>(rows: T[]) {
  const byId = new Map(rows.map(row => [row.id, row]));
  return (dispatchId: string | null, bundleId: string | null) => {
    const row = bundleId ? byId.get(bundleId) : undefined;
    return row?.dispatch_id === dispatchId ? row : undefined;
  };
}
