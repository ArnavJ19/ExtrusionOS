// Saves or restores the demo database so that every run starts from the same records. node snapshot.mjs save|restore <name>
import { spawnSync } from "node:child_process"; import { existsSync, rmSync } from "node:fs";
import { PROJECT, stack } from "./local.mjs";
const stackKey = Object.entries(stack).find(([k]) => /anon|publishable/i.test(k))?.[1];
const [mode, name = "base"] = process.argv.slice(2), docker = existsSync("C:/Program Files/Docker/Docker/resources/bin/docker.exe") ? "C:/Program Files/Docker/Docker/resources/bin/docker.exe" : "docker";
const run = (...a) => { const r = spawnSync(docker, a, { encoding: "utf8" }); if (r.status) throw new Error(r.stderr || String(r.error)); return r.stdout.trim(); };
const db = `supabase_db_${PROJECT}`, copy = `${PROJECT}_snap_${name}`, image = run("inspect", "-f", "{{.Config.Image}}", db);
if (!["save", "restore"].includes(mode)) throw new Error("save or restore");
const [from, to] = mode === "save" ? [db, copy] : [copy, db]; if (mode === "restore") run("volume", "inspect", copy);
run("stop", "-t", "20", db);
run("run", "--rm", "--entrypoint", "sh", "-v", `${from}:/from`, "-v", `${to}:/to`, image, "-c", "rm -rf /to/* /to/.[!.]* ; cp -a /from/. /to/");
run("start", db);  for (let i = 0; i < 40; i++) { if (spawnSync(docker, ["exec", db, "pg_isready", "-U", "postgres"]).status === 0) break; await new Promise(r => setTimeout(r, 500)); }
run("restart", `supabase_rest_${PROJECT}`, `supabase_auth_${PROJECT}`); // both keep dead connections otherwise
for (let i = 0; i < 80; i++) { const r = await fetch("http://127.0.0.1:56521/auth/v1/health", { headers: { apikey: stackKey } }).catch(() => null); if (r?.ok) break; await new Promise(r => setTimeout(r, 500)); }
for (let i = 0; i < 80; i++) { const r = await fetch("http://127.0.0.1:56521/rest/v1/companies?select=id&limit=1", { headers: { apikey: stackKey } }).catch(() => null); if (r && r.status < 500) break; await new Promise(r => setTimeout(r, 500)); }
rmSync(".tmp-manual/sessions", { recursive: true, force: true }); // sign-ins saved for the earlier database no longer work
console.log(`${mode} ${name} done`);
