"use client";

import { FieldSourceNote, PersonalDefaultControls } from "./record-form/field-guidance";
import { linkedFieldChange } from "./record-form/field-changes";
import { ProductionBilletPicker, useProductionBillets } from "./record-form/production-billets";
import { pickProductionLine, productionLineSuggestion, productionSourceNotes, readProductionSource, summarizeProductionItem, type ProductionLineSource } from "./record-form/production-source";
import { applyFoundryMix, useHeatChemistry } from "./record-form/use-heat-chemistry";
import { usePackagingMaterials } from "./record-form/use-packaging-materials";
import { useRecordLookups } from "./record-form/use-record-lookups";
import { initialFormValues, inspectionStockValues, normalizeRow, toLookupOptions, uuidPattern, type InspectionStockBatch, type LookupOption, type ProductionOrderItem } from "./record-form/values";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { singularTitle } from "@/lib/ui/record-title";
import { ErrorState } from "@/components/ui/error-state";
import { LoadingState } from "@/components/ui/loading";
import { scanTypesForField } from "@/lib/qr/wedge";
import { DieServiceHint } from "@/components/modules/press/die-service-hint";
import { BilletWeightEstimate } from "@/components/modules/foundry/billet-weight-estimate";
import { HeatChemistryFields } from "@/components/modules/foundry/heat-chemistry-fields";
import { PackagingMaterialFields } from "@/components/modules/packaging/packaging-material-fields";
import { saveDispatchAction } from "@/lib/actions/dispatches";
import { FINANCE_HELD_MESSAGE } from "@/lib/workflow/dispatch-orchestration";
import { saveFoundryBatchAction } from "@/lib/actions/foundry";
import { savePackagingJobAction } from "@/lib/actions/packaging";
import { saveProductionJobAction } from "@/lib/actions/production";
import { saveOrderAction } from "@/lib/actions/quotes-orders";
import { hasDuplicates, warnDuplicates } from "@/components/modules/order-to-cash/duplicate-warning";
import { createClient } from "@/lib/supabase/browser";
import { getErrorMessage } from "@/lib/utils/errors";
import { getBusinessDateBoundaries } from "@/lib/utils/business-date";
import { isUsableProductionDieForProfile } from "@/lib/workflow/production-dies";
import { isAcceptedFinishingReceiptForJob } from "@/lib/workflow/finishing-receipts";
import type { SessionContext } from "@/types/app";
import { getModuleConfig, type FieldConfig, type ModuleKey } from "./module-config";
import { moduleFormProjection } from "./read-projections";
import { LocationGuidance } from "./operator-tools";
import { FormDraftRecovery, useFormDraft } from "@/components/forms/form-draft-recovery";
import { draftDefinition, isDraftModule, type DraftValue } from "@/lib/forms/form-draft";
import { canUseOperatorCommand } from "@/lib/operations/operator-workflows";
import { PageHeader } from "@/components/layout/page-header";
import { RepeatPreviousPicker, type RepeatSource } from "@/components/forms/repeat-previous-picker";
import { DieServiceNote } from "@/components/modules/improvement/die-service-note";
import { DieCustodyNote } from "@/components/modules/execution/die-custody-note";
import { InTaskVendor } from "@/components/modules/vendors/in-task-vendor";
import { InTaskCustomer } from "@/components/modules/customers/in-task-customer";
import { repeatFamilyFor, repeatLineageFields } from "@/lib/forms/repeat-previous";
import { RecordIdentityStrip } from "@/components/forms/record-identity-strip";
import { FormActionBar } from "@/components/forms/form-action-bar";
import { displayValue, getPath, titleValue } from "./value";
import { FormIssueSummary } from "@/components/forms/form-issue-summary";
import { FormLeaveGuard } from "@/components/forms/form-leave-guard";
import { RecordField } from "@/components/forms/record-field";
import { PlanningQuantityEntry } from "@/components/forms/planning-quantity-entry";
import { applyFieldSuggestions, focusFormField, formFieldId, formIssues, formSection, formValidationValues, markFieldOverride, stageRequirementIssues, type FieldProvenance, type FormIssue } from "@/lib/ui/form-workflow";
import type { PlanningQuantityBasis } from "@/lib/calculations/planning-quantity";
import { applyVisibleDefaults, personalDefaultKey, personalDefaultKeys, systemDateDefaults } from "@/lib/forms/visible-defaults";
import { saveOperationalRecordAction } from "@/lib/actions/operational-records";


export function RecordFormClient({ moduleKey, context, recordId, sourceOrderId, inspectionStockBatch }: { moduleKey: ModuleKey; context: SessionContext; recordId?: string; sourceOrderId?: string | null; inspectionStockBatch?: InspectionStockBatch }) {
  const prefillOrderId = !recordId && moduleKey === "production" && sourceOrderId && uuidPattern.test(sourceOrderId) ? sourceOrderId : null;
  return <RecordFormWorkspace key={`${context.companyId}:${context.userId}:${context.role}:${moduleKey}:${recordId ?? "new"}:${prefillOrderId ?? inspectionStockBatch?.id ?? ""}`} moduleKey={moduleKey} context={context} recordId={recordId} prefillOrderId={prefillOrderId} inspectionStockBatch={inspectionStockBatch} />;
}

