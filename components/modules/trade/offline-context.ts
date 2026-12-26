"use client";
import { createContext, useContext } from "react";

import type { Pack } from "@/lib/trade/offline";

/** Connection state of this device, the copy it holds and the entries that wait on it. */
export type OfflineState = { down: boolean; pack: Pack | null; waiting: number; device: string; lost: () => void; copy: { kept: boolean; busy: boolean; note: string; refresh: () => Promise<void>; forget: () => Promise<void> }; hold: (command: string, payload: Record<string, unknown>, requestId: string) => Promise<void> };
export const OfflineCtx = createContext<OfflineState>({ down: false, pack: null, waiting: 0, device: "", lost: () => {}, copy: { kept: false, busy: false, note: "", refresh: async () => {}, forget: async () => {} }, hold: async () => { throw new Error("Not available here"); } });
export const useOffline = () => useContext(OfflineCtx);

// The copy lives in the browser's own database under dealer and person, and is deleted at sign-out (lib/floor/device.ts).
const DB = "ims-offline-copy", STORE = "copies";
const open = () => new Promise<IDBDatabase | null>(resolve => { try { const r = indexedDB.open(DB, 1); r.onupgradeneeded = () => { r.result.createObjectStore(STORE); }; r.onsuccess = () => resolve(r.result); r.onerror = r.onblocked = () => resolve(null); } catch { resolve(null); } });
async function work<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T | undefined> {
  const db = await open(); if (!db) return undefined;
  return new Promise(resolve => { const tx = db.transaction(STORE, mode), r = run(tx.objectStore(STORE)); tx.oncomplete = () => { db.close(); resolve(r.result); }; tx.onerror = tx.onabort = () => { db.close(); resolve(undefined); }; });
}
export const loadPack = (key: string) => work<Pack>("readonly", s => s.get(key)).then(x => x ?? null);
export const savePack = async (key: string, pack: Pack) => (await work("readwrite", s => s.put(pack, key))) !== undefined;
export const dropPack = async (key: string) => { await work("readwrite", s => s.delete(key) as IDBRequest<undefined>); };
