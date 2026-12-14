// Splits PostgreSQL source into top-level statements, respecting single-quoted
// strings, quoted identifiers, dollar-quoted bodies and comments. Comments are
// removed from the returned text. Used by the authority register and other
// static checks over the migration chain; it does not execute anything.

export function splitSqlStatements(source) {
  const statements = [];
  let current = "";
  let i = 0;
  const n = source.length;
  while (i < n) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === "-" && next === "-") {
      const end = source.indexOf("\n", i);
      i = end === -1 ? n : end;
      continue;
    }
    if (ch === "/" && next === "*") {
      let depth = 1;
      i += 2;
      while (i < n && depth > 0) {
        if (source[i] === "/" && source[i + 1] === "*") { depth++; i += 2; }
        else if (source[i] === "*" && source[i + 1] === "/") { depth--; i += 2; }
        else i++;
      }
      current += " ";
      continue;
    }
    if (ch === "'" || ch === '"') {
      let j = i + 1;
      while (j < n) {
        if (source[j] === ch) {
          if (source[j + 1] === ch) { j += 2; continue; }
          break;
        }
        j++;
      }
      current += source.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    if (ch === "$") {
      const tag = /^\$[A-Za-z_][A-Za-z0-9_]*\$|^\$\$/.exec(source.slice(i, i + 64));
      if (tag) {
        const close = source.indexOf(tag[0], i + tag[0].length);
        const end = close === -1 ? n : close + tag[0].length;
        current += source.slice(i, end);
        i = end;
        continue;
      }
    }
    if (ch === ";") {
      if (current.trim()) statements.push(current.trim());
      current = "";
      i++;
      continue;
    }
    current += ch;
    i++;
  }
  if (current.trim()) statements.push(current.trim());
  return statements;
}

const ident = String.raw`(?:"[^"]+"|[A-Za-z_][A-Za-z0-9_$]*)`;
const qualified = String.raw`(${ident})(?:\s*\.\s*(${ident}))?`;
const unquote = name => (name.startsWith('"') ? name.slice(1, -1) : name.toLowerCase());

/** Returns schema-qualified, unquoted name; unqualified names default to public. */
export function qualifiedName(first, second) {
  return second ? `${unquote(first)}.${unquote(second)}` : `public.${unquote(first)}`;
}

/** Splits a parenthesised argument list at top-level commas. */
export function splitTopLevel(text) {
  const parts = [];
  let depth = 0;
  let current = "";
  for (const ch of text) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) { parts.push(current); current = ""; continue; }
    current += ch;
  }
  if (current.trim()) parts.push(current);
  return parts.map(part => part.trim()).filter(Boolean);
}

const modes = new Set(["in", "out", "inout", "variadic"]);
const multiWordTypes = /^(double precision|character varying|bit varying|timestamp(\s*\(\d+\))?\s+with(out)?\s+time\s+zone|time(\s*\(\d+\))?\s+with(out)?\s+time\s+zone)/i;

/** Reduces one function argument to its type, dropping mode, name and default. */
export function argumentType(arg) {
  let text = arg.replace(/\s+(default|=)\s+[\s\S]*$/i, "").trim();
  const words = text.split(/\s+/);
  if (modes.has(words[0]?.toLowerCase())) { words.shift(); text = words.join(" "); }
  if (text.toLowerCase().startsWith("out ")) return null;
  if (multiWordTypes.test(text)) return text.toLowerCase().replace(/\s+/g, " ");
  const parts = text.split(/\s+/);
  // "name type[...]" → type; a lone token is already the type.
  const type = parts.length > 1 ? parts.slice(1).join(" ") : parts[0];
  return type.toLowerCase().replace(/\s+/g, " ").replace(/^public\./, "");
}

export function functionSignature(argsText) {
  return splitTopLevel(argsText).map(argumentType).filter(Boolean).join(",");
}

