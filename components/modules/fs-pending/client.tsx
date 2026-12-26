"use client";

import { useCallback, useEffect, useState, useTransition, type FormEvent, type ReactNode } from "react";
import { fsPendingAction, type PendingResult } from "@/lib/actions/fs-pending";
import type { PendingCommand, PendingGateway, PendingInput, PendingOutput } from "@/lib/fs-pending/commands";

export { Empty, Failure, Loading, Message, Pager, Pill, Section, buttonClass, inputClass, secondaryClass } from "../order-to-cash/ui";
export type Note = { tone: "ok" | "error"; text: string } | null;

/** Typed call to a gateway: the command decides the input and the result. */
export function pendingCall<G extends PendingGateway, C extends PendingCommand<G>>(gateway: G, command: C, payload: PendingInput<G, C>) {
  return fsPendingAction(gateway, command, payload) as Promise<PendingResult<PendingOutput<G, C>>>;
}

export function usePendingRead<G extends PendingGateway, C extends PendingCommand<G>>(gateway: G, command: C, payload: PendingInput<G, C>) {
  const [data, setData] = useState<PendingOutput<G, C> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const key = JSON.stringify(payload);
  const reload = useCallback(async () => {
    setLoading(true);
    const result = await pendingCall(gateway, command, JSON.parse(key) as PendingInput<G, C>);
    setLoading(false);
    if (result.success) { setError(null); setData(result.data); } else setError(result.error);
  }, [gateway, command, key]);
  useEffect(() => { void reload(); }, [reload]);
  return { data, error, loading, reload };
}

/** One submit at a time, with its message. The request id is made once per attempt series, so a repeat never saves twice. */
export function usePendingWrite(onSaved: () => void | Promise<void>) {
  const [note, setNote] = useState<Note>(null);
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [busy, start] = useTransition();
  function save<G extends PendingGateway, C extends PendingCommand<G>>(gateway: G, command: C, payload: PendingInput<G, C>, done: string) {
    setNote(null);
    start(async () => {
      const result = await pendingCall(gateway, command, payload);
      if (!result.success) return setNote({ tone: "error", text: result.error });
      setRequestId(crypto.randomUUID());
      setNote({ tone: "ok", text: done });
      await onSaved();
    });
  }
  return { note, busy, save, requestId };
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return <label className="block min-w-0"><span className="form-label">{label}</span>{children}{hint ? <span className="mt-1 block text-xs text-neutral-600">{hint}</span> : null}</label>;
}

/** Reads a form as trimmed strings. */
export function formValues(event: FormEvent<HTMLFormElement>) {
  event.preventDefault();
  return Object.fromEntries([...new FormData(event.currentTarget)].map(([key, value]) => [key, String(value).trim()])) as Record<string, string>;
}

const IST = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
export const when = (value: string | null | undefined) => value ? IST.format(new Date(value)) : "—";
