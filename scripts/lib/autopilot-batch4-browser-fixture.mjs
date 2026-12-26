import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { build } from "esbuild";
import postcss from "postcss";
import tailwindcss from "tailwindcss";
import loadConfig from "tailwindcss/loadConfig.js";
import { createDispatchFixture, dIds } from "./autopilot-batch4-fixture.mjs";
import { createNov7ActionsFixture } from "./nov-batch7-actions-fixture.mjs";
import { EWAY_SCHEMA_VERSION, buildEwayExport } from "../../lib/compliance/eway-bill.ts";
import { buildTallyExport } from "../../lib/integrations/tally-xml.ts";

// Mounts the Autopilot batch 4 screens (loading by scan, gate, ready list, label station, packing, freight, e-way bills,
// Tally, summaries and status links). The real gateway server action (lib/actions/autopilot.ts) runs against the
// replayed local SQL as the chosen employee. The real loading action uses the database writer through a fixture
// adapter. The export actions build the files with the same lib modules and record them through the RPC.
export async function createDispatchBrowserFixture() {
  const f = await createDispatchFixture();
  const a = createNov7ActionsFixture("../../lib/actions/autopilot.ts");
  let queue = Promise.resolve();
  const serialized = work => { const result = queue.then(work); queue = result.catch(() => {}); return result; };
  const supabaseFor = actor => ({ rpc: async (name, payload) => {
    try { return { data: await f.call(name, payload.p_command, payload.p_payload, actor), error: null }; }
    catch (error) { return { data: null, error: { code: error.code, message: error.message } }; }
  } });
  const dispatchState = async (actor, companyId, dispatchId) => {
    const [data] = await f.asUser("select delivery_status from public.dispatches where company_id=$1 and id=$2",
      [companyId, dispatchId], actor);
    return { data: data ?? null, error: null };
  };
  const loadingAction = createNov7ActionsFixture("../../lib/actions/dispatch-autopilot.ts", {
    "@/lib/actions/dispatches": { saveDispatchAction: async input => {
      const { userId, companyId } = loadingAction.state.context;
      try {
        const dispatchId = await f.writeDispatch(input.loading_session_id, userId, { verified: true });
        const saved = await dispatchState(userId, companyId, dispatchId);
        if (saved.data?.delivery_status !== "pending") return { success: true, dispatchId };
        const status = await f.ap("dispatch_finance_command", "status", { dispatch_id: dispatchId }, userId);
        return { success: true, dispatchId, held: status.state === "blocked" ? "finance" : "loading" };
      } catch (error) { return fail(error); }
    } },
  });
  async function bindActor(fixture, actor) {
    const user = (await f.db.query("select company_id,role,is_active,dealer_id from app_users where id=$1", [actor])).rows[0];
    fixture.state.context = { companyId: user?.company_id, userId: actor, role: user?.role, dealerId: user?.dealer_id ?? null };
    fixture.state.authenticated = !!user?.is_active;
    fixture.state.rpcHandler = supabaseFor(actor).rpc;
  }
  const post = (path) => `async function(input){const response=await fetch('${path}',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({input,actor:window.config.userId})});return response.json()}`;
  const aliases = {
    "next/link": "import React from 'react';export default function Link({href,children,onClick,prefetch,...props}){return <a href={href} onClick={event=>{event.preventDefault();onClick?.(event);window.navigations.push(href)}} {...props}>{children}</a>}",
    "next/navigation": "export const useRouter=()=>({refresh:()=>{window.refreshes++},push:href=>window.navigations.push(href),replace:href=>window.navigations.push(href)});export const usePathname=()=>window.pathname||'/';",
    "@/lib/actions/autopilot": "export async function autopilotAction(rpc,command,payload={}){window.calls.push({rpc,command});const response=await fetch('/action',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({rpc,command,payload,actor:window.config.userId})});return response.json()}",
    // The real action signs the link on the server; tests/fs-document-verification.test.mjs covers it.
    "@/lib/actions/document-link": "export async function customerDocumentLinkAction(){return null}",
    "@/lib/actions/dispatch-autopilot": `export const completeLoadingAction=${post("/complete-loading")};export const exportEwayAction=${post("/export-eway")};export const exportTallyAction=${post("/export-tally")};`
  };
  const entry = `
    import React from 'react';import {createRoot} from 'react-dom/client';
    import {LoadingSessionsClient,LoadingStation,OrderLoadingPanel} from './components/modules/dispatch-autopilot/loading';
    import {GateClient,ReadyToShipClient} from './components/modules/dispatch-autopilot/gate';
    import {LabelStationClient} from './components/modules/dispatch-autopilot/labels';
    import {PackingClient,PackingPlanPanel,PackingSpecPanel} from './components/modules/dispatch-autopilot/packing';
    import {FreightCardsClient,FreightPanel} from './components/modules/dispatch-autopilot/freight';
    import {EwayClient} from './components/modules/dispatch-autopilot/eway';
    import {TallyClient} from './components/modules/dispatch-autopilot/tally';
    import {CopySummaryButton,OrderStatusLinkPanel} from './components/modules/dispatch-autopilot/share';
    import {DocumentWeighingPanel} from './components/modules/dispatches/document-weighing';
    import {CustomerConfirmationForm} from './components/modules/dispatches/customer-confirmation-form';
    import {UsualChoicesHint} from './components/modules/autopilot-usual/usual-choices';
    import {VendorChaseClient} from './components/modules/finishing/vendor-chase';
    import {FollowupQueueClient,QuoteFollowupPanel,QuoteFloorPanel,FloorsClient} from './components/modules/quote-sales/quote-sales';
    import {OwnerDigest,BilletForecast,LateLines,CloseChecklist,MsmePayments,VendorMsmeTerms,InventoryMovements,InventoryLedger} from './components/modules/autopilot-operations/operations';
    const confirmationPost=async(token,op,fields={})=>{
      const response=await fetch('/customer-confirmation',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({token,op,...fields})});
      return response.json();
    };
    // Batch 5 harness: the usual-choices hint above two plain fields, as the quotation form uses it.
    function UsualHarness(props){const [v,setV]=React.useState({payment_terms:'',finish:'mill_finish'});return <div className='space-y-2'>
      <UsualChoicesHint customerId={props.customerId} surface='quote' fields={['payment_terms','delivery_timeline','finish']} current={v} onUse={(f,value)=>setV(c=>({...c,[f]:value}))}/>
      <p data-testid='form-state'>Payment terms: {v.payment_terms||'blank'} · Finish: {v.finish}</p></div>}
    window.ids=${JSON.stringify(dIds)};Object.assign(window,{calls:[],refreshes:0,navigations:[],downloads:[],prints:0});
    window.print=()=>{window.prints++;setTimeout(()=>window.dispatchEvent(new Event('afterprint')),50)};
    const realCreate=URL.createObjectURL.bind(URL);URL.createObjectURL=blob=>{blob.text().then(t=>window.downloads.push(t));return realCreate(blob)};
    const root=createRoot(document.getElementById('app'));
    window.config={userId:window.ids.owner};
    window.mount=async(screen,userId,o={})=>{
      window.config.userId=userId;root.render(<p>Loading</p>);let node;
      if(screen==='loads')node=<LoadingSessionsClient/>;
      else if(screen==='station'||screen==='verified-station')node=<LoadingStation sessionId={o.sessionId} today={o.today}/>;
      else if(screen==='order')node=<><CopySummaryButton kind='order' id={o.orderId} canInternal={o.internal!==false}/><OrderLoadingPanel orderId={o.orderId}/><PackingPlanPanel orderId={o.orderId}/><OrderStatusLinkPanel orderId={o.orderId}/></>;
      else if(screen==='gate')node=<GateClient supervisor={Boolean(o.supervisor)} canGate={o.canGate!==false}/>;
      else if(screen==='document-weighing')node=<DocumentWeighingPanel value={o.weighing}/>;
      else if(screen==='customer-confirmation')node=<><h2 className='text-xl font-bold'>Delivery {o.documentNumber}</h2>
        <p className='text-sm'>Sharma Fabricators · {o.orderNumber} · 1 bundle · 114 kg</p>
        <CustomerConfirmationForm delivery requestAction={()=>confirmationPost(o.token,'send_code')}
          confirmAction={(_previous,data)=>confirmationPost(o.token,'confirm',{code:data.get('code'),name:data.get('name')})}/></>;
      else if(screen==='ready')node=<ReadyToShipClient canLoad={true}/>;
      else if(screen==='labels')node=<LabelStationClient supervisor={Boolean(o.supervisor)}/>;
      else if(screen==='packing')node=<PackingClient canEditSpec={true}/>;
      else if(screen==='spec')node=<PackingSpecPanel customerId={o.customerId}/>;
      else if(screen==='freight')node=<FreightCardsClient/>;
      else if(screen==='dispatch')node=<><CopySummaryButton kind='dispatch' id={o.dispatchId} canInternal={true}/><FreightPanel kind='dispatch' id={o.dispatchId} today={o.today}/></>;
      else if(screen==='quote')node=<FreightPanel kind='quote' id={o.quoteId} today={o.today}/>;
      else if(screen==='eway')node=<EwayClient/>;
      else if(screen==='tally')node=<TallyClient/>;
      else if(screen==='usual')node=<UsualHarness customerId={o.customerId}/>;
      else if(screen==='chase')node=<VendorChaseClient canRecord={o.canRecord!==false}/>;
      else if(screen==='followups')node=<FollowupQueueClient canSettings={true}/>;
      else if(screen==='quote-sales')node=<><QuoteFloorPanel quoteId={o.quoteId} canRequest={true}/><QuoteFollowupPanel quoteId={o.quoteId} canRecord={true}/></>;
      else if(screen==='floors')node=<FloorsClient canDecide={Boolean(o.canDecide)}/>;
      else if(screen==='digest')node=<OwnerDigest/>;
      else if(screen==='billet-forecast')node=<BilletForecast/>;
      else if(screen==='red-list')node=<LateLines canPredict={true}/>;
      else if(screen==='close-checklist')node=<CloseChecklist initialMonth={o.month||'2026-10'} canNominate={userId===window.ids.owner||userId===window.ids.admin}/>;
      else if(screen==='msme')node=<MsmePayments/>;
      else if(screen==='msme-vendor')node=<VendorMsmeTerms vendorId={o.vendorId}/>;
      else if(screen==='stock-movements')node=<InventoryMovements itemId={o.itemId} canAdjust={true}/>;
      else if(screen==='stock-ledger')node=<InventoryLedger canSetPolicy={userId===window.ids.owner||userId===window.ids.admin}/>;
      root.render(<main key={Date.now()} className='mx-auto min-w-0 max-w-5xl space-y-5 p-4'><h1 className='text-2xl font-bold'>Dispatch fixture: {screen}</h1>{node}</main>);
    };
    // Preview: /?screen=gate&user=<id>&sessionId=... mounts a screen directly (used for the in-app browser check).
    const qs=new URLSearchParams(location.search);
    if(qs.get('screen'))window.mount(qs.get('screen'),qs.get('user')||window.ids.owner,{today:new Date(Date.now()+19800000).toISOString().slice(0,10),...Object.fromEntries([...qs.entries()].filter(([k])=>!['screen','user'].includes(k)))});
  `;
  const bundle = await build({ stdin: { contents: entry, loader: "tsx", sourcefile: "dispatch-browser.tsx", resolveDir: process.cwd() }, bundle: true, write: false, platform: "browser", format: "iife", jsx: "automatic",
    define: { "process.env.NODE_ENV": '"test"', "process.env": "{}" }, plugins: [{ name: "dispatch-boundaries", setup(api) {
      for (const key of Object.keys(aliases)) api.onResolve({ filter: new RegExp("^" + key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$") }, () => ({ path: key, namespace: "boundary" }));
      api.onLoad({ filter: /.*/, namespace: "boundary" }, ({ path }) => ({ contents: aliases[path], loader: "tsx", resolveDir: process.cwd() }));
    } }] });
  const config = loadConfig(process.cwd() + "/tailwind.config.ts");
  const css = await postcss([tailwindcss({ ...config, content: [...(Array.isArray(config.content) ? config.content : []), { raw: entry, extension: "tsx" }] })]).process(readFileSync("app/globals.css", "utf8"), { from: undefined });
  const json = (response, status, body) => { response.statusCode = status; response.setHeader("content-type", "application/json"); response.end(JSON.stringify(body)); };
  const fail = error => ({ success: false, error: String(error.message ?? "").replace(/^AP: /, "") });

  async function completeLoading(input, actor) {
    await bindActor(loadingAction, actor);
    loadingAction.state.tableHandler = call => {
      const filters = Object.fromEntries(call.filters.map(([, field, value]) => [field, value]));
      return dispatchState(actor, filters.company_id, filters.id);
    };
    return loadingAction.actions.completeLoadingAction(input);
  }
  async function exportEway(ids, actor) {
    try {
      const built = buildEwayExport(await f.ap("ap_eway", "sources", { dispatch_ids: ids }, actor));
      const skipped = built.skipped.map(s => ({ dispatch_number: s.source.dispatch_number, issues: s.issues }));
      if (!built.included.length) return { success: true, data: { json: "", filename: "", included: [], skipped } };
      const text = JSON.stringify(built.file, null, 2);
      await f.ap("ap_eway", "record_export", { schema_version: EWAY_SCHEMA_VERSION, file_sha256: createHash("sha256").update(text).digest("hex"),
        docs: built.included.map(s => ({ dispatch_id: s.dispatch_id, doc_no: s.invoice.number, doc_date: s.invoice.date, total_value: s.invoice.total })) }, actor);
      return { success: true, data: { json: text, filename: "eway-bills.json", included: built.included.map(s => ({ dispatch_number: s.dispatch_number, doc_no: s.invoice.number })), skipped } };
    } catch (error) { return fail(error); }
  }
  async function exportTally(input, actor) {
    try {
      const data = await f.ap("ap_tally", "vouchers_data", input, actor);
      const built = buildTallyExport(data.company?.name ?? "Omalco", data.vouchers ?? [], data.mappings ?? []);
      const byKind = built.exported.reduce((acc, v) => { acc[v.kind] = (acc[v.kind] ?? 0) + 1; return acc; }, {});
      if (!built.exported.length) return { success: true, data: { xml: "", filename: "", exported: 0, issues: built.issues, byKind } };
      await f.ap("ap_tally", "record_export", { ...input, file_sha256: createHash("sha256").update(built.xml).digest("hex"), vouchers: built.exported.map(v => ({ kind: v.kind, id: v.id })) }, actor);
      return { success: true, data: { xml: built.xml, filename: "tally.xml", exported: built.exported.length, issues: built.issues, byKind } };
    } catch (error) { return fail(error); }
  }

  const server = createServer(async (request, response) => {
    const path = new URL(request.url, "http://127.0.0.1").pathname;
    const chunks = []; for await (const part of request) chunks.push(part);
    try {
      if (path === "/action") {
        const { rpc, command, payload, actor } = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        const result = await serialized(async () => {
          await bindActor(a, actor);
          return a.actions.autopilotAction(rpc, command, payload);
        });
        json(response, 200, result);
      } else if (["/complete-loading", "/export-eway", "/export-tally"].includes(path)) {
        const { input, actor } = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        const result = await serialized(() => path === "/complete-loading" ? completeLoading(input, actor) : path === "/export-eway" ? exportEway(input, actor) : exportTally(input, actor));
        json(response, 200, result);
      } else if (path === "/customer-confirmation") {
        const { token, op, code, name } = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        const digest = value => createHash("sha256").update(value).digest("hex");
        const result = await serialized(async () => (await f.asService("select public.fs_customer_confirmation($1,$2,$3,$4) data",
          [op,digest(token),digest(op === "send_code" ? "314159" : String(code)),name ?? null]))[0].data);
        json(response,200,result.state === "confirmed" ? {ok:true,confirmed:true,message:"Your confirmation was recorded."} :
          result.state === "code_ready" ? {ok:true,message:"A code was sent to your registered email."} :
          {ok:false,message:"That code did not match."});
      } else if (path === "/bundle.js") { response.setHeader("content-type", "text/javascript"); response.end(bundle.outputFiles[0].text); }
      else if (path === "/style.css") { response.setHeader("content-type", "text/css"); response.end(css.css); }
      else {
        response.setHeader("content-type", "text/html");
        response.end(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css"><title>Dispatch fixture</title>
          <body class="bg-[#f7f7f8]"><div id="app"></div><script src="/bundle.js"></script></body></html>`);
      }
    } catch (error) { json(response, 500, { success: false, error: "Synthetic fixture boundary failed: " + error.message }); }
  });
  await new Promise(resolve => server.listen(Number(process.env.DISPATCH_FIXTURE_PORT ?? 0), "127.0.0.1", resolve));
  return { f, base: `http://127.0.0.1:${server.address().port}`, run: work => serialized(work), start: () => serialized(() => f.start()), rollback: () => serialized(() => f.rollback()),
    close: async () => { await new Promise(resolve => server.close(resolve)); await f.close(); } };
}
