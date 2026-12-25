// A small stand-in for Supabase on this computer, for driving the real app against a replayed synthetic database.
// It speaks the parts of the Auth, REST and Storage APIs that the screens use, runs every request as the signed-in user
// through the real functions and row-level security, and never contacts a hosted project.
import { createServer } from "node:http";

const json = (res, status, body, headers = {}) => {
  res.writeHead(status, { "content-type": "application/json", "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*", "access-control-expose-headers": "*", ...headers });
  res.end(body === undefined ? "" : JSON.stringify(body));
};
const b64 = value => Buffer.from(JSON.stringify(value)).toString("base64url");
const accountOf = user => ({ id: user, aud: "authenticated", role: "authenticated", email: `${user.slice(-4)}@example.invalid`, app_metadata: {}, user_metadata: {}, created_at: "2026-01-01T00:00:00Z" });
const FOREVER = 4102444800;
export const accessToken = user => `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ sub: user, role: "authenticated", aud: "authenticated", aal: "aal2", session_id: user, exp: FOREVER })}.synthetic`;
/** The cookie @supabase/ssr reads for a signed-in user. */
const sessionOf = user => ({ access_token: accessToken(user), refresh_token: "synthetic", token_type: "bearer", expires_in: 3600, expires_at: FOREVER, user: accountOf(user) });
export function sessionCookie(user, port) {
  const session = sessionOf(user);
  return { name: "sb-127-auth-token", value: `base64-${b64(session)}`, url: `http://127.0.0.1:${port}` };
}
const ident = name => { if (!/^[a-z_][a-z0-9_]*$/i.test(name)) throw Error(`Unexpected name ${name}`); return `"${name}"`; };
const COMPARE = { eq: "=", neq: "<>", gt: ">", gte: ">=", lt: "<", lte: "<=" };

function userOf(request) {
  const part = (request.headers.authorization ?? "").split(".")[1];
  if (!part) return null;
  try { return JSON.parse(Buffer.from(part, "base64url").toString("utf8")).sub ?? null; } catch { return null; }
}

