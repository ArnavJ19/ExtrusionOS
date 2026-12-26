// Mounts the December 2026 screens in a browser: GST submissions and returns, the stock changeover, borrowed customer
// metal, the station work list and the register tools. The real server action (lib/actions/fs-pending.ts) and the real
// database commands run against the replayed local SQL as the chosen employee. Synthetic data only.
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { build } from "esbuild";
import postcss from "postcss";
import tailwindcss from "tailwindcss";
import loadConfig from "tailwindcss/loadConfig.js";
import { createCashFixture, cIds as ids, istDay } from "./autopilot-batch3-fixture.mjs";
import { createNov7ActionsFixture } from "./nov-batch7-actions-fixture.mjs";

export { istDay };

// Next.js re-renders useSearchParams when the address changes through history.replaceState; so does this stand-in.
export const navigationStub = `import {useSyncExternalStore} from 'react';
  const listeners=new Set(),tell=()=>listeners.forEach(f=>f());
  if(!window.__nav){window.__nav=true;const old=history.replaceState.bind(history);history.replaceState=(...a)=>{old(...a);tell()}}
  const subscribe=f=>{listeners.add(f);return()=>listeners.delete(f)};
  export const useSearchParams=()=>new URLSearchParams(useSyncExternalStore(subscribe,()=>location.search));
  export const usePathname=()=>useSyncExternalStore(subscribe,()=>location.pathname);
  const go=href=>{(window.navigations??=[]).push(href);history.replaceState(null,'',href)};
  const router={push:go,replace:go,refresh(){},back(){}};export const useRouter=()=>router;`;

export async function createPendingBrowserFixture() {
  const f = await createCashFixture();
  // A fixture that cannot start must not leave its database holding the test process open.
  try { return await mount(f); } catch (error) { await f.close(); throw error; }
}

