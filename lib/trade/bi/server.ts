import "server-only";
import { cache } from "react";
import { tradeRead } from "@/lib/trade/server";
import type { Read } from "./run";
/** Every question of a page goes through the one read function, as the signed-in person. */
export const reader = (unit?: string): Read => (view, params) => tradeRead(view, unit ? { ...params, unit_id: unit } : params) as ReturnType<Read>;
export const biLimits = cache(async (unit?: string): Promise<Record<string, number>> => { const r = await tradeRead<{ key: string; value: number | null; standard: number }[]>("limits", unit ? { unit_id: unit } : {}); return r.ok ? Object.fromEntries(r.data.map(x => [x.key, Number(x.value ?? x.standard)])) : {}; });
