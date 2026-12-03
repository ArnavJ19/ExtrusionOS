"use client";

import Link from "next/link";
import { entityLink } from "@/lib/entities/registry";

import { useEffect, useMemo, useState } from "react";
import { CalendarClock, CheckCircle2, Target, TrendingUp, Users } from "lucide-react";
import { createClient } from "@/lib/supabase/browser";
import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { LoadingState } from "@/components/ui/loading";
import { QueryErrorNotice } from "@/components/ui/query-error-notice";
import { formatCompactCurrency, formatDate } from "@/lib/utils/format";
import { AtRiskCustomers } from "@/components/modules/autopilot-batch8/customer-health";
import { salesDemandAction } from "@/lib/actions/sales-demand";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { roundHalfUp } from "@/lib/calculations/pcda/rounding";

type Lead = {
  id: string;
  lead_name: string;
  company_name: string | null;
  contact_person: string | null;
  city: string | null;
  lead_source: string;
  customer_type: string;
  estimated_value: number;
  status: string;
};

type Opportunity = {
  id: string;
  opportunity_name: string;
  company_name: string | null;
  estimated_value: number;
  expected_close_date: string | null;
  probability_percent: number;
  stage: string;
  customer_id: string | null;
  quote_id: string | null;
  quote_number: string | null;
  revision_number: number | null;
  order_id: string | null;
  order_number: string | null;
  source_enquiry_id: string | null;
  total_count: number;
};

type Activity = {
  id: string;
  customer_id: string | null;
  activity_type: string;
  activity_date: string;
  next_followup_date: string | null;
  notes: string | null;
  leads: { company_name: string | null; lead_name: string } | null;
  customers: { customer_name: string; company_name: string | null } | null;
};

type SalesTarget = {
  id: string;
  salesperson_name: string;
  target_value: number;
  achieved_value: number;
  target_leads: number;
  achieved_leads: number;
  target_visits: number;
  achieved_visits: number;
};

const opportunityStages = ["all", "enquiry", "requirement_collected", "quote_preparation", "quote_sent", "negotiation", "sampling", "approved", "won", "lost"];

function firstRelation<Relation>(relation: Relation | Relation[] | null | undefined): Relation | null {
  if (Array.isArray(relation)) return relation[0] ?? null;
  return relation ?? null;
}

