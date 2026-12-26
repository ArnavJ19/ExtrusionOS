import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import type { createClient } from "@/lib/supabase/browser";
import { getErrorMessage } from "@/lib/utils/errors";
import type { FieldConfig, ModuleKey } from "../module-config";
import { readLookupOptions } from "./lookup-request";
import type { FormValues, LookupMap } from "./values";

/** The searchable choices of a record form. Each read is scoped to the company and to what is already selected. */
export function useRecordLookups({ supabase, companyId, moduleKey, form }: {
  supabase: ReturnType<typeof createClient>; companyId: string; moduleKey: ModuleKey; form: FormValues;
}) {
  const [lookups, setLookups] = useState<LookupMap>({});
  const [lookupSearching, setLookupSearching] = useState<Record<string, boolean>>({});
  const [lookupErrors, setLookupErrors] = useState<Record<string, string | null>>({});
  const lookupSearchTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const lookupRequestIds = useRef<Record<string, number>>({});
  useEffect(() => () => {
    Object.values(lookupSearchTimers.current).forEach((timer) => clearTimeout(timer));
  }, []);

  const fetchLookupOptions = (field: FieldConfig, query: string, selectedValue: string, values: FormValues) =>
    readLookupOptions({ supabase, companyId, moduleKey }, field, query, selectedValue, values);

  function searchLookup(field: FieldConfig, query: string, values = form) {
    if (!field.lookup) return;
    const fieldName = field.name;
    if (lookupSearchTimers.current[fieldName]) clearTimeout(lookupSearchTimers.current[fieldName]);
    const requestId = (lookupRequestIds.current[fieldName] ?? 0) + 1;
    lookupRequestIds.current[fieldName] = requestId;
    setLookupSearching((current) => ({ ...current, [fieldName]: true }));
    setLookupErrors((current) => ({ ...current, [fieldName]: null }));
    lookupSearchTimers.current[fieldName] = setTimeout(async () => {
      try {
        const options = await fetchLookupOptions(field, query, String(values[fieldName] ?? ""), values);
        if (lookupRequestIds.current[fieldName] === requestId) {
          setLookups((current) => ({ ...current, [fieldName]: options }));
        }
      } catch (lookupError) {
        if (lookupRequestIds.current[fieldName] === requestId) {
          setLookupErrors((current) => ({ ...current, [fieldName]: "Lookup unavailable" }));
          toast.error(getErrorMessage(lookupError, `Could not search ${field.label.toLowerCase()}`));
        }
      } finally {
        if (lookupRequestIds.current[fieldName] === requestId) {
          setLookupSearching((current) => ({ ...current, [fieldName]: false }));
        }
      }
    }, 250);
  }

  return { lookups, setLookups, lookupSearching, lookupErrors, fetchLookupOptions, searchLookup };
}