export async function startLocalSupabase({ db, port, log = () => {} }) {
  let chain = Promise.resolve();
  const files = new Map(), passwords = new Map(), links = new Map();   // every synthetic login starts with the password "Synthetic-1"
  const accountBy = async email => (await db.query("select id from public.app_users where lower(email)=lower($1) or right(id::text,4)||'@example.invalid'=lower($1) limit 1", [email])).rows[0]?.id ?? null;
  // Every synthetic user has signed in just now with a second factor, so the app's own session check runs unchanged.
  await db.exec("insert into auth.sessions(id,user_id,created_at,refreshed_at,aal) select u.id,u.id,now(),now() at time zone 'UTC','aal2' from public.app_users u where u.is_active on conflict (id) do nothing");

  /** One request at a time: this database has a single connection. */
  function as(user, work) {
    const role = user ? "authenticated" : "service_role";
    const run = chain.then(async () => {
      await db.exec("begin");
      try {
        await db.query("select set_config('request.jwt.claims',$1,true), set_config('request.jwt.claim.sub',$2,true), set_config('request.jwt.claim.role',$3,true)", [JSON.stringify({ sub: user, role, aal: "aal2", session_id: user }), user ?? "", role]);
        await db.exec(`set local role ${role}`);
        const out = await work();
        await db.exec("commit");
        return out;
      } catch (error) { await db.exec("rollback"); throw error; }
    });
    chain = run.catch(() => {});
    return run;
  }

  async function readTable(name, url) {
    const where = [], params = [];
    for (const [key, value] of url.searchParams) {
      if (["select", "order", "limit", "offset", "or", "and"].includes(key) || key.includes(".")) continue;
      const match = /^(not\.)?(eq|neq|gt|gte|lt|lte|is|in)\.([\s\S]*)$/.exec(value);
      if (!match) continue;
      const [, not, op, raw] = match;
      let part;
      if (op === "is") part = `${ident(key)} is ${["true", "false"].includes(raw) ? raw : "null"}`;
      else if (op === "in") { params.push(raw.slice(1, -1).split(",").map(x => x.replaceAll('"', ""))); part = `${ident(key)}::text = any($${params.length})`; }
      else { params.push(raw); part = `${ident(key)} ${COMPARE[op]} $${params.length}`; }
      where.push(not ? `not (${part})` : part);
    }
    const withCompany = /companies[!a-z_]*\(name\)/.test(url.searchParams.get("select") ?? "");
    const value = withCompany ? "to_jsonb(t) || jsonb_build_object('companies',(select jsonb_build_object('name',c.name) from public.companies c where c.id=t.company_id))" : "to_jsonb(t)";
    const { rows } = await db.query(`select ${value} v from public.${ident(name)} t ${where.length ? `where ${where.join(" and ")}` : ""} limit 200`, params);
    return rows.map(r => r.v);
  }

  async function callFunction(name, args) {
    const names = Object.keys(args);
    const { rows: [f] } = await db.query(`select p.proretset is_set, p.prorettype::regtype::text returns,
      (select jsonb_object_agg(x.n, format_type(x.ty,null)) from unnest(coalesce(p.proallargtypes, p.proargtypes::oid[]), p.proargnames) x(ty,n)) args
      from pg_proc p where p.pronamespace='public'::regnamespace and p.proname=$1 and (cardinality($2::text[])=0 or p.proargnames @> $2) order by p.pronargs limit 1`, [name, names]);
    if (!f) throw Object.assign(Error("function not found"), { code: "PGRST202" });
    const call = `public.${ident(name)}(${names.map((n, k) => `${ident(n)} => $${k + 1}::${f.args[n]}`).join(",")})`;
    const values = names.map(n => /^jsonb?$/.test(f.args[n]) ? JSON.stringify(args[n]) : args[n]);
    const { rows } = await db.query(f.is_set || f.returns === "record" ? `select to_jsonb(x) v from ${call} x` : `select to_jsonb(${call}) v`, values);
    return f.is_set ? rows.map(r => r.v) : rows[0]?.v ?? null;
  }

  async function handle(request, response) {
    const url = new URL(request.url, "http://local"), chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks), user = userOf(request), path = url.pathname;
    if (request.method === "OPTIONS") return json(response, 204);
    try {
      if (path === "/auth/v1/user") return user ? json(response, 200, accountOf(user)) : json(response, 401, { message: "no session" });
      if (path === "/auth/v1/admin/users" && request.method === "POST" && !user) {   // a login the server creates, as Supabase Auth would
        const wanted = JSON.parse(body.toString("utf8")), run = chain.then(() => db.query("with u as (insert into auth.users(id,email) values(gen_random_uuid(),$1) returning id,email) select id, email from u", [wanted.email])); chain = run.catch(() => {});
        const { rows: [made] } = await run; await (chain = chain.then(() => db.query("insert into auth.sessions(id,user_id,created_at,refreshed_at,aal) values($1,$1,now(),now() at time zone 'UTC','aal2') on conflict (id) do nothing", [made.id])));
        return json(response, 200, { ...accountOf(made.id), email: made.email });
      }
      if (path === "/auth/v1/token" || path === "/auth/v1/admin/generate_link" || path === "/auth/v1/verify") {
        const wanted = JSON.parse(body.toString("utf8") || "{}");
        if (path.endsWith("/verify")) { const id = links.get(wanted.token_hash); links.delete(wanted.token_hash); return id ? json(response, 200, sessionOf(id)) : json(response, 403, { code: 403, error_code: "otp_expired", msg: "Token has expired or is invalid" }); }
        const run = chain.then(() => accountBy(wanted.email)); chain = run.catch(() => {}); const id = await run;
        if (path.endsWith("/token")) return id && (passwords.get(id) ?? "Synthetic-1") === wanted.password ? json(response, 200, sessionOf(id)) : json(response, 400, { code: 400, error_code: "invalid_credentials", msg: "Invalid login credentials" });
        if (user || !id) return json(response, 403, { msg: "not allowed" }); const hashed_token = `link-${links.size}-${Date.now()}`; links.set(hashed_token, id); return json(response, 200, { ...accountOf(id), action_link: "", email_otp: "", hashed_token, redirect_to: "", verification_type: wanted.type });
      }
      if (path.startsWith("/auth/v1/admin/users/") && request.method === "PUT" && !user) { const id = path.slice(21), x = JSON.parse(body.toString("utf8")); if (x.password) passwords.set(id, x.password); return json(response, 200, accountOf(id)); }
      if (path.startsWith("/auth/")) return json(response, 200, {});
      if (path.startsWith("/rest/v1/rpc/")) {
        const args = body.length ? JSON.parse(body.toString("utf8")) : Object.fromEntries(url.searchParams);
        return json(response, 200, await as(user, () => callFunction(path.slice(13), args)));
      }
      if (path.startsWith("/rest/v1/")) {
        if (!["GET", "HEAD"].includes(request.method)) return json(response, 201, []);
        const single = (request.headers.accept ?? "").includes("vnd.pgrst.object");
        const rows = await as(user, () => readTable(path.slice(9), url)).catch(error => { log("table", path, error.message); return []; });
        if (single) return rows.length === 1 ? json(response, 200, rows[0]) : json(response, 406, { code: "PGRST116", details: `The result contains ${rows.length} rows`, message: "Not one row" });
        return json(response, 200, request.method === "HEAD" ? undefined : rows, { "content-range": `0-${Math.max(0, rows.length - 1)}/${rows.length}` });
      }
      const object = "/storage/v1/object/", rest = path.startsWith(object) ? decodeURIComponent(path.slice(object.length)) : null;
      if (rest?.startsWith("sign/")) return json(response, 200, { signedURL: `/object/file/${rest.slice(5)}` });
      if (rest?.startsWith("file/")) {
        const file = files.get(rest.slice(5));
        if (!file) return json(response, 404, {});
        response.writeHead(200, { "content-type": "application/octet-stream" });
        return response.end(file);
      }
      if (rest && request.method === "GET" && files.has(rest)) { response.writeHead(200, { "content-type": "application/octet-stream" }); return response.end(files.get(rest)); }
      if (rest && request.method === "POST") {
        const cut = rest.indexOf("/");
        await as(user, () => db.query("insert into storage.objects(bucket_id,name) values($1,$2)", [rest.slice(0, cut), rest.slice(cut + 1)]));
        files.set(rest, body);
        return json(response, 200, { Key: rest, path: rest.slice(cut + 1) });
      }
      return json(response, 404, { message: "not part of the local stand-in" });
    } catch (error) {
      log(request.method, path, error.code, error.message);
      return json(response, error.code === "42501" ? 403 : 400, { code: error.code ?? "XX000", message: error.message, details: null, hint: null });
    }
  }

  const server = createServer((request, response) => { void handle(request, response); });
  await new Promise(done => server.listen(port, "127.0.0.1", done));
  return { url: `http://127.0.0.1:${port}`, as, close: () => new Promise(done => { server.closeAllConnections(); server.close(done); }) };
}
