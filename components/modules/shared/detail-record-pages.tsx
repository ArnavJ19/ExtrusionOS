import Link from "next/link";

export type DetailSearch = Record<string, string | string[] | undefined>;
const pageSize = 10;

export function detailPageRange(search: DetailSearch, field: string) {
  const raw = search[field];
  const page = typeof raw === "string" && /^\d{1,5}$/.test(raw) ? Math.max(1, Number(raw)) : 1;
  return { page, from: (page - 1) * pageSize, to: page * pageSize - 1 };
}

export function detailSectionHref(path: string, search: DetailSearch, anchor: string) {
  const parameters = new URLSearchParams();
  for (const [key, value] of Object.entries(search)) {
    if (typeof value === "string") parameters.set(key, value);
    else value?.forEach(item => parameters.append(key, item));
  }
  const query = parameters.toString();
  return `${path}${query ? `?${query}` : ""}#${anchor}`;
}

export function DetailRecordPages({ search, field, path, anchor, count, label }: {
  search: DetailSearch; field: string; path: string; anchor: string; count: number | null; label: string;
}) {
  const { page, to } = detailPageRange(search, field);
  const hasNext = count !== null && to + 1 < count;
  if (page === 1 && !hasNext) return null;
  const href = (nextPage: number) => detailSectionHref(path, { ...search, [field]: String(nextPage) }, anchor);
  return <nav aria-label={`${label} pages`} className="mt-3 flex flex-wrap items-center gap-3 text-sm">
    {page > 1 ? <Link className="font-semibold underline" href={href(page - 1)}>Previous {label}</Link> : null}
    <span>Page {page}</span>
    {hasNext ? <Link className="font-semibold underline" href={href(page + 1)}>More {label}</Link> : null}
  </nav>;
}
