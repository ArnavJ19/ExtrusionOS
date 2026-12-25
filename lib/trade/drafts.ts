/** Unfinished sales documents, kept on this device only. A sign-out or a change of person removes them (lib/floor/device.ts). */
export const DRAFT_PREFIX = "ims-draft:", DRAFT_DAYS = 7;
export const draftKey = (unit: string, user: string, mode: string) => `${DRAFT_PREFIX}${unit}:${user}:${mode}`;
export type Kept<T> = { at: string; body: T };
type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const box = (): Store | null => { try { return globalThis.localStorage ?? null; } catch { return null; } };
export function keepDraft<T>(key: string, body: T, now = new Date(), store = box()) { try { store?.setItem(key, JSON.stringify({ at: now.toISOString(), body })); } catch { /* storage blocked or full */ } }
export function dropDraft(key: string, store = box()) { try { store?.removeItem(key); } catch { /* storage blocked */ } }
/** An old draft is dropped: its prices, stock and customer are no longer what the person saw. */
export function readDraft<T>(key: string, now = new Date(), store = box()): Kept<T> | null {
  try { const raw = store?.getItem(key); if (!raw) return null; const d = JSON.parse(raw) as Kept<T>, age = now.getTime() - Date.parse(d.at); if (!d.body || !(age >= 0) || age > DRAFT_DAYS * 864e5) { dropDraft(key, store); return null; } return d; } catch { return null; }
}
