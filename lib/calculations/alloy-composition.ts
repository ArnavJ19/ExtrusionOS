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
