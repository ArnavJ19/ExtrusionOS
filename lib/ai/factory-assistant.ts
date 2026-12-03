import { z } from "zod";

export const factoryModes = ["ask", "intake", "signals", "draft", "drawing"] as const;
export type FactoryMode = typeof factoryModes[number];
export const factoryDraftKinds = ["follow_up", "ncr", "handover"] as const;
export const factoryImageBytes = 2_000_000;

const documentText = z.string().trim().max(20_000).refine((value) => !value.includes("\0"));
export const factoryRequestSchema = z.discriminatedUnion("mode", [
  z.strictObject({ mode: z.literal("ask"), question: z.string().trim().min(3).max(300) }),
  z.strictObject({ mode: z.literal("signals") }),
  z.strictObject({ mode: z.literal("draft"), kind: z.enum(factoryDraftKinds), id: z.string().uuid() }),
  z.strictObject({
    mode: z.literal("intake"), kind: z.enum(["customer_po", "supplier_bill"]), text: documentText,
  }),
  z.strictObject({ mode: z.literal("drawing"), text: documentText }),
]);

export type FactoryRequest = z.infer<typeof factoryRequestSchema>;
export type FactoryEvidence = { label: string; detail: string; href: string };
export type FactoryAnswer = { title: string; description: string; evidence: FactoryEvidence[] };
export type FactorySignalGroup = FactoryAnswer & { group: "recovery" | "cast" | "payments" | "die" };
export type FactoryProposal =
  | { mode: "ask"; answer: FactoryAnswer }
  | { mode: "signals"; groups: FactorySignalGroup[] }
  | { mode: "draft"; answer: FactoryAnswer; text: string }
  | { mode: "intake"; kind: "customer_po" | "supplier_bill"; sourceName: string; sourceHash: string; text: string;
      reference: string | null; documentDate: string | null; lines: string[] }
  | { mode: "drawing"; weightKgPerM: number | null; ccdMm: number | null; weightBasis: string | null; evidence: string[] };

type FactoryQuestion = { kind: "late_orders" } | { kind: "die_recovery"; die: string; lastQuarter: boolean };

export function interpretFactoryQuestion(question: string): FactoryQuestion | null {
  if (/\b(late|delayed|overdue|missed)\b/i.test(question) && /\b(orders?|dispatch(?:es)?)\b/i.test(question)) {
    return { kind: "late_orders" };
  }
  const die = /\bdie\s+(?:no\.?\s*)?#?([a-z0-9][a-z0-9_-]{0,39})\b/i.exec(question);
  if (/\brecovery\b/i.test(question) && die && !/\b(?:week|month|year|quarter)\b/i.test(question.replace(/\b(?:this|last) quarter\b/gi, ""))) {
    return { kind: "die_recovery", die: die[1], lastQuarter: /\blast quarter\b/i.test(question) };
  }
  return null;
}

export function factoryQuarter(today: string, lastQuarter: boolean) {
  const [year, month] = today.split("-").map(Number);
  const monthIndex = Math.floor((month - 1) / 3) * 3 - (lastQuarter ? 3 : 0);
  const first = new Date(Date.UTC(year, monthIndex, 1));
  const end = new Date(Date.UTC(year, monthIndex + 3, 1));
  return { from: first.toISOString().slice(0, 10), until: end.toISOString().slice(0, 10) };
}

export function orderDelayReason(stage: string, billetsShort: unknown) {
  if (Number(billetsShort) > 0) return `${billetsShort} billets still short.`;
  return `Last recorded stage is ${stage.replaceAll("_", " ")}. Check the order history for the cause.`;
}

export function documentReference(text: string) {
  const ref = /^(?:customer\s+)?(?:p\.?o\.?|purchase order|invoice|bill)\s*(?:no\.?|number|ref(?:erence)?|#)?\s*[:#-]\s*([a-z\d][a-z\d./_-]{0,59})\s*$/im;
  const date = /^(?:(?:p\.?o\.?|invoice|bill)\s+)?date\s*:\s*(\d{4}-\d{2}-\d{2})\s*$/im;
  return { reference: ref.exec(text)?.[1] ?? null, documentDate: z.string().date().safeParse(date.exec(text)?.[1]).data ?? null };
}

export function drawingEstimate(text: string): Extract<FactoryProposal, { mode: "drawing" }> {
  const weight = /(?:weight|mass)(?: per metre| per meter)?\s*[:=]?\s*(\d+(?:\.\d+)?)\s*kg\s*\/\s*m\b/i.exec(text);
  const area = /(?:section|cross[- ]section(?:al)?) area\s*[:=]?\s*(\d+(?:\.\d+)?)\s*mm(?:\^?2|²)/i.exec(text);
  const ccd = /(?:\bccd\b|circumscribing circle(?: diameter)?)\s*[:=]?\s*(\d+(?:\.\d+)?)\s*mm\b/i.exec(text);
  const positive = (value?: string) => Number(value) > 0 && Number.isFinite(Number(value)) ? Number(value) : null;
  const declaredWeight = positive(weight?.[1]);
  const sectionArea = positive(area?.[1]);
  const declaredCcd = positive(ccd?.[1]);
  return {
    mode: "drawing",
    weightKgPerM: declaredWeight ?? (sectionArea === null ? null : sectionArea * 0.0027),
    ccdMm: declaredCcd,
    weightBasis: declaredWeight !== null ? "Drawing label" : sectionArea === null ? null : "Section area × 2,700 kg/m³",
    evidence: [declaredWeight !== null ? weight?.[0] : sectionArea !== null ? area?.[0] : null, declaredCcd !== null ? ccd?.[0] : null]
      .filter((value): value is string => Boolean(value)),
  };
}

export function permittedFactoryModes(role: string): FactoryMode[] {
  if (role === "owner" || role === "admin") return [...factoryModes];
  if (["sales", "sales_manager"].includes(role)) return ["intake", "draft", "drawing"];
  if (role === "accounts") return ["intake", "signals"];
  if (["factory_manager", "production_manager", "quality"].includes(role)) return ["signals", "draft"];
  return [];
}

export function canUseFactoryRequest(role: string, input: FactoryRequest) {
  if (!permittedFactoryModes(role).includes(input.mode)) return false;
  if (role === "owner" || role === "admin") return true;
  if (input.mode === "intake") return input.kind === "supplier_bill" ? role === "accounts" : ["sales", "sales_manager"].includes(role);
  if (input.mode === "draft") {
    if (input.kind === "ncr") return role === "quality" || role === "production_manager";
    if (input.kind === "handover") return ["factory_manager", "production_manager"].includes(role);
    return ["sales", "sales_manager"].includes(role);
  }
  return true;
}
