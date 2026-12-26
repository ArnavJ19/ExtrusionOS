"use client";

import { customerIdentities } from "@/lib/data/record-reads";
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { addBusinessDays } from "@/lib/utils/business-date";
import { toast } from "sonner";
import { ChevronDown, Copy, Download, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";
import { LoadingState } from "@/components/ui/loading";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { ProfileSelector } from "@/components/ui/profile-selector";
import { ProfilePreview } from "@/components/ui/profile-preview";
import { FormActionBar } from "@/components/forms/form-action-bar";
import { LineActions, LineHeader, lineEntryKeyDown, selectNumberOnFocus } from "@/components/forms/line-entry";
import { CustomerProfileAliasPicker } from "@/components/modules/operations/operator-tools";
import { canUseOperatorCommand, type ProfileAliasOption } from "@/lib/operations/operator-workflows";
import { InTaskCustomer } from "@/components/modules/customers/in-task-customer";
import { TaskGuidance } from "@/components/forms/task-guidance";
import { repeatQuoteAction } from "@/lib/actions/repeat-quote";
import { PageHeader } from "@/components/layout/page-header";
import { calculateQuoteItem, calculateQuoteSummary, getQuoteItemWarnings, PLANNING_RECOVERY_PERCENT, type QuoteItemInput } from "@/lib/calculations/quote";
import { FinishingAreaNote } from "@/components/modules/finishing-area-note";
import { quoteSchema } from "@/lib/validations/schemas";
import { LengthUnitInput } from "@/components/modules/shared/length-unit-input";
import { quotePreparationIssues } from "@/lib/workflow/quote-preparation";
import { createClient } from "@/lib/supabase/browser";
import { formatCurrency, formatDate, formatMeters, formatWeight, todayIso } from "@/lib/utils/format";
import { getErrorMessage } from "@/lib/utils/errors";
import { can } from "@/lib/auth/permissions";
import { rowMatchesSearch } from "@/lib/utils/search";
import { canSaveQuoteDraft, duplicateQuoteDraftLine, getQuoteFormShortcut, runWithInFlightGuard } from "@/lib/forms/keyboard-entry";
import { buildQuotePasteLine, getPieceCalculationState, getQuotePasteFinishOptions, getQuotePasteLengthUnit, parseQuotePaste, validateQuotePasteRows, type QuotePasteRow } from "@/lib/forms/quote-paste";
import { applyCostingToAllLines, nextQuoteLine } from "@/lib/forms/quote-lines";
import { cn } from "@/lib/utils/cn";
import { saveQuoteAction, updateQuoteStatusAction } from "@/lib/actions/quotes-orders";
import { enquiryQuoteDraft, type EnquiryQuoteDraft } from "@/lib/quotes/enquiry-client";
import { salesReferenceSchema, type SalesReference } from "@/lib/sales-demand";
import { hasDuplicates, warnDuplicates } from "@/components/modules/order-to-cash/duplicate-warning";
import { UsualChoicesHint } from "@/components/modules/autopilot-usual/usual-choices";
import { ProfileCapacityHint } from "@/components/modules/autopilot-batch8/capacity";
import { quoteEditToken, type QuoteEditConflict, type QuoteEditToken } from "@/lib/workflow/quote-edit-conflicts";
import { ProfileTechnicalChoice } from "@/components/modules/profiles/technical-options";
import { MaterialSuggestionsPanel } from "@/components/modules/shared/transaction-evidence";
import { costingRateAction } from "@/lib/actions/costing-rates";
import type { DieTerms } from "@/lib/intelligence/commands";
import { applyApprovedRates, finishingRateKey, rateLookupSchema } from "@/lib/workflow/costing-rates";
import { dieAmortizationTypes, labelize, type DieAmortizationType, type FinishingChargeType, type FinishingType, type QuoteStatus, type SessionContext } from "@/types/app";
import { formatFixedDecimal } from "@/lib/utils/fixed-decimal";


type Customer = { id: string; customer_name: string; company_name: string | null; gst_number: string | null; billing_address: string | null; shipping_address: string | null };
type Profile = {
  id: string;
  profile_code: string;
  profile_name: string;
  section_weight_kg_per_m: number;
  section_perimeter_mm?: number | null;
  section_number?: string | null;
  section_code?: string | null;
  section_name?: string | null;
  cross_section_image_url?: string | null;
  circumscribing_circle_diameter_mm?: number | null;
  nominal_wall_thickness_mm?: number | null;
  number_of_voids?: number | null;
  drawing_document_id?: string | null;
  drawing_revision?: string | null;
  drawing_approval_status?: string | null;
  alloy_standard_id?: string | null;
  alloy_id?: string | null;
  temper_id?: string | null;
  min_weight?: number | null;
  max_weight?: number | null;
  weight_tolerance?: number | null;
  actual_weight_kg_per_m?: number | null;
  standard_length?: number | null;
  bundle_quantity?: number | null;
  pieces_per_bundle?: number | null;
  meter_per_bundle?: number | null;
  kg_per_bundle?: number | null;
};
type Die = { id: string; die_number: string; profile_id: string; die_status: string; rack_location?: string | null };
type QuoteRow = Record<string, any>;
type CompanySettingsRow = Record<string, any>;
const quoteEditorColumns = "id, customer_id, quote_number, quote_date, valid_until, status, revision_number, updated_at, gst_percent, grand_total, total_margin_amount, estimated_profit_amount, low_margin_approval_required, terms_and_conditions, delivery_timeline, payment_terms, approval_notes, notes";
const quoteDefaultsColumns = "default_quote_validity_days, default_gst_percent, default_terms_and_conditions, default_quote_terms, default_delivery_terms, default_payment_terms, default_conversion_charge_per_kg, default_packing_charge, default_transport_charge, default_margin_percent, minimum_margin_percent";

type FormItem = QuoteItemInput & { length_input_text?: string | null; profile_id: string; technical_option_id?: string | null; die_id: string; item_description: string; finishing_type: FinishingType; die_amortization_type: DieAmortizationType };

const emptyItem: FormItem = {
  profile_id: "",
  die_id: "",
  item_description: "",
  quantity_pieces: 1,
  length_per_piece_m: 5.8,
  section_weight_kg_per_m: 0,
  scrap_allowance_percent: 0,
  expected_recovery_percent: PLANNING_RECOVERY_PERCENT,
  minimum_billing_weight_kg: 0,
  billet_rate_per_kg: 0,
  conversion_charge_per_kg: 0,
  finishing_type: "mill_finish",
  finishing_charge_type: "per_kg",
  finishing_charge: 0,
  die_charge: 0,
  die_amortization_type: "full_die_charge",
  die_amortization_quantity_kg: 0,
  packing_charge: 0,
  transport_charge: 0,
  other_charges: 0,
  margin_percent: 10,
  sales_price_override: null,
  minimum_margin_percent: 8
};

// One row per item on wide screens; the same cells stack on tablets and phones.
const lineGrid = "xl:grid-cols-[1.75rem_minmax(0,1fr)_5.5rem_10rem_9rem_7.5rem_7.5rem]";

function customerLabel(customer: Customer) {
  return [customer.company_name, customer.customer_name, customer.gst_number].filter(Boolean).join(" · ");
}

function cleanCustomerSearch(value: string) {
  return value.replace(/[%*_,()]/g, " ").replace(/\s+/g, " ").trim();
}

function mergeCustomers(current: Customer[], incoming: Customer[]) {
  const merged: Customer[] = [];
  const seen = new Set<string>();
  for (const customer of [...incoming, ...current]) {
    if (seen.has(customer.id)) continue;
    seen.add(customer.id);
    merged.push(customer);
  }
  return merged;
}

function mergeLookupRows<T extends { id: string }>(incoming: T[], current: T[], preservedIds: string[], limit = 60) {
  const preserved = new Set(preservedIds.filter(Boolean));
  const rows: T[] = [];
  const seen = new Set<string>();
  for (const row of [...current.filter((candidate) => preserved.has(candidate.id)), ...incoming, ...current]) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    rows.push(row);
    if (rows.length >= limit && preservedIds.every((id) => !id || seen.has(id))) break;
  }
  return rows;
}

type QuotesClientProps = {
  context: SessionContext; mode?: "full" | "form"; initialEditId?: string; repeatFromId?: string; repeatOrderId?: string; enquiryId?: string;
  opportunity?: { id: string; name: string; customer: Customer };
};

export function QuotesClient(props: QuotesClientProps) {
  return <QuoteWorkspace key={JSON.stringify([props.context.companyId, props.context.userId, props.context.role, props.mode ?? "full", props.initialEditId ?? null, props.repeatFromId ?? null, props.repeatOrderId ?? null, props.enquiryId ?? null, props.opportunity?.id ?? null])} {...props} />;
}

