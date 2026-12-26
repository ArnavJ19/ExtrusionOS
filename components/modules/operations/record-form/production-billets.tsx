"use client";

import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { BilletPlanNote } from "@/components/modules/billet-plan-note";
import { Button } from "@/components/ui/button";
import type { createClient } from "@/lib/supabase/browser";
import { getErrorMessage } from "@/lib/utils/errors";
import type { FormValues, LookupMap } from "./values";

/** Cast billets that fit the selected order and profile, and the ones chosen for this run. */
export function useProductionBillets({ enabled, supabase, companyId, recordId, form, lookups }: {
  enabled: boolean; supabase: ReturnType<typeof createClient>; companyId: string; recordId?: string; form: FormValues; lookups: LookupMap;
}) {
  const [availableBillets, setAvailableBillets] = useState<any[]>([]);
  const [selectedBillets, setSelectedBillets] = useState<Set<string>>(new Set());
  const [billetsLoading, setBilletsLoading] = useState(false);
  const [billetsLoadError, setBilletsLoadError] = useState<string | null>(null);
  const billetsRequest = useRef(0);
  useEffect(() => () => { billetsRequest.current++; }, []);

  async function loadAvailableBillets() {
    const request = ++billetsRequest.current;
    setBilletsLoading(true);
    setBilletsLoadError(null);
    try {
      let orFilter = "status.eq.cast,status.eq.allocated";
      if (recordId) orFilter += `,production_job_id.eq.${recordId}`;
      const { data, error } = await supabase
        .from("foundry_billets")
        .select("id, billet_code, alloy, temper, weight_kg, status, order_id, production_job_id, billet_diameter_inch, source_type")
        .eq("company_id", companyId)
        .or(orFilter)
        .order("created_at", { ascending: true });
        
      if (error) throw error;
      if (request !== billetsRequest.current) return;
      const profile = lookups.profile_id?.find((p: any) => p.value === form.profile_id);
      const reqDiameter = profile?.billet_diameter_required_inch;
      const reqAlloy = profile?.alloy;
      
       const filtered = (data ?? []).filter((b: any) => {
          if (recordId && b.production_job_id === recordId) return true;
          if (b.status === "allocated" && b.order_id === form.order_id && !b.production_job_id) return true;
          if (b.status !== "cast") return false;
          if (b.order_id && b.order_id !== form.order_id) return false;
          if (reqDiameter && Number(b.billet_diameter_inch) !== Number(reqDiameter)) return false;
          if (reqAlloy && String(b.alloy ?? "").toLowerCase() !== String(reqAlloy).toLowerCase()) return false;
          return true;
       });
      
      setAvailableBillets(filtered);
      if (recordId && selectedBillets.size === 0) {
        setSelectedBillets(new Set(filtered.filter((b: any) => b.production_job_id === recordId).map((b: any) => b.id)));
      }
    } catch (err) {
      if (request !== billetsRequest.current) return;
      const message = getErrorMessage(err, "Could not load compatible billets");
      setAvailableBillets([]);
      setBilletsLoadError(message);
      toast.error(message);
    } finally {
      if (request === billetsRequest.current) setBilletsLoading(false);
    }
  }

  useEffect(() => {
    if (enabled && (form.order_id || form.profile_id) && lookups.profile_id) {
      void loadAvailableBillets();
    }
  }, [enabled, form.order_id, form.profile_id, lookups.profile_id, recordId]);

  return {
    available: availableBillets, selected: selectedBillets, loading: billetsLoading, error: billetsLoadError,
    select: setSelectedBillets, reload: () => void loadAvailableBillets(),
    /** Another order was chosen: forget its billets and ignore any read still on its way. */
    clear() { billetsRequest.current++; setSelectedBillets(new Set()); setAvailableBillets([]); },
  };
}

export function ProductionBilletPicker({ billets, plannedKg, recoveryPercent, required }: {
  billets: ReturnType<typeof useProductionBillets>; plannedKg: any; recoveryPercent: any; required: number;
}) {
  return (
        <div className="mt-6 border-t border-slate-200 pt-5">
          <h3 className="mb-3 text-sm font-semibold text-slate-900">Allocate Billets for Production</h3>
          {billets.loading ? (
            <div className="text-sm text-slate-500">Loading available billets...</div>
          ) : billets.error ? (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
              <p className="font-semibold">Billet availability was not loaded. Do not treat this as a stock shortage.</p>
              <p className="mt-1">{billets.error}</p>
              <Button type="button" variant="secondary" className="mt-3 px-3 py-1.5 text-xs" onClick={() => void billets.reload()}>Retry billet lookup</Button>
            </div>
          ) : billets.available.length === 0 ? (
            <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
              No compatible cast billets available for this order and profile diameter. You cannot start production until billets are cast.
            </div>
          ) : (
            <div className="space-y-3">
              <BilletPlanNote plannedKg={plannedKg} recoveryPercent={recoveryPercent} billets={billets.available} selected={billets.available.filter((billet) => billets.selected.has(billet.id))} />
              <div className="text-sm text-slate-600">
                Required for full order: <strong className="text-slate-900">{required}</strong> &middot; 
                Selected for this run: <strong className={billets.selected.size <= 0 ? "text-red-600" : billets.selected.size < required ? "text-orange" : "text-green-600"}>{billets.selected.size}</strong>
                {billets.selected.size > 0 && billets.selected.size < required ? <span className="ml-2 font-semibold text-orange">Partial production run</span> : null}
              </div>
              <div className="grid max-h-64 gap-2 overflow-y-auto rounded-lg border border-slate-200 p-2 sm:grid-cols-2 md:grid-cols-3">
                {billets.available.map(billet => {
                  const isSelected = billets.selected.has(billet.id);
                  return (
                    <label key={billet.id} className={`flex cursor-pointer items-center gap-3 rounded-lg border p-3 transition-colors ${isSelected ? "border-orange bg-orange/5" : "border-slate-200 hover:bg-slate-50"}`}>
                      <input type="checkbox" className="h-4 w-4 rounded border-slate-300 text-orange focus:ring-orange" checked={isSelected} onChange={(e) => {
                        const next = new Set(billets.selected);
                        if (e.target.checked) next.add(billet.id);
                        else next.delete(billet.id);
                        billets.select(next);
                      }} />
                      <div className="flex flex-col">
                        <span className="text-sm font-medium text-slate-900">{billet.billet_code}</span>
                        <span className="text-xs text-slate-500">{billet.alloy} &middot; {billet.billet_diameter_inch} in &middot; {billet.source_type} &middot; {billet.weight_kg} kg</span>
                      </div>
                    </label>
                  );
                })}
              </div>
            </div>
          )}
        </div>
  );
}