async function mount(f) {
  const pending = createNov7ActionsFixture("../../lib/actions/fs-pending.ts");
  let queue = Promise.resolve();
  const serialized = work => { const result = queue.then(work); queue = result.catch(() => {}); return result; };
  const rpc = actor => async (name, args = {}) => {
    const names = Object.keys(args);
    // One transaction per call, as PostgREST does, so commit-time rules run too.
    await f.db.exec("begin");
    try {
      const data = (await f.asUser(`select public.${name}(${names.map((key, n) => `${key} => $${n + 1}`).join(", ")}) r`, Object.values(args), actor))[0].r;
      await f.db.exec("commit");
      return { data, error: null };
    } catch (error) {
      await f.db.exec("rollback");
      return { data: null, error: { code: error.code, message: error.message } };
    }
  };
  const person = async actor => (await f.db.query("select company_id,role,is_active,dealer_id,full_name from app_users where id=$1", [actor])).rows[0];
  const aliases = {
    "next/link": "import React from 'react';export default function Link({href,children,prefetch,...props}){return <a href={href} {...props} onClick={e=>{e.preventDefault();(window.navigations??=[]).push(href)}}>{children}</a>}",
    "next/navigation": navigationStub,
    "@/lib/actions/fs-pending": "export const fsPendingAction=async(...args)=>(await fetch('/call',{method:'POST',body:JSON.stringify({args,actor:window.actor})})).json();",
  };
  const entry = `
    import React from 'react';import {createRoot} from 'react-dom/client';
    import {GstAutomation,GstQueue,GstReturn} from './components/modules/fs-pending/gst';
    import {StockClosing} from './components/modules/fs-pending/stock-closing';
    import {BorrowList,BorrowRequest,BorrowDetail} from './components/modules/fs-pending/metal-borrow';
    import {StationWork} from './components/modules/floor/shift-jobs';
    import {RegisterTools} from './components/data/register-tools';
    import {useAddressFilters} from './lib/hooks/use-address-filters';
    import {floorPair} from './lib/i18n/floor';
    window.navigations=[];const root=createRoot(document.getElementById('app'));
    const ROWS=[['A-1','Shree, Rajkot','1,200 kg'],['B-2','Omkar "Doors"','90 kg']];
    function Register(){const {values,page,set,setPage}=useAddressFilters({q:'',status:'open'});
      return <><input aria-label='Search' value={values.q} onChange={e=>set('q',e.target.value)}/>
        <select aria-label='Status' value={values.status} onChange={e=>set('status',e.target.value)}><option value='open'>Open</option><option value='closed'>Closed</option><option value=''>All</option></select>
        <button onClick={()=>setPage(page+1)}>Next page</button><output data-testid='state'>{JSON.stringify({...values,page})}</output>
        <RegisterTools><div><table><thead><tr><th>Number</th><th>Customer</th><th>Weight</th></tr></thead><tbody>{ROWS.filter(r=>r.join().includes(values.q)).map(r=><tr key={r[0]}>{r.map(c=><td key={c}>{c}</td>)}</tr>)}</tbody></table></div></RegisterTools></>;}
    window.mount=(screen,actor,o={})=>{window.actor=actor;const node={
      'gst-queue':()=><><GstAutomation providerMode={o.mode??null}/><GstQueue/></>,'gst-return':()=><GstReturn month={o.month} today={o.today}/>,'stock':()=><StockClosing/>,
      'borrows':()=><BorrowList canRequest/>,'borrow-new':()=><BorrowRequest jobs={o.jobs} earliest={o.earliest}/>,'borrow':()=><BorrowDetail id={o.id}/>,
      'station':()=><StationWork station={o.station} companyId={o.company} userId={actor} online t={floorPair(o.lang??'en',false)}/>,'register':()=><Register/>}[screen]();
      root.render(<main key={Date.now()} className='mx-auto min-w-0 max-w-5xl space-y-5 p-4'><h1 className='text-2xl font-black'>{screen}</h1>{node}</main>);};`;
  const bundle = await build({ stdin: { contents: entry, loader: "tsx", sourcefile: "fs-pending-browser.tsx", resolveDir: process.cwd() }, bundle: true, write: false, platform: "browser", format: "iife", jsx: "automatic",
    define: { "process.env.NODE_ENV": '"test"', "process.env": "{}" }, plugins: [{ name: "boundaries", setup(api) {
      for (const key of Object.keys(aliases)) api.onResolve({ filter: new RegExp("^" + key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$") }, () => ({ path: key, namespace: "boundary" }));
      // Next.js replaces server actions with calls to the server; the ones these screens do not use must not be bundled.
      api.onResolve({ filter: /^@\/lib\/actions\// }, ({ path }) => ({ path, namespace: "unused-action" }));
      api.onLoad({ filter: /.*/, namespace: "unused-action" }, () => ({ contents: "module.exports=new Proxy({},{get:()=>async()=>({success:false,error:'Not part of this test.'})})", loader: "js" }));
      api.onLoad({ filter: /.*/, namespace: "boundary" }, ({ path }) => ({ contents: aliases[path], loader: "tsx", resolveDir: process.cwd() }));
    } }] });
  const config = loadConfig(process.cwd() + "/tailwind.config.ts");
  const css = await postcss([tailwindcss({ ...config, content: ["./components/modules/fs-pending/*.tsx", "./components/modules/order-to-cash/ui.tsx", "./components/modules/floor/*.tsx", "./components/data/*.tsx", "./components/ui/button.tsx",
    "./components/modules/autopilot-batch8/saved-views.tsx", { raw: entry, extension: "tsx" }] })]).process(readFileSync("app/globals.css", "utf8"), { from: undefined });
  const send = (response, status, body, type = "application/json") => { response.statusCode = status; response.setHeader("content-type", type); response.end(type === "application/json" ? JSON.stringify(body) : body); };
  const views = [];
  let current = null, down = false;
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, "http://127.0.0.1"), chunks = [];
    for await (const part of request) chunks.push(part);
    const body = Buffer.concat(chunks).toString("utf8");
    try {
      if (url.pathname === "/call") {
        const { args, actor } = JSON.parse(body); current = actor;
        return send(response, 200, await serialized(async () => {
          const user = await person(actor);
          pending.state.context = { companyId: user.company_id, userId: actor, role: user.role, dealerId: user.dealer_id ?? null, fullName: user.full_name };
          pending.state.authenticated = user.is_active; pending.state.rpcHandler = down ? async () => ({ data: null, error: { code: "PGRST000", message: "down" } }) : rpc(actor);
          return pending.actions.fsPendingAction(...args);
        }));
      }
      if (url.pathname === "/api/floor/shift-jobs") {
        if (down) return send(response, 503, { error: "down" });
        const result = await serialized(() => rpc(current)("get_floor_station_work", { p_station: url.searchParams.get("station") }));
        return result.error ? send(response, result.error.code === "42501" ? 403 : 503, { error: "refused" }) : send(response, 200, result.data);
      }
      if (url.pathname === "/api/saved-views") {
        const { command, payload } = JSON.parse(body);
        if (command === "save") views.push({ id: `v${views.length + 1}`, name: payload.name, query: payload.query, is_default: Boolean(payload.make_default), page_key: payload.page_key });
        const own = views.filter(view => view.page_key === payload.page_key);
        return send(response, 200, { success: true, data: command === "list" ? { views: own } : command === "default" ? { view: own.find(view => view.is_default) ?? null } : own.at(-1) });
      }
      if (url.pathname === "/bundle.js") return send(response, 200, bundle.outputFiles[0].text, "text/javascript");
      if (url.pathname === "/style.css") return send(response, 200, css.css, "text/css");
      send(response, 200, `<!doctype html><html lang="en"><meta charset="utf-8"><title>Test</title><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css"><body><div id="app"></div><script src="/bundle.js"></script></body></html>`, "text/html");
    } catch (error) { send(response, 500, { success: false, error: `Fixture failed: ${error.message}` }); }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  return { f, ids, views, base: `http://127.0.0.1:${server.address().port}`, run: serialized, setDown(value) { down = value; }, setActor(value) { current = value; },
    close: async () => { await new Promise(resolve => server.close(resolve)); await f.close(); } };
}
