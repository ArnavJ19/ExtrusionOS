export type AlloyElementRange = { min?: number; max?: number };
export type AlloyComposition = Record<string, AlloyElementRange>;

// Only a database-approved specification may supply default limits. Historical
// batch ranges remain display snapshots and never authorize chemistry release.
export function getStandardAlloyComposition(alloy: string, specification?: {
  alloy: string; status: string; source_reference: string; limits: AlloyComposition;
} | null): { source: string; composition: AlloyComposition } | null {
  if (!specification || specification.status !== "approved" || specification.alloy !== alloy.trim().toUpperCase()) return null;
  return { source: specification.source_reference, composition: specification.limits };
}

export function compositionToEditableRows(composition: AlloyComposition) {
  return Object.entries(composition).map(([element, range]) => ({ element, min: range.min ?? "", max: range.max ?? "" }));
}

export function normalizeCompositionRows(rows: { element: string; min: string | number; max: string | number }[]) {
  return rows.reduce<AlloyComposition>((composition, row) => {
    const element = row.element.trim();
    if (!element) return composition;
    const min = row.min === "" ? undefined : Number(row.min);
    const max = row.max === "" ? undefined : Number(row.max);
    composition[element] = { ...(Number.isFinite(min) ? { min } : {}), ...(Number.isFinite(max) ? { max } : {}) };
    return composition;
  }, {});
}

export function compositionsMatch(a: AlloyComposition, b: AlloyComposition) {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) =>
    Object.hasOwn(b, key) && a[key].min === b[key].min && a[key].max === b[key].max
  );
}

// AP-020 certificate preview only: mirrors private.ap8_alloy_spec (a test compares the two). These ranges never
// authorize chemistry release; release limits come only from a database-approved specification (above).
export const alloyCompositionSources = {
  wikipedia6063: "https://en.wikipedia.org/wiki/6063_aluminium_alloy",
  wikipedia6061: "https://en.wikipedia.org/wiki/6061_aluminium_alloy",
  wikipedia6082: "https://en.wikipedia.org/wiki/6082_aluminium_alloy",
  wikipedia6005: "https://en.wikipedia.org/wiki/6005_aluminium_alloy",
  wikipedia1050: "https://en.wikipedia.org/wiki/1050_aluminium_alloy",
  wikipedia1060: "https://en.wikipedia.org/wiki/1060_aluminium_alloy"
} as const;