export default function CrmPage() {
  const supabase = useMemo(() => createClient(), []);
  const [loading, setLoading] = useState(true);
  const [savingLead, setSavingLead] = useState(false);
  const [error, setError] = useState("");
  const [companyId, setCompanyId] = useState<string | null>(null);
  const [stage, setStage] = useState("all");
  const [followupCutoffTime, setFollowupCutoffTime] = useState<number | null>(null);
  const [leads, setLeads] = useState<Lead[]>([]);
  const [opportunities, setOpportunities] = useState<Opportunity[]>([]);
  const [opportunityPage, setOpportunityPage] = useState(1);
  const [selectedOpportunity, setSelectedOpportunity] = useState("");
  const [canPrice, setCanPrice] = useState(false);
  const [canReadForecast, setCanReadForecast] = useState(false);
  const [selectedLead, setSelectedLead] = useState("");
  const [customerSearch, setCustomerSearch] = useState("");
  const [customers, setCustomers] = useState<{ value: string; label: string }[]>([]);
  const [opportunityCustomer, setOpportunityCustomer] = useState("");
  const [opportunityName, setOpportunityName] = useState("");
  const [savingOpportunity, setSavingOpportunity] = useState(false);
  const [metrics, setMetrics] = useState({ pipeline: 0, weighted: 0, won: 0, decided: 0 });
  const [activities, setActivities] = useState<Activity[]>([]);
  const [targets, setTargets] = useState<SalesTarget[]>([]);
  const [leadForm, setLeadForm] = useState({
    lead_name: "",
    company_name: "",
    contact_person: "",
    city: "",
    lead_source: "other",
    customer_type: "fabricator",
    estimated_value: ""
  });

  async function loadCrmData(page = opportunityPage, opportunity = selectedOpportunity, filter = stage) {
    setLoading(true);
    setError("");
    const {
      data: { user },
      error: authError
    } = await supabase.auth.getUser();
    if (authError || !user) {
      setError(authError?.message ?? "Could not load CRM session");
      setLoading(false);
      return;
    }

    const { data: appUser, error: appUserError } = await supabase.from("app_users").select("company_id, role").eq("id", user.id).single();
    if (appUserError || !appUser?.company_id) {
      setError(appUserError?.message ?? "Could not resolve company for CRM");
      setLoading(false);
      return;
    }
    setCompanyId(appUser.company_id);
    setCanPrice(["owner", "admin"].includes(appUser.role));
    setCanReadForecast(["owner", "admin", "sales_manager"].includes(appUser.role));
    const scopedCompanyId = appUser.company_id;
    setFollowupCutoffTime(Date.now() + 3 * 24 * 60 * 60 * 1000);

    const [leadRes, oppRes, activityRes, targetRes, metricsRes] = await Promise.all([
      supabase.from("leads").select("id, lead_name, company_name, contact_person, city, lead_source, customer_type, estimated_value, status").eq("company_id", scopedCompanyId).order("created_at", { ascending: false }).limit(100),
      supabase.rpc("sales_demand_command", { p_command: "opportunities", p_payload: opportunity ? { id: opportunity } : { page, stage: filter } }),
      supabase.from("sales_activities").select("id, customer_id, activity_type, activity_date, next_followup_date, notes, leads(lead_name, company_name), customers(customer_name, company_name)").eq("company_id", scopedCompanyId).order("activity_date", { ascending: false }).limit(100),
      supabase.from("sales_targets").select("id, salesperson_name, target_value, achieved_value, target_leads, achieved_leads, target_visits, achieved_visits").eq("company_id", scopedCompanyId).order("updated_at", { ascending: false }).limit(50),
      supabase.rpc("sales_demand_command", { p_command: "opportunity.metrics", p_payload: {} })
    ]);

    if (leadRes.error || oppRes.error || activityRes.error || targetRes.error || metricsRes.error) {
      setError(leadRes.error?.message || oppRes.error?.message || activityRes.error?.message || targetRes.error?.message || metricsRes.error?.message || "Failed to load CRM records");
    }

    setLeads((leadRes.data ?? []) as Lead[]);
    setOpportunities((oppRes.data ?? []) as Opportunity[]);
    if (metricsRes.data) setMetrics(metricsRes.data);
    setActivities(
      (activityRes.data ?? []).map((row) => ({
        ...row,
        leads: firstRelation(row.leads),
        customers: firstRelation(row.customers),
      })) as Activity[]
    );
    setTargets((targetRes.data ?? []) as SalesTarget[]);
    setLoading(false);
  }

  useEffect(() => {
    const requested = new URLSearchParams(window.location.search).get("opportunity") ?? "";
    const opportunity = /^[\da-f-]{36}$/i.test(requested) ? requested : "";
    setSelectedOpportunity(opportunity);
    void loadCrmData(1, opportunity, "all");
  }, []);

  useEffect(() => {
    if (!companyId || !selectedLead) return;
    let current = true;
    const timer = setTimeout(async () => {
      const term = customerSearch.trim().replace(/[%_]/g, "");
      const { data } = await supabase.from("customers").select("id, customer_name, company_name")
        .eq("company_id", companyId).eq("is_active", true).is("deleted_at", null)
        .ilike("customer_name", `%${term}%`).order("customer_name").limit(15);
      if (current) setCustomers((data ?? []).map((customer) => ({ value: customer.id, label: customer.company_name || customer.customer_name })));
    }, 250);
    return () => { current = false; clearTimeout(timer); };
  }, [companyId, customerSearch, selectedLead, supabase]);

  const followupsDue = useMemo(() => {
    if (!followupCutoffTime) return [];
    return activities.filter((item) => item.next_followup_date && new Date(item.next_followup_date).getTime() <= followupCutoffTime);
  }, [activities, followupCutoffTime]);
  const quoteConversionRate = metrics.decided ? `${roundHalfUp(metrics.won * 100 / metrics.decided)}%` : "-";

  async function createOpportunity(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSavingOpportunity(true);
    setError("");
    try {
      const result = await salesDemandAction({ command: "opportunity.create", lead_id: selectedLead, customer_id: opportunityCustomer, name: opportunityName });
      if (!result.success) { setError(result.error); return; }
      setSelectedLead("");
      setOpportunityCustomer("");
      setOpportunityName("");
      setSelectedOpportunity(result.data.id);
      await loadCrmData(1, result.data.id, "all");
    } finally {
      setSavingOpportunity(false);
    }
  }

  function showOpportunities(page: number, nextStage: string) {
    setStage(nextStage);
    setOpportunityPage(page);
    setSelectedOpportunity("");
    void loadCrmData(page, "", nextStage);
  }

  async function createLead(event: React.FormEvent) {
    event.preventDefault();
    if (!companyId) return;
    setSavingLead(true);
    const response = await fetch("/api/crm/leads", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        lead_name: leadForm.lead_name.trim(),
        company_name: leadForm.company_name.trim() || null,
        contact_person: leadForm.contact_person.trim() || null,
        city: leadForm.city.trim() || null,
        lead_source: leadForm.lead_source,
        customer_type: leadForm.customer_type,
        estimated_value: Number(leadForm.estimated_value || 0),
      }),
    });
    const payload = await response.json().catch(() => ({}));
    setSavingLead(false);
    if (!response.ok) {
      setError(payload.error ?? "Could not create lead");
      return;
    }
    setLeadForm({ lead_name: "", company_name: "", contact_person: "", city: "", lead_source: "other", customer_type: "fabricator", estimated_value: "" });
    await loadCrmData();
  }

  return (
    <div className="space-y-6">
      <PageHeader title="CRM and Sales Pipeline" description="Track leads through quotations and confirmed orders."
        actions={canReadForecast ? <Link className="rounded-xl border bg-white px-3 py-2 text-sm font-bold" href="/insights/order-book">Order book and forecast</Link> : null} />
      {/* AP-050: the customers drifting away, with why. */}
      <AtRiskCustomers />
      <QueryErrorNotice messages={error ? [error] : []} />

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-5">
        <Metric icon={Target} label="Open opportunities" value={formatCompactCurrency(metrics.pipeline)} />
        <Metric icon={TrendingUp} label="Weighted opportunities" value={formatCompactCurrency(metrics.weighted)} />
        <Metric icon={CalendarClock} label="Follow-ups" value={String(followupsDue.length)} />
        <Metric icon={Users} label="Active Leads" value={String(leads.filter((item) => !["lost", "dormant"].includes(item.status)).length)} />
        <Metric icon={CheckCircle2} label="Decided deals won" value={quoteConversionRate} />
      </div>

      <div className="grid gap-6 xl:grid-cols-[1.1fr_0.9fr]">
        <Card>
          <CardHeader><h2 className="section-title">Create Lead</h2></CardHeader>
          <CardContent>
            <form onSubmit={createLead} className="grid gap-3 md:grid-cols-2">
              <label className="block space-y-1.5 md:col-span-2"><span className="form-label">Lead title</span><input className="form-input" value={leadForm.lead_name} required onChange={(event) => setLeadForm({ ...leadForm, lead_name: event.target.value })} /></label>
              <label className="block space-y-1.5"><span className="form-label">Company</span><input className="form-input" value={leadForm.company_name} onChange={(event) => setLeadForm({ ...leadForm, company_name: event.target.value })} /></label>
              <label className="block space-y-1.5"><span className="form-label">Contact person</span><input className="form-input" value={leadForm.contact_person} onChange={(event) => setLeadForm({ ...leadForm, contact_person: event.target.value })} /></label>
              <label className="block space-y-1.5"><span className="form-label">City</span><input className="form-input" value={leadForm.city} onChange={(event) => setLeadForm({ ...leadForm, city: event.target.value })} /></label>
              <label className="block space-y-1.5"><span className="form-label">Estimated value (INR)</span><input className="form-input" type="number" min={0} value={leadForm.estimated_value} onChange={(event) => setLeadForm({ ...leadForm, estimated_value: event.target.value })} /></label>
              <label className="block space-y-1.5"><span className="form-label">Lead source</span><select className="form-input" value={leadForm.lead_source} onChange={(event) => setLeadForm({ ...leadForm, lead_source: event.target.value })}>{["other", "referral", "website", "indiaMart", "tradeIndia", "exhibition", "field_sales", "architect", "contractor", "government_tender", "repeat_customer"].map((item) => <option key={item} value={item}>{item.replace(/_/g, " ")}</option>)}</select></label>
              <label className="block space-y-1.5"><span className="form-label">Customer type</span><select className="form-input" value={leadForm.customer_type} onChange={(event) => setLeadForm({ ...leadForm, customer_type: event.target.value })}>{["fabricator", "dealer", "architect", "industrial", "solar", "government", "export", "contractor", "other"].map((item) => <option key={item} value={item}>{item}</option>)}</select></label>
              <div className="md:col-span-2"><Button type="submit" disabled={savingLead}>{savingLead ? "Saving..." : "Create Lead"}</Button></div>
            </form>
          </CardContent>
        </Card>

        <Card>
          <CardHeader><h2 className="section-title">Follow-ups Due</h2></CardHeader>
          <CardContent className="space-y-3">
            {loading ? <LoadingState title="Loading follow-ups" description="Fetching sales activities." /> : followupsDue.length ? followupsDue.map((item) => (
              <div key={item.id} className="rounded-2xl border border-orange/20 bg-orange/5 p-4">
                <div className="flex items-center justify-between gap-3"><p className="font-black text-slate-950">{item.customers?.company_name || item.customers?.customer_name || item.leads?.company_name || item.leads?.lead_name || "Lead"}</p><Badge value={item.activity_type} /></div>
                <p className="mt-1 text-xs font-bold text-slate-500">Next {item.next_followup_date ? formatDate(item.next_followup_date) : "-"}</p>
                {item.customers && entityLink("customer", item.customer_id) ? <Link className="mt-2 inline-flex min-h-11 items-center text-sm font-semibold underline" href={entityLink("customer", item.customer_id)!.href}>Open customer</Link> : null}
                <p className="mt-1 text-sm text-slate-700">{item.notes || "No follow-up notes"}</p>
              </div>
            )) : <EmptyState title="No follow-ups due" description="Upcoming activities and reminders will appear here." />}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <h2 className="section-title">Opportunities</h2>
            <div className="flex flex-wrap gap-2">
              {opportunityStages.map((item) => <button key={item} onClick={() => showOpportunities(1, item)} className={`rounded-full px-3 py-1.5 text-xs font-black capitalize transition ${stage === item ? "bg-slate-950 text-white" : "bg-slate-100 text-slate-600 hover:bg-slate-200"}`}>{item.replace(/_/g, " ")}</button>)}
            </div>
          </div>
        </CardHeader>
        <CardContent>
          {leads.length && !selectedOpportunity ? <form onSubmit={createOpportunity} className="mb-4 grid gap-3 rounded-xl border bg-slate-50 p-3 md:grid-cols-2">
            <label className="grid gap-1 text-sm font-semibold">Lead<select className="form-input" value={selectedLead}
              onChange={(event) => { setSelectedLead(event.target.value); setOpportunityName(leads.find((lead) => lead.id === event.target.value)?.lead_name ?? ""); }} required>
              <option value="">Select a lead</option>{leads.map((lead) => <option key={lead.id} value={lead.id}>{lead.lead_name}</option>)}</select></label>
            {selectedLead ? <>
              <label className="grid gap-1 text-sm font-semibold">Opportunity name<input className="form-input" value={opportunityName} onChange={(event) => setOpportunityName(event.target.value)} required minLength={2} maxLength={100} /></label>
              <div><span className="form-label">Customer</span><SearchableSelect ariaLabel="Opportunity customer" value={opportunityCustomer} options={customers}
                onChange={setOpportunityCustomer} onSearchChange={setCustomerSearch} placeholder="Select an active customer" /></div>
              <div className="self-end"><Button disabled={savingOpportunity || !opportunityCustomer}>Create opportunity</Button></div>
            </> : null}
          </form> : null}
          {loading ? <LoadingState title="Loading opportunities" description="Fetching pipeline stages." /> : opportunities.length ? (
            <div className="overflow-x-auto">
              <table className="industrial-table min-w-[980px]">
                <thead><tr><th>Opportunity</th><th>Company</th><th>Stage</th><th>Probability</th><th>Value</th><th>Source records</th></tr></thead>
                <tbody>
                  {opportunities.map((item) => (
                    <tr key={item.id}>
                      <td className="font-black text-slate-950">{item.opportunity_name}</td>
                      <td>{item.company_name || "-"}</td>
                      <td><Badge value={item.stage} /></td>
                      <td>{Number(item.probability_percent || 0)}%</td>
                      <td>{formatCompactCurrency(Number(item.estimated_value || 0))}</td>
                      <td><div className="flex flex-wrap gap-2">
                        {item.source_enquiry_id ? <Link className="font-bold underline" href={`/quotes/enquiries/${item.source_enquiry_id}`}>Enquiry</Link> : null}
                        {item.quote_id ? <Link className="font-bold underline" href={`/quotes/${item.quote_id}`}>{item.quote_number} · Rev {item.revision_number}</Link> : canPrice && item.customer_id ? <Link className="font-bold underline" href={`/quotes/new?opportunity=${item.id}`}>Prepare quotation</Link> : null}
                        {item.order_id ? <Link className="font-bold underline" href={`/orders/${item.order_id}`}>{item.order_number}</Link> : null}
                      </div></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <EmptyState title="No opportunities yet" description="Convert qualified leads into opportunities to track deal movement." />}
          {selectedOpportunity || opportunityPage > 1 || (opportunities[0]?.total_count ?? 0) > 10 ? <div className="mt-3 flex flex-wrap gap-2">
            {selectedOpportunity ? <Button type="button" variant="secondary" onClick={() => showOpportunities(1, "all")}>All opportunities</Button> : <>
              <Button type="button" variant="secondary" disabled={loading || opportunityPage === 1} onClick={() => showOpportunities(opportunityPage - 1, stage)}>Previous</Button>
              <Button type="button" variant="secondary" disabled={loading || opportunityPage * 10 >= (opportunities[0]?.total_count ?? 0)} onClick={() => showOpportunities(opportunityPage + 1, stage)}>Next</Button>
            </>}
          </div> : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><h2 className="section-title">Sales Targets</h2></CardHeader>
        <CardContent>
          {loading ? <LoadingState title="Loading targets" description="Fetching salesperson targets." /> : targets.length ? (
            <div className="overflow-x-auto">
              <table className="industrial-table min-w-[960px]">
                <thead><tr><th>Salesperson</th><th>Value Target</th><th>Value Achieved</th><th>Leads</th><th>Visits</th></tr></thead>
                <tbody>
                  {targets.map((item) => (
                    <tr key={item.id}>
                      <td className="font-black text-slate-950">{item.salesperson_name}</td>
                      <td>{formatCompactCurrency(Number(item.target_value || 0))}</td>
                      <td>{formatCompactCurrency(Number(item.achieved_value || 0))}</td>
                      <td>{item.achieved_leads}/{item.target_leads}</td>
                      <td>{item.achieved_visits}/{item.target_visits}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <EmptyState title="No sales targets yet" description="Create monthly targets to measure field execution and conversion quality." />}
        </CardContent>
      </Card>
    </div>
  );
}

function Metric({ icon: Icon, label, value }: { icon: typeof Target; label: string; value: string }) {
  return <div className="metric-card"><Icon className="relative z-[1] h-5 w-5 text-orange" /><p className="relative z-[1] mt-3 text-xs font-black uppercase tracking-[0.14em] text-slate-500">{label}</p><p className="relative z-[1] mt-2 text-2xl font-black text-slate-950">{value}</p></div>;
}
