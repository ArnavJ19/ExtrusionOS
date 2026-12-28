import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { build } from "esbuild";
import postcss from "postcss";
import tailwindcss from "tailwindcss";
import loadConfig from "tailwindcss/loadConfig.js";
import { createBatch4Fixture, ids } from "./fs-batch4-fixture.mjs";
import { createNov7ActionsFixture } from "./nov-batch7-actions-fixture.mjs";

// Mounts the shop-floor and safety screens (FS-33/34/35/59/60/87) in a browser. The real gateway action
// (lib/actions/autopilot.ts → public.ap_floor, public.ap_offline) and the wall's read (lib/actions/intelligence.ts →
// public.fs_wall) run against the replayed local SQL as the chosen employee. Uploads land in synthetic storage and in
// storage.objects, so the gateway's "the file was stored" check is the real one. Realtime is a stub that reports live.
// Synthetic data only; no hosted database is involved.
export async function createShopFloorBrowserFixture() {
  const f = await createBatch4Fixture();
  const autopilot = createNov7ActionsFixture("../../lib/actions/autopilot.ts");
  const intelligence = createNov7ActionsFixture("../../lib/actions/intelligence.ts");
  const storage = {};
  let queue = Promise.resolve();
  const serialized = work => { const result = queue.then(work); queue = result.catch(() => {}); return result; };
  const rpcFor = actor => async (name, body) => {
    try { return { data: await f.call(name, body.p_command, body.p_payload, actor), error: null }; }
    catch (error) { return { data: null, error: { code: error.code, message: error.message } }; }
  };
  async function as(fixture, actor) {
    const user = (await f.db.query("select company_id,role,is_active,dealer_id,full_name from app_users where id=$1", [actor])).rows[0];
    fixture.state.context = { companyId: user?.company_id, userId: actor, role: user?.role, dealerId: user?.dealer_id ?? null, fullName: user?.full_name };
    fixture.state.authenticated = !!user?.is_active; fixture.state.rpcHandler = rpcFor(actor);
  }
  const aliases = {
    "next/link": "import React from 'react';export default function Link({href,children,onClick,prefetch,...props}){return <a href={href} onClick={event=>{event.preventDefault();onClick?.(event);window.navigations.push(href);window.follow?.(href)}} {...props}>{children}</a>}",
    "next/navigation": "export const useRouter=()=>({refresh:()=>{window.refreshes++;window.remount?.()},push:href=>{window.navigations.push(href);window.follow?.(href)},replace:href=>window.navigations.push(href)});export const usePathname=()=>window.pathname||'/';export const useSearchParams=()=>new URLSearchParams(location.search);",
    "@/lib/actions/autopilot": "export const autopilotAction=async(rpc,command,payload={})=>{window.calls.push({rpc,command});if(window.offline)throw new Error('offline');const r=await fetch('/call',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({fn:'autopilot',args:[rpc,command,payload],actor:window.config.userId})});return r.json()};",
    "@/lib/actions/intelligence": "export const intelligenceAction=async(rpc,command,payload={})=>{const r=await fetch('/call',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({fn:'intelligence',args:[rpc,command,payload],actor:window.config.userId})});return r.json()};",
    "@/lib/supabase/browser": `export function createClient(){return {
      storage:{from:bucket=>({upload:async(path,blob)=>{const r=await fetch('/upload?bucket='+bucket+'&path='+encodeURIComponent(path),{method:'POST',body:await blob.arrayBuffer()});window.uploads.push(path);return r.ok?{data:{path},error:null}:{data:null,error:{message:'upload failed'}}},
        createSignedUrl:async path=>({data:{signedUrl:'/files/'+encodeURIComponent(bucket+'/'+path)},error:null})})},
      channel(){const c={on(){return c},subscribe(cb){setTimeout(()=>cb('SUBSCRIBED'),10);return c}};return c},removeChannel:async()=>{}}}`
  };
  const entry = `
    import React from 'react';import {createRoot} from 'react-dom/client';
    import {FloorApp} from './components/modules/floor/floor-app';
    import {HelpBoardScreen,IncidentNewScreen,ChecklistScreen} from './components/modules/floor/screens';
    import {MyPin,PressLabels,SyncConflicts,HelpReport,HelpHistory,HelpRoutes} from './components/modules/floor/floor-admin';
    import {SafetyOverview,IncidentDatabase,IncidentDetail,PermitList,PermitNew,PermitDetail,ChecklistHistory,PpeRegister} from './components/modules/safety/safety';
    import {WallClient} from './components/modules/intelligence/wall';
    import {RecordMedia} from './components/modules/floor/media-capture';
    window.ids=${JSON.stringify(ids)};Object.assign(window,{calls:[],refreshes:0,navigations:[],uploads:[]});
    const root=createRoot(document.getElementById('app'));window.config={userId:window.ids.owner};
    const H=({title,children})=><><h1 className='text-2xl font-black'>{title}</h1>{children}</>;
    window.mount=async(screen,userId,o={})=>{
      window.config.userId=userId;window.pathname='/'+screen;const ctx=await (await fetch('/ctx?user='+userId)).json();window.current={screen,userId,o};
      const common={companyId:ctx.companyId,userId,userName:ctx.fullName,lang:o.lang||'en',bilingual:o.bi==='1'};let node;
      if(screen==='hub')node=<FloorApp {...common} role={ctx.role}/>;
      else if(screen==='station')node=<FloorApp {...common} role={ctx.role} station={o.station||'press'}/>;
      else if(screen==='help')node=<HelpBoardScreen {...common}/>;
      else if(screen==='incident-new')node=<IncidentNewScreen {...common}/>;
      else if(screen==='checks')node=<ChecklistScreen {...common}/>;
      else if(screen==='pin')node=<MyPin lang={common.lang} bilingual={common.bilingual} canIssueBadges={o.badges==='1'}/>;
      else if(screen==='labels')node=<PressLabels/>;
      else if(screen==='sync')node=<SyncConflicts/>;
      else if(screen==='help-db')node=<H title='Help calls'><HelpReport/><HelpHistory/><HelpRoutes/></H>;
      else if(screen==='safety')node=<H title='Safety'><SafetyOverview/></H>;
      else if(screen==='incidents')node=<H title='Incident database'><IncidentDatabase/></H>;
      else if(screen==='incident')node=<H title='Incident'><IncidentDetail id={o.id} companyId={ctx.companyId}/></H>;
      else if(screen==='permits')node=<H title='Permits to work'><PermitList/></H>;
      else if(screen==='permit-new')node=<H title='Request a permit to work'><PermitNew machines={JSON.parse(o.machines||'[]')}/></H>;
      else if(screen==='permit')node=<H title='Permit to work'><PermitDetail id={o.id} companyId={ctx.companyId}/></H>;
      else if(screen==='check-db')node=<H title='Daily safety checks'><ChecklistHistory/></H>;
      else if(screen==='ppe')node=<H title='PPE register'><PpeRegister/></H>;
      else if(screen==='wall')node=<H title='Presses now'><WallClient/></H>;
      else if(screen==='breakdown')node=<H title='Breakdown photos and voice'><RecordMedia parentKind='breakdown' parentId={o.id}/></H>;
      root.render(<main key={Date.now()} className='mx-auto min-w-0 max-w-6xl space-y-5 p-4'>{node}</main>);
    };
    window.follow=href=>{const u=new URL(href,location.origin);const p=u.pathname;const c=window.current;const map={'/floor':['hub',{}],'/floor/help':['help',{}],'/safety/new':['incident-new',{}],'/floor/pin':['pin',{}],
      '/safety':['safety',{}],'/safety/database':['incidents',{}],'/safety/permits':['permits',{}]};
      let m=map[p];const st=p.match(/^\\/floor\\/(press|saw|ageing|qc_bench|packing|gate|furnace|stores)$/);if(st)m=['station',{station:st[1]}];
      const inc=p.match(/^\\/safety\\/([0-9a-f-]{36})$/);if(inc)m=['incident',{id:inc[1]}];const pm=p.match(/^\\/safety\\/permits\\/([0-9a-f-]{36})$/);if(pm)m=['permit',{id:pm[1]}];
      if(m)window.mount(m[0],c.userId,{lang:c.o.lang,bi:c.o.bi,...m[1]});};
    window.remount=()=>{const c=window.current;if(c)window.mount(c.screen,c.userId,c.o)};
    const qs=new URLSearchParams(location.search);
    if(qs.get('screen'))window.mount(qs.get('screen'),qs.get('user')||window.ids.owner,Object.fromEntries([...qs.entries()].filter(([k])=>!['screen','user'].includes(k))));
  `;
  const bundle = await build({ stdin: { contents: entry, loader: "tsx", sourcefile: "shop-floor-browser.tsx", resolveDir: process.cwd() }, bundle: true, write: false, platform: "browser", format: "iife", jsx: "automatic",
    define: { "process.env.NODE_ENV": '"test"', "process.env": "{}" }, plugins: [{ name: "shop-floor-boundaries", setup(api) {
      for (const key of Object.keys(aliases)) api.onResolve({ filter: new RegExp("^" + key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$") }, () => ({ path: key, namespace: "boundary" }));
      api.onLoad({ filter: /.*/, namespace: "boundary" }, ({ path }) => ({ contents: aliases[path], loader: "tsx", resolveDir: process.cwd() }));
    } }] });
  const config = loadConfig(process.cwd() + "/tailwind.config.ts");
  const css = await postcss([tailwindcss({ ...config, content: [...(Array.isArray(config.content) ? config.content : []), "./components/modules/floor/**/*.tsx", "./components/modules/safety/**/*.tsx",
    "./components/modules/intelligence/wall.tsx", "./components/modules/autopilot-batch9/floor-language.tsx", "./components/modules/offline/*.tsx", "./components/ui/voice-input.tsx", { raw: entry, extension: "tsx" }] })])
    .process(readFileSync("app/globals.css", "utf8"), { from: undefined });
  const json = (response, status, body) => { response.statusCode = status; response.setHeader("content-type", "application/json"); response.end(JSON.stringify(body)); };
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, "http://127.0.0.1"), path = url.pathname;
    const chunks = []; for await (const part of request) chunks.push(part);
    const body = Buffer.concat(chunks);
    try {
      if (path === "/call") {
        const { fn, args, actor } = JSON.parse(body.toString("utf8"));
        const fixture = fn === "intelligence" ? intelligence : autopilot;
        json(response, 200, await serialized(async () => { await as(fixture, actor); return fn === "intelligence" ? fixture.actions.intelligenceAction(...args) : fixture.actions.autopilotAction(...args); }));
      } else if (path === "/ctx") {
        const actor = url.searchParams.get("user");
        if (!/^[0-9a-f-]{36}$/i.test(actor ?? "")) { json(response, 400, { error: "Choose a fixture user" }); return; }
        const user = await serialized(async () => (await f.db.query("select company_id,role,full_name from app_users where id=$1", [actor])).rows[0]);
        json(response, 200, { companyId: user?.company_id, userId: actor, role: user?.role, fullName: user?.full_name });
      } else if (path === "/upload") {
        const bucket = url.searchParams.get("bucket"), name = url.searchParams.get("path");
        storage[`${bucket}/${name}`] = new Uint8Array(body);
        await serialized(() => f.db.query("insert into storage.objects(bucket_id,name) values($1,$2)", [bucket, name]));
        json(response, 200, { ok: true });
      } else if (path.startsWith("/files/")) {
        const key = decodeURIComponent(path.slice("/files/".length)); const bytes = storage[key];
        if (!bytes) { response.statusCode = 404; response.end(); return; }
        response.setHeader("content-type", key.endsWith(".png") ? "image/png" : key.endsWith(".webm") ? "audio/webm" : "image/jpeg"); response.end(Buffer.from(bytes));
      } else if (path === "/bundle.js") { response.setHeader("content-type", "text/javascript"); response.end(bundle.outputFiles[0].text); }
      else if (path === "/style.css") { response.setHeader("content-type", "text/css"); response.end(css.css); }
      else {
        response.setHeader("content-type", "text/html");
        response.end(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css"><style>:root{--font-jakarta:"Segoe UI",system-ui,sans-serif}</style><title>Shop floor fixture</title>
          <body class="bg-[#f7f7f8]"><div id="app"></div><script src="/bundle.js"></script></body></html>`);
      }
    } catch (error) { json(response, 500, { success: false, error: "Synthetic fixture boundary failed: " + error.message }); }
  });
  await new Promise(resolve => server.listen(Number(process.env.SHOP_FLOOR_FIXTURE_PORT ?? 0), "127.0.0.1", resolve));
  return { f, ids, base: `http://127.0.0.1:${server.address().port}`, storage, run: work => serialized(work), start: () => serialized(() => f.start()), rollback: () => serialized(() => f.rollback()),
    close: async () => { await new Promise(resolve => server.close(resolve)); await f.close(); } };
}
