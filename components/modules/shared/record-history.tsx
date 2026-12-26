"use client";

import { formatMoney } from "@/lib/utils/format";
import { History } from "lucide-react";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { readRecordHistoryAction } from "@/lib/actions/record-history";
import { formatBusinessDateTime } from "@/lib/utils/business-date";

export const historyTables = new Set([
  "orders", "quotes", "invoices", "dispatches", "payments", "production_jobs", "expense_ledger",
  "inventory_items", "dies", "customers", "aluminium_profiles", "shipments", "dealer_orders", "vendors",
  "machines", "foundry_batches", "foundry_billets", "outsourced_billet_batches", "foundry_aluminium_scrap",
  "foundry_external_aluminium_sources", "finishing_jobs", "quality_inspections", "packaging_jobs",
  "packaging_materials", "packaging_material_purchases",
  "purchase_orders", "expense_payments", "breakdown_logs", "maintenance_schedules", "energy_readings",
  "stock_transfers", "profile_stock_batches", "tasks", "technical_drawings",
]);

type Receipt = NonNullable<Awaited<ReturnType<typeof readRecordHistoryAction>>["result"]>;
const labels: Record<string, string> = {
  authority_approved: "Approval completed",
  authority_first_approval: "First approval recorded",
  staff_sign_out_all: "Staff sessions revoked",
  staff_reset_mfa: "Staff authenticator reset",
};

function fieldLabel(value: string) {
  return value.charAt(0).toUpperCase() + value.slice(1).replaceAll("_", " ");
}

const currencies = new Set(["amount", "grand_total", "total_amount", "balance_amount", "discount_amount",
  "unit_cost", "cost_per_kg", "landed_cost_per_kg", "unit_rate", "quoted_rate", "rate_per_kg", "unit_price", "credit_limit",
  "rate", "base_amount", "tax_amount", "freight_amount"]);
const inr = { format: (value: number) => formatMoney(value) };

function valueLabel(value: string | number | boolean | null, field: string): string {
  if (value === null || value === "") return "Blank";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "number") return currencies.has(field) ? inr.format(value) : value.toLocaleString("en-IN", { maximumFractionDigits: 4 });
  if (field === "role" || field.endsWith("status") || field.endsWith("stage")) return fieldLabel(value);
  return value;
}

export function RecordHistory({ type, id, anchor = "history", title = "History" }: { type: string; id: string; anchor?: string; title?: string }) {
  const [data, setData] = useState<Receipt | null>(null);
  const [page, setPage] = useState(1);
  const [error, setError] = useState("");
  const [pending, startTransition] = useTransition();

  function load(next: number) {
    setError("");
    startTransition(async () => {
      try {
        const response = await readRecordHistoryAction({ type, id, page: next });
        if (response.error) return setError(response.error);
        if (!response.result) return;
        setPage(next);
        setData(response.result);
      } catch {
        setError("Record history could not be loaded.");
      }
    });
  }

  return <details id={anchor} className="scroll-mt-24 rounded-2xl border border-neutral-200 bg-white"
    onToggle={event => { if (event.currentTarget.open && !pending) load(page); }}>
    <summary className="flex min-h-12 cursor-pointer items-center gap-2 px-4 py-3 font-bold sm:px-5">
      <History aria-hidden className="h-4 w-4 text-neutral-500" />
      {title}
    </summary>
    <div className="space-y-4 border-t px-4 py-4 sm:px-5">
      {pending ? <p role="status" className="text-sm text-neutral-600">Loading record history...</p> : null}
      {error ? <div className="flex flex-wrap items-center gap-3">
        <p role="alert" className="text-sm text-red-700">{error}</p>
        <Button type="button" variant="secondary" onClick={() => load(page)}>Retry</Button>
      </div> : null}
      {data?.rows.length === 0 && !pending ? <p className="text-sm text-neutral-600">No recorded changes are available.</p> : null}
      {data?.rows.length ? <ol className="divide-y rounded-xl border">
        {data.rows.map(entry => <li className="space-y-1 px-3 py-3" key={entry.id}>
          <div className="flex flex-wrap justify-between gap-x-3 gap-y-1 text-sm">
            <p className="font-semibold">{labels[entry.action_type] ?? fieldLabel(entry.action_type)}
              <span className="font-normal text-neutral-600"> by {entry.actor_name ?? "System"}{entry.actor_role ? ` · ${fieldLabel(entry.actor_role)}` : ""}</span>
            </p>
            <time className="text-neutral-600" dateTime={entry.occurred_at}>{formatBusinessDateTime(entry.occurred_at)}</time>
          </div>
          {entry.changes.length ? <ul className="space-y-1 text-sm">
            {entry.changes.map(change => <li key={change.field} className="break-words">
              <span className="font-semibold">{fieldLabel(change.field)}</span>{" "}
              <span className="text-neutral-600">{valueLabel(change.old_value, change.field)}</span> → {valueLabel(change.new_value, change.field)}
            </li>)}
          </ul> : null}
        </li>)}
      </ol> : null}
      {data && (page > 1 || data.has_more) ? <nav className="flex items-center gap-3" aria-label="History pages">
        <Button type="button" variant="secondary" disabled={pending || page <= 1} onClick={() => load(page - 1)}>Newer</Button>
        <span className="text-sm">Page {page}</span>
        <Button type="button" variant="secondary" disabled={pending || !data.has_more} onClick={() => load(page + 1)}>Older</Button>
      </nav> : null}
    </div>
  </details>;
}
