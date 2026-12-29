const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

/** Employees work with record numbers; an internal ID is only ever shown as a short tail that support can match. */
export function recordReference(value: string | null | undefined, fallback = "-"): string {
  if (!value) return fallback;
  return UUID.test(value) ? `Ref ${value.slice(-8).toUpperCase()}` : value;
}

/** Names for the people behind user IDs; anyone the reader may not see stays "Employee". */
export async function loadPeople(supabase: any, ids: (string | null | undefined)[]): Promise<Record<string, string>> {
  const wanted = [...new Set(ids.filter((id): id is string => !!id && UUID.test(id)))];
  if (!wanted.length) return {};
  const { data } = await supabase.from("app_users").select("id, full_name").in("id", wanted);
  return Object.fromEntries((data ?? []).map((row: { id: string; full_name: string | null }) => [row.id, row.full_name || "Employee"]));
}
