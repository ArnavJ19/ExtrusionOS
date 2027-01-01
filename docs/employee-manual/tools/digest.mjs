// Prints what explore.mjs recorded, without the frame around every page. node digest.mjs <role> <page...> [--text=1500]
import { readFileSync } from "node:fs";
const [role, ...rest] = process.argv.slice(2), limit = Number(rest.find(x => x.startsWith("--text="))?.slice(7) ?? 1600), frame = new Set(["Comfortable", "Compact", "Logout"]);
for (const name of rest.filter(x => !x.startsWith("--"))) {
  const d = JSON.parse(readFileSync(`.tmp-manual/explore/${role}/${name}.json`, "utf8")), start = d.text.indexOf("Logout") + 6;
  console.log(`\n#### ${d.route} (${role}) "${d.title}"`);
  if (d.fields.length) console.log("FIELDS " + d.fields.map(f => `${f.label || f.name || "?"}${f.required ? "*" : ""}<${f.type}${f.options ? ":" + f.options.slice(0, 14).join("/") : ""}${f.hint ? ` "${f.hint}"` : ""}>`).join(" | ").slice(0, 2600));
  console.log("BUTTONS " + d.buttons.filter(b => !frame.has(b) && !b.startsWith("Search by record")).join(" | ").slice(0, 900));
  console.log("LINKS " + d.links.filter(([h, t]) => t && !h.startsWith("/tasks/improvement") && h !== "/notifications").map(([h, t]) => `${t.slice(0, 50)}→${h.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "ID").slice(0, 60)}`).slice(0, 26).join(" | "));
  console.log("TEXT " + d.text.slice(start).replace(/\s*\n\s*/g, " ¶ ").slice(0, limit));
}
