// Shared helpers for the employee manual: the local demo database only. Refuses anything that is not the manual's own stack.
import { spawnSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

export const PROJECT = "extrusionos-manual-20261226", BASE = "http://localhost:4720";
const DOCKER = process.platform === "win32" ? "C:/Program Files/Docker/Docker/resources/bin/docker.exe" : "docker";
const status = readFileSync(".tmp-manual/status.private.json", "utf8");
export const stack = JSON.parse(status.slice(status.indexOf("{"), status.lastIndexOf("}") + 1));
if (stack.API_URL !== "http://127.0.0.1:56521") throw Error("Only the manual's own local stack is accepted.");
export const q = v => v === null || v === undefined ? "null" : typeof v === "number" || typeof v === "boolean" ? String(v) : Array.isArray(v) ? `array[${v.map(q).join(",")}]::text[]` : `'${String(typeof v === "object" ? JSON.stringify(v) : v).replaceAll("'", "''")}'`;
/** Runs SQL as the database owner, acting as one app user when given. */
export function sql(text, { as = null, replica = false } = {}) {
  const head = `begin; ${replica ? "set local session_replication_role=replica;" : ""} ${as ? `select set_config('request.jwt.claim.sub',${q(as)},true), set_config('request.jwt.claims',${q({ sub: as, role: "authenticated", aal: "aal2" })},true);` : ""}\n\\o\n`;
  const r = spawnSync(DOCKER, ["exec", "-i", `supabase_db_${PROJECT}`, "psql", "-X", "-qAt", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1"], { input: `\\o /dev/null\n${head}${text}\n;commit;`, encoding: "utf8", maxBuffer: 1 << 28 });
  if (r.status !== 0) throw Error(r.stderr || String(r.error));
  return r.stdout.trim();
}
export const rows = (text, options) => JSON.parse(sql(`select coalesce(json_agg(t),'[]') from (${text}) t`, options) || "[]");
export const insert = (table, record) => `insert into public.${table}(${Object.keys(record).join(",")}) values(${Object.values(record).map(q).join(",")});`;
const statePath = ".tmp-manual/demo.private.json";
export const loadState = () => existsSync(statePath) ? JSON.parse(readFileSync(statePath, "utf8")) : { users: {} };
export const saveState = state => writeFileSync(statePath, JSON.stringify(state, null, 1));
/** Current authenticator code for a base32 secret. */
export function totp(secret, at = Date.now()) {
  const bits = [...secret.replace(/=+$/, "")].map(c => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(c).toString(2).padStart(5, "0")).join("");
  const key = Buffer.from(bits.match(/.{8}/g).map(b => parseInt(b, 2))), counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30000)));
  const h = createHmac("sha1", key).update(counter).digest(), o = h[19] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, "0");
}
/** Id made from a short name, so a demo record keeps the same address each time. */
export const uid = name => { const h = createHmac("sha1", "omalco-manual").update(name).digest("hex"); return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`; };
