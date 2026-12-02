"use client";

import { useCallback, useEffect, useState } from "react";
import { approvalAuthorityAction } from "@/lib/actions/approval-authority";

export { Empty, Failure, Loading, Message, Pager, Pill, Section, buttonClass, inputClass, secondaryClass } from "../order-to-cash/ui";
export type Note = { tone: "ok" | "error"; text: string } | null;

export function useAuthorityRead<T>(command: string, payload: Record<string, unknown>, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const key = JSON.stringify(payload);
  const depKey = JSON.stringify(deps);
  const reload = useCallback(async () => {
    setLoading(true);
    const result = await approvalAuthorityAction(command, JSON.parse(key));
    setLoading(false);
    if (!result.success) { setError(result.error); return; }
    setError(null); setData(result.data as T);
  }, [command, key, depKey]);
  useEffect(() => { void reload(); }, [reload]);
  return { data, error, loading, reload };
}

/** Runs one write and reports its message; returns the data on success, null on failure. */
export async function writeAuthority<T = unknown>(command: string, payload: Record<string, unknown>, setMessage: (m: Note) => void, ok?: string) {
  const result = await approvalAuthorityAction(command, payload);
  if (!result.success) { setMessage({ tone: "error", text: result.error }); return null; }
  if (ok) setMessage({ tone: "ok", text: ok });
  return result.data as T;
}

const IST = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h12" });
export function when(value: string | null | undefined) {
  if (!value) return "—";
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? "—" : IST.format(d);
}
