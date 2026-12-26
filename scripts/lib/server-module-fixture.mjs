// FS-108: runs a real page, API route or server action from its own source, with only the session and the database
// client replaced. Tests can then check what the person sees and what is sent to the database, not what the file says.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { build } from "esbuild";

const root = resolve(import.meta.dirname, "../..");
const state = { session: null, rows: {}, errors: {}, rpc: {}, admin: {}, prefs: { lang: "en", bilingual: false }, calls: [] };
globalThis.__serverModuleState = state;

const stubs = {
  "@/lib/auth": "const s=()=>globalThis.__serverModuleState;export const getSessionContext=async()=>s().session;export const getOptionalSessionContext=getSessionContext;",
  "@/lib/supabase/server": "export const createClient=async()=>globalThis.__serverModuleClient('user');",
  "@/lib/supabase/client": "export const createClient=()=>globalThis.__serverModuleClient('browser');",
  "@/lib/supabase/admin": "export const createAdminClient=()=>globalThis.__serverModuleClient('admin');export const tryCreateAdminClient=createAdminClient;",
  "@/lib/i18n/floor-server": "export const getFloorPrefs=async()=>globalThis.__serverModuleState.prefs;export const getFloorLanguage=async()=>globalThis.__serverModuleState.prefs.lang;",
  "next/navigation": "class Go extends Error{constructor(to){super('redirect:'+to);this.redirectTo=to}}export const redirect=to=>{throw new Go(to)};export const permanentRedirect=redirect;export const notFound=()=>{throw new Error('notFound')};export const useRouter=()=>({push(){},replace(){},refresh(){},back(){},prefetch(){}});export const usePathname=()=>'/test';export const useSearchParams=()=>new URLSearchParams();export const useParams=()=>({});",
  "next/link": "import React from 'react';export default function Link({href,children,prefetch,scroll,replace,...p}){return <a href={typeof href==='string'?href:href.pathname} {...p}>{children}</a>}",
  "next/cache": "const log=k=>(...a)=>{globalThis.__serverModuleState.calls.push({kind:k,args:a})};export const revalidatePath=log('revalidatePath');export const revalidateTag=log('revalidateTag');export const updateTag=log('updateTag');export const refresh=log('refresh');export const unstable_noStore=()=>{};export const unstable_cache=f=>f;",
  "next/headers": "export const headers=async()=>new Headers();export const cookies=async()=>({get(){},getAll(){return[]},set(){},has(){return false}});",
  "server-only": "", "client-only": "",
};

const done = value => Promise.resolve(value);
function result(table, chain) {
  const error = state.errors[table];
  if (error) return { data: null, count: null, error: { message: String(error), code: "TEST" } };
  const source = state.rows[table], rows = (typeof source === "function" ? source(chain) : source) ?? [];
  const one = chain.some(([name]) => name === "single" || name === "maybeSingle");
  if (one) return { data: rows[0] ?? null, count: rows.length, error: null };
  return { data: rows, count: rows.count ?? rows.length, error: null };
}
globalThis.__serverModuleClient = as => ({
  from(table) {
    const chain = [], call = { kind: "query", as, table, chain };
    state.calls.push(call);
    const query = new Proxy({}, { get(_, name) {
      if (name === "then") return (ok, no) => done(result(table, chain)).then(ok, no);
      if (typeof name === "symbol") return undefined;
      return (...args) => { chain.push([name, ...args]); return query; };
    } });
    return query;
  },
  rpc(name, args) {
    state.calls.push({ kind: "rpc", as, name, args });
    const answer = state.rpc[name];
    const value = typeof answer === "function" ? answer(args) : { data: answer ?? null, error: null };
    const reply = done(value);
    for (const extra of ["single", "maybeSingle", "abortSignal"]) reply[extra] = () => reply;
    return reply;
  },
  auth: new Proxy({}, { get: (_, name) => name === "admin"
    ? new Proxy({}, { get: (__, method) => async (...args) => { state.calls.push({ kind: "auth", as, name: method, args }); return state.admin[method]?.(...args) ?? { data: {}, error: null }; } })
    : async (...args) => { state.calls.push({ kind: "auth", as, name, args }); return state.admin[name]?.(...args) ?? { data: { user: { id: state.session?.userId } }, error: null }; } }),
  storage: { from: bucket => new Proxy({}, { get: (_, method) => async (...args) => { state.calls.push({ kind: "storage", as, bucket, name: method, args }); return { data: null, error: null }; } }) },
});