function RecordFormWorkspace({ moduleKey, context, recordId, prefillOrderId, inspectionStockBatch }: { moduleKey: ModuleKey; context: SessionContext; recordId?: string; prefillOrderId?: string | null; inspectionStockBatch?: InspectionStockBatch }) {
  const config = getModuleConfig(moduleKey);
  const router = useRouter();
  const supabase = useMemo(() => createClient(), []);
  const { control, getValues, reset, formState: { isDirty } } = useForm<Record<string, any>>({ defaultValues: initialFormValues(config) });
  const form = useWatch({ control });
  const setForm = useCallback((update: Record<string, any> | ((previous: Record<string, any>) => Record<string, any>)) => {
    reset(typeof update === "function" ? update(getValues()) : update, { keepDefaultValues: true });
  }, [getValues, reset]);
  const { lookups, setLookups, lookupSearching, lookupErrors, fetchLookupOptions, searchLookup } = useRecordLookups({ supabase, companyId: context.companyId, moduleKey, form });
  const [savedIdentity, setSavedIdentity] = useState<Record<string, any> | null>(null);
  const [productionOrderItems, setProductionOrderItems] = useState<ProductionOrderItem[]>([]);
  const [productionAutofillSummary, setProductionAutofillSummary] = useState<string | null>(null);
  const [productionAutofillLoading, setProductionAutofillLoading] = useState(false);
  const [packagingAutofillSummary, setPackagingAutofillSummary] = useState<string | null>(null);
  const [packagingSourceLocked, setPackagingSourceLocked] = useState(false);
  const packagingAutofillRequest = useRef(0);
  const auditedSaveRequestId = useRef<string | null>(null);
  const billets = useProductionBillets({ enabled: moduleKey === "production", supabase, companyId: context.companyId, recordId, form, lookups });
  const materials = usePackagingMaterials({ enabled: moduleKey === "packaging", supabase, companyId: context.companyId, recordId });
  const chemistry = useHeatChemistry({ enabled: moduleKey === "foundry", form, setForm });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saveOutcomeUncertain, setSaveOutcomeUncertain] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const editing = Boolean(recordId);
  const submitInFlight = useRef(false);
  const formElement = useRef<HTMLFormElement>(null);
  const fieldScope = useId();
  const [issues, setIssues] = useState<FormIssue[]>([]);
  const validationAttempted = useRef(false);
  const [operationMessage, setOperationMessage] = useState("");
  // NOV-008: pre-filled dates are labelled suggestions, not silent values.
  const [provenance, setProvenance] = useState<Record<string, FieldProvenance>>(() => recordId ? {} : applyVisibleDefaults({}, {}, "system",
    systemDateDefaults(config.fields ?? [], config.defaultValues ?? {}, getBusinessDateBoundaries().today), { id: "system:date", label: "today's business date (IST)" }, new Date().toISOString()).provenance);
  const [personalDefaults, setPersonalDefaults] = useState<Record<string, string>>({});
  const [defaultMessage, setDefaultMessage] = useState<Record<string, string>>({});
  const provenanceRef = useRef(provenance);
  const [quantityBasis, setQuantityBasis] = useState<PlanningQuantityBasis | null>(null);
  // NOV-009: the record this new one was started from, with the values copied from it.
  const repeatFamily = !recordId && moduleKey !== "dispatches" ? repeatFamilyFor(moduleKey) : null;
  const [repeatSource, setRepeatSource] = useState<RepeatSource | null>(null);
  const productionAutofillRequest = useRef(0);
  // NOV-013: new records in selected operational forms keep a device draft of typed entries.
  const formDraftDefinition = useMemo(() => !recordId && isDraftModule(moduleKey) ? draftDefinition(`record_${moduleKey}`, (config.fields ?? []).map((field) => field.name)) : null, [moduleKey, recordId, config.fields]);
  const formDraft = useFormDraft(formDraftDefinition, { companyId: context.companyId, userId: context.userId }, loading || error ? null : form, restoreDraft);

  useEffect(() => () => { productionAutofillRequest.current++; }, []);
  useEffect(() => {
    if (!validationAttempted.current || !config.schema) return;
    const parsed = config.schema.safeParse(formValidationValues(moduleKey, form));
    setIssues(parsed.success ? stageRequirementIssues(moduleKey, form, selectedProfile(form), config.fields ?? []) : formIssues(parsed.error.issues, config.fields ?? []));
  }, [form, config.schema, config.fields, moduleKey, lookups]);

  function selectedProfile(values: Record<string, any>) {
    return lookups.profile_id?.find((option) => option.value === values.profile_id) ?? null;
  }

  function setFieldProvenance(next: Record<string, FieldProvenance>) {
    provenanceRef.current = next;
    setProvenance(next);
  }

  function applySuggestions(suggestions: Record<string, unknown>, source: { id: string; label: string; revision?: string }) {
    const previous = provenanceRef.current;
    const refreshedAt = new Date().toISOString();
    setFieldProvenance(applyFieldSuggestions({}, previous, suggestions, source, refreshedAt).provenance);
    setForm((current) => applyFieldSuggestions(current, previous, suggestions, source, refreshedAt).values);
    setQuantityBasis(null);
  }

  function applyRepeat(source: RepeatSource) {
    const suggestions = { ...source.draft.values, ...source.draft.refreshed };
    applySuggestions(suggestions, { id: `repeat:${source.id}`, label: `${source.label} (previous ${source.family === "production_jobs" ? "job" : "receipt"})` });
    setRepeatSource(source);
    const next = { ...form, ...suggestions };
    // Copied selections are re-read by exact id so their labels show even outside the first lookup page.
    for (const field of (config.fields ?? []).filter((item) => item.lookup && item.name in source.draft.values)) searchLookup(field, "", next);
  }

  // The lineage link is a record of where values came from; a failure never undoes the saved record.
  async function recordRepeatLineage(targetId: string, finalValues: Record<string, unknown>) {
    if (!repeatSource) return;
    const fields = repeatLineageFields(repeatSource.family, repeatSource.draft.copied, finalValues, repeatSource.draft.values);
    if (!fields.length) return;
    const { error: linkError } = await supabase.rpc("record_repeat_link" as any, { p_resource: repeatSource.family, p_source: repeatSource.id, p_target: targetId, p_fields: fields } as any);
    if (linkError) toast.message("Saved. The link to the previous record could not be recorded.");
  }

  // NOV-010: a master created or matched in the dialog is added to this field's choices and selected;
  // every other entry in the form stays as typed.
  function selectCreatedMaster(field: FieldConfig, row: Record<string, any>) {
    const option = toLookupOptions([row], field.lookup!.labelFields)[0];
    if (!option) return;
    setLookups((current) => ({ ...current, [field.name]: [option, ...(current[field.name] ?? []).filter((item) => item.value !== option.value)] }));
    handleFieldChange(field, option.value);
  }

  function showSaveFailure(message: string) {
    setOperationMessage(message);
    toast.error(message);
  }

  useEffect(() => () => { packagingAutofillRequest.current++; }, [context.companyId, moduleKey, recordId]);

  async function loadForm() {
    setLoading(true);
    setError(null);
    let loadedForm = initialFormValues(config);
    if (recordId) {
      const { data: record, error: recordError } = await supabase.from((config.readTable ?? config.table) as any)
        .select(moduleFormProjection(config)).eq("id", recordId).eq("company_id", context.companyId).single();
      if (recordError) throw recordError;
      const data = record as Record<string, any>;
      setSavedIdentity(data);
      loadedForm = normalizeRow(data, config.defaultValues ?? {});
      if (moduleKey === "quality" && data.inspection_date) {
        loadedForm.inspection_date = getBusinessDateBoundaries(new Date(data.inspection_date)).today;
      }
      if (moduleKey === "packaging") setPackagingSourceLocked(Boolean(data.finishing_job_id));
      reset(loadedForm);
    } else if (prefillOrderId) {
      // Read the selected order by exact ID so its label is available even outside the first lookup page.
      loadedForm = { ...loadedForm, order_id: prefillOrderId };
    } else if (inspectionStockBatch) {
      loadedForm = { ...loadedForm, ...inspectionStockValues(inspectionStockBatch) };
      reset(loadedForm);
    }

    const lookupFields = (config.fields ?? []).filter((field) => field.lookup && (field.name !== "profile_stock_batch_id" || context.role !== "production_manager"));
    const lookupEntries = await Promise.all(lookupFields.map(async (field) => [
      field.name,
      await fetchLookupOptions(field, "", String(loadedForm[field.name] ?? ""), loadedForm)
    ] as const));
    setLookups(Object.fromEntries(lookupEntries));
    // Personal defaults are a convenience; an unavailable defaults read never blocks the form.
    if (!recordId) await loadPersonalDefaults(loadedForm).catch(() => undefined);
    // A next-action link carries the source order; autofill rereads it under the user's company scope.
    if (prefillOrderId) await loadProductionOrderAutofill(prefillOrderId);
  }

  // NOV-008: personal defaults fill only empty fields and never displace a source value or an override.
  async function loadPersonalDefaults(loadedForm: Record<string, any>) {
    const keys = personalDefaultKeys(moduleKey).filter((key) => (config.fields ?? []).some((field) => personalDefaultKey(moduleKey, field.name) === key));
    if (!keys.length) return;
    const { data, error: defaultsError } = await supabase.rpc("form_defaults_command" as any, { p_command: "load", p_payload: { form_keys: keys } } as any);
    if (defaultsError || !data || typeof data !== "object") return;
    const saved = data as Record<string, string>;
    const byField: Record<string, string> = Object.fromEntries((config.fields ?? []).flatMap((field) => { const key = personalDefaultKey(moduleKey, field.name); return key && saved[key] ? [[field.name, saved[key]]] : []; }));
    setPersonalDefaults(byField);
    let values: Record<string, any> = loadedForm; let next = provenanceRef.current;
    const refreshedAt = new Date().toISOString();
    for (const [name, value] of Object.entries(byField)) {
      const applied = applyVisibleDefaults(values, next, "personal", { [name]: value }, { id: `personal:${name}`, label: name === "machine_id" ? "press" : name === "shift" ? "shift" : "transporter" }, refreshedAt);
      values = applied.values; next = applied.provenance;
    }
    const changed = Object.keys(byField).filter((name) => next[name] !== provenanceRef.current[name]);
    if (!changed.length) return;
    setFieldProvenance(next);
    setForm((current) => ({ ...current, ...Object.fromEntries(changed.map((name) => [name, values[name]])) }));
    const machine = (config.fields ?? []).find((field) => field.name === "machine_id" && field.lookup);
    if (machine && changed.includes("machine_id")) {
      const options = await fetchLookupOptions(machine, "", String(values.machine_id), values);
      setLookups((current) => ({ ...current, machine_id: options }));
    }
  }

  async function rememberDefault(field: FieldConfig, value: unknown) {
    const key = personalDefaultKey(moduleKey, field.name);
    if (!key) return;
    const text = String(value ?? "").trim();
    const { error: saveError } = await supabase.rpc("form_defaults_command" as any, (text ? { p_command: "set", p_payload: { form_key: key, value: text } } : { p_command: "clear", p_payload: { form_key: key } }) as any);
    if (saveError) { setDefaultMessage((current) => ({ ...current, [field.name]: saveError.message?.startsWith("NOV: ") ? saveError.message.slice(5) : "Your default could not be saved. Retry." })); return; }
    setPersonalDefaults((current) => { const next = { ...current }; if (text) next[field.name] = text; else delete next[field.name]; return next; });
    setDefaultMessage((current) => ({ ...current, [field.name]: text ? `Saved as your usual ${field.label.toLowerCase()} for new records.` : `Your usual ${field.label.toLowerCase()} is cleared.` }));
  }

  function restoreDraft(payload: Record<string, DraftValue>) {
    const restored = { ...initialFormValues(config), ...payload };
    setFieldProvenance({}); setQuantityBasis(null); setForm(restored);
    const lookupFields = (config.fields ?? []).filter((field) => field.lookup);
    // Restored selections are re-read under the current company scope; the server rechecks on save.
    void Promise.all(lookupFields.map(async (field) => [field.name, await fetchLookupOptions(field, "", String(restored[field.name] ?? ""), restored)] as const))
      .then((entries) => setLookups(Object.fromEntries(entries)))
      .catch(() => setOperationMessage("Some restored selections could not be rechecked. Reselect them before saving."));
  }

  async function reloadForm() {
    await loadForm().catch((err) => {
      const message = getErrorMessage(err, `Could not load ${config.title.toLowerCase()} form`);
      setError(message);
      toast.error(message);
    }).finally(() => setLoading(false));
  }

  useEffect(() => {
    void reloadForm();
  }, [moduleKey, recordId]);

  function update(field: string, value: string | boolean) {
    setForm((current) => ({ ...current, [field]: value }));
  }

  function applyProductionItemAutofill(items: ProductionOrderItem[], profileId?: string | null, sourceLineId?: string | null, source?: ProductionLineSource) {
    const item = pickProductionLine(items, profileId, sourceLineId);
    if (!item?.profile_id) {
      setProductionAutofillSummary("No quote or direct-order production profile was found. Select profile, die, and planned kg manually.");
      return;
    }
    const { dieId, suggestions } = productionLineSuggestion(item, lookups, form, source);
    applySuggestions(suggestions, { id: `${source?.id ?? form.order_id}:${item.id ?? "direct"}`, label: source?.label ?? lookups.order_id?.find((entry) => entry.value === form.order_id)?.label ?? "Selected order line", revision: source?.revision });
    setProductionAutofillSummary(dieId ? summarizeProductionItem({ ...item, die_id: dieId }, items.length, lookups) : item.die_id
      ? "The assigned die is unavailable for this profile. Review its current status, then select an active or approved die before scheduling production."
      : "Select an active or approved die for this profile before scheduling production.");
    const dieField = config.fields?.find((field) => field.name === "die_id");
    if (dieField) searchLookup(dieField, "", { ...form, profile_id: item.profile_id, die_id: dieId ?? "" });
  }

  async function loadProductionOrderAutofill(orderId: string) {
    const request = ++productionAutofillRequest.current;
    const changed = orderId !== form.order_id;
    if (changed) {
      setFieldProvenance({}); setQuantityBasis(null); setProductionOrderItems([]);
      billets.clear();
      setForm((current) => ({ ...current, order_id: orderId, source_line_id: "", profile_id: "", die_id: "", planned_quantity_kg: 0, pieces: 0, required_billet_count: 0, length_per_piece_m: "", remarks: "" }));
    }
    if (!orderId) {
      setProductionAutofillLoading(false);
      setProductionOrderItems([]);
      setProductionAutofillSummary(null);
      setForm((current) => ({ ...current, order_id: "", source_line_id: "", profile_id: "", die_id: "", planned_quantity_kg: 0, remarks: "" }));
      return;
    }

    setProductionAutofillLoading(true);
    try {
      const { order, items, linkedBilletCount } = await readProductionSource(supabase, context.companyId, orderId);
      if (request !== productionAutofillRequest.current) return;
      const requiredBilletCount = Number(order?.billets_required ?? 0);

      setProductionOrderItems(items);
      setForm((current) => ({
        ...current,
        order_id: orderId
      }));
      applyProductionItemAutofill(items, null, changed ? null : form.source_line_id, { id: orderId, label: order.order_number || "Selected order", revision: order.updated_at ?? undefined, requiredBillets: requiredBilletCount, remarks: order.production_notes ? `Order production notes: ${order.production_notes}` : order.notes ? `Order notes: ${order.notes}` : ["urgent", "high"].includes(order.priority) ? `Priority order: ${order.priority}` : "" });
      setProductionAutofillSummary((current) => `${current ?? "Auto-filled production details."}${productionSourceNotes(order, linkedBilletCount)}`);
    } catch (err) {
      if (request !== productionAutofillRequest.current) return;
      const message = getErrorMessage(err, "Could not auto-fill production details from the selected order");
      setProductionAutofillSummary(message);
      toast.error(message);
    } finally {
      if (request === productionAutofillRequest.current) setProductionAutofillLoading(false);
    }
  }

  async function loadPackagingOrderAutofill(orderId: string) {
    const request = ++packagingAutofillRequest.current;
    setForm((current) => ({...current, order_id: orderId, production_job_id: "", finishing_job_id: "", pieces: 0, profile_weight_kg: 0, profile_length_m: 0}));
    if (!orderId) {
      setPackagingAutofillSummary(null);
      setForm((current) => ({ ...current, order_id: "", production_job_id: "", finishing_job_id: "", pieces: 0, profile_weight_kg: 0, profile_length_m: 0 }));
      return;
    }

    let result;
    try {
      result = await supabase
      .from("production_jobs")
      .select("id, job_number, pieces, actual_pieces, actual_meters, actual_quantity_kg, planned_quantity_kg, length_per_piece_m, status, finishing_type")
      .eq("company_id", context.companyId)
      .eq("order_id", orderId)
      .eq("status", "completed")
      .order("updated_at", { ascending: false })
        .limit(1);
    } catch (readError) {
      if (packagingAutofillRequest.current !== request) return;
      const message = getErrorMessage(readError, "Could not load completed production for packaging");
      setPackagingAutofillSummary(message);
      toast.error(message);
      return;
    }
    if (packagingAutofillRequest.current !== request) return;
    const {data: jobs, error: jobsError} = result;
    if (jobsError) {
      const message = getErrorMessage(jobsError, "Could not load completed production job for packaging");
      setPackagingAutofillSummary(message);
      toast.error(message);
      return;
    }
    const job = jobs?.[0] as any;
    if (!job) {
      setPackagingAutofillSummary("No completed production job found for this order. Complete production before packaging.");
      return;
    }
    setLookups((current) => ({...current, production_job_id: toLookupOptions([job, ...(current.production_job_id ?? [])], ["job_number"])}));
    if (String(job.finishing_type ?? "mill_finish") !== "mill_finish") {
      setForm((current) => ({...current, order_id: orderId, production_job_id: job.id, finishing_job_id: "", pieces: 0, profile_weight_kg: 0, profile_length_m: 0}));
      const finishingField = config.fields?.find((candidate) => candidate.name === "finishing_job_id");
      if (finishingField) searchLookup(finishingField, "", {...form, order_id: orderId, production_job_id: job.id, finishing_job_id: ""});
      setPackagingAutofillSummary(`Selected completed job ${job.job_number}. Choose its accepted finishing receipt or open the queued package.`);
      return;
    }
    const pieces = Number(job.pieces ?? 0);
    const weight = Number(job.actual_quantity_kg ?? job.planned_quantity_kg ?? 0);
    const lengthM = Number(job.length_per_piece_m ?? 0) * pieces;
    setForm((current) => ({ ...current, order_id: orderId, production_job_id: job.id, finishing_job_id: "", pieces, profile_weight_kg: weight, profile_length_m: lengthM }));
    setPackagingAutofillSummary(`Auto-filled completed job ${job.job_number}: ${pieces.toLocaleString("en-IN")} pcs, ${weight.toLocaleString("en-IN")} kg, ${lengthM.toLocaleString("en-IN")} m profile length.`);
  }

  function handleFieldChange(field: FieldConfig, value: string | boolean) {
    setFieldProvenance(markFieldOverride(provenanceRef.current, field.name, value));
    if (["pieces", "length_per_piece_m", "planned_quantity_kg", "profile_id", "order_id"].includes(field.name)) setQuantityBasis(null);
    if (moduleKey === "production" && field.name === "order_id" && typeof value === "string") {
      void loadProductionOrderAutofill(value);
      return;
    }
    if (moduleKey === "production" && field.name === "profile_id" && typeof value === "string") {
      update(field.name, value);
      const dieField = config.fields?.find((candidate) => candidate.name === "die_id");
      if (dieField) searchLookup(dieField, "", { ...form, profile_id: value, die_id: "" });
      if (productionOrderItems.length) applyProductionItemAutofill(productionOrderItems, value);
      return;
    }
    const change = typeof value === "string" ? linkedFieldChange(moduleKey, field.name, value, form, lookups) : null;
    if (change) {
      setForm((current) => ({ ...current, ...change.patch(current) }));
      const next = change.search ? config.fields?.find((candidate) => candidate.name === change.search!.field) : undefined;
      if (next) searchLookup(next, "", { ...form, ...change.search!.values });
      return;
    }
    if (moduleKey === "foundry" && field.name === "alloy" && typeof value === "string") {
      chemistry.apply(value, true);
      return;
    }
    if (moduleKey === "packaging" && field.name === "order_id" && typeof value === "string") {
      void loadPackagingOrderAutofill(value);
      return;
    }
    if (moduleKey === "packaging" && field.name === "production_job_id" && typeof value === "string") {
      packagingAutofillRequest.current++;
      const job = lookups.production_job_id?.find((option) => option.value === value && option.order_id === form.order_id);
      const millFinish = job && String(job.finishing_type ?? "mill_finish") === "mill_finish";
      setForm((current) => ({...current, production_job_id: job?.value ?? "", finishing_job_id: "", pieces: millFinish ? job.actual_pieces || job.pieces || 0 : 0,
        profile_weight_kg: millFinish ? job.actual_quantity_kg ?? 0 : 0,
        profile_length_m: millFinish ? job.actual_meters || Number(job.length_per_piece_m ?? 0) * Number(job.actual_pieces || job.pieces || 0) : 0}));
      setPackagingAutofillSummary(job ? "Production source changed. Verify its accepted receipt and packing quantities." : null);
      const finishingField = config.fields?.find((candidate) => candidate.name === "finishing_job_id");
      if (finishingField) searchLookup(finishingField, "", {...form, production_job_id: value, finishing_job_id: ""});
      return;
    }
    if (moduleKey === "packaging" && field.name === "finishing_job_id" && typeof value === "string") {
      if (form.finishing_job_id === value) return;
      const receipt = lookups.finishing_job_id?.find((option) => option.value === value && option.order_id === form.order_id
        && isAcceptedFinishingReceiptForJob(option, String(form.production_job_id ?? "")));
      setForm((current) => ({...current, finishing_job_id: receipt?.value ?? "", profile_weight_kg: receipt?.output_weight_kg ?? 0}));
      return;
    }
    update(field.name, value);
  }

  async function submit(confirmDuplicate = false) {
    if (!config.schema) return;
    setOperationMessage("");
    validationAttempted.current = true;
    let formForSubmit = form;
    if (moduleKey === "foundry") {
      formForSubmit = applyFoundryMix({ ...form, charge_basis: editing ? form.charge_basis ?? "legacy" : "weighed" });
    }
    if (moduleKey === "quality") {
      formForSubmit = { ...form, inspector_name: context.fullName || "Signed-in inspector" };
    }
    const parsed = config.schema.safeParse(formValidationValues(moduleKey, formForSubmit));
    if (!parsed.success) {
      const nextIssues = formIssues(parsed.error.issues, config.fields ?? []);
      setIssues(nextIssues);
      requestAnimationFrame(() => focusFormField(formElement.current, formFieldId(fieldScope, nextIssues[0]?.path.split(".")[0] ?? "")));
      const messages = moduleKey === "foundry"
        ? [...new Set(parsed.error.issues.map((issue) => issue.message))].join(" ")
        : parsed.error.issues[0]?.message;
      return toast.error(messages ?? "Please check the form");
    }
    const stageIssues = stageRequirementIssues(moduleKey, formForSubmit, selectedProfile(formForSubmit), config.fields ?? []);
    if (stageIssues.length) {
      setIssues(stageIssues);
      requestAnimationFrame(() => focusFormField(formElement.current, formFieldId(fieldScope, stageIssues[0].path)));
      return toast.error(stageIssues[0].message);
    }
    setIssues([]);
    setSaving(true);
    const sanitized = Object.fromEntries(Object.entries(parsed.data as Record<string, unknown>).map(([key, value]) => [key, value === "" ? null : value]));
    if (moduleKey === "foundry" && sanitized.scrap_id && !Number(sanitized.scrap_aluminium_kg ?? 0)) {
      setSaving(false);
      return showSaveFailure("Calculated scrap kg is zero. Increase scrap percentage or clear the selected scrap batch.");
    }
    if (moduleKey === "foundry" && sanitized.external_source_id && !Number(sanitized.external_aluminium_kg ?? 0)) {
      setSaving(false);
      return showSaveFailure("Calculated external aluminium kg is zero. Increase external aluminium percentage or clear the selected source.");
    }
    if (moduleKey === "production") {
      if (!sanitized.die_id) {
        setSaving(false);
        return showSaveFailure("Select an active or approved die for this order/profile before scheduling production.");
      }
      const required = Number(sanitized.required_billet_count || 0);
      if (required > 0 && billets.selected.size === 0) {
        setSaving(false);
        return showSaveFailure("Select at least one allocated billet for this production job. Partial production is allowed when billet supply is tight.");
      }
    }
    if (moduleKey === "profiles" && !sanitized.standard_length_m) {
      setSaving(false);
      return showSaveFailure("Profile standard length is missing. Add stock length before using this profile for BOM, cutting list, or inventory planning.");
    }
    if (config.uniqueField && sanitized[config.uniqueField]) {
      let duplicateRequest = supabase
        .from(config.table as any)
        .select("id", { count: "exact", head: true })
        .eq("company_id", context.companyId)
        .eq(config.uniqueField, sanitized[config.uniqueField] as any);
      if (editing && recordId) duplicateRequest = duplicateRequest.neq("id", recordId);
      const duplicate = await duplicateRequest;
      if (duplicate.error) {
        setSaving(false);
        return showSaveFailure(getErrorMessage(duplicate.error, `Could not validate ${config.uniqueLabel ?? config.uniqueField}`));
      }
      if ((duplicate.count ?? 0) > 0) {
        setSaving(false);
        return showSaveFailure(`${config.uniqueLabel ?? config.uniqueField} already exists for this company. Use a unique code/number to avoid traceability issues.`);
      }
    }
    if (moduleKey === "production") {
      const result = await saveProductionJobAction({
        ...sanitized,
        editing_id: editing ? recordId : null,
        selected_billet_ids: Array.from(billets.selected),
        ...(quantityBasis ? { quantity_basis: quantityBasis } : {})
      } as any);
      setSaving(false);
      if (!result.success || !result.jobId) return showSaveFailure(result.success ? "Could not save production job" : result.error);
      if (!editing) await recordRepeatLineage(result.jobId, sanitized);
      toast.success(editing ? `${config.title} updated` : `${config.title} saved`);
      router.push(`${config.basePath}/${result.jobId}`);
      router.refresh();
      return;
    }
    if (moduleKey === "dispatches") {
      const result = await saveDispatchAction({
        ...sanitized,
        editing_id: editing ? recordId : null,
        ...(confirmDuplicate ? { confirm_duplicate: { confirmed: true } } : {})
      } as any);
      setSaving(false);
      if (hasDuplicates(result)) return warnDuplicates(result.duplicates, () => void submit(true), href => router.push(href));
      if (!result.success || !result.dispatchId) return showSaveFailure(result.success ? "Could not save dispatch" : result.error);
      if (result.held) toast.warning(FINANCE_HELD_MESSAGE); else toast.success(editing ? `${config.title} updated` : `${config.title} saved`);
      router.push(result.held ? `/dispatches/clearance/${result.dispatchId}` : `${config.basePath}/${result.dispatchId}`);
      router.refresh();
      return;
    }
    if (moduleKey === "packaging") {
      const result = await savePackagingJobAction({
        ...sanitized,
        editing_id: editing ? recordId : null,
        materials: materials.selected.map((material) => ({
          material_id: material.material_id,
          quantity_required: Number(material.quantity_required)
        }))
      } as any);
      setSaving(false);
      if (!result.success) return showSaveFailure(result.error);
      await formDraft.confirmed();
      toast.success(editing ? `${config.title} updated` : `${config.title} saved`);
      router.push(`${config.basePath}/${result.jobId}`);
      router.refresh();
      return;
    }
    if (moduleKey === "orders") {
      const result = await saveOrderAction({ ...sanitized, editing_id: editing ? recordId : null, ...(confirmDuplicate ? { confirm_duplicate: { confirmed: true } } : {}) } as any);
      setSaving(false);
      if (hasDuplicates(result)) return warnDuplicates(result.duplicates, () => void submit(true), href => router.push(href));
      if (!result.success) return showSaveFailure(result.error);
      toast.success(editing ? "Order updated" : "Order saved");
      router.push(`/orders/${result.orderId}`);
      router.refresh();
      return;
    }
    if (moduleKey === "foundry") {
      auditedSaveRequestId.current ??= crypto.randomUUID();
      const result = await saveFoundryBatchAction({ ...sanitized, editing_id: editing ? recordId : null,
        request_id: auditedSaveRequestId.current, expected_updated_at: savedIdentity?.updated_at });
      setSaving(false);
      if (!result.success) return showSaveFailure(result.error);
      toast.success(editing ? `${config.title} updated` : `${config.title} saved`);
      router.push(`${config.basePath}/${result.batchId}`);
      router.refresh();
      return;
    }
    const observedStock = moduleKey === "packaging_materials" && editing && savedIdentity?.current_stock != null
      ? Number(savedIdentity.current_stock)
      : undefined;
    const auditedSave = moduleKey === "quality" || moduleKey === "foundry_external_sources" || moduleKey === "foundry_scrap" || moduleKey === "outsourced_billets";
    if (auditedSave) auditedSaveRequestId.current ??= crypto.randomUUID();
    const result = await saveOperationalRecordAction({ module: moduleKey, recordId, record: parsed.data, observedStock,
      ...(auditedSave ? { requestId: auditedSaveRequestId.current ?? undefined, expectedUpdatedAt: savedIdentity?.updated_at } : {}) });
    setSaving(false);
    if (!result.success) return showSaveFailure(result.error);
    if (!editing) await recordRepeatLineage(result.data.id, sanitized);
    await formDraft.confirmed();
    toast.success(editing ? `${config.title} updated` : `${config.title} saved`);
    router.push(`${config.basePath}/${result.data.id}`);
    router.refresh();
  }

  async function submitOnce() {
    if (submitInFlight.current || saveOutcomeUncertain || productionAutofillLoading) return;
    submitInFlight.current = true;
    try { await submit(); }
    catch { setSaveOutcomeUncertain(true); showSaveFailure("The save outcome could not be confirmed. Check the record before submitting again."); }
    finally { submitInFlight.current = false; setSaving(false); }
  }

  function renderField(field: FieldConfig) {
    if (moduleKey === "quality") {
      if (field.name === "profile_stock_batch_id" && context.role === "production_manager") return null;
      if (form.profile_stock_batch_id && ["production_job_id", "finishing_job_id", "batch_number"].includes(field.name)) return null;
      if (field.name === "profile_stock_batch_id" && (editing || inspectionStockBatch)) {
        if (!form.profile_stock_batch_id) return null;
        field = { ...field, readOnly: true };
      }
    }
    const value = form[field.name] ?? "";
    const id = formFieldId(fieldScope, field.name);
    const issue = issues.find((entry) => entry.path.split(".")[0] === field.name);
    const source = provenance[field.name];
    const options: LookupOption[] = field.lookup ? lookups[field.name] ?? [] : field.options ?? [];
    const productionDieField = (moduleKey === "production" && field.name === "die_id") || (moduleKey === "orders" && field.name === "production_die_id");
    const dieProfileId = moduleKey === "production" ? form.profile_id : form.production_profile_id;
    const receiptField = ["quality", "packaging"].includes(moduleKey) && field.name === "finishing_job_id";
    const receiptReadOnly = moduleKey === "packaging" && packagingSourceLocked && ["order_id", "production_job_id", "finishing_job_id"].includes(field.name);
    const fieldOptions = moduleKey === "foundry" && !editing && field.name === "status"
      ? options.filter((option) => option.value === "planned")
      : productionDieField
      ? options.filter((option) => isUsableProductionDieForProfile(option, dieProfileId) || (field.readOnly && option.value === value))
        .map((option) => field.readOnly && !isUsableProductionDieForProfile(option, dieProfileId)
          ? { ...option, label: `${option.label} (Unavailable for production)` } : option)
      : receiptField
        ? options.filter((option) => isAcceptedFinishingReceiptForJob(option, String(form.production_job_id ?? ""))
          && (moduleKey !== "packaging" || option.order_id === form.order_id))
        : moduleKey === "packaging" && field.name === "production_job_id"
          ? options.filter((option) => option.order_id === form.order_id)
        : options;
    return (
      <RecordField key={field.name} field={field} id={id} value={value} onChange={next => handleFieldChange(field, next)}
        describedBy={source ? `${id}-source` : undefined} error={issue?.message} disabled={receiptReadOnly}
        select={{ options: fieldOptions, onSearchChange: field.lookup ? query => searchLookup(field, query) : undefined,
          searching: Boolean(field.lookup && lookupSearching[field.name]), error: lookupErrors[field.name], onRetry: field.lookup ? () => searchLookup(field, "") : undefined, scanAccept: field.lookup ? scanTypesForField(field.name) : undefined }}
        pincode={{ state: String(form.state ?? ""), city: String(form.city ?? ""), onState: next => update("state", next), onCity: next => update("city", next) }}>
        {moduleKey === "production" && field.name === "die_id" && value ? <DieServiceHint dieId={String(value)} /> : null}
        {source ? <FieldSourceNote id={`${id}-source`} source={source} label={field.label} onRestore={() => { update(field.name, source.suggested as string); setFieldProvenance(markFieldOverride(provenanceRef.current, field.name, source.suggested)); setQuantityBasis(null); }} /> : null}
        {!editing && personalDefaultKey(moduleKey, field.name) ? <PersonalDefaultControls value={value} saved={personalDefaults[field.name]} message={defaultMessage[field.name]} onSave={(next) => void rememberDefault(field, next)} /> : null}
        {productionDieField && value ? <DieServiceNote dieId={String(value)} role={context.role} /> : null}
        {productionDieField && value ? <DieCustodyNote dieId={String(value)} role={context.role} /> : null}
        {field.lookup && !field.readOnly && field.lookup.table === "vendors" ? <InTaskVendor context={context} taskLabel={config.title.toLowerCase()} onSelected={(vendor) => selectCreatedMaster(field, vendor)} /> : null}
        {field.lookup && !field.readOnly && field.lookup.table === "customers" ? <InTaskCustomer context={context} taskLabel={config.title.toLowerCase()} onSelected={(customer) => selectCreatedMaster(field, customer)} /> : null}
        {receiptField ? <p className="text-xs font-semibold text-slate-500">Select accepted output from one final receipt. Its rejected remainder stays separate.</p> : null}
        {receiptField && receiptReadOnly && value ? <p className="break-words text-xs font-semibold text-slate-700">Recorded receipt: {fieldOptions.find((option) => option.value === value)?.label ?? "Receipt details unavailable. Refresh before completing packaging."}</p> : null}
      </RecordField>
    );
  }

  if (loading) return <LoadingState title={`Loading ${config.title.toLowerCase()} form`} description="Preparing clean data-entry fields." />;
  if (error) return <ErrorState description={error} onRetry={() => void reloadForm()} />;

  const weighedHeat = moduleKey === "foundry" && (!editing || form.charge_basis === "weighed");
  const visibleFields = (config.fields ?? []).filter((field) => !weighedHeat ||
    !["scrap_id", "external_source_id", "scrap_percentage", "external_aluminium_percentage", "scrap_aluminium_kg", "external_aluminium_kg"].includes(field.name));
  const identityQuantity = config.card.meta.find((item) => item.type === "weight" || item.type === "number");
  const selectedPlanningLine = productionOrderItems.find((item) => item.id === form.source_line_id);
  const planningWeight = form.source_line_id ? selectedPlanningLine?.section_weight_kg_per_m : lookups.profile_id?.find((item) => item.value === form.profile_id)?.section_weight_kg_per_m;

  return (
    <form ref={formElement} noValidate onSubmit={(event) => { event.preventDefault(); void submitOnce(); }} className="operational-record-form space-y-6">
      <FormLeaveGuard dirty={isDirty} />
      <PageHeader title={editing ? `Edit ${singularTitle(config.title).toLowerCase()}` : config.primaryAction} description="Enter the facts for this record, then review your entries before saving." backHref={editing && recordId ? `${config.basePath}/${recordId}` : config.basePath} backLabel={`Back to ${config.title}`} />
      <RecordIdentityStrip kind={config.title} unsaved={!editing} number={savedIdentity ? titleValue(savedIdentity, config.card.titlePath) : undefined} context={savedIdentity && config.card.subtitlePath ? String(getPath(savedIdentity, config.card.subtitlePath) ?? "") : undefined} status={savedIdentity && config.card.badgePath ? String(getPath(savedIdentity, config.card.badgePath) ?? "") : undefined} quantity={savedIdentity && identityQuantity ? <span>Saved {identityQuantity.label}: {displayValue(savedIdentity, identityQuantity.path, identityQuantity.type)}</span> : undefined} />
      <Card>
        <CardHeader><h2 className="section-title">Record Details</h2></CardHeader>
        <CardContent>
          <FormDraftRecovery draft={formDraft} />
          {repeatFamily ? <div className="mb-4"><RepeatPreviousPicker family={repeatFamily} context={context} disabled={saving || loading} onApply={applyRepeat} /></div> : null}
          {repeatSource?.draft.warnings.length ? <ul role="status" aria-label="Check before saving" className="mb-4 space-y-1 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">{repeatSource.draft.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul> : null}
          <FormIssueSummary issues={issues} scope={fieldScope} container={formElement} />
          {operationMessage ? <p role="alert" className="mb-4 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">{operationMessage} Your entries are retained.</p> : null}
          {moduleKey === "quality" && form.profile_stock_batch_id ? <p className="mb-4 text-sm text-slate-700">Inspect the full on-hand weight. Saving a pending inspection or rework places this batch on hold. An approved result releases the batch.</p> : null}
          {moduleKey === "production" ? <PlanningQuantityEntry key={`${form.profile_id ?? "none"}:${form.source_line_id ?? "direct"}`} weightSourceLabel={form.source_line_id ? "Order-line technical reference" : "Current profile section weight for a direct-order planning estimate"} sourceLengthM={selectedPlanningLine?.length_per_piece_m} sectionWeight={planningWeight === null || planningWeight === undefined || planningWeight === "" || !Number.isFinite(Number(planningWeight)) || Number(planningWeight) <= 0 ? null : Number(planningWeight)} onApply={(basis, quantity) => {
            setForm((current) => ({ ...current, pieces: quantity.pieces, length_per_piece_m: quantity.lengthPerPieceM, planned_quantity_kg: quantity.theoreticalKg }));
            setQuantityBasis(basis);
            const next = { ...provenanceRef.current };
            for (const [name, suggested] of Object.entries({ pieces: quantity.pieces, length_per_piece_m: quantity.lengthPerPieceM, planned_quantity_kg: quantity.theoreticalKg })) next[name] = { kind: "calculated", sourceId: next[name]?.sourceId ?? String(form.profile_id), sourceLabel: `${basis.pieces} pieces x ${basis.length} ${basis.unit} x ${basis.sectionWeightKgPerM} kg/m (theoretical plan)`, refreshedAt: new Date().toISOString(), suggested, overridden: false };
            setFieldProvenance(next);
          }} /> : null}
          {moduleKey === "foundry" ? (
            <p className="mb-4 rounded-xl border border-orange/20 bg-orange/5 px-4 py-3 text-sm font-medium leading-6 text-slate-700">
              {weighedHeat
                ? "Save the heat plan, then review and post the measured lot weights on its charge sheet."
                : "Planned legacy batches reserve one source per mix component. Physical fields lock when processing starts."}
            </p>
          ) : null}
          <div className="grid gap-4 md:grid-cols-2">{visibleFields.filter((field) => formSection(moduleKey, field, form) === "essential").map(renderField)}</div>
          {(["observations", "optional"] as const).map((section) => {
            const fields = visibleFields.filter((field) => formSection(moduleKey, field, form) === section);
            return fields.length ? <details key={section} className="mt-4 rounded-xl border border-neutral-200 p-4"><summary className="min-h-11 cursor-pointer py-2 text-sm font-bold">{section === "observations" ? "Measurements and observations (optional while pending)" : "Optional details"}</summary><p className="mb-3 text-xs text-neutral-600">Entries stay in the form when this section is closed. All requirements for the selected status are checked on save.</p><div className="grid gap-4 md:grid-cols-2">{fields.map(renderField)}</div></details> : null;
          })}
          {moduleKey === "production" && (productionAutofillLoading || productionAutofillSummary) ? (
            <div className="mt-4 rounded-2xl border border-orange/20 bg-orange/5 px-4 py-3 text-sm font-semibold text-slate-700">
              {productionAutofillLoading ? "Loading order details for production autofill..." : productionAutofillSummary}
            </div>
          ) : null}
          {moduleKey === "production" && form.order_id ? <button type="button" disabled={productionAutofillLoading || saving} className="mt-3 min-h-11 rounded-xl border border-neutral-300 px-3 text-sm font-semibold" onClick={() => void loadProductionOrderAutofill(String(form.order_id))}>Refresh order suggestions (keep manual overrides)</button> : null}
          {moduleKey === "production" && productionOrderItems.some((item) => item.id) ? (
            <label className="mt-4 block space-y-1.5">
              <span className="form-label">Order line *</span>
              <select
                className="form-input"
                value={String(form.source_line_id ?? "")}
                onChange={(event) => applyProductionItemAutofill(productionOrderItems, null, event.target.value)}
              >
                <option value="">Select the exact order line</option>
                {productionOrderItems.filter((item) => item.id).map((item) => (
                  <option key={item.id!} value={item.id!}>
                    {[item.aluminium_profiles?.profile_code, item.item_description, `${Number(item.manufacturing_weight_kg ?? item.billing_weight_kg ?? item.total_weight_kg ?? 0).toLocaleString("en-IN")} kg`].filter(Boolean).join(" · ")}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {moduleKey === "production" ? (
            <ProductionBilletPicker billets={billets} plannedKg={form.planned_quantity_kg} recoveryPercent={form.extrusion_efficiency_percent} required={form.required_billet_count || 0} />
          ) : null}
          {moduleKey === "foundry" ? (
            <div className="mt-4 rounded-2xl border border-orange/20 bg-orange/5 px-4 py-3 text-sm font-semibold text-slate-700">
              Planned furnace charge: {Number(form.required_furnace_charge_kg ?? 0).toLocaleString("en-IN")} kg at {Number(form.furnace_efficiency_percent ?? 80).toLocaleString("en-IN")}% efficiency. Billet IDs follow Furnace-Date-Batch-Diameter-Billet Number.
            </div>
          ) : null}
          {moduleKey === "foundry" ? <BilletWeightEstimate lengthMm={form.billet_length_mm} diameterMm={form.billet_diameter_mm} densityKgPerM3={form.alloy_density_kg_m3} count={form.billet_count} alloy={String(form.alloy ?? "")} source={editing ? "Saved batch configuration with current draft changes" : "Current planned batch configuration"} /> : null}
          {moduleKey === "foundry" ? <HeatChemistryFields rows={chemistry.rows} source={form.alloy_composition_source}
            altered={Boolean(form.alloy_composition_altered)} error={chemistry.error} add={chemistry.add}
            update={chemistry.update} remove={chemistry.remove} /> : null}
          {moduleKey === "packaging" ? <PackagingMaterialFields rows={materials.selected} materials={materials.available}
            loading={materials.loading} error={materials.error} onRetry={materials.reload} onChange={materials.select} /> : null}
          {moduleKey === "packaging" && packagingAutofillSummary ? (
            <div className="mt-4 rounded-2xl border border-orange/20 bg-orange/5 px-4 py-3 text-sm font-semibold text-slate-700">{packagingAutofillSummary}</div>
          ) : null}
          {moduleKey === "packaging" && materials.selected.length === 0 ? (
            <div className="mt-4 rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm font-semibold text-slate-700">A queued job may have no materials. Add issued materials before changing packaging to completed.</div>
          ) : null}
          {moduleKey === "production" && form.die_id && canUseOperatorCommand(context.role, "locations.load", "die") ? <div className="mt-6"><LocationGuidance key={`${context.companyId}:${context.userId}:${context.role}:${form.die_id}`} context={context} entityType="die" entityId={String(form.die_id)} readOnly /></div> : null}
        </CardContent>
      </Card>
      <FormActionBar pending={saving} explanation={saving ? "Saving this record. Please wait for the result." : saveOutcomeUncertain ? "Save outcome uncertain. Check the database for this record before starting another save." : "Review the selected status and entered quantities before saving. This uses the current record action."}>
        {saveOutcomeUncertain ? <Link className="rounded-xl border border-neutral-300 px-3 py-2 text-sm font-semibold" href={`${config.basePath}/database`} target="_blank" rel="noreferrer" title="Opens a new tab so your current entries remain available">Check saved records</Link> : null}
        <Button type="button" variant="secondary" disabled={saving} onClick={() => router.back()}>Cancel</Button>
        <Button type="submit" disabled={saving || saveOutcomeUncertain || productionAutofillLoading}>{saving ? "Saving..." : editing ? "Update record" : "Save record"}</Button>
      </FormActionBar>
    </form>
  );
}
