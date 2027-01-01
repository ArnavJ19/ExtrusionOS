import { SettingsClient } from "@/components/modules/settings-client";
import { CompanyControlsForm } from "@/components/modules/company-controls-form";
import { ErpControlPanel } from "@/components/modules/erp-control-panel";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { booksLockControls } from "@/lib/workflow/erp-control-panels";
import { OperationalWorkLinks } from "@/components/modules/shared/operational-work-links";
import { GO_LIVE_READINESS_PATH } from "@/lib/go-live/readiness";
import { hideInternal } from "@/lib/internal-screens";
import Link from "next/link";

// Autopilot batch 1 setup pages.
const AUTOPILOT_LINKS = hideInternal([
  { href: GO_LIVE_READINESS_PATH, label: "Go-live gates" },
  { href: "/settings/master-cleanup", label: "Master data governance" }, { href: "/settings/data-health", label: "Reference health" },
  { href: "/settings/about", label: "About this release" }, { href: "/settings/access", label: "Staff access" },
  { href: "/inventory/reconciliation", label: "Packaging reconciliation" },
  { href: "/settings/security", label: "Security Center" },
  { href: "/quality/alloy-specifications", label: "Approved alloy specifications" },
  { href: "/settings/data/import", label: "Import masters from Excel" }, { href: "/settings/data/cutover", label: "Opening balances and cut-over" },
  { href: "/settings/navigation", label: "Navigation by role" }, { href: "/settings/workspaces", label: "Workspaces by person" }, { href: "/invoices/numbering", label: "Document numbering" }, { href: "/invoices/periods", label: "Month close" },
  { href: "/production/calendar", label: "Factory calendar" }, { href: "/automation", label: "Scheduled jobs" }, { href: "/settings/automation-quality", label: "Automation quality" }, { href: "/settings/system-health", label: "System health" }, { href: "/settings/continuity", label: "Business continuity" }, { href: "/settings/continuity/weekly", label: "Weekly pen drive copy" }, { href: "/settings/authority", label: "Approval authority" }, { href: "/settings/weight-basis", label: "Weight basis" }
]);

export default async function SettingsPage() {
  const context = await getSessionContext();
  const supabase = await createClient();
  const [companyResult, settingsResult, controlsResult, lockResult] = await Promise.all([
    supabase.from("companies").select("id, name, legal_name, logo_url, gst_number, phone, email, website, billing_address, city, state, pincode, gst_state_code").eq("id", context.companyId).single(),
    supabase.from("company_settings_authorized").select("id, company_id, default_gst_percent, default_margin_percent, default_conversion_charge_per_kg, default_packing_charge, default_transport_charge, default_quote_validity_days, default_quote_terms, bank_details, signature_url, quote_prefix, order_prefix, dispatch_prefix, invoice_prefix, minimum_margin_percent, require_approval_below_margin, default_payment_terms, default_delivery_terms, default_bank_details, default_terms_and_conditions, enable_customer_portal, enable_inventory, enable_quality, enable_payments").eq("company_id", context.companyId).maybeSingle(),
    supabase.from("company_settings").select("delivery_completion_tolerance_percent, metal_receipt_max_kg, metal_receipt_weighbridge_threshold_kg").eq("company_id", context.companyId).maybeSingle(),
    supabase.rpc("get_books_locked_through")
  ]);
  const controls = controlsResult.data;
  const accountingActions = booksLockControls(context, lockResult.data ? String(lockResult.data) : null);
  return (
    <div className="space-y-6">
      <SettingsClient context={context} company={companyResult.data ?? { id: context.companyId, name: context.companyName }} settings={settingsResult.data} />
      {["owner", "admin"].includes(context.role) ? <section aria-label="Go-live and automation" className="rounded-2xl border border-neutral-200 bg-white p-4"><h2 className="text-sm font-bold">Go-live and automation</h2>
        <ul className="mt-2 flex flex-wrap gap-2">{AUTOPILOT_LINKS.map(link => <li key={link.href}><Link href={link.href} className="inline-flex min-h-10 items-center rounded-xl border border-neutral-300 px-3 text-sm font-semibold hover:bg-neutral-50">{link.label}</Link></li>)}</ul></section> : null}
      <OperationalWorkLinks area="settings" role={context.role} dealer={!!context.dealerId}/>
      {controls ? <CompanyControlsForm canEdit={["owner", "admin"].includes(context.role)} initial={{
        delivery_completion_tolerance_percent: Number(controls.delivery_completion_tolerance_percent ?? 0),
        metal_receipt_max_kg: Number(controls.metal_receipt_max_kg ?? 60000),
        metal_receipt_weighbridge_threshold_kg: Number(controls.metal_receipt_weighbridge_threshold_kg ?? 10000)
      }} /> : null}
      <ErpControlPanel title="Accounting period" actions={accountingActions} />
      {accountingActions.length > 0 ? <Link href="/invoices/periods" className="inline-flex min-h-10 items-center text-sm font-semibold underline">
        Open Month close and correction requests
      </Link> : null}
    </div>
  );
}
