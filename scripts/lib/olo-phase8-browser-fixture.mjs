import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { build } from "esbuild";
import postcss from "postcss";
import tailwindcss from "tailwindcss";
import loadConfig from "tailwindcss/loadConfig.js";
import { createDispatchFixture, dIds as ids } from "./autopilot-batch4-fixture.mjs";
import { createNov7ActionsFixture } from "./nov-batch7-actions-fixture.mjs";

// Renders the real Phase 8 exception pages (app/(dashboard)/orders/exceptions/*) in a browser: each page's own server
// code runs in the bundle and awaits the real server action (lib/actions/orchestration.ts), which calls the replayed
// local SQL as the chosen employee. Only the session, router, link and live-refresh boundaries are stubbed.
// Synthetic data only; no hosted database is involved.
export async function createOloPhase8BrowserFixture() {
  const f = await createDispatchFixture();
  const orchestration = createNov7ActionsFixture("../../lib/actions/orchestration.ts");
  let queue = Promise.resolve();
  const serialized = work => { const result = queue.then(work); queue = result.catch(() => {}); return result; };
  const rpcFor = actor => async (name, body) => {
    try {
      if (body && "p_command" in body) return { data: await f.call(name, body.p_command, body.p_payload, actor), error: null };
      return { data: null, error: { code: "42883", message: "not mounted" } };
    } catch (error) { return { data: null, error: { code: error.code, message: error.message } }; }
  };
  async function userOf(actor) {
    return (await f.db.query("select company_id,role,is_active,dealer_id,full_name from app_users where id=$1", [actor])).rows[0];
  }
  async function as(actor) {
    const user = await userOf(actor);
    orchestration.state.context = { companyId: user?.company_id, userId: actor, role: user?.role, dealerId: user?.dealer_id ?? null, fullName: user?.full_name };
    orchestration.state.authenticated = !!user?.is_active; orchestration.state.rpcHandler = rpcFor(actor);
  }
  const ORCH = ["deliveryTrackingAction", "complaintAction", "receivableFollowupAction", "orderClosureAction", "exceptionRegisterAction"];
  const proxy = names => names.map(name => `export const ${name}=async(...args)=>{window.calls.push({fn:'${name}',args});const r=await fetch('/call',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({fn:'${name}',args,actor:window.ctx.userId})});return r.json()};`).join("");
  const aliases = {
    "next/link": "import React from 'react';export default function Link({href,children,onClick,prefetch,...props}){return <a href={href} onClick={event=>{event.preventDefault();onClick?.(event);window.navigations.push(href);window.follow?.(href)}} {...props}>{children}</a>}",
    "next/navigation": "export const useRouter=()=>({refresh:()=>{window.refreshes++;window.remount?.()},push:href=>{window.navigations.push(href)},replace:href=>window.navigations.push(href)});export const usePathname=()=>'/';export const redirect=href=>{throw new Error('redirect '+href)};export const notFound=()=>{throw new Error('not found')};",
    "@/lib/auth": "export const getSessionContext=async()=>window.ctx;",
    "@/components/modules/intelligence/live": "export const LiveRefresh=()=>null;",
    "@/lib/actions/orchestration": proxy(ORCH)
  };
  const entry = `
    import React from 'react';import {createRoot} from 'react-dom/client';
    import Overview from './app/(dashboard)/orders/exceptions/page';
    import Database from './app/(dashboard)/orders/exceptions/database/page';
    import Detail from './app/(dashboard)/orders/exceptions/[id]/page';
    Object.assign(window,{calls:[],refreshes:0,navigations:[]});
    const root=createRoot(document.getElementById('app'));
    window.mount=async(screen,userId,params={})=>{
      window.ctx=await (await fetch('/ctx?user='+userId)).json();window.current={screen,userId,params};
      const sp=Promise.resolve(params);let node;
      try{node=screen==='overview'?await Overview({searchParams:sp}):screen==='database'?await Database({searchParams:sp}):await Detail({params:Promise.resolve({id:params.id})});}
      catch(e){node=<p role='alert'>{String(e.message)}</p>;}
      root.render(<main key={Date.now()} className='mx-auto min-w-0 max-w-6xl p-4'>{node}</main>);
    };
    window.follow=href=>{const u=new URL(href,location.origin);const m=u.pathname.match(/^\\/orders\\/exceptions(?:\\/(database|[0-9a-f-]{36}))?$/);if(!m)return;
      const p=Object.fromEntries(u.searchParams.entries());const c=window.current;
      if(!m[1])window.mount('overview',c.userId,p);else if(m[1]==='database')window.mount('database',c.userId,p);else window.mount('detail',c.userId,{id:m[1]});};
    window.remount=()=>{const c=window.current;if(c)window.mount(c.screen,c.userId,c.params)};
    const qs=new URLSearchParams(location.search);
    if(qs.get('screen'))window.mount(qs.get('screen'),qs.get('user'),Object.fromEntries([...qs.entries()].filter(([k])=>!['screen','user'].includes(k))));
  `;
  const bundle = await build({ stdin: { contents: entry, loader: "tsx", sourcefile: "olo-phase8-browser.tsx", resolveDir: process.cwd() }, bundle: true, write: false, platform: "browser", format: "iife", jsx: "automatic",
    define: { "process.env.NODE_ENV": '"test"', "process.env": "{}" }, plugins: [{ name: "olo-phase8-boundaries", setup(api) {
      for (const key of Object.keys(aliases)) api.onResolve({ filter: new RegExp("^" + key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$") }, () => ({ path: key, namespace: "boundary" }));
      api.onLoad({ filter: /.*/, namespace: "boundary" }, ({ path }) => ({ contents: aliases[path], loader: "tsx", resolveDir: process.cwd() }));
    } }] });
  const config = loadConfig(process.cwd() + "/tailwind.config.ts");
  const css = await postcss([tailwindcss({ ...config, content: [...(Array.isArray(config.content) ? config.content : []), "./app/(dashboard)/orders/exceptions/**/*.tsx",
    "./components/modules/orchestration/delivery-closure-forms.tsx", "./components/layout/page-header.tsx", "./lib/workflow/exception-register.ts"] })])
    .process(readFileSync("app/globals.css", "utf8"), { from: "app/globals.css" });
  const json = (response, status, body) => { response.statusCode = status; response.setHeader("content-type", "application/json"); response.end(JSON.stringify(body)); };
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, "http://127.0.0.1"), path = url.pathname;
    const chunks = []; for await (const part of request) chunks.push(part);
    try {
      if (path === "/call") {
        const { fn, args, actor } = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (!ORCH.includes(fn)) { json(response, 400, { success: false, error: "Unknown action" }); return; }
        json(response, 200, await serialized(async () => { await as(actor); return orchestration.actions[fn](...args); }));
      } else if (path === "/ctx") {
        const actor = url.searchParams.get("user");
        const user = await serialized(() => userOf(actor));
        json(response, 200, { companyId: user?.company_id, userId: actor, role: user?.role, dealerId: user?.dealer_id ?? null, fullName: user?.full_name });
      } else if (path === "/bundle.js") { response.setHeader("content-type", "text/javascript"); response.end(bundle.outputFiles[0].text); }
      else if (path === "/style.css") { response.setHeader("content-type", "text/css"); response.end(css.css); }
      else {
        response.setHeader("content-type", "text/html");
        response.end(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css"><title>Phase 8 fixture</title>
          <body class="bg-[#f7f7f8]"><div id="app"></div><script src="/bundle.js"></script></body></html>`);
      }
    } catch (error) { json(response, 500, { success: false, error: "Synthetic fixture boundary failed: " + error.message }); }
  });
  await new Promise(resolve => server.listen(Number(process.env.OLO_PHASE8_FIXTURE_PORT ?? 0), "127.0.0.1", resolve));
  return { f, ids, base: `http://127.0.0.1:${server.address().port}`, run: work => serialized(work), start: () => serialized(() => f.start()),
    close: async () => { await new Promise(resolve => server.close(resolve)); await f.close(); } };
}