const createFunction = new RegExp(String.raw`^create\s+(?:or\s+replace\s+)?(function|procedure)\s+${qualified}\s*\(`, "i");
const dropFunction = new RegExp(String.raw`^drop\s+(function|procedure)\s+(?:if\s+exists\s+)?([\s\S]+?)(?:\s+(?:cascade|restrict))?$`, "i");
const createTrigger = new RegExp(String.raw`^create\s+(?:or\s+replace\s+)?(?:constraint\s+)?trigger\s+(${ident})\s+(before|after|instead\s+of)\s+([\s\S]+?)\s+on\s+${qualified}\s+([\s\S]*?)execute\s+(?:function|procedure)\s+${qualified}\s*\(`, "i");
const dropTrigger = new RegExp(String.raw`^drop\s+trigger\s+(?:if\s+exists\s+)?(${ident})\s+on\s+${qualified}`, "i");
const createTable = new RegExp(String.raw`^create\s+(?:unlogged\s+)?table\s+(?:if\s+not\s+exists\s+)?${qualified}`, "i");

/** Reads the parenthesised text starting at `open` (index of "("). */
function balanced(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === "(") depth++;
    else if (text[i] === ")") { depth--; if (depth === 0) return text.slice(open + 1, i); }
  }
  return text.slice(open + 1);
}

/** Classifies one statement into a DDL event, or null. */
export function classifyStatement(statement) {
  const text = statement.replace(/^\s+/, "");
  let m = createFunction.exec(text);
  if (m) {
    const args = balanced(text, m[0].length - 1);
    const body = (/\$([A-Za-z_][A-Za-z0-9_]*)?\$([\s\S]*?)\$\1\$/.exec(text) || [])[2] ?? "";
    const language = (/\blanguage\s+([a-z]+)/i.exec(text.replace(/\$([A-Za-z_][A-Za-z0-9_]*)?\$[\s\S]*?\$\1\$/g, "")) || [])[1]?.toLowerCase() ?? null;
    const securityDefiner = /\bsecurity\s+definer\b/i.test(text.replace(/\$([A-Za-z_][A-Za-z0-9_]*)?\$[\s\S]*?\$\1\$/g, ""));
    return { kind: "create_function", name: qualifiedName(m[2], m[3]), signature: functionSignature(args), body, language, securityDefiner };
  }
  m = dropFunction.exec(text);
  if (m) {
    return { kind: "drop_function", targets: splitTopLevel(m[2]).map(target => {
      const t = new RegExp(String.raw`^${qualified}\s*(\(([\s\S]*)\))?$`, "i").exec(target.trim());
      return t ? { name: qualifiedName(t[1], t[2]), signature: t[3] === undefined ? null : functionSignature(t[4]) } : null;
    }).filter(Boolean) };
  }
  m = createTrigger.exec(text);
  if (m) {
    const events = m[3].toLowerCase().replace(/\s+/g, " ").split(/\s+or\s+/).map(e => e.trim());
    return { kind: "create_trigger", name: unquote(m[1]), timing: m[2].toLowerCase().replace(/\s+/g, " "), events,
      table: qualifiedName(m[4], m[5]), forEach: /for\s+each\s+row/i.test(m[6]) ? "row" : "statement", function: qualifiedName(m[7], m[8]) };
  }
  m = dropTrigger.exec(text);
  if (m) return { kind: "drop_trigger", name: unquote(m[1]), table: qualifiedName(m[2], m[3]) };
  m = createTable.exec(text);
  if (m) return { kind: "create_table", name: qualifiedName(m[1], m[2]) };
  return null;
}

const writePattern = new RegExp(String.raw`\b(insert\s+into|update|delete\s+from)\s+(?:only\s+)?${qualified}`, "gi");
const nonTables = new Set(["set", "of", "on", "or", "public", "private", "the", "a", "an"]);

/** Tables a function body writes to (static scan; dynamic SQL is not seen). */
export function writtenTables(body) {
  const tables = new Map();
  for (const m of body.matchAll(writePattern)) {
    const verb = m[1].toLowerCase().startsWith("insert") ? "insert" : m[1].toLowerCase().startsWith("update") ? "update" : "delete";
    const name = qualifiedName(m[2], m[3]);
    if (nonTables.has(name.split(".")[1])) continue;
    if (!tables.has(name)) tables.set(name, new Set());
    tables.get(name).add(verb);
  }
  return tables;
}
