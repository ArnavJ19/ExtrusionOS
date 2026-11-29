import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { build } from "esbuild";
import postcss from "postcss";
import tailwindcss from "tailwindcss";
import loadConfig from "tailwindcss/loadConfig.js";
import { createBatch4Fixture, ids } from "./fs-batch4-fixture.mjs";
import { createNov7ActionsFixture } from "./nov-batch7-actions-fixture.mjs";

// Mounts the cost, KPI and management reporting screens (FS-12/38/74/77/123/132/133) in a browser. The real server
// actions (lib/actions/fs-costing, fs-batch4 and intelligence) run against the replayed local SQL as the chosen
// employee, and the MIS PDF is built by the real builder from the stored pack. Synthetic data only; no hosted database.
export async function createCostBrowserFixture() {
  const f = await createBatch4Fixture();
  const actions = {
    costing: createNov7ActionsFixture("../../lib/actions/fs-costing.ts"),
    b4: createNov7ActionsFixture("../../lib/actions/fs-batch4.ts"),
    intel: createNov7ActionsFixture("../../lib/actions/intelligence.ts")
  };
  const { buildMisPackPdf } = await import("../../lib/pdf/mis-pack-pdf.ts");
  let queue = Promise.resolve();
  const serialized = work => { const result = queue.then(work); queue = result.catch(() => {}); return result; };
  const rpcFor = actor => async (name, body) => {
    try { return { data: await f.call(name, body.p_command, body.p_payload, actor), error: null }; }
    catch (error) { return { data: null, error: { code: error.code, message: error.message } }; }
  };
  async function as(fx, actor) {
    const user = (await f.db.query("select company_id,role,is_active,dealer_id,full_name from app_users where id=$1", [actor])).rows[0];
    fx.state.context = { companyId: user?.company_id, userId: actor, role: user?.role, dealerId: user?.dealer_id ?? null, fullName: user?.full_name };
    fx.state.authenticated = !!user?.is_active; fx.state.rpcHandler = rpcFor(actor);
  }
  const call = (kind, fn) => `export const ${fn}=async(rpc,command,payload={})=>{window.calls.push({rpc,command});const r=await fetch('/call',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({kind:'${kind}',fn:'${fn}',args:[rpc,command,payload],actor:window.config.userId})});return r.json()};`;
  const aliases = {
    "next/link": "import React from 'react';export default function Link({href,children,onClick,prefetch,...props}){return <a href={href} onClick={event=>{event.preventDefault();onClick?.(event);window.navigations.push(href);window.follow?.(href)}} {...props}>{children}</a>}",
    "next/navigation": "export const useRouter=()=>({refresh:()=>{},push:href=>{window.navigations.push(href);window.follow?.(href)},replace:href=>window.navigations.push(href)});export const usePathname=()=>window.pathname||'/';export const useSearchParams=()=>new URLSearchParams();",
    "@/lib/actions/fs-costing": call("costing", "fsCostingAction"),
    "@/lib/actions/fs-batch4": call("b4", "fsBatch4Action"),
    "@/lib/actions/intelligence": call("intel", "intelligenceAction") + "export const correctionPhotoUrlAction=async()=>({success:false,error:'n/a'});",
    // The order-to-cash UI pieces import the Autopilot action; these screens never call it.
    "@/lib/actions/autopilot": "export const autopilotAction=async()=>({success:false,error:'Not part of this fixture.'});",
    "@/lib/supabase/browser": "export function createClient(){return {channel(){const c={on(){return c},subscribe(cb){setTimeout(()=>cb('SUBSCRIBED'),10);return c}};return c},removeChannel:async()=>{}}}",
    "sonner": "export const toast={error:()=>{},success:()=>{}};"
  };
  const entry = `
    import React from 'react';import {createRoot} from 'react-dom/client';
    import {CostingOverview,CostJobsDatabase,CostJobDetail,ProfitByDimension,VarianceReport,CostRates,EnergyAllocation} from './components/modules/costing/costing';
    import {MisPacks,MisPackView,BudgetEditor} from './components/modules/costing/mis';
    import {CostTabs} from './components/modules/costing/shared';
    import {CockpitClient} from './components/modules/intelligence/cockpit';
    import {KpiValues} from './components/modules/fs-batch4/kpi-values';
    Object.assign(window,{calls:[],navigations:[]});window.ids=${JSON.stringify(ids)};window.config={userId:window.ids.owner};
    const root=createRoot(document.getElementById('app'));
    const H=({title,sub,tab,children})=><><div><h1 className='text-3xl font-bold tracking-tight'>{title}</h1>{sub?<p className='mt-1 text-sm text-slate-600'>{sub}</p>:null}</div>{tab?<CostTabs current={tab}/>:null}{children}</>;
    const screens={
      overview:()=><H title='Costing' sub='Actual cost per job, per kg and per order from recorded production, purchases, readings and bills.' tab='/insights/costing'><CostingOverview/></H>,
      jobs:o=><H title='Job cost database' sub='Every completed job with its actual cost, searchable and sortable, 10 rows a page.' tab='/insights/costing/database'><CostJobsDatabase initialState={o.state||'all'}/></H>,
      job:o=><H title='Job cost' sub="One job's actual cost line by line against its quotation, with the basis of each line." tab='/insights/costing/database'><CostJobDetail id={o.id}/></H>,
      profit:()=><H title='Actual profit' sub='Profit per order, customer, profile, die and press from fully costed, invoiced jobs.' tab='/insights/costing/profit'><ProfitByDimension/></H>,
      variance:o=><H title='Estimate against actual' sub='Quoted recovery, scrap and cost against what each job did, and the standard-recovery suggestions.' tab='/insights/costing/variance'><VarianceReport canDecide={o.decide!=='0'}/></H>,
      rates:()=><H title='Costing rates' sub='Press-hour, electricity and scrap-credit rates the costing spine uses, with their history.' tab='/insights/costing/rates'><CostRates/></H>,
      energy:()=><H title='Energy into job cost' sub='Production kg on each energy reading from completed jobs, and its cost shared between the jobs pressed.' tab='/insights/costing/energy'><EnergyAllocation/></H>,
      mis:()=><H title='MIS packs' sub='The monthly management pack against budget and last year, issued on the first working day.' tab='/insights/mis'><MisPacks canGenerate/></H>,
      pack:o=><H title='MIS pack' sub='One issued MIS pack, as stored. The PDF prints the same rows.' tab='/insights/mis'><MisPackView id={o.id}/></H>,
      budget:()=><H title='Budget' sub='Monthly targets for tonnes, recovery, conversion cost, net invoicing and collections.' tab='/insights/mis/budget'><BudgetEditor/></H>,
      cockpit:()=><H title='Owner cockpit' sub='Yesterday, now and the exceptions; the same figures as the morning brief.'><CockpitClient/></H>,
      kpis:()=><H title='KPI dictionary' sub='Each number defined once. Tap the i beside a figure for how it is calculated.'><KpiValues/></H>
    };
    window.mount=(screen,userId,o={})=>{window.config.userId=userId;window.pathname='/'+screen;window.current={screen,userId,o};
      root.render(<main key={Date.now()} className='mx-auto min-w-0 max-w-6xl space-y-5 p-4'>{screens[screen](o)}</main>);};
    window.follow=href=>{const u=new URL(href,location.origin);const p=u.pathname;const c=window.current;let m=null;
      const j=p.match(/^\\/insights\\/costing\\/jobs\\/([0-9a-f-]{36})$/);if(j)m=['job',{id:j[1]}];
      const k=p.match(/^\\/insights\\/mis\\/([0-9a-f-]{36})$/);if(k)m=['pack',{id:k[1]}];
      const map={'/insights/costing':'overview','/insights/costing/database':'jobs','/insights/costing/profit':'profit','/insights/costing/variance':'variance','/insights/costing/rates':'rates','/insights/costing/energy':'energy','/insights/mis':'mis','/insights/mis/budget':'budget','/insights/kpis':'kpis','/insights/cockpit':'cockpit'};
      if(!m&&map[p])m=[map[p],{}];if(m)window.mount(m[0],c.userId,m[1]);};
    const qs=new URLSearchParams(location.search);
    if(qs.get('screen'))window.mount(qs.get('screen'),qs.get('user')||window.ids.owner,Object.fromEntries([...qs.entries()].filter(([k])=>!['screen','user'].includes(k))));
  `;
  const bundle = await build({ stdin: { contents: entry, loader: "tsx", sourcefile: "cost-browser.tsx", resolveDir: process.cwd() }, bundle: true, write: false, platform: "browser", format: "iife", jsx: "automatic",
    define: { "process.env.NODE_ENV": '"test"', "process.env": "{}" }, plugins: [{ name: "cost-boundaries", setup(api) {
      for (const key of Object.keys(aliases)) api.onResolve({ filter: new RegExp("^" + key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$") }, () => ({ path: key, namespace: "boundary" }));
      api.onLoad({ filter: /.*/, namespace: "boundary" }, ({ path }) => ({ contents: aliases[path], loader: "tsx", resolveDir: process.cwd() }));
    } }] });
  const config = loadConfig(process.cwd() + "/tailwind.config.ts");
  const css = await postcss([tailwindcss({ ...config, content: [...(Array.isArray(config.content) ? config.content : []), "./components/modules/costing/**/*.tsx", "./components/modules/intelligence/*.tsx", "./components/modules/fs-batch4/*.tsx", { raw: entry, extension: "tsx" }] })])
    .process(readFileSync("app/globals.css", "utf8"), { from: undefined });
  const json = (response, status, body) => { response.statusCode = status; response.setHeader("content-type", "application/json"); response.end(JSON.stringify(body)); };
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, "http://127.0.0.1"), path = url.pathname;
    const chunks = []; for await (const part of request) chunks.push(part);
    try {
      if (path === "/call") {
        const { kind, fn, args, actor } = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        const fx = actions[kind];
        json(response, 200, await serialized(async () => { await as(fx, actor); return fx.actions[fn](...args); }));
      } else if (path.startsWith("/api/pdf/mis/")) {
        // The same steps as app/api/pdf/mis/[id]: the stored pack through public.fs_mis as the person, then the real builder.
        const id = path.split("/").pop(), actor = url.searchParams.get("user") ?? ids.owner;
        const p = await serialized(() => f.call("fs_mis", "pack", { id }, actor));
        const bytes = await buildMisPackPdf({ pack: p.data, version: p.version, generatedAt: p.generated_at, generatedBy: p.generated_by, source: p.source });
        response.setHeader("content-type", "application/pdf"); response.end(Buffer.from(bytes));
      } else if (path === "/bundle.js") { response.setHeader("content-type", "text/javascript"); response.end(bundle.outputFiles[0].text); }
      else if (path === "/style.css") { response.setHeader("content-type", "text/css"); response.end(css.css); }
      else {
        response.setHeader("content-type", "text/html");
        response.end(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css"><style>:root{--font-jakarta:"Segoe UI",system-ui,sans-serif}</style><title>Cost and MIS fixture</title>
          <body class="bg-[#f7f7f8]"><div id="app"></div><script src="/bundle.js"></script></body></html>`);
      }
    } catch (error) { json(response, 500, { success: false, error: "Synthetic fixture boundary failed: " + error.message }); }
  });
  await new Promise(resolve => server.listen(Number(process.env.COST_FIXTURE_PORT ?? 0), "127.0.0.1", resolve));
  const port = server.address().port, base = `http://127.0.0.1:${port}`;
  return { f, ids, base, run: work => serialized(work), start: () => serialized(() => f.start()), rollback: () => serialized(() => f.rollback()),
    close: async () => { await new Promise(resolve => server.close(resolve)); await f.close(); } };
}
