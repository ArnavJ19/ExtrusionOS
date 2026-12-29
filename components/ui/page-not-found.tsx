import Link from "next/link";
import { SearchX } from "lucide-react";

export function PageNotFound({ description, links }: { description: string; links: { href: string; label: string }[] }) {
  return (
    <div className="mx-auto flex min-h-[50vh] max-w-lg flex-col items-center justify-center p-4 text-center">
      <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-white text-neutral-600 shadow-sm ring-1 ring-neutral-200"><SearchX className="h-7 w-7" aria-hidden="true" /></div>
      <h1 className="text-2xl font-bold tracking-tight text-neutral-950">This page could not be found</h1>
      <p className="mt-2 text-sm leading-6 text-neutral-600">{description}</p>
      <div className="mt-5 flex flex-wrap justify-center gap-2">
        {links.map(({ href, label }, index) => <Link key={href} href={href} className={`inline-flex min-h-11 items-center rounded-2xl px-4 text-sm font-semibold ${index === 0 ? "bg-neutral-950 text-white hover:bg-neutral-800" : "border border-neutral-200 bg-white text-neutral-950 hover:bg-neutral-50"}`}>{label}</Link>)}
      </div>
    </div>
  );
}
