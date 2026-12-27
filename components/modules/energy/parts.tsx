"use client";

import { useEffect, useState } from "react";
import { BarChart3, Flame, Wind, Zap } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import type { EnergyType, EnergyUnit } from "@/lib/validations/energy";

export type EnergyReading = {
  id: string;
  machine_id: string;
  reading_date: string;
  energy_type: string;
  opening_reading: number;
  closing_reading: number;
  consumption: number;
  unit: string;
  rate_per_unit: number;
  total_cost: number;
  production_kg: number;
  cost_per_kg: number | null;
  source_name?: string | null;
  energy_source_id?: string | null;
};

export type EnergySource = {
  id: string;
  source_name: string;
  energy_type: string;
  unit: string;
  default_rate_per_unit: number;
  is_active: boolean;
};

export const ENERGY_ICONS: Record<string, typeof Zap> = {
  electricity: Zap,
  grid_electricity: Zap,
  solar: Zap,
  dg_electricity: Zap,
  natural_gas: Flame,
  diesel: Flame,
  furnace_oil: Flame,
  lpg: Flame,
  compressed_air: Wind,
  other: BarChart3,
};

export const defaultUnitForType = (energyType: EnergyType): EnergyUnit => {
  if (energyType === "diesel" || energyType === "furnace_oil") return "litres";
  if (energyType === "natural_gas" || energyType === "lpg") return "cubic_m";
  if (energyType === "compressed_air") return "units";
  return "kWh";
};

export function EnergyRateField({ label, value, disabled, onSave }: {
  label: string; value: number; disabled: boolean; onSave: (next: number) => void;
}) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  const changed = draft !== "" && Number(draft) !== value;
  return <span className="inline-flex items-center gap-1">
    <input type="number" min="0" step="0.01" aria-label={label} value={draft} disabled={disabled}
      onChange={event => setDraft(event.target.value)} className="w-24 rounded-lg border border-slate-200 px-2 py-1 text-xs font-bold" />
    {changed ? <button type="button" aria-label={"Save " + label.toLowerCase()} disabled={disabled}
      onClick={() => onSave(Number(draft))} className="rounded-lg border px-2 py-1 text-xs font-bold">Save</button> : null}
  </span>;
}

export function Metric({ label, value, icon: Icon }: { label: string; value: string; icon: typeof Zap }) {
  return (
    <Card>
      <CardContent className="p-4">
        <div className="mb-1 flex items-center gap-2">
          <Icon className="h-4 w-4 text-slate-700" />
          <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">{label}</p>
        </div>
        <p className="text-2xl font-black text-slate-900">{value}</p>
      </CardContent>
    </Card>
  );
}