/** Bundle the named source files once: `await loadServerModules({ page: "app/…/page.tsx" })`. `replace` swaps an import for source text. */
export async function loadServerModules(entries, replace = {}) {
  const all = { ...stubs, ...replace };
  const names = Object.keys(entries);
  const contents = names.map(name => `export * as ${name} from ${JSON.stringify("./" + entries[name])};`).join("\n")
    + "\nexport { prerender } from 'react-dom/static';export { createElement } from 'react';";
  const bundle = await build({
    stdin: { contents, loader: "tsx", resolveDir: root }, bundle: true, write: false, platform: "node", format: "cjs", jsx: "automatic", logLevel: "silent",
    loader: { ".css": "empty" }, external: ["sharp", "playwright", "pg", "@electric-sql/pglite"],
    plugins: [{ name: "server-module-stubs", setup(api) {
      api.onResolve({ filter: /.*/ }, ({ path }) => Object.hasOwn(all, path) ? { path, namespace: "stub" } : undefined);
      api.onLoad({ filter: /.*/, namespace: "stub" }, ({ path }) => ({ contents: all[path], loader: "tsx", resolveDir: root }));
    } }],
  });
  const folder = mkdtempSync(join(root, "node_modules", ".server-module-"));
  try {
    writeFileSync(join(folder, "bundle.cjs"), bundle.outputFiles[0].text);
    return createRequire(import.meta.url)(join(folder, "bundle.cjs"));
  } finally { rmSync(folder, { recursive: true, force: true }); }
}

export const person = (role, extra = {}) => ({ companyId: "10000000-0000-4000-8000-000000000001", userId: "20000000-0000-4000-8000-000000000001", role, dealerId: null, branchId: null, fullName: "Test person", email: "person@test.invalid", ...extra });

/** Set who is signed in and what the database answers. Clears the call log. */
export function given({ session = person("owner"), rows = {}, errors = {}, rpc = {}, admin = {}, prefs = { lang: "en", bilingual: false } } = {}) {
  Object.assign(state, { session, rows, errors, rpc, admin, prefs });
  state.calls.length = 0;
}
export const calls = kind => state.calls.filter(call => !kind || call.kind === kind);
export const queries = table => state.calls.filter(call => call.kind === "query" && call.table === table);
export const has = (query, name, ...args) => query.chain.some(([method, ...rest]) => method === name && args.every((value, index) => JSON.stringify(rest[index]) === JSON.stringify(value)));

/** The HTML a person receives, with async server components resolved. */
export async function html(modules, element) {
  const { prelude } = await modules.prerender(element, { onError(error) { throw error; } });
  return (await new Response(prelude).text()).replaceAll("<!-- -->", "");
}
/** Where the page sends the person instead of rendering, or null. */
export async function redirected(run) {
  try { await run(); return null; } catch (error) { if (error.redirectTo) return error.redirectTo; throw error; }
}
/** Find elements in the tree a page returns, before its client components run. */
export function elements(node, match, found = []) {
  if (Array.isArray(node)) for (const child of node) elements(child, match, found);
  else if (node && typeof node === "object" && node.props) {
    if (match(node)) found.push(node);
    for (const value of Object.values(node.props)) if (value && typeof value === "object") elements(value, match, found);
  }
  return found;
}
export const jsonRequest = (path, body, method = "POST") => new Request(`https://factory.test${path}`, { method, headers: { "content-type": "application/json", origin: "https://factory.test" }, body: JSON.stringify(body) });
