import { useEffect, useState } from "react";
import { getApprovedAlloySpecificationAction } from "@/lib/actions/fs-foundation";
import { compositionToEditableRows, compositionsMatch, getStandardAlloyComposition, normalizeCompositionRows, type AlloyComposition } from "@/lib/calculations/alloy-composition";
import { calculateFoundryFurnaceMix, calculateTotalBilletWeightKg } from "@/lib/calculations/foundry";
import type { ApprovedAlloySpecification } from "@/lib/quality/alloy-specifications";
import type { FormValues } from "./values";

type ChemistryField = "element" | "min" | "max";

function foundryMixFor(values: FormValues) {
  const totalWeight = calculateTotalBilletWeightKg(Number(values.billet_length_mm ?? 0), Number(values.billet_diameter_mm ?? 0), Number(values.billet_count ?? 0), Number(values.alloy_density_kg_m3 ?? 2700));
  try {
    return calculateFoundryFurnaceMix(totalWeight, Number(values.furnace_efficiency_percent ?? 80), Number(values.scrap_percentage ?? 0), Number(values.external_aluminium_percentage ?? 100));
  } catch {
    // Invalid intermediate typing must not crash the form; schema validation blocks saving.
    return { requiredFurnaceChargeKg: 0, scrapAluminiumKg: 0, externalAluminiumKg: 0 };
  }
}

export function applyFoundryMix(values: FormValues) {
  const mix = foundryMixFor(values);
  return { ...values, required_furnace_charge_kg: mix.requiredFurnaceChargeKg, scrap_aluminium_kg: mix.scrapAluminiumKg, external_aluminium_kg: mix.externalAluminiumKg, ingot_kg: mix.externalAluminiumKg };
}

/** The furnace mix and alloy chemistry of a heat plan. Limits come only from the approved specification. */
export function useHeatChemistry({ enabled, form, setForm }: {
  enabled: boolean; form: FormValues; setForm: (update: FormValues | ((previous: FormValues) => FormValues)) => void;
}) {
  const [approvedAlloys, setApprovedAlloys] = useState<Record<string, ApprovedAlloySpecification | null>>({});
  const [alloySpecificationError, setAlloySpecificationError] = useState<string | null>(null);

  function defaultCompositionFor(alloy: string) {
    return getStandardAlloyComposition(alloy, approvedAlloys[alloy.trim().toUpperCase()])?.composition ?? {};
  }

  function sourceForAlloy(alloy: string) {
    return getStandardAlloyComposition(alloy, approvedAlloys[alloy.trim().toUpperCase()])?.source ?? "";
  }

  useEffect(() => {
    if (!enabled || !form.alloy) return;
    let cancelled = false;
    const alloy = String(form.alloy);
    setAlloySpecificationError(null);
    getApprovedAlloySpecificationAction(alloy).then(result => {
      if (cancelled) return;
      if (!result.success) { setAlloySpecificationError(result.error); return; }
      const specification = result.specification;
      setApprovedAlloys(current => ({ ...current, [alloy.trim().toUpperCase()]: specification }));
      if (!specification) { setAlloySpecificationError("No approved specification for this alloy. Heat release remains blocked until quality approves its standard."); return; }
      setForm(current => {
        if (String(current.alloy) !== alloy) return current;
        const actual = current.alloy_composition_actual && Object.keys(current.alloy_composition_actual).length
          ? current.alloy_composition_actual as AlloyComposition : specification.limits;
        return { ...current, alloy_composition_default: specification.limits, alloy_composition_actual: actual,
          alloy_composition_source: `${specification.source_reference}; revision ${specification.revision}`,
          alloy_composition_altered: !compositionsMatch(specification.limits, actual) };
      });
    }).catch(() => { if (!cancelled) setAlloySpecificationError("The approved specification could not be loaded. Retry before relying on chemistry hints."); });
    return () => { cancelled = true; };
  }, [enabled, form.alloy]);

  function applyAlloyComposition(alloy: string, resetActual: boolean) {
    const defaultComposition = defaultCompositionFor(alloy);
    const source = sourceForAlloy(alloy);
    setForm((current) => {
      const existingActual = current.alloy_composition_actual && Object.keys(current.alloy_composition_actual).length ? current.alloy_composition_actual as AlloyComposition : defaultComposition;
      const actual = resetActual ? defaultComposition : existingActual;
      return {
        ...current,
        alloy,
        alloy_composition_default: defaultComposition,
        alloy_composition_actual: actual,
        alloy_composition_altered: !compositionsMatch(defaultComposition, actual),
        alloy_composition_source: source
      };
    });
  }

  useEffect(() => {
    if (!enabled) return;
    setForm((current) => {
      const next = applyFoundryMix(current);
      if (
        Number(current.required_furnace_charge_kg ?? 0) === next.required_furnace_charge_kg
        && Number(current.scrap_aluminium_kg ?? 0) === next.scrap_aluminium_kg
        && Number(current.external_aluminium_kg ?? 0) === next.external_aluminium_kg
      ) return current;
      return next;
    });
  }, [enabled, form.billet_length_mm, form.billet_diameter_mm, form.billet_count, form.alloy_density_kg_m3, form.furnace_efficiency_percent, form.scrap_percentage, form.external_aluminium_percentage]);

  function updateChemistryRow(index: number, field: ChemistryField, value: string) {
    const rows = compositionToEditableRows((form.alloy_composition_actual ?? {}) as AlloyComposition);
    rows[index] = { ...rows[index], [field]: value };
    const actual = normalizeCompositionRows(rows);
    const standard = (form.alloy_composition_default ?? {}) as AlloyComposition;
    setForm(current => ({ ...current, alloy_composition_actual: actual, alloy_composition_altered: !compositionsMatch(standard, actual) }));
  }

  function addChemistryRow() {
    const rows = compositionToEditableRows((form.alloy_composition_actual ?? {}) as AlloyComposition);
    const actual = normalizeCompositionRows([...rows, { element: `Element${rows.length + 1}`, min: "", max: "" }]);
    const standard = (form.alloy_composition_default ?? {}) as AlloyComposition;
    setForm(current => ({ ...current, alloy_composition_actual: actual, alloy_composition_altered: !compositionsMatch(standard, actual) }));
  }

  function removeChemistryRow(index: number) {
    const rows = compositionToEditableRows((form.alloy_composition_actual ?? {}) as AlloyComposition).filter((_, rowIndex) => rowIndex !== index);
    const actual = normalizeCompositionRows(rows);
    const standard = (form.alloy_composition_default ?? {}) as AlloyComposition;
    setForm(current => ({ ...current, alloy_composition_actual: actual, alloy_composition_altered: !compositionsMatch(standard, actual) }));
  }

  return { rows: enabled ? compositionToEditableRows((form.alloy_composition_actual ?? {}) as AlloyComposition) : [], error: alloySpecificationError,
    apply: applyAlloyComposition, update: updateChemistryRow, add: addChemistryRow, remove: removeChemistryRow };
}
