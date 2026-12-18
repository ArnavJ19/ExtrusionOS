// Phase 16 (§49–50): measures what evaluating the session helper once per statement (an init plan) saves against
// calling it once per row, over the full migration chain in PGlite. Synthetic rows only; prints medians in ms.
// PGlite is single-threaded WebAssembly, so the absolute numbers are higher than on the hosted database; the ratio is
// the finding. Usage: node --experimental-strip-types scripts/perf/rls-initplan-benchmark.mjs [rows=50000] [runs=7]
import { performance } from "node:perf_hooks";
import { createBatch4Fixture, ids as i } from "../lib/fs-batch4-fixture.mjs";

const rows = Number(process.argv[2] ?? 50000), runs = Number(process.argv[3] ?? 7);
const f = await createBatch4Fixture();
try {
  await f.db.exec(`
    create table public.p16_bench_bare(id bigint generated always as identity primary key, company_id uuid not null);
    create table public.p16_bench_wrapped(id bigint generated always as identity primary key, company_id uuid not null);
    alter table public.p16_bench_bare enable row level security; alter table public.p16_bench_wrapped enable row level security;
    create policy bare_read on public.p16_bench_bare for select to authenticated
      using (company_id = get_current_user_company_id() and get_current_user_role() in ('owner', 'admin', 'sales'));
    create policy wrapped_read on public.p16_bench_wrapped for select to authenticated
      using (company_id = (select get_current_user_company_id()) and (select get_current_user_role()) in ('owner', 'admin', 'sales'));
    grant select on public.p16_bench_bare, public.p16_bench_wrapped to authenticated;`);
  for (const table of ["p16_bench_bare", "p16_bench_wrapped"]) {
    await f.db.query(`insert into public.${table}(company_id) select case when g % 10 = 0 then $2::uuid else $1::uuid end from generate_series(1, $3) g`, [i.company, i.foreign, rows]);
  }
  await f.db.exec("analyze public.p16_bench_bare; analyze public.p16_bench_wrapped;");
  const time = async (table) => {
    const samples = [];
    let visible = 0;
    for (let n = 0; n < runs; n += 1) {
      await f.db.exec("begin; set local role authenticated;");
      await f.db.query("select set_config('request.jwt.claim.sub',$1,true)", [i.owner]);
      const t = performance.now();
      visible = (await f.db.query(`select count(*)::int n from public.${table}`)).rows[0].n;
      samples.push(performance.now() - t);
      await f.db.exec("rollback;");
    }
    samples.sort((a, b) => a - b);
    return { median: Math.round(samples[Math.floor(samples.length / 2)]), visible };
  };
  await time("p16_bench_bare"); await time("p16_bench_wrapped"); // warm up
  const bare = await time("p16_bench_bare"), wrapped = await time("p16_bench_wrapped");
  console.log(JSON.stringify({ rows, runs, visible_rows: { bare: bare.visible, wrapped: wrapped.visible },
    median_ms: { per_row_helper: bare.median, init_plan: wrapped.median }, speedup: Number((bare.median / Math.max(1, wrapped.median)).toFixed(1)) }));
} finally { await f.close(); }
