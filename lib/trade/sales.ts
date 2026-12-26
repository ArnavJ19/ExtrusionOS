// The AI sales worker. The database holds the list of work, decides what is due and does everything that needs no model by itself;
// this file only lets the model read the messages it is given and hands back what it read. It never sends, prices or decides.
import { AiError, extractRequirement, sectionTerms, toLines, withFiles, type AiConfig, type CommandLine } from "./ai.ts";

type Row = Record<string, any>;
export type SalesDeps = { config: AiConfig | null; call: (command: string, payload: Row) => Promise<any>; fetcher?: typeof fetch; wait?: (ms: number) => Promise<unknown> };
/** A wrong key or an unreadable answer does not get better by waiting; a person takes over at once. */
const FINAL = ["auth", "rejected", "invalid_json", "schema"];

async function readOne(deps: SalesDeps, config: AiConfig, job: Row) {
  const at = { id: job.id, lease: job.lease }, messages = withFiles(job.messages), existing = (job.existing ?? []) as CommandLine[];
  try {
    const names = await deps.call("sales.names", { ...at, terms: sectionTerms(messages) });
    const { data, run, error } = await extractRequirement(config, messages, Array.isArray(names) ? names : [], existing, deps.fetcher, deps.wait);
    if (!data) { await deps.call("sales.fail", { ...at, run, error: error?.replace(/ Enter the lines yourself.*$/, "") ?? "No answer", final: FINAL.includes(run.error_class ?? "") }); return false; }
    await deps.call("sales.result", { ...at, run, intent: data.intent, language: data.language, lines: toLines(data, existing) }); return true;
  } catch (e) {
    // The lease runs out by itself when even this report fails; then the database offers the work again.
    await deps.call("sales.fail", { ...at, run: { outcome: "provider_error", model: config.model, error_class: e instanceof AiError ? e.kind : "server" }, error: "The reading was interrupted." }).catch(() => undefined); throw e;
  }
}
/** Works off what is due. The first round makes papers and reads; the second makes the papers those readings led to. */
export async function runSales(deps: SalesDeps, limit = 3): Promise<{ read: number; failed: number; errors: string[] }> {
  const out = { read: 0, failed: 0, errors: [] as string[] };
  for (let round = 0; round < 2; round++) {
    let jobs: Row[]; try { jobs = await deps.call("sales.claim", { limit, model: Boolean(deps.config) }) ?? []; } catch (e) { out.errors.push(e instanceof Error ? e.message : "claim failed"); return out; }
    if (!jobs.length && round) break;
    await Promise.all(jobs.map(job => readOne(deps, deps.config!, job).then(ok => { if (ok) out.read++; else out.failed++; }, e => { out.failed++; out.errors.push(e instanceof Error ? e.message : "reading failed"); })));
    if (!jobs.length) break;
  }
  return out;
}
