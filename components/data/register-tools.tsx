"use client";

// FS-39: saved views, a column chooser and CSV for a register that draws its own table. It reads the table it wraps,
// so a specialist register gets the same three controls as the standard ones without rewriting its rows.
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { SavedViewsMenu, useDefaultView } from "@/components/modules/autopilot-batch8/saved-views";
import { Button } from "@/components/ui/button";
import { registerPageKey, savedViewQuery } from "@/lib/data/register-views";
import { downloadTableCsv } from "./download-table-csv";

const cellText = (cell: Element) => (cell instanceof HTMLElement ? cell.innerText : cell.textContent ?? "").replace(/\s+/g, " ").trim();

/** Saved views for a register whose filters are in the address. */
export function RegisterViews({ enabled = true }: { enabled?: boolean }) {
  const pathname = usePathname(), params = useSearchParams(), router = useRouter();
  const pageKey = registerPageKey(pathname), query = savedViewQuery(params);
  const apply = useCallback((next: string) => router.replace(next ? `${pathname}?${next}` : pathname), [pathname, router]);
  const applied = useDefaultView(pageKey, !enabled || Boolean(query), apply);
  return enabled ? <SavedViewsMenu pageKey={pageKey} query={query} onApply={apply} appliedDefault={applied} /> : null;
}

export function RegisterTools({ children, views = true }: { children: ReactNode; /** Off where the filters are not in the address. */ views?: boolean }) {
  const pageKey = registerPageKey(usePathname());
  const scope = `register-${useId().replace(/[^A-Za-z0-9]/g, "")}`;
  const area = useRef<HTMLDivElement>(null);
  const [headers, setHeaders] = useState<string[]>([]);
  const [hidden, setHidden] = useState<string[]>([]);

  // The rows can arrive after the page, so the headers are read again whenever the table changes.
  useEffect(() => {
    const element = area.current;
    if (!element) return;
    const read = () => {
      const next = [...(element.querySelector("table thead tr")?.children ?? [])].map((cell, index) => cellText(cell).replace(/\s*[↑↓]$/, "") || `Column ${index + 1}`);
      setHeaders(current => current.join("\n") === next.join("\n") ? current : next);
    };
    read();
    const observer = new MutationObserver(read);
    observer.observe(element, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, []);

  const hiddenIndexes = headers.flatMap((header, index) => index > 0 && hidden.includes(header) ? [index] : []);
  function exportPage() {
    const rows = [...(area.current?.querySelectorAll("table tbody tr") ?? [])].filter(row => row.children.length === headers.length);
    const keep = headers.map((_, index) => index).filter(index => !hiddenIndexes.includes(index));
    downloadTableCsv(`${pageKey.replaceAll("_", "-")}.csv`, keep.map(index => headers[index]), rows.map(row => keep.map(index => cellText(row.children[index]))));
  }

  return <div className="min-w-0 space-y-3">
    <div className="flex flex-wrap items-start gap-3">
      {headers.length > 1 ? <details className="rounded-xl border bg-white px-3 text-sm">
        <summary className="flex min-h-10 cursor-pointer items-center font-semibold">Columns</summary>
        <fieldset className="space-y-2 pb-3"><legend className="sr-only">Visible columns</legend>
          {headers.slice(1).map((header, index) => <label key={`${header}-${index}`} className="flex items-center gap-2">
            <input type="checkbox" checked={!hidden.includes(header)} onChange={event => {
              const show = event.target.checked;
              setHidden(current => show ? current.filter(item => item !== header) : [...current, header]);
            }} />{header}</label>)}
        </fieldset>
      </details> : null}
      <Button type="button" variant="secondary" onClick={exportPage} disabled={!headers.length}>Export this page as CSV</Button>
      <RegisterViews enabled={views} />
    </div>
    {hiddenIndexes.length ? <style>{hiddenIndexes.map(index => `#${scope} table tr > :nth-child(${index + 1}):not([colspan]) { display: none; }`).join("\n")}</style> : null}
    <div id={scope} ref={area} className="min-w-0">{children}</div>
  </div>;
}
