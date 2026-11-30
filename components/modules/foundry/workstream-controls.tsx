"use client";

import { useRouter } from "next/navigation";
import { useState, useSyncExternalStore, useTransition, type ReactNode } from "react";
import { Button } from "@/components/ui/button";

type Result = { ok: true; data: unknown } | { ok: false; error: string };

const subscribe = () => () => {};
export function useFoundryFormReady() {
  return useSyncExternalStore(subscribe, () => true, () => false);
}

export function FoundryActionForm({ children, label, submit, refresh = true }: {
  children?: ReactNode;
  label: string;
  submit: (data: FormData) => Promise<Result>;
  refresh?: boolean;
}) {
  const router = useRouter();
  const ready = useFoundryFormReady();
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<{ text: string; error: boolean }>();
  return <form method="post" className="space-y-3" onSubmit={event => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setMessage(undefined);
    startTransition(async () => {
      try {
        const result = await submit(data);
        setMessage({ text: result.ok ? "Saved." : result.error, error: !result.ok });
        if (result.ok && refresh) router.refresh();
      } catch (error) {
        setMessage({ text: error instanceof Error ? error.message : "Could not save this record.", error: true });
      }
    });
  }}>
    {children}
    <Button type="submit" disabled={!ready || pending}>{pending ? "Saving..." : label}</Button>
    {message ? <p role={message.error ? "alert" : "status"} className={message.error ? "text-sm font-semibold text-red-800" : "text-sm font-semibold text-emerald-800"}>{message.text}</p> : null}
  </form>;
}

export function Field({ name, label, type = "text", value, required = true, step, min, max, placeholder }: {
  name: string; label: string; type?: string; value?: string | number; required?: boolean;
  step?: string; min?: number | string; max?: number | string; placeholder?: string;
}) {
  return <label className="min-w-0 space-y-1">
    <span className="form-label">{label}</span>
    <input className="form-input min-w-0" name={name} type={type} defaultValue={value} required={required}
      step={step} min={min} max={max} placeholder={placeholder} />
  </label>;
}

export function Choice({ name, label, options, value, optional = false }: {
  name: string; label: string; options: ReadonlyArray<readonly [string, string]>; value?: string; optional?: boolean;
}) {
  return <label className="min-w-0 space-y-1">
    <span className="form-label">{label}</span>
    <select aria-label={label} className="form-input min-w-0" name={name} required={!optional} defaultValue={value ?? ""}>
      <option value="">{optional ? "None" : "Select"}</option>
      {options.map(([key, text]) => <option key={key} value={key}>{text}</option>)}
    </select>
  </label>;
}

export function FoundryPanel({ title, children }: { title: string; children: ReactNode }) {
  return <section className="min-w-0 space-y-4 rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
    <h2 className="section-title">{title}</h2>
    {children}
  </section>;
}

export function Facts({ items }: { items: ReadonlyArray<readonly [string, ReactNode]> }) {
  return <dl className="grid grid-cols-2 gap-3 md:grid-cols-4">
    {items.map(([label, value]) => <div key={label} className="min-w-0 rounded-xl border border-slate-100 bg-slate-50 p-3">
      <dt className="text-xs font-semibold text-slate-600">{label}</dt>
      <dd className="mt-1 break-words text-base font-bold text-slate-950">{value}</dd>
    </div>)}
  </dl>;
}

export function foundryText(form: FormData, field: string) {
  return String(form.get(field) ?? "").trim();
}

export function foundryNumber(form: FormData, field: string) {
  return Number(form.get(field));
}

export function foundryTime(form: FormData, field: string) {
  return new Date(foundryText(form, field)).toISOString();
}
