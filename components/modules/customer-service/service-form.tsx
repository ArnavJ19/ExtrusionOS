"use client";

import { useActionState, useRef, useSyncExternalStore, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { customerServiceAction } from "@/lib/actions/customer-service";
import type { ServiceResult } from "@/lib/customer-service/models";

export const serviceButton = "inline-flex min-h-10 items-center justify-center rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-700 disabled:opacity-60";
const subscribeToHydration = () => () => {};

export function ServiceForm({ action, label, hidden = {}, children, multipart = false, id, secondary = false }: {
  action: string; label: string; hidden?: Record<string, string | number>; children?: ReactNode;
  multipart?: boolean; id?: string; secondary?: boolean;
}) {
  const router = useRouter();
  const hydrated = useSyncExternalStore(subscribeToHydration, () => true, () => false);
  const request = useRef<string | null>(null);
  const [state, submit, pending] = useActionState(async (_previous: ServiceResult, form: FormData): Promise<ServiceResult> => {
    try {
      request.current ??= crypto.randomUUID();
      if (multipart) form.set("request", request.current);
      if (action === "dealer.order" || action === "customer.reorder") form.set("id", request.current);
      if (action === "dealer.order") form.set("items", JSON.stringify([...form.entries()].flatMap(([name, raw]) => {
        const kg = Number(raw);
        return name.startsWith("kg:") && kg > 0 ? [{ profile: name.slice(3), kg }] : [];
      })));
      if (action === "dealer-admin.scheme") form.set("slabs", JSON.stringify(Array.from({ length: 10 }, (_, index) => ({
        kg: Number(form.get(`slab-kg-${index}`)), discount: Number(form.get(`slab-discount-${index}`))
      })).filter(slab => slab.kg > 0)));
      if (action === "staff.pay.save" || action === "integration.key.create") {
        const day = String(form.get("expiry") ?? "");
        form.set("expires_at", `${day}T23:59:59+05:30`);
      }
      const result = multipart
        ? await fetch("/api/service-files", { method: "POST", body: form }).then(response => response.json() as Promise<ServiceResult>)
        : await customerServiceAction(form);
      if (result.success) {
        request.current = null;
        router.refresh();
      }
      return result;
    } catch {
      return { success: false, message: "The result could not be confirmed. Refresh the record before trying again." };
    }
  }, { success: false, message: "" });

  return <form id={id} action={submit} className="space-y-3">
    <input type="hidden" name="action" value={action} />
    {Object.entries(hidden).map(([key, value]) => <input key={key} type="hidden" name={key} value={value} />)}
    {children}
    <button className={secondary ? "min-h-10 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-60" : serviceButton}
      disabled={!hydrated || pending} type="submit">{pending ? "Saving…" : label}</button>
    {state.message && <p role="status" className={state.success ? "text-sm text-emerald-800" : "text-sm text-red-700"}>
      {state.message}{state.reference && <span className="block break-all font-mono text-xs">{state.reference}</span>}
    </p>}
    {state.secret && <label className="block max-w-full text-sm font-semibold">
      {action === "integration.key.create" ? "New API key" : "Webhook signing secret"}
      <input readOnly className="mt-1 block w-full rounded-lg border border-slate-300 bg-slate-50 p-2 font-mono text-xs"
        value={state.secret} onFocus={event => event.currentTarget.select()} autoComplete="off" spellCheck={false} />
    </label>}
  </form>;
}
