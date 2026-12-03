import { createServer } from "node:http";
import { createHmac } from "node:crypto";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { build } from "esbuild";
import postcss from "postcss";
import tailwindcss from "tailwindcss";
import loadConfig from "tailwindcss/loadConfig.js";
import { createBatch4Fixture, ids } from "./fs-batch4-fixture.mjs";
import { createNov7ActionsFixture } from "./nov-batch7-actions-fixture.mjs";

// Mounts the events and communication screens (FS-13/36/48/78/86/127) in a browser. The real gateway action
// (lib/actions/autopilot.ts → public.fs_comms) runs against the replayed local SQL as the chosen employee. "Deliver
// now" runs the real delivery runner (lib/communications/delivery.ts) as the service role against public.fs_comms_worker,
// with the real WhatsApp Cloud API client pointed at a local mock of Meta's endpoint, and email and push captured here.
// Webhook calls are signed with a test app secret and checked and parsed by the real code. Realtime is a stub that
// reports live. Synthetic data only; no hosted database and no outside service is involved.
const APP_SECRET = "fixture-meta-app-secret-0123456789";
export async function createCommsBrowserFixture() {
  const f = await createBatch4Fixture();
  const autopilot = createNov7ActionsFixture("../../lib/actions/autopilot.ts");
  const require = createRequire(import.meta.url); require("tsx/cjs");
  const { runDelivery } = require("../../lib/communications/delivery.ts");
  const { sendTemplate, verifySignature, parseWebhook } = require("../../lib/communications/whatsapp-cloud.ts");
  const { databaseSheet, isExportableModule } = require("../../lib/exports/database-export.ts");
  const { buildXlsx, unzipStored } = require("../../lib/exports/xlsx.ts");
  const outbox = { emails: [], pushes: [], whatsapp: [] };
  const storage = {};
  let queue = Promise.resolve();
  const serialized = work => { const result = queue.then(work); queue = result.catch(() => {}); return result; };
  const rpcFor = actor => async (name, body) => {
    try { return { data: await f.call(name, body.p_command, body.p_payload, actor), error: null }; }
    catch (error) { return { data: null, error: { code: error.code, message: error.message } }; }
  };
  async function as(actor) {
    const user = (await f.db.query("select company_id,role,is_active,dealer_id,full_name from app_users where id=$1", [actor])).rows[0];
    autopilot.state.context = { companyId: user?.company_id, userId: actor, role: user?.role, dealerId: user?.dealer_id ?? null, fullName: user?.full_name };
    autopilot.state.authenticated = !!user?.is_active; autopilot.state.rpcHandler = rpcFor(actor);
  }
  const worker = async (command, payload = {}) => (await f.asService("select public.fs_comms_worker($1,$2) data", [command, payload]))[0].data;
  // The service-role client the delivery route gets, narrowed to what it uses.
  const admin = {
    rpc: async (fn, { p_command, p_payload }) => { try { return { data: await worker(p_command, p_payload), error: null }; } catch (e) { return { data: null, error: { message: e.message } }; } },
    storage: { from: bucket => ({ upload: async (path, body) => { storage[`${bucket}/${path}`] = new Uint8Array(body); return { error: null }; },
      createSignedUrl: async path => ({ data: { signedUrl: `${base()}/files/${encodeURIComponent(`${bucket}/${path}`)}?token=signed` }, error: null }) }) }
  };
  let port = 0; const base = () => `http://127.0.0.1:${port}`;
  let waSeq = 0;
  const deps = () => ({
    appUrl: "https://omalco.extrusionos.example",
    sendEmail: async p => { outbox.emails.push(p); return { success: true, id: `re_${outbox.emails.length}` }; },
    sendPush: async (subscription, message, urgency) => { outbox.pushes.push({ endpoint: subscription.endpoint, ...message, urgency }); return { ok: true, status: 201, gone: false }; },
    sendWhatsApp: message => sendTemplate({ token: "fixture-token", phoneNumberId: "1098765432", base: `${base()}/mock-wa` }, message),
    reportSheet: (module, role, rows, title) => isExportableModule(module) ? databaseSheet(module, role, rows, title) : null
  });
  /** Signs a Meta-shaped webhook body and runs it through the same steps as app/api/whatsapp/webhook. */
  async function webhook(value) {
    const raw = JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "WABA", changes: [{ field: "messages", value: { messaging_product: "whatsapp", ...value } }] }] });
    const signature = `sha256=${createHmac("sha256", APP_SECRET).update(raw).digest("hex")}`;
    if (!verifySignature(raw, signature, APP_SECRET)) throw new Error("signature");
    const { statuses, messages } = parseWebhook(JSON.parse(raw));
    const results = [];
    for (const s of statuses) results.push(await worker("wa_status", s));
    for (const m of messages) results.push(await worker("wa_inbound", m));
    return results;
  }

  const aliases = {
    "next/link": "import React from 'react';export default function Link({href,children,onClick,prefetch,...props}){return <a href={href} onClick={event=>{event.preventDefault();onClick?.(event);window.navigations.push(href);window.follow?.(href)}} {...props}>{children}</a>}",
    "next/navigation": "export const useRouter=()=>({refresh:()=>{window.refreshes++},push:href=>{window.navigations.push(href);window.follow?.(href)},replace:href=>window.navigations.push(href)});export const usePathname=()=>window.pathname||'/';export const useSearchParams=()=>new URLSearchParams();",
    "@/lib/actions/autopilot": "export const autopilotAction=async(rpc,command,payload={})=>{window.calls.push({rpc,command});const r=await fetch('/call',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({args:[rpc,command,payload],actor:window.config.userId})});return r.json()};",
    "@/lib/actions/comms": "export const deliverNowAction=async()=>{const r=await fetch('/deliver',{method:'POST'});return r.json()};export const providerStatusAction=async()=>null;",
    "@/lib/actions/notifications": "export const markNotificationReadAction=async()=>({success:true});export const acknowledgeNotificationAction=async id=>{const r=await fetch('/call',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({args:['fs_comms','ack',{notification_id:id}],actor:window.config.userId})});return r.json()};",
    "@/components/ui/undo-toast": "export const offerUndo=()=>{};export const recordUndo=async()=>({success:true});",
    "@/lib/supabase/browser": "export function createClient(){return {channel(){const c={on(){return c},subscribe(cb){setTimeout(()=>cb('SUBSCRIBED'),10);return c}};return c},removeChannel:async()=>{}}}",
    "sonner": "export const toast={error:()=>{},success:()=>{}};"
  };
  const entry = `
    import React from 'react';import {createRoot} from 'react-dom/client';
    import {EventsOverview,EventsDatabase,EventDetail} from './components/modules/comms/events';
    import {PreferencesClient,ReviewClient,DeliveriesClient} from './components/modules/comms/notify';
    import {BusinessConsole,Outbox,Inbox,CustomerWhatsAppPanel} from './components/modules/comms/whatsapp';
    import {ScheduledList,ScheduleForm,ScheduleDetail} from './components/modules/comms/reports';
    import {NotificationsClient} from './components/modules/notifications-client';
    window.ids=${JSON.stringify(ids)};Object.assign(window,{calls:[],refreshes:0,navigations:[]});
    const root=createRoot(document.getElementById('app'));window.config={userId:window.ids.owner};
    const H=({title,sub,children})=><><div><h1 className='text-3xl font-bold tracking-tight'>{title}</h1>{sub?<p className='mt-1 text-sm text-slate-600'>{sub}</p>:null}</div>{children}</>;
    window.mount=async(screen,userId,o={})=>{
      window.config.userId=userId;window.pathname='/'+screen;const ctx=await (await fetch('/ctx?user='+userId)).json();window.current={screen,userId,o};let node;
      const admin=['owner','admin'].includes(ctx.role);
      if(screen==='events')node=<H title='Events' sub='Every confirmed order, failed inspection, breakdown, gate-out, invoice and payment — and what each one produced.'><EventsOverview canAdmin={admin}/></H>;
      else if(screen==='events-db')node=<H title='Event database'><EventsDatabase initialType={o.type}/></H>;
      else if(screen==='event')node=<H title='Event'><EventDetail id={o.id} canAdmin={admin}/></H>;
      else if(screen==='inbox'){const items=await (await fetch('/inbox?user='+userId)).json();node=<H title='Notifications' sub={'Signed in as '+ctx.fullName+' ('+ctx.role.replace(/_/g,' ')+')'}><NotificationsClient notifications={items}/></H>;}
      else if(screen==='prefs')node=<H title='My alert settings' sub={'Signed in as '+ctx.fullName+' ('+ctx.role.replace(/_/g,' ')+')'}><PreferencesClient pushPublicKey={o.push||null}/></H>;
      else if(screen==='review')node=<H title='Notification review'><ReviewClient/></H>;
      else if(screen==='deliveries')node=<H title='Alert deliveries'><DeliveriesClient/></H>;
      else if(screen==='business')node=<H title='WhatsApp Business'><BusinessConsole providers={{email:true,whatsapp:true,whatsapp_webhook:true,push:true}}/></H>;
      else if(screen==='outbox')node=<H title='WhatsApp outbox'><Outbox/></H>;
      else if(screen==='replies')node=<H title='WhatsApp replies'><Inbox/></H>;
      else if(screen==='customer')node=<H title='Sharma Fabricators' sub='Customer record (WhatsApp panel)'><CustomerWhatsAppPanel customerId={o.id}/></H>;
      else if(screen==='schedules')node=<H title='Scheduled reports'><ScheduledList modules={window.modules}/></H>;
      else if(screen==='schedule-new')node=<H title='New scheduled report'><ScheduleForm modules={window.modules} me={userId} initial={{module:o.module,view:o.view}}/></H>;
      else if(screen==='schedule')node=<H title='Scheduled report'><ScheduleDetail id={o.id} modules={window.modules} me={userId}/></H>;
      root.render(<main key={Date.now()} className='mx-auto min-w-0 max-w-6xl space-y-5 p-4'>{node}</main>);
    };
    window.modules=${JSON.stringify([{ key: "invoices", title: "Invoice database" }, { key: "orders", title: "Order database" }, { key: "dispatches", title: "Dispatch database" }, { key: "customers", title: "Customer database" }])};
    window.follow=href=>{const u=new URL(href,location.origin);const p=u.pathname;const c=window.current;let m=null;
      const ev=p.match(/^\\/events\\/([0-9a-f-]{36})$/);if(ev)m=['event',{id:ev[1]}];if(p==='/events/database')m=['events-db',{type:u.searchParams.get('event_type')||undefined}];
      const sc=p.match(/^\\/reports\\/scheduled\\/([0-9a-f-]{36})$/);if(sc)m=['schedule',{id:sc[1]}];
      if(m)window.mount(m[0],c.userId,m[1]);};
    const qs=new URLSearchParams(location.search);
    if(qs.get('screen'))window.mount(qs.get('screen'),qs.get('user')||window.ids.owner,Object.fromEntries([...qs.entries()].filter(([k])=>!['screen','user'].includes(k))));
  `;
  const bundle = await build({ stdin: { contents: entry, loader: "tsx", sourcefile: "comms-browser.tsx", resolveDir: process.cwd() }, bundle: true, write: false, platform: "browser", format: "iife", jsx: "automatic",
    define: { "process.env.NODE_ENV": '"test"', "process.env": "{}" }, plugins: [{ name: "comms-boundaries", setup(api) {
      for (const key of Object.keys(aliases)) api.onResolve({ filter: new RegExp("^" + key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$") }, () => ({ path: key, namespace: "boundary" }));
      api.onLoad({ filter: /.*/, namespace: "boundary" }, ({ path }) => ({ contents: aliases[path], loader: "tsx", resolveDir: process.cwd() }));
    } }] });
  const config = loadConfig(process.cwd() + "/tailwind.config.ts");
  const css = await postcss([tailwindcss({ ...config, content: [...(Array.isArray(config.content) ? config.content : []), "./components/modules/comms/**/*.tsx", "./components/modules/notifications-client.tsx", { raw: entry, extension: "tsx" }] })])
    .process(readFileSync("app/globals.css", "utf8"), { from: undefined });
  const json = (response, status, body) => { response.statusCode = status; response.setHeader("content-type", "application/json"); response.end(JSON.stringify(body)); };
  const escape = v => String(v ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  /** An HTML view of a generated workbook, read back from its XML (cells, number formats and the frozen header). */
  function workbookView(bytes, name) {
    const parts = unzipStored(bytes), sheet = parts["xl/worksheets/sheet1.xml"];
    const fmt = { 2: n => Number(n).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 }), 3: n => Number(n).toLocaleString("en-IN", { minimumFractionDigits: 3 }),
      4: n => new Date((Number(n) - 25569) * 86400000).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" }).replace(/ /g, "-"),
      5: n => new Date((Number(n) - 25569) * 86400000).toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC" }), 6: n => Number(n).toLocaleString("en-IN") };
    const rows = [...sheet.matchAll(/<row r="(\d+)">(.*?)<\/row>/g)].map(([, r, cells]) => ({ r: Number(r), cells: [...cells.matchAll(/<c r="([A-Z]+)\d+"(?: t="inlineStr")?(?: s="(\d+)")?>(?:<is><t xml:space="preserve">(.*?)<\/t><\/is>|<v>(.*?)<\/v>)<\/c>/g)]
      .map(([, col, style, text, value]) => ({ col, style: Number(style ?? 0), text: text ?? (fmt[style] ? fmt[style](value) : value), num: value !== undefined })) }));
    const cols = [...new Set(rows.flatMap(r => r.cells.map(c => c.col)))].sort((a, b) => a.length - b.length || a.localeCompare(b));
    const frozen = Number(sheet.match(/ySplit="(\d+)"/)?.[1] ?? 0);
    return `<!doctype html><meta charset="utf-8"><title>${escape(name)}</title><style>body{font:13px Calibri,"Segoe UI",sans-serif;margin:0;background:#fff}header{background:#217346;color:#fff;padding:8px 12px;font:600 14px "Segoe UI"}
      table{border-collapse:collapse}td,th{border:1px solid #d4d4d4;padding:3px 8px;white-space:nowrap}th{background:#f3f3f3;color:#555;font-weight:400}td.n{text-align:right}tr.h td{background:#ededf0;font-weight:700;border-bottom:1px solid #9ca3af}tr.t td{font-weight:700;font-size:15px;border:none}tr.f td{border-bottom:2px solid #217346}</style>
      <header>${escape(name)} — opened from the generated .xlsx (${bytes.length.toLocaleString("en-IN")} bytes): header row ${frozen} frozen, filter on</header><table><tr><th></th>${cols.map(c => `<th>${c}</th>`).join("")}</tr>
      ${rows.map(r => `<tr class="${r.r === frozen ? "h f" : r.r === 1 && frozen > 1 ? "t" : ""}"><th>${r.r}</th>${cols.map(c => { const cell = r.cells.find(x => x.col === c); return `<td class="${cell?.num ? "n" : ""}">${escape(cell?.text ?? "")}</td>`; }).join("")}</tr>`).join("")}</table>`;
  }
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, "http://127.0.0.1"), path = url.pathname;
    const chunks = []; for await (const part of request) chunks.push(part);
    const body = Buffer.concat(chunks);
    try {
      if (path === "/call") {
        const { args, actor } = JSON.parse(body.toString("utf8"));
        json(response, 200, await serialized(async () => { await as(actor); return autopilot.actions.autopilotAction(...args); }));
      } else if (path === "/ctx") {
        const actor = url.searchParams.get("user");
        if (!/^[0-9a-f-]{36}$/i.test(actor ?? "")) { json(response, 400, { error: "Choose a fixture user" }); return; }
        const user = await serialized(async () => (await f.db.query("select company_id,role,full_name from app_users where id=$1", [actor])).rows[0]);
        json(response, 200, { companyId: user?.company_id, userId: actor, role: user?.role, fullName: user?.full_name });
      } else if (path === "/inbox") {
        // What app/(dashboard)/notifications/page.tsx reads for this person (role-addressed rows the role may see).
        const actor = url.searchParams.get("user");
        const rows = await serialized(async () => (await f.db.query(`select n.id, n.title, n.body, n.severity, n.urgency, n.acknowledged_at, n.resolved_at, n.created_at, n.is_read from notifications n join app_users u on u.id=$1
          where n.company_id=u.company_id and not n.suppressed and (n.recipient_user_id=u.id or (n.recipient_user_id is null and (n.recipient_role is null or n.recipient_role=u.role)))
          order by n.created_at desc, n.id desc limit 10`, [actor])).rows);
        json(response, 200, rows.map(n => ({ id: n.id, title: n.title, body: n.body, severity: n.severity, createdAt: n.created_at, isRead: n.is_read, urgency: n.urgency, acknowledgedAt: n.acknowledged_at,
          canAcknowledge: n.urgency === "act_now" && !n.resolved_at })));
      } else if (path === "/deliver") {
        json(response, 200, await serialized(async () => { const s = await runDelivery(admin, deps()); return { success: true, sent: s.sent, failed: s.failed, skipped: s.skipped, channels: s.channels, errors: s.errors.length }; }));
      } else if (path.startsWith("/mock-wa/")) {
        // Meta's /<phone-number-id>/messages endpoint: records the template message and returns a message id.
        const message = JSON.parse(body.toString("utf8"));
        if (request.headers.authorization !== "Bearer fixture-token") { json(response, 401, { error: { code: 190, message: "Invalid OAuth access token" } }); return; }
        outbox.whatsapp.push(message);
        json(response, 200, { messaging_product: "whatsapp", contacts: [{ input: message.to, wa_id: message.to }], messages: [{ id: `wamid.FIXTURE${String(++waSeq).padStart(4, "0")}` }] });
      } else if (path.startsWith("/files/")) {
        const key = decodeURIComponent(path.slice("/files/".length)); const bytes = storage[key];
        if (!bytes) { response.statusCode = 404; response.end(); return; }
        response.setHeader("content-type", "text/html"); response.end(workbookView(bytes, key.split("/").pop()));
      } else if (path === "/email-attachment") {
        const email = outbox.emails.filter(e => e.attachments?.length).at(-1);
        if (!email) { response.statusCode = 404; response.end("No report email yet"); return; }
        response.setHeader("content-type", "text/html"); response.end(workbookView(new Uint8Array(Buffer.from(email.attachments[0].content, "base64")), email.attachments[0].filename));
      } else if (path === "/export") {
        // The same steps as app/api/exports/database: rows as the person through public.fs_export_rows, columns for their role.
        const actor = url.searchParams.get("user"), moduleKey = url.searchParams.get("module");
        const result = await serialized(async () => {
          const role = (await f.db.query("select role from app_users where id=$1", [actor])).rows[0].role;
          const data = (await f.asUser("select public.fs_export_rows($1,$2,2000) data", [moduleKey, { search: "", filters: {}, sort: "", direction: "asc" }], actor))[0].data;
          return buildXlsx([databaseSheet(moduleKey, role, data.rows, `${moduleKey} · exported for ${role} · ${data.rows.length} rows`)]);
        });
        response.setHeader("content-type", "text/html"); response.end(workbookView(result, `${moduleKey}.xlsx`));
      } else if (path === "/bundle.js") { response.setHeader("content-type", "text/javascript"); response.end(bundle.outputFiles[0].text); }
      else if (path === "/style.css") { response.setHeader("content-type", "text/css"); response.end(css.css); }
      else {
        response.setHeader("content-type", "text/html");
        response.end(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css"><style>:root{--font-jakarta:"Segoe UI",system-ui,sans-serif}</style><title>Events and communication fixture</title>
          <body class="bg-[#f7f7f8]"><div id="app"></div><script src="/bundle.js"></script></body></html>`);
      }
    } catch (error) { json(response, 500, { success: false, error: "Synthetic fixture boundary failed: " + error.message }); }
  });
  await new Promise(resolve => server.listen(Number(process.env.COMMS_FIXTURE_PORT ?? 0), "127.0.0.1", resolve));
  port = server.address().port;
  return { f, ids, base: base(), outbox, storage, worker, webhook, deliver: () => runDelivery(admin, deps()), run: work => serialized(work), start: () => serialized(() => f.start()),
    rollback: () => serialized(() => f.rollback()), close: async () => { await new Promise(resolve => server.close(resolve)); await f.close(); } };
}
