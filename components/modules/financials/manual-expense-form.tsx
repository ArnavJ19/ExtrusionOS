"use client";

import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Controller, useForm, useWatch, type Resolver } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import type { z } from "zod";
import { toast } from "sonner";
import { FormActionBar } from "@/components/forms/form-action-bar";
import { FormIssueSummary } from "@/components/forms/form-issue-summary";
import { FormLeaveGuard } from "@/components/forms/form-leave-guard";
import { RecordField } from "@/components/forms/record-field";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import type { SearchableSelectOption } from "@/components/ui/searchable-select";
import { saveManualExpenseAction } from "@/lib/actions/expenses";
import { deriveExpenseTotals, manualExpenseInputSchema, type ManualExpenseInput } from "@/lib/financials/expenses";
import { createClient } from "@/lib/supabase/browser";
import { focusFormField, formFieldId } from "@/lib/ui/form-workflow";
import { getModuleConfig, type FieldConfig } from "../operations/module-config";

const config = getModuleConfig("expenses");
const fields = config.fields ?? [];
type FieldName = keyof ManualExpenseInput;
type ResolvedExpense = z.output<typeof manualExpenseInputSchema>;

function ExpenseLookupField({ companyId, ...fieldProps }: React.ComponentProps<typeof RecordField> & {
  companyId: string;
  field: FieldConfig & { lookup: NonNullable<FieldConfig["lookup"]> };
}) {
  const { lookup } = fieldProps.field;
  const value = typeof fieldProps.value === "string" ? fieldProps.value : "";
  const [query, setQuery] = useState("");
  const [retry, setRetry] = useState(0);
  const [searching, setSearching] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [options, setOptions] = useState<SearchableSelectOption[]>([]);

  useEffect(() => {
    const controller = new AbortController();
    const fetchOptions = async () => {
      const db = createClient();
      const base = () => db.from(lookup.table).select(lookup.select).eq("company_id", companyId).abortSignal(controller.signal);
      const term = query.replace(/[^\p{L}\p{N} .&/-]/gu, " ").trim().slice(0, 80);
      let request = base();
      if (term) request = request.or(lookup.labelFields.map(name => `${name}.ilike.*${term}*`).join(","));
      try {
        const [result, selected] = await Promise.all([
          request.order(lookup.orderBy).order("id").limit(40),
          value ? base().eq("id", value).limit(1) : null,
        ]);
        if (controller.signal.aborted) return;
        if (result.error || selected?.error) throw result.error ?? selected?.error;
        const rows = [...(selected?.data ?? []), ...(result.data ?? [])] as unknown as Array<Record<string, unknown>>;
        setOptions([...new Map(rows.filter(row => typeof row.id === "string").map(row => {
          const id = String(row.id);
          const label = lookup.labelFields.map(name => row[name]).filter(Boolean).join(" / ");
          return [id, { value: id, label: label || id }];
        })).values()]);
        setError(null);
      } catch {
        if (!controller.signal.aborted) setError("Lookup unavailable");
      } finally {
        if (!controller.signal.aborted) setSearching(false);
      }
    };
    const timer = setTimeout(() => void fetchOptions(), query ? 250 : 0);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [companyId, lookup, query, retry, value]);

  return <RecordField {...fieldProps} select={{
    options, searching, error,
    onSearchChange: next => { if (next !== query) { setSearching(true); setQuery(next); } },
    onRetry: () => { setSearching(true); setRetry(count => count + 1); },
  }} />;
}

export function ManualExpenseForm({ companyId, recordId, existing }: {
  companyId: string;
  recordId?: string;
  existing?: Record<string, unknown>;
}) {
  const router = useRouter();
  const scope = useId();
  const formElement = useRef<HTMLFormElement>(null);
  const requestId = useRef<string | null>(null);
  const submitting = useRef(false);
  const [failure, setFailure] = useState("");
  const [uncertain, setUncertain] = useState(false);
  const { control, formState, getValues, handleSubmit, reset, setValue } = useForm<ManualExpenseInput, unknown, ResolvedExpense>({
    defaultValues: {
      ...config.defaultValues,
      ...Object.fromEntries(fields.filter(field => !field.formOnly && existing?.[field.name] != null)
        .map(field => [field.name, existing?.[field.name]])),
      total_amount: null,
    },
    resolver: zodResolver(manualExpenseInputSchema) as unknown as Resolver<ManualExpenseInput, unknown, ResolvedExpense>,
    shouldFocusError: false,
  });
  const { errors, isDirty, isSubmitting, isSubmitted } = formState;
  const totals = deriveExpenseTotals(useWatch({ control }));
  const totalError = isSubmitted ? totals.error ?? undefined : undefined;
  const issues = fields.flatMap(field => {
    const message = field.name === "total_amount" ? totalError : errors[field.name as FieldName]?.message;
    return typeof message === "string" ? [{ path: field.name, label: field.label, message }] : [];
  });

  async function save(values: ResolvedExpense) {
    if (submitting.current || uncertain) return;
    submitting.current = true;
    setFailure("");
    try {
      if (!recordId) requestId.current ??= crypto.randomUUID();
      const result = await saveManualExpenseAction({ ...values, expense_id: recordId ?? null, idempotency_key: requestId.current });
      if (!result.success) { setFailure(result.error); return; }
      reset(values);
      toast.success(`${result.data.expense_number} saved as ${result.data.approval_status.replace(/_/g, " ")}`);
      router.push(`/expenses/${result.data.expense_id}`);
      router.refresh();
    } catch {
      setUncertain(true);
      setFailure("The save outcome could not be confirmed. Check the expenses register before submitting again.");
    } finally {
      submitting.current = false;
    }
  }

  const cancelHref = recordId ? `/expenses/${recordId}` : "/expenses";
  return <form ref={formElement} noValidate className="operational-record-form space-y-5" onSubmit={event => void handleSubmit(save, invalid => {
    const first = fields.find(field => invalid[field.name as FieldName]);
    if (first) requestAnimationFrame(() => focusFormField(formElement.current, formFieldId(scope, first.name)));
  })(event)}>
    <PageHeader title={recordId ? "Edit expense" : config.primaryAction} backHref={cancelHref} backLabel="Back to expenses" />
    <FormLeaveGuard dirty={isDirty} />
    <Card><CardContent>
      <FormIssueSummary issues={issues} scope={scope} container={formElement} />
      {failure ? <p role="alert" className="mb-4 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">{failure}</p> : null}
      <fieldset disabled={isSubmitting} className="grid gap-4 md:grid-cols-2">
        <legend className="sr-only">Expense details</legend>
        {fields.map(field => {
          const name = field.name as FieldName;
          const id = formFieldId(scope, name);
          if (name === "total_amount") {
            return <RecordField key={name} field={field} id={id} value={Math.max(totals.total, 0)}
              onChange={() => {}} error={totalError} disabled={isSubmitting} />;
          }
          return <Controller key={name} name={name} control={control} render={({ field: input, fieldState }) => {
            const props = {
              field, id, value: input.value, onBlur: input.onBlur, error: fieldState.error?.message, disabled: isSubmitting,
              onChange: (value: string | boolean) => {
                input.onChange(value);
                if (name !== "quantity" && name !== "rate") return;
                const current = { ...getValues(), [name]: value };
                if (Number(current.quantity) > 0 && Number(current.rate) > 0) {
                  setValue("base_amount", deriveExpenseTotals({ ...current, base_amount: 0 }).base, { shouldDirty: true });
                }
              },
            };
            return field.lookup
              ? <ExpenseLookupField {...props} field={{ ...field, lookup: field.lookup }} companyId={companyId} />
              : <RecordField {...props} />;
          }} />;
        })}
      </fieldset>
      <FormActionBar pending={isSubmitting}>
        <Link href={cancelHref} className="inline-flex min-h-11 items-center rounded-xl border px-4 text-sm font-bold">Cancel</Link>
        <Button type="submit" disabled={isSubmitting || uncertain}>{isSubmitting ? "Saving..." : "Save expense"}</Button>
      </FormActionBar>
    </CardContent></Card>
  </form>;
}
