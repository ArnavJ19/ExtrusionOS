// The record search of a form (lib/actions/record-picker.ts) for browser fixtures with a local database. The browser asks
// the fixture server, which reads as the signed-in person under row security. tests/fs-record-picker.test.mjs covers the action.
import { PICKER_KINDS, PICKER_LIMIT, PICKER_SEARCH, pickerOption, pickerTerm } from "../../lib/data/record-picker.ts";

export const recordPickerStub = actor => `export async function searchRecordsAction(input){return (await fetch('/record-picker',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({input,actor:${actor}})})).json()}`;
const tables = { customer: "customers", profile: "aluminium_profiles", die: "dies" };

export async function answerRecordPicker(f, { input: { kind, query = "", selected = null }, actor }) {
  if (!PICKER_KINDS.includes(kind)) throw Error("Unknown record kind");
  const { fields, order } = PICKER_SEARCH[kind];
  const rows = await f.asUser(`select id, ${fields.join(", ")} from public.${tables[kind]} where deleted_at is null and (id = $2 or ${fields.map(name => `${name} ilike $1`).join(" or ")})
    order by id is distinct from $2, ${order}, id limit ${PICKER_LIMIT + 1}`, [`%${pickerTerm(query)}%`, selected], actor);
  return { success: true, options: rows.slice(0, PICKER_LIMIT).map(row => pickerOption(kind, row)), more: rows.length > PICKER_LIMIT };
}
