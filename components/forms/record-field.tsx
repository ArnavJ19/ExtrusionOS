"use client";

import type { ReactNode } from "react";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { PincodeInput } from "@/components/ui/pincode-input";
import type { FieldConfig } from "@/components/modules/operations/module-config";

type SelectProps = Pick<React.ComponentProps<typeof SearchableSelect>, "options" | "onSearchChange" | "searching" | "error" | "onRetry" | "scanAccept">;

export function RecordField({ field, id, value, onChange, onBlur, error, describedBy, select, pincode, disabled, children }: {
  field: FieldConfig;
  id: string;
  value: unknown;
  onChange: (value: string | boolean) => void;
  onBlur?: () => void;
  error?: string;
  describedBy?: string;
  select?: SelectProps;
  pincode?: { state: string; city: string; onState: (value: string) => void; onCity: (value: string) => void };
  disabled?: boolean;
  children?: ReactNode;
}) {
  const description = [error ? `${id}-error` : null, describedBy].filter(Boolean).join(" ") || undefined;
  const common = { id, name: field.name, "aria-describedby": description, "aria-invalid": Boolean(error) || undefined,
    "aria-required": field.required || undefined, onBlur };
  const text = value == null ? "" : String(value);
  return <div className={field.type === "textarea" ? "space-y-1.5 md:col-span-2" : "space-y-1.5"} style={{ scrollMarginTop: "12rem" }}>
    <label htmlFor={id} className="form-label">{field.label}{field.required ? <span aria-hidden="true"> *</span> : null}</label>
    {field.type === "pincode" && pincode ? <PincodeInput id={id} describedBy={description} invalid={Boolean(error)} value={text} disabled={disabled || field.readOnly} onChange={onChange} state={pincode.state} onState={pincode.onState} city={pincode.city} onCity={pincode.onCity} />
      : field.type === "textarea" ? <textarea {...common} className="form-input min-h-24" value={text} placeholder={field.placeholder} readOnly={field.readOnly} disabled={disabled} onChange={e => onChange(e.target.value)} />
      : field.type === "select" ? <SearchableSelect {...select} options={select?.options ?? field.options ?? []} inputId={id} ariaLabel={field.label} ariaDescribedBy={description}
        invalid={Boolean(error)} required={field.required} value={text} onChange={onChange} disabled={disabled || field.readOnly} />
      : field.type === "checkbox" ? <input {...common} className="h-6 w-6 accent-orange" type="checkbox" checked={Boolean(value)} disabled={disabled || field.readOnly} onChange={e => onChange(e.target.checked)} />
      : <input {...common} className="form-input" inputMode={field.type === "number" ? (field.step === "1" ? "numeric" : "decimal") : undefined}
        type={field.type ?? "text"} step={field.step} value={text} placeholder={field.placeholder} readOnly={field.readOnly} disabled={disabled} onChange={e => onChange(e.target.value)} />}
    {error ? <p id={`${id}-error`} className="text-sm font-semibold text-red-800">{error}</p> : null}
    {children}
  </div>;
}
