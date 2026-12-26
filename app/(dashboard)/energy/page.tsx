"use client";

import Link from "next/link";
import { entityLink } from "@/lib/entities/registry";

import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, BarChart3, Flame, Plus, Save, TrendingUp, Wind, X, Zap } from "lucide-react";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { createClient } from "@/lib/supabase/browser";
import { getBusinessDateBoundaries } from "@/lib/utils/business-date";
import { calculateEnergyMeterAmounts, energyCostPerKg } from "@/lib/calculations/energy-cost";
import { formatCurrency } from "@/lib/utils/format";
import { applyEnergyCommandAction } from "@/lib/actions/energy";
import { energyTypes, energyUnits, type EnergyCommandDraft, type EnergyType, type EnergyUnit } from "@/lib/validations/energy";


type EnergyReading = {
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

type EnergySource = {
  id: string;
  source_name: string;
  energy_type: string;
  unit: string;
  default_rate_per_unit: number;
  is_active: boolean;
};

const ENERGY_ICONS: Record<string, typeof Zap> = {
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

const defaultUnitForType = (energyType: EnergyType): EnergyUnit => {
  if (energyType === "diesel" || energyType === "furnace_oil") return "litres";
  if (energyType === "natural_gas" || energyType === "lpg") return "cubic_m";
  if (energyType === "compressed_air") return "units";
  return "kWh";
};

export default function EnergyPage() {
  const supabase = createClient();

  const [readings, setReadings] = useState<EnergyReading[]>([]);
  const [sources, setSources] = useState<EnergySource[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState("");
  const [saving, setSaving] = useState(false);
  const activeSave = useRef(false);
  const attempts = useRef(new Map<string, string>());

  const [filterType, setFilterType] = useState("all");
  const [filterDate, setFilterDate] = useState(() => getBusinessDateBoundaries().today);
  const [showForm, setShowForm] = useState(false);

  const [fMachine, setFMachine] = useState("");
  const [fType, setFType] = useState<EnergyType>("electricity");
  const [fOpen, setFOpen] = useState(0);
  const [fClose, setFClose] = useState(0);
  const [fUnit, setFUnit] = useState<EnergyUnit>("kWh");
  const [fProd, setFProd] = useState(0);
  const [fRate, setFRate] = useState(0);
  const [fSourceMode, setFSourceMode] = useState<"existing" | "new">("existing");
  const [fSourceId, setFSourceId] = useState("");
  const [fSourceName, setFSourceName] = useState("");

  const [newSourceName, setNewSourceName] = useState("");
  const [newSourceType, setNewSourceType] = useState<EnergyType>("electricity");
  const [newSourceUnit, setNewSourceUnit] = useState<EnergyUnit>("kWh");
  const [newSourceRate, setNewSourceRate] = useState(0);

  async function getCompanyId() {
    const {
      data: { user },
      error: userError,
    } = await supabase.auth.getUser();
    if (userError || !user) throw new Error(userError?.message ?? "You must be logged in.");
    const { data: appUser, error: appUserError } = await supabase.from("app_users").select("company_id").eq("id", user.id).single();
    if (appUserError || !appUser?.company_id) throw new Error(appUserError?.message ?? "Company not found.");
    return { companyId: String(appUser.company_id) };
  }

  const loadData = async (keepDate = false) => {
    setLoading(true);
    setErrorMessage("");
    let companyId = "";
    try {
      companyId = (await getCompanyId()).companyId;
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "Could not resolve company.");
      setLoading(false);
      return;
    }
    const [readingsResult, sourcesResult] = await Promise.all([
      supabase.from("energy_readings").select("id, machine_id, reading_date, energy_type, opening_reading, closing_reading, consumption, unit, rate_per_unit, total_cost, production_kg, cost_per_kg, source_name, energy_source_id")
        .eq("company_id", companyId).order("reading_date", { ascending: false }).limit(500),
      supabase.from("energy_sources").select("id, source_name, energy_type, unit, default_rate_per_unit, is_active")
        .eq("company_id", companyId).order("source_name", { ascending: true }),
    ]);

    if (readingsResult.error) setErrorMessage(readingsResult.error.message);
    if (sourcesResult.error) setErrorMessage((prev) => prev || sourcesResult.error.message);

    const readingRows = (readingsResult.data ?? []) as any[];
    const sourceRows = (sourcesResult.data ?? []) as any[];

    setReadings(
      readingRows.map((row) => ({
        id: String(row.id),
        machine_id: String(row.machine_id ?? ""),
        reading_date: String(row.reading_date ?? ""),
        energy_type: String(row.energy_type ?? "other"),
        opening_reading: Number(row.opening_reading ?? 0),
        closing_reading: Number(row.closing_reading ?? 0),
        consumption: Number(row.consumption ?? 0),
        unit: String(row.unit ?? "kWh"),
        rate_per_unit: Number(row.rate_per_unit ?? 0),
        total_cost: Number(row.total_cost ?? 0),
        production_kg: Number(row.production_kg ?? 0),
        cost_per_kg: energyCostPerKg(Number(row.total_cost ?? NaN), Number(row.production_kg ?? NaN)),
        source_name: row.source_name ?? null,
        energy_source_id: row.energy_source_id ?? null,
      })),
    );

    setSources(
      sourceRows.map((row) => ({
        id: String(row.id),
        source_name: String(row.source_name ?? ""),
        energy_type: String(row.energy_type ?? "other"),
        unit: String(row.unit ?? "kWh"),
        default_rate_per_unit: Number(row.default_rate_per_unit ?? 0),
        is_active: Boolean(row.is_active),
      })),
    );

    if (!keepDate && readingRows.length) {
      const latestDate = String(readingRows[0].reading_date ?? "");
      if (latestDate) setFilterDate(latestDate);
    }
    setLoading(false);
  };

  useEffect(() => {
    loadData();
  }, []);

  const activeSourcesForType = useMemo(
    () => sources.filter((source) => source.is_active && source.energy_type === fType),
    [sources, fType],
  );

  useEffect(() => {
    if (!activeSourcesForType.length) {
      setFSourceMode("new");
      setFSourceId("");
      return;
    }
    if (fSourceMode === "existing") {
      const current = activeSourcesForType.find((source) => source.id === fSourceId) ?? activeSourcesForType[0];
      if (current.id !== fSourceId) {
        setFSourceId(current.id);
        setFUnit(current.unit as EnergyUnit);
        setFRate(current.default_rate_per_unit);
      }
    }
  }, [activeSourcesForType, fSourceId, fSourceMode]);

  const filtered = useMemo(
    () => readings.filter((reading) => (filterType === "all" || reading.energy_type === filterType) && reading.reading_date === filterDate),
    [readings, filterType, filterDate],
  );

  const totals = useMemo(() => {
    const value = filtered.reduce(
      (acc, row) => ({
        cost: acc.cost + row.total_cost,
        consumption: acc.consumption + row.consumption,
        production: acc.production + row.production_kg,
      }),
      { cost: 0, consumption: 0, production: 0 },
    );
    return {
      ...value,
      costPerKg: energyCostPerKg(value.cost, value.production),
    };
  }, [filtered]);

  const byType = useMemo(() => {
    const map = new Map<string, { cost: number; consumption: number }>();
    for (const row of filtered) {
      const current = map.get(row.energy_type) ?? { cost: 0, consumption: 0 };
      current.cost += row.total_cost;
      current.consumption += row.consumption;
      map.set(row.energy_type, current);
    }
    return Array.from(map.entries()).sort((a, b) => b[1].cost - a[1].cost);
  }, [filtered]);

  const typeFilters = useMemo(() => ["all", ...Array.from(new Set(readings.map((row) => row.energy_type)))], [readings]);
  const preview = calculateEnergyMeterAmounts(fOpen, fClose, fRate, fProd);

  async function saveEnergy(draft: EnergyCommandDraft, onSaved: (reply: Awaited<ReturnType<typeof applyEnergyCommandAction>> & { success: true }) => void | Promise<void>) {
    if (activeSave.current) return;
    const signature = JSON.stringify(draft);
    const request = attempts.current.get(signature) ?? crypto.randomUUID();
    attempts.current.set(signature, request);
    activeSave.current = true;
    setSaving(true);
    setErrorMessage("");
    try {
      const result = await applyEnergyCommandAction({ ...draft, request });
      if (!result.success) throw Error(result.error);
      attempts.current.delete(signature);
      await onSaved(result);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "Could not confirm the energy change.");
    } finally {
      activeSave.current = false;
      setSaving(false);
    }
  }

  function handleRateChange(row: EnergyReading, rate: number) {
    return saveEnergy({ command: "reading_rate", id: row.id, expected_rate: row.rate_per_unit, rate }, (result) => {
      if (result.kind !== "reading") throw Error("Could not confirm the reading rate.");
      setReadings(current => current.map(reading => reading.id === row.id ? { ...reading, ...result.data } : reading));
    });
  }

  function addEnergySource(event: React.FormEvent) {
    event.preventDefault();
    return saveEnergy({ command: "save_source", name: newSourceName, energy_type: newSourceType, unit: newSourceUnit, rate: newSourceRate }, async () => {
      setNewSourceName("");
      setNewSourceRate(0);
      await loadData(true);
    });
  }

  function updateSourceRate(source: EnergySource, rate: number) {
    return saveEnergy({ command: "source_rate", id: source.id, expected_rate: source.default_rate_per_unit, rate }, (result) => {
      if (result.kind !== "source") throw Error("Could not confirm the default rate.");
      setSources(current => current.map(row => row.id === source.id ? { ...row, ...result.data } : row));
    });
  }

  function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    return saveEnergy({
      command: "record_reading",
      source: fSourceMode === "existing"
        ? { kind: "existing", id: fSourceId }
        : { kind: "new", name: fSourceName, energy_type: fType, unit: fUnit },
      machine: fMachine,
      reading_date: filterDate,
      opening: fOpen,
      closing: fClose,
      production_kg: fProd,
      rate: fRate,
    }, async () => {
      setShowForm(false);
      setFMachine("");
      setFOpen(0);
      setFClose(0);
      setFProd(0);
      setFRate(0);
      setFSourceName("");
      setFSourceId("");
      await loadData(true);
    });
  }
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <PageHeader
          title="Energy and Furnace Monitoring"
          description="Track machine-wise consumption with editable rates and multiple electricity/energy sources."
          actions={<div className="flex flex-wrap gap-2"><a href="/energy/press-meters" className="inline-flex min-h-10 items-center rounded-xl bg-neutral-950 px-3 text-sm font-semibold text-white">Press meter readings by shift</a><a href="/insights/costing/energy" className="inline-flex min-h-10 items-center rounded-xl border border-neutral-300 bg-white px-3 text-sm font-semibold">Energy in job cost</a></div>}
        />
        <div className="flex gap-2">
          <input
            type="date"
            aria-label="Reading date"
            value={filterDate}
            onChange={(event) => setFilterDate(event.target.value)}
            className="form-input w-44"
          />
          <Button onClick={() => { setErrorMessage(""); setShowForm(true); }} disabled={saving} className="gap-2 bg-neutral-950 text-white hover:bg-neutral-800">
            <Plus className="h-4 w-4" />
            Log Reading
          </Button>
        </div>
      </div>

      {errorMessage && !showForm ? <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-bold text-red-700">{errorMessage}</div> : null}

      <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
        <Metric label="Total Cost" value={`₹${totals.cost.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`} icon={Zap} />
        <Metric label="Production" value={`${totals.production.toLocaleString("en-IN")} kg`} icon={TrendingUp} />
        <Metric label="Cost / kg" value={totals.costPerKg == null ? "Not captured" : formatCurrency(totals.costPerKg)} icon={BarChart3} />
        <Metric label="Readings" value={filtered.length.toString()} icon={Flame} />
      </div>

      <div className="grid gap-6 xl:grid-cols-[1.5fr_1fr]">
        <Card>
          <CardContent className="p-5">
            <p className="mb-3 text-xs font-bold uppercase tracking-wider text-slate-500">Cost Breakdown by Energy Type</p>
            <div className="space-y-3">
              {byType.map(([energyType, value]) => {
                const Icon = ENERGY_ICONS[energyType] ?? BarChart3;
                return (
                  <div key={energyType} className="flex items-center justify-between rounded-xl border border-slate-100 bg-slate-50 px-3 py-2">
                    <div className="flex items-center gap-2">
                      <Icon className="h-4 w-4 text-slate-700" />
                      <span className="text-xs font-bold capitalize text-slate-800">{energyType.replace(/_/g, " ")}</span>
                    </div>
                    <span className="text-xs font-black text-slate-900">₹{value.cost.toLocaleString("en-IN", { maximumFractionDigits: 2 })}</span>
                  </div>
                );
              })}
              {!byType.length ? <div className="rounded-xl border border-dashed border-slate-200 px-3 py-4 text-center text-sm font-semibold text-slate-500">No data for selected date/filter.</div> : null}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="space-y-3 p-5">
            <p className="text-xs font-bold uppercase tracking-wider text-slate-500">Energy Source Master</p>
            <form onSubmit={addEnergySource} className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3">
              <input
                aria-label="New source name"
                value={newSourceName}
                onChange={(event) => setNewSourceName(event.target.value)}
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm"
                placeholder="New source name (Grid Meter 2)"
                required
              />
              <div className="grid grid-cols-3 gap-2">
                <select
                  aria-label="New source energy type"
                  value={newSourceType}
                  onChange={(event) => {
                    const type = event.target.value as EnergyType;
                    setNewSourceType(type);
                    setNewSourceUnit(defaultUnitForType(type));
                  }}
                  className="rounded-lg border border-slate-200 bg-white px-2 py-2 text-xs font-semibold"
                >
                  {energyTypes.map((type) => (
                    <option key={type} value={type}>
                      {type.replace(/_/g, " ")}
                    </option>
                  ))}
                </select>
                <select aria-label="New source unit" value={newSourceUnit} onChange={(event) => setNewSourceUnit(event.target.value as EnergyUnit)} className="min-w-0 rounded-lg border border-slate-200 bg-white px-2 py-2 text-xs font-semibold">
                  {energyUnits.map(unit => <option key={unit} value={unit}>{unit}</option>)}
                </select>
                <input
                  type="number"
                  aria-label="Rate per unit in rupees"
                  min="0"
                  step="0.01"
                  value={newSourceRate}
                  onChange={(event) => setNewSourceRate(Number(event.target.value))}
                  className="rounded-lg border border-slate-200 bg-white px-2 py-2 text-xs font-semibold"
                  placeholder="Rate"
                  required
                />
              </div>
              <Button type="submit" disabled={saving} className="w-full gap-2 bg-slate-900 text-white hover:bg-slate-800">
                <Save className="h-4 w-4" />
                Save Source
              </Button>
            </form>
            <div className="max-h-[300px] space-y-2 overflow-y-auto">
              {sources.map((source) => (
                <div key={source.id} className="rounded-xl border border-slate-200 bg-white p-3">
                  <p className="text-xs font-black text-slate-900">{source.source_name}</p>
                  <p className="text-xs font-semibold capitalize text-slate-500">{source.energy_type.replace(/_/g, " ")}</p>
                  <div className="mt-2 flex items-center gap-2">
                    <EnergyRateField label={"Default rate for " + source.source_name} value={source.default_rate_per_unit} disabled={saving} onSave={rate => updateSourceRate(source, rate)} />
                    <span className="text-xs font-semibold text-slate-500">per {source.unit}</span>
                  </div>
                </div>
              ))}
              {!sources.length ? <div className="rounded-xl border border-dashed border-slate-200 px-3 py-4 text-center text-sm font-semibold text-slate-500">No energy sources added.</div> : null}
            </div>
          </CardContent>
        </Card>
      </div>

      <div className="flex flex-wrap gap-2">
        {typeFilters.map((type) => (
          <button
            key={type}
            onClick={() => setFilterType(type)}
            className={`rounded-full px-3 py-1.5 text-xs font-bold capitalize transition ${
              filterType === type ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-600 hover:bg-slate-200"
            }`}
          >
            {type === "all" ? "All Types" : type.replace(/_/g, " ")}
          </button>
        ))}
      </div>

      <Card>
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/50 text-left text-slate-500">
                  <th className="px-5 py-3 font-medium">Machine / Source</th>
                  <th className="px-5 py-3 font-medium">Type</th>
                  <th className="px-5 py-3 font-medium">Open - Close</th>
                  <th className="px-5 py-3 font-medium">Consumed</th>
                  <th className="px-5 py-3 font-medium">Rate</th>
                  <th className="px-5 py-3 font-medium">Total Cost</th>
                  <th className="px-5 py-3 font-medium">Production</th>
                  <th className="px-5 py-3 font-medium">Cost / kg</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filtered.map((row) => {
                  const Icon = ENERGY_ICONS[row.energy_type] ?? BarChart3;
                  return (
                    <tr key={row.id} className="hover:bg-slate-50">
                      <td className="px-5 py-3">
                        <p className="text-xs font-bold text-slate-900">{entityLink("machine", row.machine_id)
                          ? <Link className="underline" href={`${entityLink("machine", row.machine_id)!.href}/energy`}>Open machine readings</Link>
                          : row.machine_id || "-"}</p>
                        <p className="text-xs font-semibold text-slate-500">{row.source_name || "Unspecified source"}</p>
                      </td>
                      <td className="px-5 py-3">
                        <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-xs font-bold capitalize text-slate-700">
                          <Icon className="h-3 w-3" />
                          {row.energy_type.replace(/_/g, " ")}
                        </span>
                      </td>
                      <td className="px-5 py-3 text-xs font-mono text-slate-700">
                        {row.opening_reading} - {row.closing_reading}
                      </td>
                      <td className="px-5 py-3 text-xs font-bold text-slate-900">
                        {row.consumption} {row.unit}
                      </td>
                      <td className="px-5 py-3 text-xs text-slate-600">
                        <EnergyRateField label={"Reading rate for " + (row.machine_id || row.source_name || row.id)} value={row.rate_per_unit} disabled={saving} onSave={rate => handleRateChange(row, rate)} />{" "}
                        / {row.unit}
                      </td>
                      <td className="px-5 py-3 text-xs font-black text-slate-900">₹{row.total_cost.toLocaleString("en-IN", { maximumFractionDigits: 2 })}</td>
                      <td className="px-5 py-3 text-xs text-slate-700">{row.production_kg.toLocaleString("en-IN")} kg</td>
                      <td className="px-5 py-3 text-xs font-black text-slate-900">{row.cost_per_kg == null ? "Not captured" : formatCurrency(row.cost_per_kg)}</td>
                    </tr>
                  );
                })}
                {!filtered.length && !loading ? (
                  <tr>
                    <td colSpan={8} className="px-5 py-8 text-center text-sm text-slate-500">
                      No readings for selected date and type.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      {showForm ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm" onClick={() => { if (!saving) setShowForm(false); }}>
          <div role="dialog" aria-modal="true" aria-labelledby="energy-dialog-title" className="max-h-full w-full max-w-xl overflow-y-auto rounded-3xl bg-white shadow-2xl" onClick={(event) => event.stopPropagation()}>
            <div className="flex items-center justify-between rounded-t-3xl bg-slate-900 p-5 text-white">
              <div>
                <p className="text-xs font-bold uppercase tracking-wider text-slate-400">New Reading</p>
                <h2 id="energy-dialog-title" className="text-lg font-black">Log Energy Consumption</h2>
              </div>
              <button type="button" aria-label="Close reading form" disabled={saving} onClick={() => setShowForm(false)} className="rounded-lg p-2 transition hover:bg-white/10">
                <X className="h-5 w-5" />
              </button>
            </div>
            <form onSubmit={handleSubmit} className="space-y-4 p-5">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="energy-machine" className="mb-1 block text-xs font-bold text-slate-700">Machine</label>
                  <input
                    id="energy-machine"
                    value={fMachine}
                    onChange={(event) => setFMachine(event.target.value)}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
                    placeholder="Press 1 (1800T)"
                    required
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-700">Energy Type</label>
                  <select
                    value={fType}
                    onChange={(event) => {
                      const type = event.target.value as EnergyType;
                      setFType(type);
                      setFUnit(defaultUnitForType(type));
                      setFSourceId("");
                      setFRate(0);
                    }}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
                  >
                    {energyTypes.map((type) => (
                      <option key={type} value={type}>
                        {type.replace(/_/g, " ")}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="col-span-2 rounded-xl border border-slate-200 bg-slate-50 p-3">
                  <div className="mb-2 flex gap-2">
                    <button
                      type="button"
                      onClick={() => setFSourceMode("existing")}
                      className={`rounded-full px-3 py-1 text-xs font-bold ${fSourceMode === "existing" ? "bg-slate-900 text-white" : "bg-white text-slate-700"}`}
                    >
                      Existing Source
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setFSourceMode("new");
                        setFUnit(defaultUnitForType(fType));
                      }}
                      className={`rounded-full px-3 py-1 text-xs font-bold ${fSourceMode === "new" ? "bg-slate-900 text-white" : "bg-white text-slate-700"}`}
                    >
                      New Source
                    </button>
                  </div>
                  {fSourceMode === "existing" ? (
                    <select
                      value={fSourceId}
                      onChange={(event) => {
                        setFSourceId(event.target.value);
                        const selected = sources.find((source) => source.id === event.target.value);
                        if (selected) {
                          setFRate(selected.default_rate_per_unit);
                          setFUnit(selected.unit as EnergyUnit);
                        }
                      }}
                      className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm"
                      required
                    >
                      <option value="">Select source</option>
                      {activeSourcesForType.map((source) => (
                        <option key={source.id} value={source.id}>
                          {source.source_name} ({source.unit})
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      value={fSourceName}
                      onChange={(event) => setFSourceName(event.target.value)}
                      className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm"
                      placeholder="Source name (Rooftop Solar, DG Set 2)"
                      required
                    />
                  )}
                </div>
                <div>
                  <label htmlFor="energy-opening" className="mb-1 block text-xs font-bold text-slate-700">Opening Reading</label>
                  <input id="energy-opening" type="number" min="0" step="0.01" value={fOpen} onChange={(event) => setFOpen(Number(event.target.value))} className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" required />
                </div>
                <div>
                  <label htmlFor="energy-closing" className="mb-1 block text-xs font-bold text-slate-700">Closing Reading</label>
                  <input id="energy-closing" type="number" min="0" step="0.01" value={fClose} onChange={(event) => setFClose(Number(event.target.value))} className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" required />
                </div>
                <div>
                  <label htmlFor="energy-unit" className="mb-1 block text-xs font-bold text-slate-700">Unit</label>
                  <select id="energy-unit" disabled={fSourceMode === "existing"} value={fUnit} onChange={(event) => setFUnit(event.target.value as EnergyUnit)} className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm">
                    {energyUnits.map(unit => <option key={unit} value={unit}>{unit}</option>)}
                  </select>
                </div>
                <div>
                  <label htmlFor="energy-reading-rate" className="mb-1 block text-xs font-bold text-slate-700">Rate / unit</label>
                  <input id="energy-reading-rate" type="number" min="0" step="0.01" value={fRate} onChange={(event) => setFRate(Number(event.target.value))} className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" required />
                </div>
                <div className="col-span-2">
                  <label htmlFor="energy-production" className="mb-1 block text-xs font-bold text-slate-700">Production (kg)</label>
                  <input id="energy-production" type="number" min="0" step="0.01" value={fProd} onChange={(event) => setFProd(Number(event.target.value))} className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" />
                </div>
              </div>

              {preview ? (
                <div className="rounded-xl border border-slate-100 bg-slate-50 p-3 text-xs">
                  <p>
                    Consumption: <b>{preview.consumption}</b> {fUnit}
                  </p>
                  <p>
                    Total Cost: <b>{formatCurrency(preview.totalCost)}</b>
                  </p>
                  {preview.costPerKg !== null ? (
                    <p>
                      Cost / kg: <b>{formatCurrency(preview.costPerKg)}</b>
                    </p>
                  ) : null}
                </div>
              ) : (
                <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-bold text-amber-800">
                  <AlertTriangle className="mr-1 inline h-3.5 w-3.5" />
                  {fClose < fOpen ? "Closing reading cannot be less than opening reading." : "Check the decimal places and amount range before saving."}
                </div>
              )}

              {errorMessage ? <p role="alert" className="text-sm font-semibold text-red-700">{errorMessage}</p> : null}
              <div className="flex justify-end gap-3">
                <Button type="button" variant="secondary" disabled={saving} onClick={() => setShowForm(false)}>
                  Cancel
                </Button>
                <Button type="submit" disabled={saving} className="bg-slate-900 text-white hover:bg-slate-800">
                  {saving ? "Saving..." : "Save Reading"}
                </Button>
              </div>
            </form>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function EnergyRateField({ label, value, disabled, onSave }: {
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

function Metric({ label, value, icon: Icon }: { label: string; value: string; icon: typeof Zap }) {
  return (
    <Card>
      <CardContent className="p-4">
        <div className="mb-1 flex items-center gap-2">
          <Icon className="h-4 w-4 text-slate-700" />
          <p className="text-xs font-bold uppercase tracking-wider text-slate-500">{label}</p>
        </div>
        <p className="text-2xl font-black text-slate-900">{value}</p>
      </CardContent>
    </Card>
  );
}