function QuoteWorkspace({ context, mode = "full", initialEditId, repeatFromId, repeatOrderId, enquiryId, opportunity }: QuotesClientProps) {
  const supabase = useMemo(() => createClient(), []);
  const customerCreationScope = JSON.stringify([context.companyId, context.userId, context.role]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [dies, setDies] = useState<Die[]>([]);
  const [quotes, setQuotes] = useState<QuoteRow[]>([]);
  const [settings, setSettings] = useState<CompanySettingsRow | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editToken, setEditToken] = useState<QuoteEditToken | null>(null);
  const [editConflict, setEditConflict] = useState<QuoteEditConflict | null>(null);
  const [search, setSearch] = useState("");
  const [customerSearch, setCustomerSearch] = useState("");
  const [customerSearchLoading, setCustomerSearchLoading] = useState(false);
  const [profileSearchLoading, setProfileSearchLoading] = useState(false);
  const [dieSearchLoading, setDieSearchLoading] = useState(false);
  const profileSearchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dieSearchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const quotePasteLookupVersion = useRef(0);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [repeatActive, setRepeatActive] = useState(Boolean(repeatFromId || repeatOrderId));
  const [repeatResult, setRepeatResult] = useState<Awaited<ReturnType<typeof repeatQuoteAction>> | null>(null);
  // AP-008: a draft opened from a WhatsApp enquiry; the enquiry is marked quoted when this quotation is saved.
  const [enquiryDraft, setEnquiryDraft] = useState<{ ok: true; draft: EnquiryQuoteDraft } | { ok: false; error: string } | null>(null);
  const [reviewedCopy, setReviewedCopy] = useState("");
  const [marketReference, setMarketReference] = useState<SalesReference | null>(null);
  const [loadingReference, setLoadingReference] = useState(false);
  const [form, setForm] = useState({ customer_id: "", quote_date: todayIso(), valid_until: "", status: "draft" as QuoteStatus, gst_percent: 18, terms_and_conditions: "", delivery_timeline: "", payment_terms: "", approval_notes: "", notes: "" });
  const [items, setItems] = useState<FormItem[]>([{ ...emptyItem }]);
  const aliasSelectionVersion = useRef(0);
  const aliasSelectionContext = useRef({ customerId: form.customer_id, items });
  useEffect(() => { aliasSelectionContext.current = { customerId: form.customer_id, items }; }, [form.customer_id, items]);
  useEffect(() => { aliasSelectionVersion.current += 1; return () => { aliasSelectionVersion.current += 1; }; }, [form.customer_id]);
  const [quotePasteText, setQuotePasteText] = useState("");
  const [quotePasteRows, setQuotePasteRows] = useState<QuotePasteRow[]>([]);
  const [quotePasteProfiles, setQuotePasteProfiles] = useState<Profile[]>([]);
  const [quotePasteError, setQuotePasteError] = useState<string | null>(null);
  const [quotePasteLoading, setQuotePasteLoading] = useState(false);
  const saveGuard = useRef({ current: false });
  const lineContainerRef = useRef<HTMLDivElement>(null);
  const [focusLineIndex, setFocusLineIndex] = useState<number | null>(null);
  // Only one item's details are open at a time, so the list stays short however many items it holds.
  const [openLine, setOpenLine] = useState<number | null>(0);
  const [specificationPending, setSpecificationPending] = useState<Record<number, boolean>>({});

  useEffect(() => {
    quotePasteLookupVersion.current += 1;
    setQuotePasteText("");
    setQuotePasteRows([]);
    setQuotePasteProfiles([]);
    setQuotePasteError(null);
    setQuotePasteLoading(false);
  }, [context.companyId, context.role, context.userId]);

  useEffect(() => () => {
    quotePasteLookupVersion.current += 1;
  }, []);

  const calculatedItems = items.map((item) => calculateQuoteItem({ ...item, perimeter_mm: profiles.find((profile) => profile.id === item.profile_id)?.section_perimeter_mm ?? item.perimeter_mm }));
  const summary = calculateQuoteSummary(calculatedItems, Number(form.gst_percent));
  const selectedCustomer = customers.find((customer) => customer.id === form.customer_id);
  const filteredCustomers = useMemo(() => {
    const term = customerSearch.trim().toLowerCase();
    const uniqueCustomers = mergeCustomers(customers, []);
    const matches = term ? uniqueCustomers.filter((customer) => customerLabel(customer).toLowerCase().includes(term)) : uniqueCustomers;
    const limitedMatches = matches.slice(0, 40);
    return selectedCustomer && !limitedMatches.some((customer) => customer.id === selectedCustomer.id) ? [selectedCustomer, ...limitedMatches] : limitedMatches;
  }, [customerSearch, customers, selectedCustomer]);
  const canApproveLowMargin = ["owner", "admin"].includes(context.role);
  const canManageQuoteCosting = ["owner", "admin"].includes(context.role);
  const canReadQuoteCosting = ["owner", "admin", "accounts"].includes(context.role);
  const canUpdateQuoteWorkflow = can(context.role, "update", "quotes");

  async function loadAll() {
    setLoading(true);
    const [customerResult, profileResult, dieResult, quoteResult, settingsResult] = await Promise.all([
      supabase.from("customers").select("id, customer_name, company_name, gst_number, billing_address, shipping_address").eq("company_id", context.companyId).order("customer_name").limit(40),
      supabase.from("aluminium_profiles").select("id, profile_code, profile_name, section_weight_kg_per_m, section_perimeter_mm, section_number, section_code, section_name, cross_section_image_url, circumscribing_circle_diameter_mm, nominal_wall_thickness_mm, number_of_voids, drawing_document_id, drawing_revision, drawing_approval_status, alloy_standard_id, alloy_id, temper_id, min_weight, max_weight, weight_tolerance, actual_weight_kg_per_m, standard_length, bundle_quantity, pieces_per_bundle, meter_per_bundle, kg_per_bundle").eq("company_id", context.companyId).eq("is_active", true).order("profile_code").limit(40),
      supabase.from("dies").select("id, die_number, profile_id, die_status, rack_location").eq("company_id", context.companyId).order("die_number").limit(40),
      supabase.from("quotes_authorized").select(quoteEditorColumns).eq("company_id", context.companyId).order("created_at", { ascending: false }).limit(100),
      supabase.from("company_settings_authorized").select(quoteDefaultsColumns).eq("company_id", context.companyId).maybeSingle()
    ]);
    setLoading(false);
    if (customerResult.error) toast.error(getErrorMessage(customerResult.error));
    if (profileResult.error) toast.error(getErrorMessage(profileResult.error));
    if (dieResult.error) toast.error(getErrorMessage(dieResult.error));
    if (quoteResult.error) toast.error(getErrorMessage(quoteResult.error));
    setCustomers(customerResult.data ?? []);
    setProfiles(profileResult.data ?? []);
    setDies(dieResult.data ?? []);
    const quoteRows = quoteResult.data ?? [];
    const quoteCustomerIds = Array.from(new Set(quoteRows.map((quote: any) => quote.customer_id).filter(Boolean)));
    const quoteCustomersResult = quoteCustomerIds.length
      ? await customerIdentities(supabase, context.companyId).in("id", quoteCustomerIds)
      : { data: [], error: null };
    if (quoteCustomersResult.error) toast.error(getErrorMessage(quoteCustomersResult.error));
    const quoteCustomers = new Map((quoteCustomersResult.data ?? []).map((customer: any) => [customer.id, customer]));
    setQuotes(quoteRows.map((quote: any) => ({ ...quote, customers: quoteCustomers.get(quote.customer_id) ?? null })));
    const loadedSettings = settingsResult.data;
    setSettings(loadedSettings ?? null);
    if (loadedSettings) {
      const validity = loadedSettings.default_quote_validity_days ?? 15;
      setForm((current) => ({
        ...current,
        gst_percent: loadedSettings.default_gst_percent ?? 18,
        valid_until: addBusinessDays(current.quote_date, validity),
        terms_and_conditions: loadedSettings.default_terms_and_conditions ?? loadedSettings.default_quote_terms ?? "",
        delivery_timeline: loadedSettings.default_delivery_terms ?? "",
        payment_terms: loadedSettings.default_payment_terms ?? ""
      }));
      setItems([{ ...emptyItem, conversion_charge_per_kg: loadedSettings.default_conversion_charge_per_kg ?? 0, packing_charge: loadedSettings.default_packing_charge ?? 0, transport_charge: loadedSettings.default_transport_charge ?? 0, margin_percent: loadedSettings.default_margin_percent ?? 10, minimum_margin_percent: loadedSettings.minimum_margin_percent ?? 8 }]);
    }
  }

  useEffect(() => {
    let cancelled = false;
    void loadAll().then(async () => {
      if (opportunity && !cancelled) {
        setCustomers((current) => mergeCustomers(current, [opportunity.customer]));
        setCustomerSearch("");
        setForm((current) => ({ ...current, customer_id: opportunity.customer.id }));
        return;
      }
      if (enquiryId && !cancelled) {
        const out = await enquiryQuoteDraft(enquiryId);
        if (cancelled) return;
        if (!out.success) { setEnquiryDraft({ ok: false, error: out.error }); return; }
        const d = out.data;
        setEnquiryDraft({ ok: true, draft: d });
        const quoteDate = todayIso();
        setForm((current) => ({ ...current, customer_id: d.customer.id, gst_percent: d.gst_percent, quote_date: quoteDate, valid_until: addBusinessDays(quoteDate, d.validity_days), notes: d.notes }));
        if (d.items.length > 1) setOpenLine(null);
        if (d.items.length) setItems(d.items.map((item) => ({ ...emptyItem, profile_id: item.profile_id, item_description: item.item_description, quantity_pieces: item.quantity_pieces, length_per_piece_m: item.length_per_piece_m,
          section_weight_kg_per_m: item.section_weight_kg_per_m, billet_rate_per_kg: item.billet_rate_per_kg, conversion_charge_per_kg: item.conversion_charge_per_kg, finishing_type: item.finishing_type as FinishingType,
          finishing_charge_type: item.finishing_charge_type, finishing_charge: item.finishing_charge, packing_charge: item.packing_charge, transport_charge: item.transport_charge, margin_percent: item.margin_percent,
          minimum_margin_percent: item.minimum_margin_percent, gst_percent: item.gst_percent })));
        setCustomers((current) => mergeCustomers(current, [d.customer as never]));
        setProfiles((current) => mergeLookupRows<Profile>(d.profiles as never[], current, d.profiles.map((profile) => String(profile.id)), 120));
        setCustomerSearch("");
        return;
      }
      const repeatId = repeatFromId ?? repeatOrderId;
      if (!repeatId || cancelled) return;
      try {
        const result = await repeatQuoteAction(repeatId, repeatFromId ? "quote" : "order");
        if (cancelled) return;
        setRepeatResult(result);
        if (result.success) {
          setForm(result.draft.form);
          if (result.draft.items.length > 1) setOpenLine(null);
          setItems(result.draft.items.map((item) => ({ ...emptyItem, ...item, die_id: item.die_id ?? "", item_description: item.item_description ?? "" })));
          setCustomers((current) => mergeCustomers(current, [result.customer]));
          setProfiles((current) => mergeLookupRows<Profile>(result.profiles, current, result.profiles.map((profile) => profile.id), 120));
          setCustomerSearch("");
        }
      } catch { if (!cancelled) setRepeatResult({ success: false, error: "Could not load the previous quotation. No new quotation was saved." }); }
    });
    return () => { cancelled = true; };
  }, []);

  const copyFingerprint = JSON.stringify({ form, items, specifications: items.map((item) => { const profile = profiles.find((candidate) => candidate.id === item.profile_id); return profile ? [profile.id, profile.section_weight_kg_per_m, profile.section_perimeter_mm, profile.drawing_revision] : null; }) });

  useEffect(() => {
    const term = cleanCustomerSearch(customerSearch);
    if (term.length < 2) return setCustomerSearchLoading(false);

    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setCustomerSearchLoading(true);
      const select = "id, customer_name, company_name, gst_number, billing_address, shipping_address";
      const wildcard = `*${term}*`;
      const [broadResult, gstExactResult, gstPartialResult] = await Promise.all([
        supabase
          .from("customers")
          .select(select)
          .eq("company_id", context.companyId)
          .or(`customer_name.ilike.${wildcard},company_name.ilike.${wildcard},gst_number.ilike.${wildcard}`)
          .order("customer_name")
          .limit(25),
        supabase
          .from("customers")
          .select(select)
          .eq("company_id", context.companyId)
          .eq("gst_number", term.toUpperCase())
          .limit(25),
        supabase
          .from("customers")
          .select(select)
          .eq("company_id", context.companyId)
          .ilike("gst_number", `%${term}%`)
          .limit(25)
      ]);

      if (cancelled) return;
      setCustomerSearchLoading(false);
      const error = broadResult.error ?? gstExactResult.error ?? gstPartialResult.error;
      if (error) return toast.error(getErrorMessage(error, "Could not search customers"));
      const incoming = [...(gstExactResult.data ?? []), ...(gstPartialResult.data ?? []), ...(broadResult.data ?? [])];
      setCustomers((current) => mergeLookupRows(incoming, current, [form.customer_id], 60));
    }, 250);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [customerSearch, context.companyId, form.customer_id, supabase]);

  function searchProfiles(query: string) {
    if (profileSearchTimer.current) clearTimeout(profileSearchTimer.current);
    const term = cleanCustomerSearch(query);
    if (!term) return setProfileSearchLoading(false);
    setProfileSearchLoading(true);
    profileSearchTimer.current = setTimeout(async () => {
      const { data, error } = await supabase
        .from("aluminium_profiles")
        .select("id, profile_code, profile_name, section_weight_kg_per_m, section_perimeter_mm, section_number, section_code, section_name, cross_section_image_url, circumscribing_circle_diameter_mm, nominal_wall_thickness_mm, number_of_voids, drawing_document_id, drawing_revision, drawing_approval_status, alloy_standard_id, alloy_id, temper_id, min_weight, max_weight, weight_tolerance, actual_weight_kg_per_m, standard_length, bundle_quantity, pieces_per_bundle, meter_per_bundle, kg_per_bundle")
        .eq("company_id", context.companyId)
        .eq("is_active", true)
        .or(`profile_code.ilike.*${term}*,profile_name.ilike.*${term}*,section_number.ilike.*${term}*,section_code.ilike.*${term}*`)
        .order("profile_code")
        .limit(30);
      setProfileSearchLoading(false);
      if (error) return toast.error(getErrorMessage(error, "Could not search profiles"));
      setProfiles((current) => mergeLookupRows<Profile>((data ?? []) as Profile[], current, items.map((item) => item.profile_id), 70));
    }, 250);
  }

  function searchDies(query: string, profileId: string) {
    if (dieSearchTimer.current) clearTimeout(dieSearchTimer.current);
    const term = cleanCustomerSearch(query);
    setDieSearchLoading(true);
    dieSearchTimer.current = setTimeout(async () => {
      let request = supabase
        .from("dies")
        .select("id, die_number, profile_id, die_status, rack_location")
        .eq("company_id", context.companyId);
      if (profileId) request = request.eq("profile_id", profileId);
      if (term) request = request.or(`die_number.ilike.*${term}*,rack_location.ilike.*${term}*`);
      const { data, error } = await request.order("die_number").limit(30);
      setDieSearchLoading(false);
      if (error) return toast.error(getErrorMessage(error, "Could not search dies"));
      setDies((current) => mergeLookupRows<Die>((data ?? []) as Die[], current, items.map((item) => item.die_id), 70));
    }, 250);
  }

  useEffect(() => () => {
    if (profileSearchTimer.current) clearTimeout(profileSearchTimer.current);
    if (dieSearchTimer.current) clearTimeout(dieSearchTimer.current);
  }, []);

  function updateItem(index: number, key: keyof FormItem, value: string | number, verifiedProfile?: Profile) {
    if (key === "profile_id") searchDies("", String(value));
    setItems((current) => current.map((item, itemIndex) => {
      if (itemIndex !== index) return item;
      const next = { ...item, [key]: value } as FormItem;
      if (key === "profile_id") {
        const profile = verifiedProfile ?? profiles.find((candidate) => candidate.id === value);
        next.section_weight_kg_per_m = profile?.section_weight_kg_per_m ?? 0;
        next.perimeter_mm = profile?.section_perimeter_mm ?? null;
        next.item_description = profile ? `${profile.profile_code} - ${profile.profile_name}` : "";
        next.die_id = "";
        next.technical_option_id = null;
      }
      if (key === "die_id") {
        const die = dies.find((candidate) => candidate.id === value);
        if (die && ["inactive", "dead"].includes(die.die_status)) toast.warning(`Selected die is ${labelize(die.die_status)}. Confirm before quoting.`);
      }
      return next;
    }));
    if (key === "die_id" && value) void applyDevelopmentDieTerms(index, String(value));
  }

  // FS-54: a die released through the development pipeline brings its agreed charging terms into an empty die charge.
  async function applyDevelopmentDieTerms(index: number, dieId: string) {
    // The gateway takes the company and role from the session; a missing upgrade or a refused role simply applies nothing.
    const result = await (supabase as { rpc?: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: unknown }> }).rpc?.("fs_development", { p_command: "die_terms", p_payload: { die_id: dieId } });
    if (!result || result.error || !result.data) return;
    const terms = result.data as NonNullable<DieTerms>;
    if (Number(items[index]?.die_charge) > 0) return; // a charge someone already typed is kept
    setItems((current) => current.map((item, itemIndex) => itemIndex !== index || item.die_id !== dieId || Number(item.die_charge) > 0 ? item
      : { ...item, die_charge: Number(terms.die_charge) || 0, die_amortization_type: terms.amortization_type, die_amortization_quantity_kg: Number(terms.amortization_quantity_kg) || 0 }));
    toast.info(`Die terms from ${terms.project_number} applied${terms.terms ? `: ${terms.terms}` : ""}.`);
  }

  async function selectCustomerProfileAlias(index: number, option: ProfileAliasOption) {
    const request = ++aliasSelectionVersion.current;
    const target = items[index], customerId = form.customer_id;
    const { data, error } = await supabase.from("aluminium_profiles")
      .select("id, profile_code, profile_name, section_weight_kg_per_m, section_perimeter_mm, section_number, section_code, section_name, cross_section_image_url, circumscribing_circle_diameter_mm, nominal_wall_thickness_mm, number_of_voids, drawing_document_id, drawing_revision, drawing_approval_status, alloy_standard_id, alloy_id, temper_id, min_weight, max_weight, weight_tolerance, actual_weight_kg_per_m, standard_length, bundle_quantity, pieces_per_bundle, meter_per_bundle, kg_per_bundle")
      .eq("company_id", context.companyId).eq("is_active", true).eq("id", option.profile_id).maybeSingle();
    if (error || !data || request !== aliasSelectionVersion.current || customerId !== aliasSelectionContext.current.customerId || target !== aliasSelectionContext.current.items[index]) throw new Error("The profile or quotation line changed before selection");
    setProfiles(current => mergeLookupRows<Profile>([data as Profile], current, items.map(item => item.profile_id), 120));
    updateItem(index, "profile_id", data.id, data as Profile);
  }

  function parseQuotePasteInput(value: string) {
    quotePasteLookupVersion.current += 1;
    setQuotePasteLoading(false);
    setQuotePasteText(value);
    const result = parseQuotePaste(value);
    setQuotePasteRows(result.rows);
    setQuotePasteError(result.error);
    setQuotePasteProfiles([]);
  }

  async function resolveQuotePasteProfiles(rows: QuotePasteRow[] = quotePasteRows) {
    const codes = Array.from(new Set(rows.map((row) => row.profileCode.trim()).filter(Boolean)));
    if (!codes.length) return setQuotePasteError("Paste profile codes before looking them up.");
    const requestVersion = ++quotePasteLookupVersion.current;
    setQuotePasteLoading(true);
    setQuotePasteError(null);
    setQuotePasteProfiles([]);
    try {
      const { data, error } = await supabase
        .from("aluminium_profiles")
        .select("id, profile_code, profile_name, section_weight_kg_per_m, section_perimeter_mm, section_number, section_code, section_name, cross_section_image_url, circumscribing_circle_diameter_mm, nominal_wall_thickness_mm, number_of_voids, drawing_document_id, drawing_revision, drawing_approval_status, alloy_standard_id, alloy_id, temper_id, min_weight, max_weight, weight_tolerance, actual_weight_kg_per_m, standard_length, bundle_quantity, pieces_per_bundle, meter_per_bundle, kg_per_bundle")
        .eq("company_id", context.companyId)
        .eq("is_active", true)
        .in("profile_code", codes.slice(0, 100))
        .order("profile_code")
        .limit(100);
      if (requestVersion !== quotePasteLookupVersion.current) return;
      if (error) {
        setQuotePasteProfiles([]);
        setQuotePasteError(getErrorMessage(error, "Could not resolve pasted profile codes."));
        return;
      }
      setQuotePasteProfiles((data ?? []) as Profile[]);
      setProfiles((current) => mergeLookupRows<Profile>((data ?? []) as Profile[], current, items.map((item) => item.profile_id), 120));
      setQuotePasteError(codes.length > 100 ? "Only the first 100 distinct profile codes were checked. Split the paste into smaller batches." : null);
    } catch (error) {
      if (requestVersion === quotePasteLookupVersion.current) {
        setQuotePasteProfiles([]);
        setQuotePasteError(getErrorMessage(error, "Could not resolve pasted profile codes."));
      }
    } finally {
      if (requestVersion === quotePasteLookupVersion.current) setQuotePasteLoading(false);
    }
  }

  function updateQuotePasteRow(index: number, key: "profileCode" | "lengthValue" | "quantityValue" | "finish", value: string) {
    setQuotePasteRows((current) => current.map((row, rowIndex) => rowIndex === index ? { ...row, [key]: value } : row));
  }

  function removeQuotePasteExtraCells(index: number) {
    setQuotePasteRows((current) => current.map((row, rowIndex) => rowIndex === index ? { ...row, extraValues: [] } : row));
  }

  function importQuotePasteRows() {
    const unit = getQuotePasteLengthUnit(quotePasteText);
    if (!unit || quotePasteError) return;
    const validated = validateQuotePasteRows(quotePasteRows, quotePasteProfiles, unit);
    if (!validated.length || validated.some((row) => row.errors.length)) return;
    const base: FormItem = {
      ...emptyItem,
      conversion_charge_per_kg: settings?.default_conversion_charge_per_kg ?? 0,
      packing_charge: settings?.default_packing_charge ?? 0,
      transport_charge: settings?.default_transport_charge ?? 0,
      margin_percent: settings?.default_margin_percent ?? 10,
      minimum_margin_percent: settings?.minimum_margin_percent ?? 8,
    };
    const lines = validated.map((row) => buildQuotePasteLine(base, row) as FormItem | null);
    if (lines.some((line) => !line)) return;
    setItems((current) => [...current, ...(lines as FormItem[])]);
    setFocusLineIndex(items.length);
    setOpenLine(null);
    setQuotePasteText("");
    setQuotePasteRows([]);
    setQuotePasteProfiles([]);
    setQuotePasteError(null);
  }

  async function saveQuote(confirmDuplicate = false) {
    return runWithInFlightGuard(saveGuard.current, async () => {
      try {
        if (repeatActive && reviewedCopy !== copyFingerprint) return toast.error("Review the copied rates, specifications, and commercial terms before saving this new quotation.");
        const parsed = quoteSchema.safeParse({ ...form, items });
        if (!parsed.success) return toast.error(parsed.error.issues[0]?.message ?? "Please check quote details");
        if (!customers.some((customer) => customer.id === parsed.data.customer_id)) return toast.error("Selected customer is not available for this company.");
        const invalidItem = parsed.data.items.find((item) => !profiles.some((profile) => profile.id === item.profile_id) || (item.die_id && !dies.some((die) => die.id === item.die_id && die.profile_id === item.profile_id)));
        if (invalidItem) return toast.error("One quote item has a stale profile or die selection. Refresh and select it again.");
        const calculatedParsedItems = parsed.data.items.map((item) => calculateQuoteItem(item));
        const parsedSummary = calculateQuoteSummary(calculatedParsedItems, parsed.data.gst_percent);
        const restrictedApprovalStatus = ["approved_for_sending", "sent", "customer_approved", "converted_to_order"].includes(parsed.data.status);
        if (parsedSummary.low_margin_approval_required && restrictedApprovalStatus && !canApproveLowMargin) {
          return toast.error("This quote is below the company minimum margin and needs owner/admin approval.");
        }
        setSaving(true);
        const result = await saveQuoteAction({
          ...parsed.data, editing_id: editingId, edit_token: editToken,
          opportunity_id: opportunity?.id, enquiry_id: enquiryDraft?.ok ? enquiryId : undefined,
          reference_rate_id: marketReference?.rate_id ?? undefined,
          ...(confirmDuplicate ? { confirm_duplicate: { confirmed: true } } : {})
        });
        if (hasDuplicates(result)) { setSaving(false); warnDuplicates(result.duplicates, () => void saveQuote(true)); return; }
        if (!result.success) {
          if (result.conflict) setEditConflict(result.conflict);
          return toast.error(result.error);
        }
        toast.success("Quote saved");
        if ((enquiryId || opportunity || marketReference) && result.quoteId) {
          // A full load so the saved quote renders with fresh server data rather than the enquiry/opportunity draft state.
          // eslint-disable-next-line @next/next/no-location-assign-relative-destination
          window.location.assign(`/quotes/${result.quoteId}`);
          return;
        }
        setRepeatActive(false);
        setEditingId(null);
        setEditToken(null);
        setEditConflict(null);
        setItems([{ ...emptyItem }]);
        setOpenLine(0);
        setCustomerSearch("");
        setForm((current) => ({ ...current, customer_id: "", status: "draft", approval_notes: "", notes: "" }));
        await loadAll();
      } finally {
        setSaving(false);
      }
    });
  }

  async function applyMarketReference() {
    setLoadingReference(true);
    try {
      const result = await supabase.rpc("sales_demand_command", { p_command: "reference", p_payload: {} });
      if (result.error) return toast.error(getErrorMessage(result.error, "The metal reference is unavailable."));
      const parsed = salesReferenceSchema.safeParse(result.data);
      if (!parsed.success || !parsed.data.rate_id || !parsed.data.rate) {
        return toast.error("Set the commercial reference and approve a general billet rate in Costing Rates.");
      }
      const reference = parsed.data;
      const rate = parsed.data.rate;
      setMarketReference(reference);
      setForm((current) => ({ ...current, quote_date: reference.business_date,
        valid_until: addBusinessDays(reference.business_date, settings?.default_quote_validity_days ?? 15) }));
      setItems((current) => current.map((item) => ({ ...item, billet_rate_per_kg: rate, sales_price_override: null })));
    } finally {
      setLoadingReference(false);
    }
  }

  // UPGRADE_EOS feature 85: fill billet, conversion and finishing rates from the approved rates for
  // the quote date and customer. Explicit and overridable; the quote page's Rate Check flags differences.
  const [applyingRates, setApplyingRates] = useState(false);
  async function applyRates() {
    if (!form.customer_id) { toast.error("Choose the customer first: a customer agreement takes precedence over the general rate."); return; }
    setApplyingRates(true);
    try {
      const lookup = async (extra: Record<string, string> = {}) => {
        const result = await costingRateAction({ command: "rates.lookup", date: form.quote_date, customer_id: form.customer_id, ...extra });
        if (!result.success) throw new Error(result.error);
        return rateLookupSchema.parse(result.data);
      };
      const keys = [...new Set(items.map((item) => finishingRateKey(item)).filter((key): key is string => Boolean(key)))];
      const [base, ...finishing] = await Promise.all([lookup(), ...keys.map((key) => { const [finishing_type, finishing_basis] = key.split("|"); return lookup({ finishing_type, finishing_basis }); })]);
      const applied = applyApprovedRates(items, {
        billet: base.billet?.rate ?? null, conversion: base.conversion?.rate ?? null,
        finishing: Object.fromEntries(keys.map((key, index) => [key, finishing[index]?.finishing?.rate ?? null]))
      });
      setItems(applied.lines);
      if (applied.missing.length) toast.warning(`No approved ${applied.missing.join(", ")} rate on ${formatDate(form.quote_date)}. Those values were left as entered.`);
      else toast.success(applied.changed ? `Applied approved rates (${applied.changed} value${applied.changed === 1 ? "" : "s"} changed).` : "Lines already use the approved rates.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Approved rates could not be loaded.");
    } finally {
      setApplyingRates(false);
    }
  }

  function addLine() {
    const defaults: FormItem = {
      ...emptyItem,
      conversion_charge_per_kg: settings?.default_conversion_charge_per_kg ?? 0,
      packing_charge: settings?.default_packing_charge ?? 0,
      transport_charge: settings?.default_transport_charge ?? 0,
      margin_percent: settings?.default_margin_percent ?? 10,
      minimum_margin_percent: settings?.minimum_margin_percent ?? 8,
    };
    setOpenLine(null);
    setItems((current) => {
      setFocusLineIndex(current.length);
      return [...current, nextQuoteLine(defaults, current.at(-1))];
    });
  }

  function duplicateLine(lineIndex?: number) {
    const active = document.activeElement;
    const lineElement = active instanceof HTMLElement ? active.closest<HTMLElement>("[data-quote-line]") : null;
    const index = lineIndex ?? (lineElement ? Number(lineElement.dataset.quoteLine) : focusLineIndex ?? items.length - 1);
    const source = items[index];
    if (!source) return;
    setOpenLine(null);
    setItems((current) => {
      const insertAt = index + 1;
      const next = [...current];
      next.splice(insertAt, 0, duplicateQuoteDraftLine(source) as FormItem);
      setFocusLineIndex(insertAt);
      return next;
    });
  }

  function removeLine(index: number) {
    setItems((current) => current.filter((_, itemIndex) => itemIndex !== index));
    setOpenLine((current) => current === null || current === index ? null : current > index ? current - 1 : current);
  }

  function copyCostingToAll(index: number) {
    setItems((current) => applyCostingToAllLines(current, index));
    toast.success(`Rates, recovery and margins of item ${index + 1} now apply to all ${items.length} items. Fixed charges and price overrides were left as entered.`);
  }

  function chooseProfile(index: number, profileId: string) {
    updateItem(index, "profile_id", profileId);
    // Straight on to the quantity: code, Enter, pieces, Tab, length, Enter.
    if (profileId) requestAnimationFrame(() => lineContainerRef.current?.querySelector<HTMLInputElement>(`[data-quote-line="${index}"] [data-line-field="quantity"] input`)?.focus());
  }

  useEffect(() => {
    if (focusLineIndex == null) return;
    lineContainerRef.current?.querySelector<HTMLElement>(`[data-quote-line="${focusLineIndex}"] input`)?.focus();
    setFocusLineIndex(null);
  }, [focusLineIndex, items.length]);

  function handleQuoteEditorKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    const shortcut = getQuoteFormShortcut({
      key: event.key,
      ctrlKey: event.ctrlKey,
      altKey: event.altKey,
      shiftKey: event.shiftKey,
      metaKey: event.metaKey,
      isComposing: event.nativeEvent.isComposing,
      repeat: event.repeat,
      defaultPrevented: event.defaultPrevented,
      targetIsContentEditable: event.target instanceof HTMLElement && event.target.isContentEditable,
    });
    if (!shortcut) return;
    event.preventDefault();
    if (shortcut === "add-line") addLine();
    if (shortcut === "duplicate-line") duplicateLine();
    if (shortcut === "save-draft") {
      if (!canSaveQuoteDraft(form.status, Boolean(editingId))) return toast.error("A draft cannot be saved from this quote workflow state.");
      void saveQuote();
    }
  }

  async function editQuote(quote: QuoteRow) {
    if (!canManageQuoteCosting) return toast.error("Only owners and admins can edit priced quote lines. Ask an owner or admin to revise this quote.");
    const { data, error } = await supabase.from("quote_items_authorized").select(Object.keys(emptyItem).join(", "))
      .eq("quote_id", quote.id).eq("company_id", context.companyId).order("created_at");
    if (error) return toast.error(getErrorMessage(error));
    const quoteItems = data ?? [];
    const profileIds = Array.from(new Set(quoteItems.map((item: any) => item.profile_id).filter(Boolean))) as string[];
    const dieIds = Array.from(new Set(quoteItems.map((item: any) => item.die_id).filter(Boolean))) as string[];
    const [customerResult, profileResult, dieResult] = await Promise.all([
      supabase.from("customers").select("id, customer_name, company_name, gst_number, billing_address, shipping_address").eq("company_id", context.companyId).eq("id", quote.customer_id).maybeSingle(),
      profileIds.length
        ? supabase.from("aluminium_profiles").select("id, profile_code, profile_name, section_weight_kg_per_m, section_perimeter_mm, section_number, section_code, section_name, cross_section_image_url, circumscribing_circle_diameter_mm, nominal_wall_thickness_mm, number_of_voids, drawing_document_id, drawing_revision, drawing_approval_status, alloy_standard_id, alloy_id, temper_id, min_weight, max_weight, weight_tolerance, actual_weight_kg_per_m, standard_length, bundle_quantity, pieces_per_bundle, meter_per_bundle, kg_per_bundle").eq("company_id", context.companyId).in("id", profileIds)
        : Promise.resolve({ data: [], error: null }),
      dieIds.length
        ? supabase.from("dies").select("id, die_number, profile_id, die_status, rack_location").eq("company_id", context.companyId).in("id", dieIds)
        : Promise.resolve({ data: [], error: null })
    ]);
    const selectedLookupError = customerResult.error ?? profileResult.error ?? dieResult.error;
    if (selectedLookupError) return toast.error(getErrorMessage(selectedLookupError, "Could not load the quote's selected records"));
    const selectedCustomerRow = customerResult.data as Customer | null;
    if (selectedCustomerRow) setCustomers((current) => mergeLookupRows<Customer>([selectedCustomerRow], current, [quote.customer_id], 60));
    setProfiles((current) => mergeLookupRows<Profile>((profileResult.data ?? []) as Profile[], current, profileIds, 70));
    setDies((current) => mergeLookupRows<Die>((dieResult.data ?? []) as Die[], current, dieIds, 70));
    setEditingId(quote.id);
    setMarketReference(null);
    setEditToken(quoteEditToken(quote));
    setEditConflict(null);
    setForm({ customer_id: quote.customer_id, quote_date: quote.quote_date, valid_until: quote.valid_until ?? "", status: quote.status, gst_percent: quote.gst_percent, terms_and_conditions: quote.terms_and_conditions ?? "", delivery_timeline: quote.delivery_timeline ?? "", payment_terms: quote.payment_terms ?? "", approval_notes: quote.approval_notes ?? "", notes: quote.notes ?? "" });
    setCustomerSearch("");
    setItems(quoteItems.map((item: any) => ({ ...emptyItem, ...item, die_id: item.die_id ?? "", item_description: item.item_description ?? "", sales_price_override: item.sales_price_override ?? null, die_amortization_type: item.die_amortization_type ?? "full_die_charge" })));
    setOpenLine(quoteItems.length > 1 ? null : 0);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  useEffect(() => {
    if (!initialEditId || loading || editingId) return;
    async function loadInitialEdit() {
      const existing = quotes.find((quote) => quote.id === initialEditId);
      if (existing) return editQuote(existing);
      const { data, error } = await supabase.from("quotes_authorized").select(quoteEditorColumns).eq("id", initialEditId).eq("company_id", context.companyId).single();
      if (error || !data) return toast.error(getErrorMessage(error, "Could not load quote for editing"));
      await editQuote(data);
    }
    void loadInitialEdit();
  }, [initialEditId, loading, editingId, quotes]);

  async function updateStatus(quote: QuoteRow, status: QuoteStatus) {
    if (quote.low_margin_approval_required && ["approved_for_sending", "sent", "customer_approved"].includes(status) && !canApproveLowMargin) {
      return toast.error("This low-margin quote needs owner/admin approval.");
    }
    const result = await updateQuoteStatusAction(quote.id, status);
    if (!result.success) return toast.error(result.error);
    toast.success(result.approvalPending ? "First approval recorded. A different person must give the second approval." : "Quote status updated");
    await loadAll();
  }

  function convertToOrder(quote: QuoteRow) {
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- a full load resets the order form from the quote.
    window.location.assign(`/orders/new?quoteId=${quote.id}`);
  }

  async function copyWhatsapp(quote: QuoteRow) {
    const customer = quote.customers?.company_name || quote.customers?.customer_name || "Customer";
    const message = `Dear ${customer}, please find quotation ${quote.quote_number} Rev ${quote.revision_number ?? 1} for aluminium profiles. Total value: ${formatCurrency(quote.grand_total)} incl. GST. Valid until ${quote.valid_until ? formatDate(quote.valid_until) : "as mentioned"}. PDF attached.`;
    try {
      await navigator.clipboard.writeText(message);
      toast.success("WhatsApp summary copied");
    } catch {
      toast.error("Could not copy automatically. Select the quote details and copy manually.");
    }
  }

  const filteredQuotes = quotes.filter((quote) => rowMatchesSearch(quote, search));

  return (
    <div>
      <PageHeader title={mode === "form" ? (initialEditId ? "Edit Quote" : "Create Quote") : "Quotations"} description={canManageQuoteCosting ? "Prepare priced aluminium extrusion quotations with controlled costing, GST, and PDF output." : "Review company quotations, continue approved workflow steps, and share customer-ready PDFs."} />
      {loading || (repeatActive && !repeatResult) ? <LoadingState title="Loading quotations" description="Fetching customers, profiles, dies, defaults, and saved quotes." /> : repeatActive && repeatResult && !repeatResult.success ? <Card><CardContent><p role="alert" className="text-sm text-red-700">{repeatResult.error}</p><Link href="/quotes/new" className="mt-4 inline-block text-sm font-bold underline">Start a blank quotation</Link></CardContent></Card> : canManageQuoteCosting ? <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4" onKeyDown={handleQuoteEditorKeyDown}>
        <Card className="min-w-0"><CardContent>
          <div className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-1">
            <h2 className="section-title">Quote creation</h2>
            {editingId ? <Badge value="draft" className="w-fit" /> : null}
            <p className="hidden text-xs font-medium text-slate-500 lg:ml-auto lg:block">Ctrl+Alt+A add item · Ctrl+Alt+D duplicate item · Ctrl+Alt+S {canSaveQuoteDraft(form.status, Boolean(editingId)) ? "save draft" : "draft save unavailable for this workflow state"}</p>
          </div>
          {opportunity ? <p className="mb-4 rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm">CRM opportunity <strong>{opportunity.name}</strong> for {customerLabel(opportunity.customer)}</p> : null}
          {enquiryDraft ? enquiryDraft.ok ? <section aria-label="Quotation from enquiry" className="mb-5 space-y-2 rounded-2xl border border-sky-200 bg-sky-50 p-4 text-sm text-sky-950"><h3 className="font-black">Draft from enquiry {enquiryDraft.draft.enquiry_number}</h3><p>{enquiryDraft.draft.items.length} line(s) filled from the message with today&apos;s approved rates. Prices are calculated by this form; review each line before saving.</p>{enquiryDraft.draft.items.some((item) => !item.billet_rate_found || !item.finishing_rate_found) ? <p className="font-bold">Some lines have no approved billet or finishing rate for today: enter them before saving.</p> : null}{enquiryDraft.draft.skipped.length ? <ul className="list-disc pl-5">{enquiryDraft.draft.skipped.map((skip, index) => <li key={index}>Not filled: “{skip.text}” ({skip.reason}). <Link className="underline" href={`/quotes/enquiries/${enquiryId}`}>Map it on the enquiry</Link>.</li>)}</ul> : null}</section> : <p role="alert" className="mb-5 rounded-2xl bg-amber-50 p-4 text-sm text-amber-900">{enquiryDraft.error}</p> : null}
          {repeatActive && repeatResult?.success ? <section aria-label="Review repeated quotation" className="mb-5 space-y-3 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950"><h3 className="font-black">New draft from {repeatResult.sourceNumber}</h3><p>Lines, quantities, finishes, terms, and price inputs were copied for review. Dates and profile section weights were refreshed; die assignments and die charges were cleared. The original quotation and its issued documents are unchanged.</p><p className="font-bold">{repeatResult.draft.expired ? "The source quotation has expired. Its copied rates require a fresh commercial review." : "Copied prices are unverified suggestions. Review current rates and availability before saving."}</p><label className="flex items-start gap-2"><input type="checkbox" className="mt-1 h-4 w-4" checked={reviewedCopy === copyFingerprint} onChange={(event) => setReviewedCopy(event.target.checked ? copyFingerprint : "")} /><span>I reviewed the copied rates, current specifications, and commercial terms. Any further edit requires another review.</span></label></section> : null}
          <div className="grid items-start gap-4 sm:grid-cols-4">
            <div className="sm:col-span-2"><label className="block space-y-1.5"><span className="form-label">Customer *</span><SearchableSelect compact value={form.customer_id} placeholder="Search customer name, company, or GST..." emptyText="No matching customers" options={filteredCustomers.map((customer) => ({ value: customer.id, label: customerLabel(customer) }))} onSearchChange={setCustomerSearch} searching={customerSearchLoading && !filteredCustomers.length} onChange={(nextValue) => { setForm({ ...form, customer_id: nextValue }); setCustomerSearch(""); }} /></label><InTaskCustomer key={`${customerCreationScope}:${editingId ?? "new"}`} context={context} onSelected={(customer) => { setCustomers((current) => mergeCustomers(current, [customer])); setForm((current) => ({ ...current, customer_id: customer.id })); setCustomerSearch(""); }} /></div>
            <label className="block space-y-1.5"><span className="form-label">Quote date</span><input className="form-input" type="date" value={form.quote_date} onChange={(event) => setForm({ ...form, quote_date: event.target.value })} /></label>
            <label className="block space-y-1.5"><span className="form-label">Valid until</span><input className="form-input" type="date" value={form.valid_until} onChange={(event) => setForm({ ...form, valid_until: event.target.value })} /></label>
          </div>
          {!context.dealerId && !editingId ? <div className="mt-4"><UsualChoicesHint customerId={form.customer_id} surface="quote" fields={["payment_terms", "delivery_timeline", "finish"]}
            current={{ payment_terms: form.payment_terms, delivery_timeline: form.delivery_timeline, finish: items.every(item => item.finishing_type === items[0]?.finishing_type) ? items[0]?.finishing_type : "" }}
            onUse={(field, value) => {
              if (field === "payment_terms" || field === "delivery_timeline") setForm(current => ({ ...current, [field]: value }));
              // AP-026: the usual finish fills lines still at the default mill finish; a finish chosen on a line is kept.
              else if (field === "finish") setItems(current => current.map(item => item.finishing_type === "mill_finish" ? { ...item, finishing_type: value as FinishingType } : item));
            }} /></div> : null}
          <div className="mt-6 flex flex-wrap items-center gap-2">
            <h3 className="mr-auto font-black text-slate-950">Items ({items.length})</h3>
            <Button type="button" variant="secondary" disabled={applyingRates || !items.length} onClick={() => void applyRates()}>{applyingRates ? "Loading rates…" : "Apply approved rates"}</Button>
            <Button type="button" variant="secondary" title="Refreshes the quote date, validity and calculated selling prices using the approved billet rate." disabled={loadingReference} onClick={() => void applyMarketReference()}>Apply today&apos;s metal reference</Button>
          </div>
          {marketReference?.rate && marketReference.rate_date ? <p role="status" className="mt-2 text-xs font-semibold text-slate-600">{marketReference.source_name} · {formatCurrency(marketReference.rate)}/kg · {formatDate(marketReference.rate_date)}</p> : null}
          <section aria-labelledby="quote-paste-title" className={quotePasteText ? "mt-3 rounded-2xl border border-orange/30 bg-orange/5 p-3" : "mt-3"}>
            <div className="flex flex-col gap-x-3 gap-y-1 sm:flex-row sm:items-start">
              <h3 id="quote-paste-title" className="sr-only">Paste line items from Excel</h3>
              <textarea aria-label="Paste quote lines from Excel" rows={quotePasteText ? 4 : 1} className={cn("form-input min-w-0 flex-1 text-xs", quotePasteText ? "font-mono" : "h-10 resize-none overflow-hidden whitespace-nowrap")} placeholder="Many items? Paste the rows from Excel here" value={quotePasteText} onChange={(event) => parseQuotePasteInput(event.target.value)} />
              {quotePasteRows.length ? <Button type="button" variant="secondary" disabled={quotePasteLoading} onClick={() => void resolveQuotePasteProfiles()}>{quotePasteLoading ? "Checking profiles..." : "Check profile codes"}</Button> : null}
            </div>
            <details className="mt-1 text-xs text-slate-600"><summary className="cursor-pointer font-semibold">Which columns to paste</summary><p className="mt-1 max-w-3xl leading-5">Include headers <b>Profile Code</b>, <b>Quantity (pcs)</b>, and exactly one of <b>Length (m)</b> or <b>Length (mm)</b>. Optional Finish accepts Mill finish, Powder coating, Anodizing, Wood finish, PVDF, or Other. Paste only previews; no draft changes occur until you import all valid rows.</p></details>
            {quotePasteError ? <p role="alert" className="mt-2 rounded-xl border border-red-200 bg-red-50 p-3 text-sm font-semibold text-red-800">{quotePasteError}</p> : null}
            {quotePasteRows.length ? (() => {
              const unit = getQuotePasteLengthUnit(quotePasteText);
              const results = unit ? validateQuotePasteRows(quotePasteRows, quotePasteProfiles, unit) : [];
              const validCount = results.filter((row) => row.errors.length === 0).length;
              const ready = results.length > 0 && validCount === results.length && !loading && !quotePasteLoading && !quotePasteError;
              return <>
                <p className="mt-3 text-xs font-medium text-slate-500 sm:hidden">Scroll the preview sideways to review every field and row warning.</p>
                <div role="region" aria-label="Pasted quote lines preview" tabIndex={0} className="mt-3 overflow-x-auto rounded-2xl border border-slate-200 bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange">
                  <table className="w-full min-w-[760px] text-left text-xs">
                    <caption className="sr-only">Editable quote line preview with row validation status</caption>
                    <thead className="bg-slate-100 text-slate-600"><tr><th className="p-2">Row</th><th className="p-2">Profile code</th><th className="p-2">Quantity (pcs)</th><th className="p-2">Length ({unit ?? "unit required"})</th><th className="p-2">Finish</th><th className="p-2">Check</th></tr></thead>
                    <tbody>{results.map((row, index) => <tr key={row.sourceRow} className="border-t border-slate-100 align-top">
                      <td className="p-2 font-bold text-slate-500">{row.sourceRow}</td>
                      <td className="p-2"><input aria-label={`Row ${row.sourceRow} profile code`} className="form-input min-w-32 py-2 text-xs" value={quotePasteRows[index].profileCode} onChange={(event) => { quotePasteLookupVersion.current += 1; setQuotePasteProfiles([]); setQuotePasteLoading(false); updateQuotePasteRow(index, "profileCode", event.target.value); }} /></td>
                      <td className="p-2"><input aria-label={`Row ${row.sourceRow} quantity in pieces`} className="form-input min-w-24 py-2 text-xs" inputMode="numeric" value={quotePasteRows[index].quantityValue} onChange={(event) => updateQuotePasteRow(index, "quantityValue", event.target.value)} /></td>
                      <td className="p-2"><input aria-label={`Row ${row.sourceRow} length in ${unit ?? "source unit"}`} className="form-input min-w-24 py-2 text-xs" inputMode="decimal" value={quotePasteRows[index].lengthValue} onChange={(event) => updateQuotePasteRow(index, "lengthValue", event.target.value)} /></td>
                      <td className="p-2"><select aria-label={`Row ${row.sourceRow} finish`} className="form-input min-w-32 py-2 text-xs" value={quotePasteRows[index].finish} onChange={(event) => updateQuotePasteRow(index, "finish", event.target.value)}>{getQuotePasteFinishOptions(quotePasteRows[index].finish).map((finish) => <option key={finish.value} value={finish.value}>{finish.label}</option>)}</select></td>
                      <td className="max-w-64 p-2">{row.errors.length ? <><ul role="alert" className="list-disc space-y-1 pl-4 text-red-700">{row.errors.map((error) => <li key={error}>{error}</li>)}</ul>{quotePasteRows[index].extraValues?.length ? <><p className="mt-1 break-all text-slate-600">Extra cells: {quotePasteRows[index].extraValues.join(" | ")}</p><button type="button" className="mt-1 font-bold text-orange underline" onClick={() => removeQuotePasteExtraCells(index)}>Remove extra cells</button></> : null}</> : <span className="font-bold text-emerald-700">{row.profile?.profile_code} · {row.profile?.section_weight_kg_per_m ? `${row.profile.section_weight_kg_per_m} kg/m` : "kg/m missing"}</span>}</td>
                    </tr>)}</tbody>
                  </table>
                </div>
                <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                  <p aria-live="polite" className="text-xs font-semibold text-slate-600">{loading ? "Loading company quote defaults; import will be enabled when ready. " : ""}{validCount} of {results.length} rows valid{unit === "mm" ? "; lengths convert from mm to m" : unit === "m" ? "; lengths are in metres" : "; declare length units in the header"}.</p>
                  <Button type="button" disabled={!ready} onClick={importQuotePasteRows}>Import {results.length} lines into draft</Button>
                </div>
              </>;
            })() : null}
          </section>
          <div ref={lineContainerRef} className="mt-3 rounded-2xl border border-slate-200 [&_input]:scroll-mb-80 [&_input]:scroll-mt-28" onFocus={selectNumberOnFocus} onKeyDown={(event) => lineEntryKeyDown(event, () => items.at(-1)?.profile_id ? addLine() : setFocusLineIndex(items.length - 1))}>
            <LineHeader className={cn("gap-2 rounded-t-2xl", lineGrid)} columns={["#", "Profile *", "Qty pcs", "Length", "Finish", { right: "Weight / total" }, ""]} />
            {items.map((item, index) => {
              const calculated = calculatedItems[index];
              const profile = profiles.find((candidate) => candidate.id === item.profile_id);
              const pieceState = getPieceCalculationState({ quantityPieces: item.quantity_pieces, lengthPerPieceM: item.length_per_piece_m, sectionWeightKgPerM: item.section_weight_kg_per_m, hasSelectedProfile: Boolean(profile), profileMasterSectionWeightKgPerM: profile?.section_weight_kg_per_m });
              const compatibleDies = dies.filter((die) => !item.profile_id || die.profile_id === item.profile_id);
              const selectedDie = dies.find((die) => die.id === item.die_id);
              const warnings = getQuoteItemWarnings(calculated, { dieStatus: selectedDie?.die_status, customerGstNumber: selectedCustomer?.gst_number, defaultConversionChargePerKg: settings?.default_conversion_charge_per_kg, quoteValidUntil: form.valid_until });
              const open = openLine === index;
              const attention = item.profile_id ? [...(specificationPending[index] ? ["Choose the approved alloy and temper."] : []), ...(pieceState.message ? [pieceState.message] : []), ...warnings.filter((warning) => warning.severity !== "info").map((warning) => warning.message)] : [];
              const critical = warnings.some((warning) => warning.severity === "critical");
              return <div key={index} data-quote-line={index} data-line={index} role="group" aria-label={`Item ${index + 1}`} className={cn("border-b border-slate-200 px-3 py-2 last:border-b-0", open && "bg-slate-50")}>
                <div className={cn("grid grid-cols-2 items-end gap-2 sm:grid-cols-4 xl:items-start", lineGrid)}>
                  <span className="hidden pt-2.5 text-sm font-bold text-slate-500 xl:block">{index + 1}</span>
                  <label className="col-span-2 block min-w-0 space-y-1.5 sm:col-span-4 xl:col-span-1 xl:space-y-0"><span className="form-label xl:sr-only">Item {index + 1} profile *</span><ProfileSelector value={item.profile_id} compact profiles={profiles} companyId={context.companyId} onChange={(nextValue) => chooseProfile(index, nextValue)} onSearchChange={searchProfiles} searching={profileSearchLoading} /></label>
                  <label data-line-field="quantity" className="block min-w-0 space-y-1.5 xl:space-y-0"><span className="form-label xl:sr-only">Qty pcs</span><input className="form-input" type="number" inputMode="numeric" min="1" value={item.quantity_pieces} onChange={(event) => updateItem(index, "quantity_pieces", Number(event.target.value))} /></label>
                  <div data-line-field="length" className="min-w-0"><LengthUnitInput compact metres={item.length_per_piece_m} text={item.length_input_text} onChange={value => updateItem(index, "length_per_piece_m", value)} onTextChange={value => setItems(current => current.map((line, i) => i === index ? { ...line, length_input_text: value } : line))} /></div>
                  <label className="block min-w-0 space-y-1.5 xl:space-y-0"><span className="form-label xl:sr-only">Finish</span><select className="form-input" value={item.finishing_type} onChange={(event) => updateItem(index, "finishing_type", event.target.value)}>{["mill_finish", "powder_coating", "anodizing", "wood_finish", "pvdf", "other"].map((value) => <option key={value} value={value}>{labelize(value)}</option>)}</select></label>
                  <div className="min-w-0 text-right text-sm leading-5"><p className="text-xs text-slate-600">{pieceState.source === "missing" || pieceState.source === "invalid" ? "No weight" : formatWeight(calculated.total_weight_kg)}</p><p className="font-bold text-slate-950">{formatCurrency(calculated.line_total_before_gst)}</p></div>
                  <div className="col-span-2 sm:col-span-4 xl:col-span-1"><LineActions label={`item ${index + 1}`} onDuplicate={() => duplicateLine(index)} onRemove={items.length > 1 ? () => removeLine(index) : undefined}>
                    <button type="button" aria-expanded={open} aria-label={`Details of item ${index + 1}`} title="Die, costing and checks" onClick={() => setOpenLine(open ? null : index)} className="inline-flex h-10 w-9 items-center justify-center rounded-lg text-slate-600 transition hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange"><ChevronDown className={cn("h-4 w-4 transition-transform", open && "rotate-180")} /></button>
                  </LineActions></div>
                </div>
                {!open && attention.length ? <button type="button" onClick={() => setOpenLine(index)} className={cn("mt-1 block w-full truncate rounded text-left text-xs font-semibold underline-offset-2 hover:underline xl:pl-9", critical ? "text-red-800" : "text-amber-900")}>{attention[0]}{attention.length > 1 ? ` (+${attention.length - 1} more)` : ""}</button> : null}
                {/* Closed details stay mounted: they keep typed values and pick up a sole approved specification. */}
                <div hidden={!open}><div className="mt-3 grid gap-4 border-t border-slate-200 pt-3 xl:grid-cols-2">
                  <div className="min-w-0 space-y-3">
                    <div className="grid grid-cols-2 gap-3 rounded-xl border border-slate-200 bg-white p-3 text-sm sm:grid-cols-5"><p className="text-slate-500">Total metres<br /><b className="text-slate-950">{pieceState.source === "invalid" ? "Not calculated" : formatMeters(calculated.total_meters)}</b></p><p className="text-slate-500">Theoretical weight<br /><b className="text-slate-950">{pieceState.source === "missing" || pieceState.source === "invalid" ? "Not available" : formatWeight(calculated.total_weight_kg)}</b></p><p className="text-slate-500">Billing weight<br /><b className="text-slate-950">{formatWeight(calculated.billing_weight_kg)}</b></p><p className="text-slate-500">Profit<br /><b className={calculated.estimated_profit_amount < 0 ? "text-red-700" : "text-slate-950"}>{formatCurrency(calculated.estimated_profit_amount)} ({formatFixedDecimal(calculated.estimated_profit_percent, 2)}%)</b></p><p className="text-slate-500">Line total<br /><b className="text-slate-950">{formatCurrency(calculated.line_total_before_gst)}</b></p></div>
                    <p aria-live="polite" className={pieceState.message ? "rounded-xl border border-orange-200 bg-orange-50 p-3 text-xs font-semibold text-orange-900" : "text-xs font-semibold text-slate-500"}>{pieceState.message ?? (pieceState.source === "profile-master" ? `Theoretical quantity: ${formatMeters(calculated.total_meters)} x ${item.section_weight_kg_per_m} kg/m from the company profile master = ${formatWeight(calculated.total_weight_kg)}. Measured weight is recorded separately and is not changed here.` : pieceState.source === "manual" ? `Theoretical quantity uses the manually entered ${item.section_weight_kg_per_m} kg/m. Measured weight is recorded separately and is not changed here.` : pieceState.source === "invalid" ? "Calculation unavailable until piece count and cut length are valid." : "Calculation unavailable until a valid section weight source is provided.")}</p>
                    {warnings.length ? <div className="grid gap-2 md:grid-cols-2">{warnings.map((warning) => <div key={`${index}-${warning.code}`} className={warning.severity === "critical" ? "rounded-2xl border border-red-200 bg-red-50 p-3 text-xs font-semibold text-red-800" : warning.severity === "warning" ? "rounded-2xl border border-orange-200 bg-orange-50 p-3 text-xs font-semibold text-orange-800" : "rounded-2xl border border-slate-200 bg-white p-3 text-xs font-semibold text-slate-600"}>{warning.message}</div>)}</div> : null}
                    <div className="grid gap-3 sm:grid-cols-2">
                      <label className="block space-y-1.5"><span className="form-label">Die</span><SearchableSelect scanAccept={["die"]} value={item.die_id} placeholder={item.profile_id ? "Search compatible die" : "Select a profile first"} options={compatibleDies.map((die) => ({ value: die.id, label: `${die.die_number} · ${labelize(die.die_status)}` }))} onChange={(nextValue) => updateItem(index, "die_id", nextValue)} onSearchChange={(query) => searchDies(query, item.profile_id)} searching={dieSearchLoading} disabled={!item.profile_id} /></label>
                      <label className="block space-y-1.5"><span className="form-label">Kg/m</span><input className="form-input" type="number" inputMode="decimal" min="0" step="0.001" value={item.section_weight_kg_per_m} onChange={(event) => updateItem(index, "section_weight_kg_per_m", Number(event.target.value))} /></label>
                      <label className="block space-y-1.5 sm:col-span-2"><span className="form-label">Description</span><input className="form-input" value={item.item_description} onChange={(event) => updateItem(index, "item_description", event.target.value)} /></label>
                    </div>
                    {form.customer_id && !context.dealerId && canUseOperatorCommand(context.role, "aliases.search") ? <CustomerProfileAliasPicker key={`${context.companyId}:${context.userId}:${context.role}:${form.customer_id}:${index}`} customerId={form.customer_id} onSelect={option => selectCustomerProfileAlias(index, option)} /> : null}
                    <details className="rounded-2xl border border-slate-200 bg-white p-3"><summary className="cursor-pointer text-sm font-bold">Costing and recovery for item {index + 1}</summary><div className="mt-3 grid grid-cols-2 items-end gap-3 md:grid-cols-3">
                    <label className="block min-w-0 space-y-1.5"><span className="form-label">Additional handling/offcut allowance %</span><input className="form-input" type="number" inputMode="decimal" min="0" step="0.01" value={item.scrap_allowance_percent ?? 0} onChange={(event) => updateItem(index, "scrap_allowance_percent", Number(event.target.value))} /></label>
                    <label className="block min-w-0 space-y-1.5"><span className="form-label">Recovery %</span><input className="form-input" type="number" inputMode="decimal" min="0" max="100" step="0.01" value={item.expected_recovery_percent ?? PLANNING_RECOVERY_PERCENT} onChange={(event) => updateItem(index, "expected_recovery_percent", Number(event.target.value))} /></label>
                    <label className="block min-w-0 space-y-1.5"><span className="form-label">Min billing kg</span><input className="form-input" type="number" inputMode="decimal" min="0" step="0.001" value={item.minimum_billing_weight_kg ?? 0} onChange={(event) => updateItem(index, "minimum_billing_weight_kg", Number(event.target.value))} /></label>
                    <label className="block min-w-0 space-y-1.5"><span className="form-label">Billet rate/kg</span><input className="form-input" type="number" inputMode="decimal" min="0" value={item.billet_rate_per_kg} onChange={(event) => updateItem(index, "billet_rate_per_kg", Number(event.target.value))} /></label>
                    <label className="block min-w-0 space-y-1.5"><span className="form-label">Conversion/kg</span><input className="form-input" type="number" inputMode="decimal" min="0" value={item.conversion_charge_per_kg} onChange={(event) => updateItem(index, "conversion_charge_per_kg", Number(event.target.value))} /></label>
                    <label className="block min-w-0 space-y-1.5"><span className="form-label">Finish charge type</span><select className="form-input" value={item.finishing_charge_type} onChange={(event) => updateItem(index, "finishing_charge_type", event.target.value as FinishingChargeType)}>{["per_kg", "per_meter", "fixed", "per_sqft"].map((value) => <option key={value} value={value}>{labelize(value)}</option>)}</select></label>
                    <label className="block min-w-0 space-y-1.5"><span className="form-label">Finish charge</span><input className="form-input" type="number" inputMode="decimal" min="0" value={item.finishing_charge} onChange={(event) => updateItem(index, "finishing_charge", Number(event.target.value))} /></label>
                    {item.finishing_charge_type === "per_sqft" ? <FinishingAreaNote totalMeters={calculated.total_meters} perimeterMm={profile?.section_perimeter_mm ?? item.perimeter_mm} ratePerSqft={Number(item.finishing_charge) || 0} perimeterSource={profile?.section_perimeter_mm != null ? "profile master" : "line value"} /> : null}
                    <label className="block min-w-0 space-y-1.5"><span className="form-label">Die charge</span><input className="form-input" type="number" inputMode="decimal" min="0" value={item.die_charge} onChange={(event) => updateItem(index, "die_charge", Number(event.target.value))} /></label>
                    <label className="block min-w-0 space-y-1.5"><span className="form-label">Die amortization</span><select className="form-input" value={item.die_amortization_type} onChange={(event) => updateItem(index, "die_amortization_type", event.target.value as DieAmortizationType)}>{dieAmortizationTypes.map((value) => <option key={value} value={value}>{labelize(value)}</option>)}</select></label>
                    <label className="block min-w-0 space-y-1.5"><span className="form-label">Amortize over kg</span><input className="form-input" type="number" inputMode="decimal" min="0" step="0.001" value={item.die_amortization_quantity_kg ?? 0} onChange={(event) => updateItem(index, "die_amortization_quantity_kg", Number(event.target.value))} /></label>
                    <label className="block min-w-0 space-y-1.5"><span className="form-label">Packing</span><input className="form-input" type="number" inputMode="decimal" min="0" value={item.packing_charge} onChange={(event) => updateItem(index, "packing_charge", Number(event.target.value))} /></label>
                    <label className="block min-w-0 space-y-1.5"><span className="form-label">Transport</span><input className="form-input" type="number" inputMode="decimal" min="0" value={item.transport_charge} onChange={(event) => updateItem(index, "transport_charge", Number(event.target.value))} /></label>
                    <label className="block min-w-0 space-y-1.5"><span className="form-label">Other</span><input className="form-input" type="number" inputMode="decimal" min="0" value={item.other_charges} onChange={(event) => updateItem(index, "other_charges", Number(event.target.value))} /></label>
                    <label className="block min-w-0 space-y-1.5"><span className="form-label">Margin on selling price %</span><input className="form-input" type="number" inputMode="decimal" min="0" max="99.99" step="0.01" value={item.margin_percent} onChange={(event) => updateItem(index, "margin_percent", Number(event.target.value))} /></label>
                    <label className="block min-w-0 space-y-1.5"><span className="form-label">Line GST % (blank uses quote rate)</span><input className="form-input" type="number" min="0" max="100" step="0.01" value={item.gst_percent ?? ""} onChange={(event) => setItems((current) => current.map((line, i) => i === index ? { ...line, gst_percent: event.target.value === "" ? null : Number(event.target.value) } : line))} /></label>
                    <label className="block min-w-0 space-y-1.5"><span className="form-label">Min margin %</span><input className="form-input" type="number" inputMode="decimal" min="0" value={item.minimum_margin_percent ?? 0} onChange={(event) => updateItem(index, "minimum_margin_percent", Number(event.target.value))} /></label>
                    <label className="block min-w-0 space-y-1.5"><span className="form-label">Sales override</span><input className="form-input" type="number" inputMode="decimal" min="0" value={item.sales_price_override ?? ""} onChange={(event) => updateItem(index, "sales_price_override", event.target.value === "" ? 0 : Number(event.target.value))} /></label>
                    </div>
                    {items.length > 1 ? <Button type="button" variant="secondary" className="mt-3" onClick={() => copyCostingToAll(index)}>Use these rates and margins on all items</Button> : null}
                    </details>
                  </div>
                  {item.profile_id ? <div className="min-w-0">
                    <ProfilePreview profile={profile ?? null} companyId={context.companyId} />
                    <ProfileTechnicalChoice key={`${customerCreationScope}:${context.role}:${item.profile_id}:${index}`} profileId={item.profile_id} scope={`${customerCreationScope}:${context.role}`} value={item.technical_option_id??""} onChange={value=>updateItem(index,"technical_option_id",value)} onPending={(pending) => setSpecificationPending((current) => Boolean(current[index]) === pending ? current : { ...current, [index]: pending })} />
                    <MaterialSuggestionsPanel profileId={item.profile_id} technicalOptionId={item.technical_option_id} finish={item.finishing_type} cutLength={item.length_per_piece_m} customerId={form.customer_id} scope={customerCreationScope} onDie={die=>{setDies(current=>mergeLookupRows<Die>([{...die,profile_id:item.profile_id}],current,[die.id],70));updateItem(index,"die_id",die.id);}} />
                    {/* AP-069: press load for this profile while promising a date. */}
                {item.profile_id && !context.dealerId ? <div><ProfileCapacityHint profileId={item.profile_id} quantityKg={Number.isFinite(calculated.billing_weight_kg) ? calculated.billing_weight_kg : null} finishingType={item.finishing_type} /></div> : null}
                  </div> : null}
                </div></div>
              </div>;
            })}
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-3"><Button type="button" variant="secondary" onClick={addLine}><Plus className="h-4 w-4" /> Add item</Button><p className="text-xs text-slate-500">Press Enter in a quantity or length to go to the next item. A new item keeps the length, finish and rates of the one above.</p></div>
          <div className="mt-5 grid gap-4 sm:grid-cols-3"><label className="block space-y-1.5"><span className="form-label">GST %</span><input className="form-input" type="number" value={form.gst_percent} onChange={(event) => setForm({ ...form, gst_percent: Number(event.target.value) })} /></label><div className="space-y-1.5 sm:col-span-2"><span className="form-label">Workflow status</span><div className="flex min-h-12 items-center gap-3 rounded-2xl border border-slate-200 bg-slate-50 px-4"><Badge value={editingId ? form.status : "draft"} /><span className="text-xs font-semibold text-slate-600">Use the workflow actions after saving. Changing an approved or sent quote creates a new draft revision.</span></div></div></div>
          {summary.low_margin_approval_required ? <div className="mt-4 rounded-3xl border border-orange-200 bg-orange-50 p-4 text-sm font-semibold text-orange-900">This quotation is below the configured minimum margin. Sales users can save it as draft/internal review, but owner/admin approval is required before sending.</div> : null}
          <div className="mt-4 rounded-2xl border border-slate-200 bg-slate-50 p-3 text-sm"><p className="font-bold">Draft preparation</p><p className="mt-1 text-xs text-slate-600">Start with customer, profile, pieces and cut length. Later details stay optional in a draft. Confirmation rechecks costing on the server.</p>{quotePreparationIssues(calculatedItems).map(issue => <p key={issue} className="mt-2 text-xs text-amber-800">{issue}</p>)}</div>
          <details className="mt-4 rounded-2xl border border-slate-200 p-3"><summary className="cursor-pointer text-sm font-bold">Delivery and payment details</summary><p className="mt-2 text-xs text-slate-500">Optional draft details. Collapsing a section preserves every entered value.</p><div className="mt-3 grid gap-4 sm:grid-cols-2">
            <label className="block space-y-1.5"><span className="form-label">Delivery timeline</span><input className="form-input" placeholder="Example: 10-12 working days after approval" value={form.delivery_timeline} onChange={(event) => setForm({ ...form, delivery_timeline: event.target.value })} /></label>
            <label className="block space-y-1.5"><span className="form-label">Payment terms</span><input className="form-input" placeholder="Example: 50% advance, balance before dispatch" value={form.payment_terms} onChange={(event) => setForm({ ...form, payment_terms: event.target.value })} /></label>
          </div>
          </details>
          <details className="mt-4 rounded-2xl border border-slate-200 p-3"><summary className="cursor-pointer text-sm font-bold">Terms and internal notes</summary>
          <label className="mt-4 block space-y-1.5"><span className="form-label">Terms and conditions</span><textarea className="form-input min-h-24" value={form.terms_and_conditions} onChange={(event) => setForm({ ...form, terms_and_conditions: event.target.value })} /></label>
          <label className="mt-4 block space-y-1.5"><span className="form-label">Approval/revision notes</span><textarea className="form-input min-h-16" value={form.approval_notes} onChange={(event) => setForm({ ...form, approval_notes: event.target.value })} /></label>
          <label className="mt-4 block space-y-1.5"><span className="form-label">Notes</span><textarea aria-label="Internal quotation notes" className="form-input min-h-20" value={form.notes} onChange={(event) => setForm({ ...form, notes: event.target.value })} /></label>
          </details>
          {editConflict && editingId ? <div role="alert" className="mt-4 space-y-3 rounded-2xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
            <h3 className="font-bold">This quotation changed. Your entries are retained.</h3>
            <p>Latest recorded revision {editConflict.token.revision}, status {editConflict.status.replaceAll("_", " ")}, total {formatCurrency(editConflict.grandTotal)}.</p>
            <p>Payment: {editConflict.paymentTerms || "Not captured"}. Delivery: {editConflict.deliveryTimeline || "Not captured"}.</p>
            <p className="whitespace-pre-wrap">Latest notes: {editConflict.notes || "None"}</p>
            <a className="block underline" href={`/quotes/${editingId}`} target="_blank" rel="noreferrer">Compare all latest lines in a new tab</a>
            <Button variant="secondary" onClick={() => { setEditToken(editConflict.token); setEditConflict(null); }}>I reviewed the latest lines and reconciled my entries</Button>
          </div> : null}
          <div className="mt-4"><TaskGuidance task="quotation" /></div>
        </CardContent></Card>
        <Card className="h-fit"><CardContent><p className="text-xs font-black uppercase tracking-[0.16em] text-orange">Commercial summary</p><h2 className="section-title mt-1">Quote Summary</h2><div className="mt-4 grid gap-x-10 gap-y-3 text-sm font-medium lg:grid-cols-2"><div className="flex justify-between"><span className="text-slate-500">Physical weight</span><b>{formatWeight(summary.total_weight_kg)}</b></div><div className="flex justify-between"><span className="text-slate-500">Billing weight</span><b>{formatWeight(summary.total_billing_weight_kg)}</b></div><div className="flex justify-between"><span className="text-slate-500">Total meters</span><b>{formatMeters(summary.total_meters)}</b></div><div className="flex justify-between"><span className="text-slate-500">Subtotal</span><b>{formatCurrency(summary.subtotal)}</b></div><div className="flex justify-between"><span className="text-slate-500">Est. profit</span><b className={summary.estimated_profit_amount < 0 ? "text-red-700" : "text-slate-950"}>{formatCurrency(summary.estimated_profit_amount)} ({formatFixedDecimal(summary.estimated_profit_percent, 2)}%)</b></div><div className="flex justify-between"><span className="text-slate-500">GST</span><b>{formatCurrency(summary.gst_amount)}</b></div><div className="rounded-2xl bg-charcoal p-4 text-white shadow-premium"><div className="flex justify-between text-xl"><span>Grand total</span><b>{formatCurrency(summary.grand_total)}</b></div></div><div className="flex justify-between"><span className="text-slate-500">Avg price/kg</span><b>{formatCurrency(summary.average_price_per_kg)}</b></div><div className="flex justify-between"><span className="text-slate-500">Avg price/m</span><b>{formatCurrency(summary.average_price_per_meter)}</b></div>{summary.low_margin_approval_required ? <div className="rounded-2xl border border-orange-200 bg-orange-50 p-3 text-xs font-bold text-orange-800">Approval required below minimum margin</div> : null}</div></CardContent></Card>
        <FormActionBar pending={saving}>
          <p className="mr-auto flex flex-wrap items-baseline gap-x-4 gap-y-1 text-sm text-slate-600"><span>{items.length} {items.length === 1 ? "item" : "items"}</span><span>{formatWeight(summary.total_weight_kg)}</span><span className={summary.estimated_profit_amount < 0 ? "font-semibold text-red-700" : undefined}>Profit {formatFixedDecimal(summary.estimated_profit_percent, 2)}%</span><span>Total with GST <b className="text-base text-slate-950">{formatCurrency(summary.grand_total)}</b></span></p>
          <Button disabled={saving || loading || Boolean(editConflict)} onClick={() => void saveQuote()}>{saving ? "Saving..." : editingId ? "Update quote" : "Save quote"}</Button>{editingId ? <Button variant="secondary" onClick={() => { setEditingId(null); setEditToken(null); setEditConflict(null); }}>Cancel edit</Button> : null}
        </FormActionBar>
      </div> : <Card><CardContent><h2 className="section-title">Pricing access</h2><p className="mt-2 text-sm font-medium text-slate-600">Only owners and admins can create or reprice quotations because quote line inputs include confidential material, conversion, finishing, and margin data. You can review existing quotes and use the approved workflow actions below.</p></CardContent></Card>}
      {mode === "form" ? null : (
      <Card className="mt-6"><CardContent><div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between"><h2 className="section-title">Saved quotes</h2><input className="form-input max-w-md" placeholder="Search quote number, customer, status..." value={search} onChange={(event) => setSearch(event.target.value)} /></div>{loading ? <LoadingState title="Loading saved quotes" description="Fetching quotation history for this company." /> : filteredQuotes.length ? <div className="overflow-x-auto"><table className="industrial-table min-w-[980px]"><thead><tr><th>Quote</th><th>Customer</th><th>Date</th><th>Valid until</th><th>Status</th>{canReadQuoteCosting ? <th>Profit</th> : null}<th>Total</th><th>Actions</th></tr></thead><tbody>{filteredQuotes.map((quote) => <tr key={quote.id}><td className="font-black text-slate-950">{quote.quote_number}<span className="ml-2 text-xs font-bold text-slate-400">Rev {quote.revision_number ?? 1}</span></td><td>{quote.customers?.company_name || quote.customers?.customer_name}</td><td>{formatDate(quote.quote_date)}</td><td>{formatDate(quote.valid_until)}</td><td><Badge value={quote.status} /> {quote.low_margin_approval_required ? <Badge value="internal_review" className="ml-1" /> : null}</td>{canReadQuoteCosting ? <td className={Number(quote.estimated_profit_amount ?? 0) < 0 ? "font-black text-red-700" : "font-black text-slate-950"}>{formatCurrency(quote.estimated_profit_amount ?? quote.total_margin_amount)}</td> : null}<td className="font-black text-slate-950">{formatCurrency(quote.grand_total)}</td><td className="space-x-1 whitespace-nowrap">{canManageQuoteCosting ? <Button variant="ghost" onClick={() => editQuote(quote)}>Edit</Button> : null}{canUpdateQuoteWorkflow ? <><Button variant="ghost" onClick={() => updateStatus(quote, "internal_review")}>Review</Button><Button variant="ghost" onClick={() => updateStatus(quote, "approved_for_sending")}>Approve</Button><Button variant="ghost" onClick={() => updateStatus(quote, "sent")}>Sent</Button><Button variant="ghost" onClick={() => updateStatus(quote, "customer_approved")}>Won</Button></> : null}{can(context.role, "create", "orders") ? <Button variant="ghost" onClick={() => convertToOrder(quote)}>Convert</Button> : null}<Button variant="ghost" onClick={() => copyWhatsapp(quote)}><Copy className="h-4 w-4" /></Button><a className="inline-flex rounded-xl px-3 py-2 text-sm font-bold text-slate-700 hover:bg-orange/10 hover:text-orange" href={`/api/pdf/quote/${quote.id}`} target="_blank"><Download className="h-4 w-4" /></a></td></tr>)}</tbody></table></div> : <EmptyState title="No quotes yet" description="Create a quotation with at least one profile item to start tracking sales value." />}</CardContent></Card>
      )}
    </div>
  );
}
