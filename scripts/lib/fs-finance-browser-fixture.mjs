import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { build } from "esbuild";
import postcss from "postcss";
import tailwindcss from "tailwindcss";
import loadConfig from "tailwindcss/loadConfig.js";
import { createNov7ActionsFixture } from "./nov-batch7-actions-fixture.mjs";
import { createFinanceFixture, ids } from "./fs-finance-fixture.mjs";

export async function createFinanceBrowserFixture() {
  const f = await createFinanceFixture();
  const actions = {
    ap: createNov7ActionsFixture("../../lib/actions/autopilot.ts"),
    tally: createNov7ActionsFixture("../../lib/actions/dispatch-autopilot.ts"),
    trial: createNov7ActionsFixture("../../lib/actions/finance.ts"),
  };
  let serial = Promise.resolve();
  const run = work => {
    const result = serial.then(work);
    serial = result.catch(() => {});
    return result;
  };
  const send = `async (path, input) => (await fetch(path, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ actor: window.actor, input })
  })).json()`;
  const aliases = {
    "next/link": `import React from "react"; export default function Link({ href, children, prefetch, ...props }) {
      return <a href={href} onClick={event => event.preventDefault()} {...props}>{children}</a>;
    }`,
    "next/navigation": "export const useRouter=()=>({refresh(){},push(){},replace(){}}); export const usePathname=()=>'/payments';",
    "@/lib/actions/autopilot": `const send = ${send}; export const autopilotAction = (...input) => send("/ap", input);`,
    "@/lib/actions/dispatch-autopilot": `const send = ${send}; export const exportTallyAction = input => send("/tally", input);`,
    "@/lib/actions/order-to-cash": "export const previewBankStatementAction=async()=>({success:false,error:'CSV fixture uses the database import'}); export const importBankStatementAction=previewBankStatementAction;",
  };
  const entry = `
    import React from "react";
    import {createRoot} from "react-dom/client";
    import {Collections} from "./components/modules/finance/collections";
    import {BankClient} from "./components/modules/order-to-cash/bank";
    import {CashForecastClient} from "./components/modules/autopilot-batch9/cash-forecast";
    import {CloseChecklist} from "./components/modules/autopilot-operations/operations";
    import {PurchaseTrace} from "./components/modules/finance/purchasing";
    import {TallyClient} from "./components/modules/dispatch-autopilot/tally";
    const root = createRoot(document.getElementById("root"));
    let renderNumber = 0;
    window.renderFinance = (screen, actor, options) => {
      window.actor = actor;
      const upload = async (form) => {
        form.set("actor", actor);
        return (await fetch("/trial", {method:"POST",body:form})).json();
      };
      const views = {
        collections: ["Collections", <Collections/>],
        bank: ["Bank statement", <BankClient today={options.today}/>],
        cash: ["Cash forecast", <CashForecastClient/>],
        purchase: ["Purchase order " + options.number, <PurchaseTrace orderId={options.orderId} status="open" lines={[]} canPrice={false} canFinance={true} onPrice={async()=>{}}/>],
        tally: ["Tally export and reconciliation", <TallyClient periodEnd={options.periodEnd} trialBalanceUpload={upload}/>],
        close: ["Month close", <CloseChecklist initialMonth={options.month} canNominate={false}/>],
      };
      const [title, view] = views[screen];
      root.render(<main className="mx-auto max-w-6xl space-y-4 p-4 sm:p-6" key={++renderNumber}>
        <header className="rounded-2xl border border-neutral-200 bg-white px-4 py-3">
          <p className="text-xs font-bold uppercase tracking-wide text-neutral-600">ExtrusionOS</p>
          <h1 className="mt-1 text-2xl font-black">{title}</h1>
        </header>{view}</main>);
    };
  `;
  let server;
  try {
    const bundle = await build({
      stdin: { contents: entry, loader: "tsx", sourcefile: "finance-browser.tsx", resolveDir: process.cwd() },
      bundle: true, write: false, platform: "browser", format: "iife", jsx: "automatic",
      plugins: [{ name: "finance-browser-boundaries", setup(api) {
        for (const key of Object.keys(aliases)) {
          api.onResolve({ filter: new RegExp("^" + key + "$") }, () => ({ path: key, namespace: "finance-boundary" }));
        }
        api.onLoad({ filter: /.*/, namespace: "finance-boundary" }, ({ path }) => ({ contents: aliases[path], loader: "tsx", resolveDir: process.cwd() }));
      } }],
    });
    const config = loadConfig(process.cwd() + "/tailwind.config.ts");
    const css = await postcss([tailwindcss({ ...config, content: [...config.content, { raw: entry, extension: "tsx" }] })])
      .process(readFileSync("app/globals.css", "utf8"), { from: undefined });
    const require = createRequire(import.meta.url);
    const fontCss = [400, 600, 700, 800].map(weight => {
      const font = readFileSync(require.resolve(`@fontsource/plus-jakarta-sans/files/plus-jakarta-sans-latin-${weight}-normal.woff2`)).toString("base64");
      return `@font-face{font-family:Jakarta;src:url(data:font/woff2;base64,${font}) format("woff2");font-weight:${weight};}`;
    }).join("") + ":root{--font-jakarta:Jakarta}";
    server = createServer(async (request, response) => {
      if (request.url === "/") {
        response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        response.end('<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/style.css"><body class="bg-neutral-100"><div id="root"></div><script src="/view.js"></script></body></html>');
        return;
      }
      if (request.url === "/style.css") { response.writeHead(200, { "content-type": "text/css" }); response.end(css.css + fontCss); return; }
      if (request.url === "/view.js") { response.writeHead(200, { "content-type": "text/javascript" }); response.end(bundle.outputFiles[0].text); return; }
      if (!["/ap", "/tally", "/trial"].includes(request.url)) { response.writeHead(404); response.end(); return; }
      try {
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        const bytes = Buffer.concat(chunks);
        const form = request.url === "/trial" ? await new Request("http://localhost/trial", {
          method: "POST", headers: { "content-type": request.headers["content-type"] }, body: bytes,
        }).formData() : null;
        const body = form ? { actor: String(form.get("actor")) } : JSON.parse(bytes.toString("utf8"));
        const result = await run(async () => {
          const user = await f.one("select id,company_id,role from app_users where id=$1", [body.actor]);
          if (!user || user.company_id !== ids.company) throw new Error("Unknown fixture actor");
          const adapter = actions[request.url.slice(1)];
          adapter.state.context = { companyId: user.company_id, userId: user.id, role: user.role, dealerId: null };
          adapter.state.rpcHandler = async (rpc, { p_command, p_payload }) => {
            try { return { data: await f.call(rpc, p_command, p_payload, user.id), error: null }; }
            catch (error) { return { data: null, error: { code: error.code, message: error.message } }; }
          };
          if (request.url === "/ap") return adapter.actions.autopilotAction(...body.input);
          if (request.url === "/tally") return adapter.actions.exportTallyAction(body.input);
          return adapter.actions.importTallyTrialBalance(form);
        });
        response.writeHead(200, { "content-type": "application/json" }); response.end(JSON.stringify(result));
      } catch (error) {
        response.writeHead(500, { "content-type": "application/json" }); response.end(JSON.stringify({ success: false, error: error.message }));
      }
    });
    await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
    return { f, run, url: "http://127.0.0.1:" + server.address().port, close: async () => {
      await new Promise(resolve => server.close(resolve)); await f.close();
    } };
  } catch (error) {
    server?.close();
    await f.close();
    throw error;
  }
}