export const standardAlloyCompositions: Record<string, { source: string; composition: AlloyComposition }> = {
  "6063": {
    source: alloyCompositionSources.wikipedia6063,
    composition: {
      Al: { min: 97.5, max: 99.35 },
      Mg: { min: 0.45, max: 0.9 },
      Si: { min: 0.2, max: 0.6 },
      Fe: { min: 0, max: 0.35 },
      Cr: { min: 0, max: 0.1 },
      Cu: { min: 0, max: 0.1 },
      Mn: { min: 0, max: 0.1 },
      Ti: { min: 0, max: 0.1 },
      Zn: { min: 0, max: 0.1 },
      OthersTotal: { min: 0, max: 0.15 }
    }
  },
  "6061": {
    source: alloyCompositionSources.wikipedia6061,
    composition: {
      Al: { min: 95.85, max: 98.56 },
      Mg: { min: 0.8, max: 1.2 },
      Si: { min: 0.4, max: 0.8 },
      Fe: { min: 0, max: 0.7 },
      Cu: { min: 0.15, max: 0.4 },
      Cr: { min: 0.04, max: 0.35 },
      Zn: { min: 0, max: 0.25 },
      Ti: { min: 0, max: 0.15 },
      Mn: { min: 0, max: 0.15 },
      OthersTotal: { min: 0, max: 0.15 }
    }
  },
  "6082": {
    source: alloyCompositionSources.wikipedia6082,
    composition: {
      Al: { min: 95.2, max: 98.3 },
      Cr: { min: 0, max: 0.25 },
      Cu: { min: 0, max: 0.1 },
      Fe: { min: 0, max: 0.5 },
      Mg: { min: 0.6, max: 1.2 },
      Mn: { min: 0.4, max: 1.0 },
      Si: { min: 0.7, max: 1.3 },
      Ti: { min: 0, max: 0.1 },
      Zn: { min: 0, max: 0.2 },
      OthersTotal: { min: 0, max: 0.15 }
    }
  },
  "6005": {
    source: alloyCompositionSources.wikipedia6005,
    composition: {
      Al: { min: 97.5, max: 99.0 },
      Cr: { min: 0, max: 0.1 },
      Cu: { min: 0, max: 0.1 },
      Fe: { min: 0, max: 0.35 },
      Mg: { min: 0.4, max: 0.6 },
      Mn: { min: 0, max: 0.1 },
      Si: { min: 0.6, max: 0.9 },
      Ti: { min: 0, max: 0.1 },
      Zn: { min: 0, max: 0.1 },
      OthersTotal: { min: 0, max: 0.15 }
    }
  },
  "1050": {
    source: alloyCompositionSources.wikipedia1050,
    composition: {
      Al: { min: 99.5 },
      Cu: { min: 0, max: 0.05 },
      Fe: { min: 0, max: 0.4 },
      Mg: { min: 0, max: 0.05 },
      Mn: { min: 0, max: 0.05 },
      Si: { min: 0, max: 0.25 },
      Ti: { min: 0, max: 0.03 },
      V: { min: 0, max: 0.05 },
      Zn: { min: 0, max: 0.05 }
    }
  },
  "1060": {
    source: alloyCompositionSources.wikipedia1060,
    composition: {
      Al: { min: 99.6 },
      Cu: { min: 0, max: 0.05 },
      Fe: { min: 0, max: 0.35 },
      Mg: { min: 0, max: 0.03 },
      Mn: { min: 0, max: 0.03 },
      Si: { min: 0, max: 0.25 },
      Ti: { min: 0, max: 0.03 },
      V: { min: 0, max: 0.05 },
      Zn: { min: 0, max: 0.05 }
    }
  }
};

// AP-020: the elements a billet mill test certificate reports, checked against the alloy's standard limits.
// private.ap8_alloy_spec / ap8_chem_check in the database are authoritative (a test compares the two).
export const MTC_ELEMENTS = ["Si", "Fe", "Cu", "Mn", "Mg", "Zn", "Ti"] as const;
export type MtcElement = (typeof MTC_ELEMENTS)[number];
export type ChemistryValues = Partial<Record<Lowercase<MtcElement>, number | null>>;
export type ChemistryCheck = {
  result: "in_spec" | "out_of_spec" | "incomplete" | "unknown_alloy";
  out: { element: MtcElement; value: number; min: number; max: number }[];
  missing: MtcElement[];
  alloy: string | null;
};

/** "AA6063", "6063-T5" and "6063" all name 6063. */
export function alloyNumber(alloy: string | null | undefined) {
  return /([0-9]{4})/.exec(String(alloy ?? "").toUpperCase())?.[1] ?? null;
}

/** Min and max % for each certificate element of a standard alloy (an unspecified minimum is 0). */
export function alloyChemistrySpec(alloy: string | null | undefined): Record<MtcElement, [number, number]> | null {
  const number = alloyNumber(alloy);
  const composition = number ? standardAlloyCompositions[number]?.composition : null;
  if (!composition) return null;
  return Object.fromEntries(MTC_ELEMENTS.map(element => [element, [composition[element]?.min ?? 0, composition[element]?.max ?? 100]])) as Record<MtcElement, [number, number]>;
}

export function checkChemistry(alloy: string | null | undefined, values: ChemistryValues): ChemistryCheck {
  const spec = alloyChemistrySpec(alloy);
  if (!spec) return { result: "unknown_alloy", out: [], missing: [], alloy: alloyNumber(alloy) };
  const out: ChemistryCheck["out"] = []; const missing: MtcElement[] = [];
  for (const element of MTC_ELEMENTS) {
    const value = values[element.toLowerCase() as Lowercase<MtcElement>];
    if (value === null || value === undefined || !Number.isFinite(value)) { missing.push(element); continue; }
    const [min, max] = spec[element];
    if (value < min || value > max) out.push({ element, value, min, max });
  }
  return { result: out.length ? "out_of_spec" : missing.length ? "incomplete" : "in_spec", out, missing, alloy: alloyNumber(alloy) };
}
