import Link from "next/link";
import { floorText, type FloorLanguage } from "@/lib/i18n/floor";

export function MobilePagination({ path, page, pageSize, totalCount, lang }: { path: string; page: number; pageSize: number; totalCount: number; lang?: FloorLanguage }) {
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  if (totalPages <= 1) return null;
  const t = floorText(lang);
  return (
    <nav className="flex items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-3 text-sm font-bold" aria-label="Mobile queue pages">
      {page > 1 ? <Link className="inline-flex min-h-12 items-center rounded-xl border border-slate-200 px-4 text-slate-700" href={`${path}?page=${page - 1}`}>{t("mp.previous")}</Link> : <span className="inline-flex min-h-12 items-center px-4 text-slate-500">{t("mp.previous")}</span>}
      <span className="text-slate-500">{t("mp.page", { page, total: totalPages })}</span>
      {page < totalPages ? <Link className="inline-flex min-h-12 items-center rounded-xl border border-slate-200 px-4 text-slate-700" href={`${path}?page=${page + 1}`}>{t("mp.next")}</Link> : <span className="inline-flex min-h-12 items-center px-4 text-slate-500">{t("mp.next")}</span>}
    </nav>
  );
}
