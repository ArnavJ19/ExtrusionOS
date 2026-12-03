import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout } from "node:timers/promises";
import { serviceIds, serviceRoles, serviceUsers } from "./customer-service-fixture.mjs";

const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
const serviceKey = "local-service-role-fixture";
const timestamp = () => Math.floor(Date.now() / 1000);
const authUsers = new Map(Object.entries(serviceUsers).map(([id, fullName]) => {
  const email = `${fullName.toLowerCase().replaceAll(" ", ".")}@example.test`;
  const user = { id, aud: "authenticated", role: "authenticated", email, app_metadata: {}, user_metadata: {},
    created_at: new Date().toISOString(), is_anonymous: false };
  const accessToken = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ sub: id, exp: timestamp() + 7200, role: "authenticated" })}.local_signature`;
  return [id, { user, accessToken }];
}));

async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server.address().port;
}

function httpJson(res, status, value) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(value));
}

async function buffer(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks);
}

async function rpcRequest(req, res, fixture, actor, name) {
  const input = JSON.parse((await buffer(req)).toString() || "{}");
  const argumentsFor = {
    fs_commercial_register: [input.p_kind, input.p_command, input.p_payload],
    fs_customer_api_request: [input.p_hash, input.p_resource, input.p_id, input.p_doc, input.p_page],
    fs_customer_webhook_worker: [input.p_command, input.p_id, input.p_lease, input.p_result],
    get_unread_notification_count: []
  };
  if (name === "ap_navigation") return httpJson(res, 200, { items: null });
  if (name === "record_navigation_visit") return httpJson(res, 200, null);
  try {
    const data = await fixture.rpc(actor, name, ...(argumentsFor[name] ?? [input.p_command, input.p_payload]));
    return httpJson(res, 200, data);
  } catch (error) {
    if (!["22023","23503","23505","23514","P0002","42501"].includes(error.code)) {
      process.stderr.write(`Fixture RPC ${name}: ${error.code ?? "error"} ${error.message}\n`);
    }
    const status = error.code === "42501" ? 403 : error.code === "P0002" ? 404 : 400;
    return httpJson(res, status, { code: error.code, message: error.message, details: error.detail ?? null, hint: null });
  }
}

async function storageRequest(req, res, url, actor, fixture) {
  if (actor !== "service_role") return httpJson(res, 403, { message: "Storage access denied" });
  const path = decodeURIComponent(url.pathname.replace(/^\/storage\/v1\/object\/(?:authenticated\/|info\/)?customer-service-private\//, ""));
  if (req.method === "POST") {
    let contents = await buffer(req);
    if (req.headers["content-type"]?.startsWith("multipart/form-data")) {
      const form = await new Request(url, { method: "POST", headers: req.headers, body: contents }).formData();
      const file = [...form.values()].find(value => value instanceof File);
      if (!file) return httpJson(res, 400, { message: "File is missing" });
      contents = Buffer.from(await file.arrayBuffer());
    }
    return await fixture.upload(path, contents)
      ? httpJson(res, 200, { Key: `customer-service-private/${path}`, Id: path })
      : httpJson(res, 409, { message: "File already exists", statusCode: "409" });
  }
  const file = fixture.blobs.get(path);
  if (!file) return httpJson(res, 404, { message: "File not found" });
  if (url.pathname.includes("/info/")) return httpJson(res, 200, { id: path, name: path, size: file.length });
  res.writeHead(200, { "Content-Type": path.endsWith(".png") ? "image/png" : "application/pdf" });
  res.end(file);
}

export async function startCustomerServiceHttpFixture(fixture) {
  const upstream = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, `http://${req.headers.host}`);
      const token = req.headers.authorization?.replace(/^Bearer /i, "");
      const auth = [...authUsers.values()].find(entry => entry.accessToken === token);
      const actor = token === serviceKey ? "service_role" : auth?.user.id;
      if (url.pathname === "/auth/v1/user") return auth
        ? httpJson(res, 200, auth.user)
        : httpJson(res, 401, { error_code: "session_not_found", msg: "Synthetic session is absent" });
      if (url.pathname.startsWith("/rest/v1/rpc/")) return await rpcRequest(req, res, fixture, actor, url.pathname.split("/").at(-1));
      if (url.pathname.startsWith("/storage/v1/object/")) return await storageRequest(req, res, url, actor, fixture);
      if (url.pathname === "/rest/v1/app_users") {
        const staff = serviceRoles[actor];
        if (!staff) return httpJson(res, 200, []);
        const [role, full_name, company_id, dealer_id] = staff;
        return httpJson(res, 200, [{ id: actor, role, full_name, company_id, dealer_id, is_active: true, companies: { name: "Omalco Pilot" } }]);
      }
      if (req.method === "HEAD") {
        res.writeHead(200, { "Content-Range": "*/0" });
        return res.end();
      }
      return httpJson(res, 200, []);
    } catch (error) {
      process.stderr.write(`Synthetic Supabase HTTP: ${error.message}\n`);
      return httpJson(res, 500, { code: "fixture_error", message: "Synthetic Supabase boundary failed" });
    }
  });
  const upstreamPort = await listen(upstream);
  const reservation = createServer();
  const port = await listen(reservation);
  await new Promise(resolve => reservation.close(resolve));
  const base = `http://127.0.0.1:${port}`;
  const dbUrl = `http://127.0.0.1:${upstreamPort}`;
  const env = { ...process.env, NEXT_PUBLIC_SUPABASE_URL: dbUrl, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "local-anon-fixture",
    SUPABASE_SERVICE_ROLE_KEY: serviceKey, NEXT_TELEMETRY_DISABLED: "1",
    NEXT_DIST_DIR: ".next-customer-service-dev",
    FS_CUSTOMER_PAYMENT_ORIGINS: "https://checkout.example.test",
    FS_CUSTOMER_WEBHOOK_SIGNING_KEY: "dedicated-synthetic-webhook-signing-key-for-local-tests",
    FS_CUSTOMER_WEBHOOK_DESTINATIONS: JSON.stringify([{ company: serviceIds.company, customer: serviceIds.customer,
      label: "warehouse_receiver", url: "https://warehouse.example.test/events" }]) };
  const child = spawn(process.execPath, ["node_modules/next/dist/bin/next", "dev", "--webpack", "--hostname", "127.0.0.1", "--port", String(port)], {
    cwd: process.cwd(), env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true
  });
  let logs = "";
  child.stdout.on("data", data => { logs = (logs + data).slice(-8000); });
  child.stderr.on("data", data => { logs = (logs + data).slice(-8000); });
  const close = async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const finished = once(child, "exit");
      child.kill();
      await finished;
    }
    upstream.closeAllConnections();
    await new Promise(resolve => upstream.close(resolve));
  };
  try {
    const deadline = Date.now() + 45000;
    let started = false;
    while (Date.now() < deadline && child.exitCode === null && !started) {
      try { await fetch(`${base}/api/customer/v1/orders`, { redirect: "manual", signal: AbortSignal.timeout(5000) }); started = true; }
      catch { await setTimeout(200); }
    }
    if (!started) throw Error(`The local Next app could not start.\n${logs}`);
    return { base, dbUrl, serviceKey, logs: () => logs, close,
      async signIn(context, id) {
        const auth = authUsers.get(id);
        if (!auth) throw Error("Use a known synthetic actor");
        const session = { access_token: auth.accessToken, token_type: "bearer", expires_in: 7200, expires_at: timestamp() + 7200,
          refresh_token: "fixture-refresh-only", user: auth.user };
        await context.addCookies([{ name: "sb-127-auth-token", value: `base64-${encode(session)}`, url: base, httpOnly: true }]);
      } };
  } catch (error) {
    await close();
    throw error;
  }
}
