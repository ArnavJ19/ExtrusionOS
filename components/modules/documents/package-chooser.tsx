"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { RecordPicker } from "./generate-form";
import { input } from "./controls";

export function PackageChooser({ packages, selected }: { packages: { key: string; label: string; anchor: string }[]; selected: string }) {
  const router = useRouter(), [key, setKey] = useState(packages.some(p => p.key === selected) ? selected : packages[0].key), pack = packages.find(p => p.key === key)!, names: Record<string, string> = { job: "Production job", heat: "Melt batch", inspection: "Quality inspection", dispatch: "Dispatch" };
  return <div className="grid gap-4 md:grid-cols-[16rem_1fr]"><label className="text-sm font-semibold">Package<select value={key} onChange={e => setKey(e.target.value)} className={`${input} mt-1`}>{packages.map(p => <option key={p.key} value={p.key}>{p.label}</option>)}</select></label><RecordPicker key={pack.anchor} anchor={pack.anchor} label={names[pack.anchor]} chosen={[]} onChange={next => { if (next[0]) router.push(`/documents/packages?package=${key}&id=${next[0].id}`); }} /></div>;
}
