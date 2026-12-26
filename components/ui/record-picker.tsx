"use client";

import { useEffect, useRef, useState } from "react";
import { searchRecordsAction } from "@/lib/actions/record-picker";
import type { PickerKind, PickerOption } from "@/lib/data/record-picker";
import { SearchableSelect } from "./searchable-select";

const WORDS: Record<PickerKind, { one: string; hint: string }> = {
  customer: { one: "customer", hint: "Type a customer name" }, profile: { one: "profile", hint: "Type a profile code or name" }, die: { one: "die", hint: "Type a die number" },
};

/**
 * Choose a customer, profile or die by searching. With `name` it also works inside a plain form: the chosen id is sent
 * under that name, and an empty required field stops the form.
 */
export function RecordPicker({ kind, label, name, value, defaultValue = "", onChange, required, disabled, none }: {
  kind: PickerKind; label: string; name?: string; value?: string; defaultValue?: string; onChange?: (value: string) => void; required?: boolean; disabled?: boolean;
  /** Text of the choice that means nothing is chosen, for an optional field. */
  none?: string;
}) {
  const [own, setOwn] = useState(defaultValue);
  const chosen = value ?? own;
  const [options, setOptions] = useState<PickerOption[]>([]);
  const [searching, setSearching] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const request = useRef(0), timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined), last = useRef("");

  function search(query: string, wait = 250) {
    last.current = query;
    const turn = ++request.current;
    clearTimeout(timer.current); setSearching(true); setError(null);
    timer.current = setTimeout(async () => {
      const result = await searchRecordsAction({ kind, query, ...(chosen ? { selected: chosen } : {}) }).catch(() => ({ success: false as const, error: "The records could not be searched. Retry." }));
      if (turn !== request.current) return;
      setSearching(false);
      if (result.success) setOptions(result.options); else setError(result.error);
    }, wait);
  }
  useEffect(() => { search("", 0); return () => { request.current += 1; clearTimeout(timer.current); }; }, [kind]);

  const choose = (next: string) => { if (value === undefined) setOwn(next); onChange?.(next); };
  return <>
    <SearchableSelect ariaLabel={label} value={chosen} options={none ? [{ value: "", label: none }, ...options] : options} onChange={choose} onSearchChange={query => search(query)} searching={searching}
      error={error} onRetry={() => search(last.current, 0)} placeholder={WORDS[kind].hint} emptyText={`No ${WORDS[kind].one} matches`} required={required} disabled={disabled} />
    {name ? <input className="sr-only" tabIndex={-1} aria-hidden="true" name={name} value={chosen} required={required} onChange={() => undefined} /> : null}
  </>;
}
