"use client";

import { useEffect, useEffectEvent, useId, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Controller, useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";
import type { z } from "zod";
import { FormActionBar } from "@/components/forms/form-action-bar";
import { FormDraftRecovery, useFormDraft } from "@/components/forms/form-draft-recovery";
import { FormIssueSummary } from "@/components/forms/form-issue-summary";
import { FormLeaveGuard } from "@/components/forms/form-leave-guard";
import { RecordField } from "@/components/forms/record-field";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { singularTitle } from "@/lib/ui/record-title";
import { ErrorState } from "@/components/ui/error-state";
import { LoadingState } from "@/components/ui/loading";
import { saveOperationalRecordAction } from "@/lib/actions/operational-records";
import { draftDefinition } from "@/lib/forms/form-draft";
import { createClient } from "@/lib/supabase/browser";
import { focusFormField, formFieldId } from "@/lib/ui/form-workflow";
import type { SessionContext } from "@/types/app";
import { getModuleConfig } from "./module-config";
import { moduleFormProjection } from "./read-projections";

type MasterModule = "customers" | "vendors" | "inventory" | "machines";
type Props = { context: SessionContext; recordId?: string };
type FormValues = Record<string, unknown>;

export function CustomerForm(props: Props) { return <MasterRecordForm module="customers" {...props} />; }
export function VendorForm(props: Props) { return <MasterRecordForm module="vendors" {...props} />; }
export function InventoryItemForm(props: Props) { return <MasterRecordForm module="inventory" {...props} />; }
export function MachineForm(props: Props) { return <MasterRecordForm module="machines" {...props} />; }

function MasterRecordForm({ module, ...props }: Props & { module: MasterModule }) {
  const { context, recordId } = props;
  return <MasterRecordWorkspace key={`${module}:${context.companyId}:${context.userId}:${context.role}:${recordId ?? "new"}`} module={module} {...props} />;
}

function MasterRecordWorkspace({ module, context, recordId }: Props & { module: MasterModule }) {
  const config = getModuleConfig(module);
  const fields = config.fields ?? [];
  const defaults = {
    ...Object.fromEntries(fields.map(field => [field.name, field.type === "checkbox" ? false : field.type === "number" ? null : ""])),
    ...config.defaultValues,
  };
  const router = useRouter();
  const scope = useId();
  const container = useRef<HTMLFormElement>(null);
  const submitting = useRef(false);
  const [loading, setLoading] = useState(Boolean(recordId));
  const [loadError, setLoadError] = useState(false);
  const [message, setMessage] = useState("");
  const [uncertain, setUncertain] = useState(false);
  const [reload, setReload] = useState(0);
  const { control, reset, getValues, handleSubmit, formState, setError } = useForm<FormValues>({
    defaultValues: defaults,
    resolver: zodResolver(config.schema as z.ZodType<FormValues, FormValues>),
    shouldFocusError: false,
  });
  const { errors, isDirty, isSubmitting } = formState;
  const current = useWatch({ control });
  const draft = useFormDraft(!recordId && module === "machines" ? draftDefinition("record_machines", fields.map(field => field.name)) : null,
    context, loading ? null : current, payload => reset({ ...getValues(), ...payload }, { keepDefaultValues: true }));

  const readExisting = useEffectEvent(async (id: string, signal: AbortSignal) => {
    const { data, error } = await createClient().from(config.readTable ?? config.table).select(moduleFormProjection(config))
      .eq("company_id", context.companyId).eq("id", id).abortSignal(signal).maybeSingle();
    if (signal.aborted) return;
    if (error || !data) setLoadError(true);
    else reset(Object.fromEntries(Object.entries(defaults).map(([name, value]) => [name, (data as unknown as FormValues)[name] ?? value])));
    setLoading(false);
  });

  useEffect(() => {
    if (!recordId) return;
    const controller = new AbortController();
    void readExisting(recordId, controller.signal);
    return () => controller.abort();
  }, [recordId, reload]);

  const cancelHref = recordId ? `${config.basePath}/${recordId}` : config.basePath;
  const issues = fields.flatMap(field => typeof errors[field.name]?.message === "string"
    ? [{ path: field.name, label: field.label, message: errors[field.name]!.message as string }] : []);
  const focus = (field: string) => requestAnimationFrame(() => focusFormField(container.current, formFieldId(scope, field)));

  async function save(values: FormValues) {
    if (submitting.current || uncertain) return;
    submitting.current = true;
    setMessage("");
    try {
      if (config.uniqueField && values[config.uniqueField]) {
        let request = createClient().from(config.table).select("id", { count: "exact", head: true })
          .eq("company_id", context.companyId).eq(config.uniqueField, values[config.uniqueField]);
        if (recordId) request = request.neq("id", recordId);
        const duplicate = await request;
        if (duplicate.error) { setMessage("Could not check whether the identifier is already in use. Retry the save."); return; }
        if (duplicate.count) { setError(config.uniqueField, { message: "This identifier is already in use." }); focus(config.uniqueField); return; }
      }
      const record = Object.fromEntries(fields.map(field => [field.name, values[field.name]]));
      const result = await saveOperationalRecordAction({ module, recordId, record });
      if (!result.success) { setMessage(result.error); return; }
      await draft.confirmed();
      reset(values);
      toast.success(`${config.title} ${recordId ? "updated" : "saved"}`);
      router.push(`${config.basePath}/${result.data.id}`);
      router.refresh();
    } catch {
      setUncertain(true);
      setMessage("The save outcome could not be confirmed. Check the database for this record before submitting again.");
    } finally { submitting.current = false; }
  }

  if (loading) return <LoadingState title="Loading record" />;
  if (loadError) return <ErrorState description="This record could not be read." onRetry={() => { setLoading(true); setLoadError(false); setReload(previous => previous + 1); }} />;
  return <form ref={container} noValidate onSubmit={event => void handleSubmit(save, invalid => {
    const first = fields.find(field => invalid[field.name]);
    if (first) focus(first.name);
  })(event)} className="operational-record-form space-y-5">
    <PageHeader title={recordId ? `Edit ${singularTitle(config.title).toLowerCase()}` : config.primaryAction} />
    <FormLeaveGuard dirty={isDirty} />
    <Card><CardContent>
      <FormIssueSummary issues={issues} scope={scope} container={container} />
      <FormDraftRecovery draft={draft} />
      {message ? <p role="alert" className="mb-4 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">{message}</p> : null}
      <fieldset disabled={isSubmitting} className="grid gap-4 md:grid-cols-2">
        <legend className="sr-only">Record details</legend>
        {fields.map(field => <Controller key={field.name} name={field.name} control={control}
          render={({ field: input, fieldState }) => <RecordField field={field} id={formFieldId(scope, field.name)} value={input.value}
            onChange={value => input.onChange(field.type === "number" && value === "" ? null : value)}
            onBlur={input.onBlur} error={fieldState.error?.message} disabled={isSubmitting} />} />)}
      </fieldset>
      <FormActionBar pending={isSubmitting}>
        <Link href={cancelHref} className="inline-flex min-h-11 items-center rounded-xl border px-4 text-sm font-bold">Cancel</Link>
        <Button type="submit" disabled={isSubmitting || uncertain}>{isSubmitting ? "Saving..." : "Save record"}</Button>
      </FormActionBar>
    </CardContent></Card>
  </form>;
}
