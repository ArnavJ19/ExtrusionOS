"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { PageHeader } from "@/components/layout/page-header";
import { saveCompanyConfigurationAction } from "@/lib/actions/company-configuration";
import { aiProviders, labelize, type SessionContext } from "@/types/app";

export function SettingsClient({ context, company, settings }: { context: SessionContext; company: Record<string, any>; settings: Record<string, any> | null }) {
  const [companyForm, setCompanyForm] = useState({ ...company });
  const [savedLogo, setSavedLogo] = useState(companyForm.logo_url ?? "");
  const [settingsForm, setSettingsForm] = useState<Record<string, any>>({ default_gst_percent: 18, default_margin_percent: 10, default_conversion_charge_per_kg: 0, default_packing_charge: 0, default_transport_charge: 0, default_quote_validity_days: 15, minimum_margin_percent: 8, require_approval_below_margin: true, quote_prefix: "Q", order_prefix: "O", dispatch_prefix: "D", invoice_prefix: "INV", default_quote_terms: "", default_payment_terms: "", default_delivery_terms: "", default_bank_details: "", default_terms_and_conditions: "", bank_details: "", signature_url: "", enable_customer_portal: false, enable_inventory: false, enable_quality: false, enable_payments: false, ai_enabled: false, ai_provider: "local_rules", ai_model: "local-rules-v1", allow_external_ai: false, redact_sensitive_data: true, max_context_records: 10, ...(settings ?? {}) });
  const [saving, setSaving] = useState(false);
  const canSave = context.role === "owner" || context.role === "admin";

  async function save() {
    const logo = companyForm.logo_url ?? "";
    setSaving(true);
    try {
      const result = await saveCompanyConfigurationAction({
        section: "profile", company: companyForm, settings: settingsForm, updateLogo: logo !== savedLogo
      });
      if (!result.success) return toast.error(result.error);
      setSavedLogo(logo);
      toast.success("Settings saved");
    } catch {
      toast.error("Could not confirm the settings save. Reload before retrying.");
    } finally {
      setSaving(false);
    }
  }

  const companyField = (name: string, label: string, textarea = false) => <label className="block space-y-1.5"><span className="form-label">{label}</span>{textarea ? <textarea className="form-input min-h-24" value={companyForm[name] ?? ""} onChange={(event) => setCompanyForm({ ...companyForm, [name]: event.target.value })} /> : <input className="form-input" value={companyForm[name] ?? ""} onChange={(event) => setCompanyForm({ ...companyForm, [name]: event.target.value })} />}</label>;
  const settingsField = (name: string, label: string, type = "number", textarea = false) => <label className="block space-y-1.5"><span className="form-label">{label}</span>{textarea ? <textarea className="form-input min-h-28" value={settingsForm[name] ?? ""} onChange={(event) => setSettingsForm({ ...settingsForm, [name]: event.target.value })} /> : <input className="form-input" type={type} inputMode={type === "number" ? "decimal" : undefined} min={type === "number" ? "0" : undefined} value={settingsForm[name] ?? ""} onChange={(event) => setSettingsForm({ ...settingsForm, [name]: event.target.value })} />}</label>;
  const settingsSelect = (name: string, label: string, options: string[]) => <label className="block space-y-1.5"><span className="form-label">{label}</span><select className="form-input" value={settingsForm[name] ?? ""} onChange={(event) => setSettingsForm({ ...settingsForm, [name]: event.target.value })}>{options.map((option) => <option key={option} value={option}>{labelize(option)}</option>)}</select></label>;
  const settingsToggle = (name: string, label: string) => <label className="flex items-center justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-4 text-sm font-bold text-slate-800"><span>{label}</span><input type="checkbox" className="h-4 w-4 rounded border-slate-300 text-orange" checked={Boolean(settingsForm[name])} onChange={(event) => setSettingsForm({ ...settingsForm, [name]: event.target.checked })} /></label>;

  return (
    <div>
      <PageHeader title="Settings" description="Manage the company profile, quotation defaults, bank details, logo, and signature." actions={canSave ? <Button disabled={saving} onClick={save}>{saving ? "Saving..." : "Save settings"}</Button> : undefined} />
      <div className="grid gap-6 xl:grid-cols-2">
        <Card><CardHeader><h2 className="text-lg font-bold">Company Profile</h2></CardHeader><CardContent><div className="grid gap-4 sm:grid-cols-2">{companyField("name", "Company name")}{companyField("legal_name", "Legal name")}{companyField("gst_number", "GST number")}{companyField("gst_state_code", "GST state code (two digits; blank uses GSTIN)")}{companyField("phone", "Phone")}{companyField("email", "Email")}{companyField("website", "Website")}{companyField("city", "City")}{companyField("state", "State")}{companyField("pincode", "Pincode")}{companyField("logo_url", "Logo URL")}{companyField("billing_address", "Billing address", true)}</div></CardContent></Card>
        <Card><CardHeader><h2 className="text-lg font-bold">Quotation Defaults</h2></CardHeader><CardContent><div className="grid gap-4 sm:grid-cols-2">{settingsField("default_gst_percent", "Default GST %")}{settingsField("default_margin_percent", "Default margin %")}{settingsField("minimum_margin_percent", "Minimum margin %")}{settingsField("default_conversion_charge_per_kg", "Conversion charge/kg")}{settingsField("default_packing_charge", "Packing charge")}{settingsField("default_transport_charge", "Transport charge")}{settingsField("default_quote_validity_days", "Quote validity days")}{settingsToggle("require_approval_below_margin", "Require approval below minimum margin")}{settingsField("default_payment_terms", "Default payment terms", "text", true)}{settingsField("default_delivery_terms", "Default delivery terms", "text", true)}{settingsField("default_terms_and_conditions", "Default terms and conditions", "text", true)}</div></CardContent></Card>
        <Card><CardHeader><h2 className="text-lg font-bold">Numbering Settings</h2></CardHeader><CardContent><div className="grid gap-4 sm:grid-cols-2">{settingsField("quote_prefix", "Quote prefix", "text")}{settingsField("order_prefix", "Order prefix", "text")}{settingsField("dispatch_prefix", "Dispatch prefix", "text")}{settingsField("invoice_prefix", "Invoice prefix", "text")}</div></CardContent></Card>
        <Card><CardHeader><h2 className="text-lg font-bold">Bank and PDF Branding</h2></CardHeader><CardContent><div className="space-y-4">{settingsField("default_bank_details", "Bank name, account name, account number, IFSC, branch, UPI", "text", true)}{settingsField("signature_url", "Authorized signature URL", "text")}</div></CardContent></Card>
        <Card><CardHeader><h2 className="text-lg font-bold">AI Assistant Settings</h2></CardHeader><CardContent><div className="grid gap-4 sm:grid-cols-2">{settingsToggle("ai_enabled", "Enable AI assistant")}{settingsToggle("allow_external_ai", "Allow external AI providers")}{settingsToggle("redact_sensitive_data", "Redact sensitive data before AI")}{settingsSelect("ai_provider", "AI provider", aiProviders)}{settingsField("ai_model", "AI model", "text")}{settingsField("max_context_records", "Max context records")}</div><p className="mt-4 rounded-2xl border border-orange/20 bg-orange/5 p-4 text-sm font-medium text-slate-700">For NVIDIA, set provider to NVIDIA, model to meta/llama-3.3-70b-instruct, enable external AI, and configure NVIDIA_API_KEY on the server. Secrets are never stored in the browser or database.</p></CardContent></Card>
        <Card><CardHeader><h2 className="text-lg font-bold">Feature Controls and Users</h2></CardHeader><CardContent><div className="space-y-4">{settingsToggle("enable_customer_portal", "Enable customer portal")}{settingsToggle("enable_inventory", "Enable inventory")}{settingsToggle("enable_quality", "Enable quality")}{settingsToggle("enable_payments", "Enable payments")}<div className="rounded-2xl border border-dashed border-slate-300 bg-slate-50 p-5"><p className="font-bold text-slate-900">Enterprise user controls</p><p className="mt-1 text-sm text-slate-600">Invite records, role changes, branch assignments, and deactivation are now managed from Enterprise Foundation.</p></div></div></CardContent></Card>
      </div>
    </div>
  );
}
