// FS-105: reads a stored snapshot only when it has the shape the database enforces when it is written. The shapes are
// generated from the database, so the writer and the reader cannot drift apart.
import { jsonContracts } from "../../types/json-contracts.generated.ts";

type Shape = { readonly type: "object"; readonly keys?: { readonly [key: string]: string | Shape } } | { readonly type: "array"; readonly items?: Shape };
export type JsonContract = keyof typeof jsonContracts;
type KindOf<T extends string> = T extends `${infer Kind}?` ? KindOf<Kind> | null | undefined
  : T extends "string" ? string : T extends "number" ? number : T extends "boolean" ? boolean : T extends "object" ? Record<string, unknown> : T extends "array" ? unknown[] : unknown;
type Read<S> = S extends { readonly type: "array"; readonly items: infer Item } ? Read<Item>[]
  : S extends { readonly keys: infer Keys } ? { [K in keyof Keys]: Keys[K] extends string ? KindOf<Keys[K]> : Read<Keys[K]> } & Record<string, unknown> : unknown;
export type StoredJson<K extends JsonContract> = Read<(typeof jsonContracts)[K]["shape"]>;

const kindOf = (value: unknown) => value === null || value === undefined ? "null" : Array.isArray(value) ? "array" : typeof value;

/** The same rule as private.fs_json_matches: named keys must have their kind, "?" allows none, extra keys are kept. */
export function matchesShape(value: unknown, shape: Shape): boolean {
  if (value === null || value === undefined) return true;
  if (shape.type === "array") return Array.isArray(value) && (!shape.items || value.every(item => item !== null && matchesShape(item, shape.items!)));
  if (kindOf(value) !== "object") return false;
  return Object.entries(shape.keys ?? {}).every(([key, expected]) => {
    const found = (value as Record<string, unknown>)[key], kind = kindOf(found);
    if (typeof expected !== "string") return (kind === "object" || kind === "array") && matchesShape(found, expected);
    if (kind === "null") return expected.endsWith("?");
    return ["any", kind].includes(expected.replace(/\?$/, ""));
  });
}

/** The stored value, or an error naming the record kind. A malformed snapshot is never shown as empty or zero. */
export function readStoredJson<K extends JsonContract>(contract: K, value: unknown): StoredJson<K> {
  if (value === null || value === undefined || !matchesShape(value, jsonContracts[contract].shape as Shape)) {
    throw new Error(`The stored record is incomplete and cannot be shown (${jsonContracts[contract].meaning.toLowerCase()}).`);
  }
  return value as StoredJson<K>;
}
