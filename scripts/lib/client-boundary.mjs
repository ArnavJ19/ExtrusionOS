// Finds server code that uses the value of something exported by a "use client" module.
// On the server such an export is only a reference: calling it throws, looking a key up in it gives undefined, and putting it
// in a template string prints the reference's source. Rendering it as a component, or handing it on whole as a prop, is fine.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import ts from "typescript";

const ROUTE_FILE = /(^|\/)(page|layout|template|loading|default|not-found|forbidden|unauthorized|route|sitemap|robots|manifest|icon|apple-icon|opengraph-image|twitter-image)\.(ts|tsx)$/;
const ROOT_FILES = ["proxy.ts", "middleware.ts", "instrumentation.ts"];
const SOURCE_FOLDERS = ["app", "components", "lib"];

/** Every .ts and .tsx source of the app, as { "app/page.tsx": "text" }. */
export function readSources(root) {
  const sources = {};
  const visit = (folder) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) { if (entry.name !== "node_modules" && entry.name !== "__tests__") visit(path); }
      else if (/\.tsx?$/.test(entry.name) && !/\.(d|test)\.tsx?$/.test(entry.name)) sources[relative(root, path).replaceAll("\\", "/")] = readFileSync(path, "utf8");
    }
  };
  for (const folder of SOURCE_FOLDERS) if (existsSync(join(root, folder))) visit(join(root, folder));
  for (const file of ROOT_FILES) if (existsSync(join(root, file)) && statSync(join(root, file)).isFile()) sources[file] = readFileSync(join(root, file), "utf8");
  return sources;
}

const directives = (file) => {
  const found = [];
  for (const statement of file.statements) {
    if (!ts.isExpressionStatement(statement) || !ts.isStringLiteral(statement.expression)) break;
    found.push(statement.expression.text);
  }
  return found;
};

function resolveSpecifier(sources, from, specifier) {
  let base;
  if (specifier.startsWith("@/")) base = specifier.slice(2);
  else if (specifier.startsWith(".")) base = relative(resolve("/"), resolve("/", dirname(from), specifier)).replaceAll("\\", "/");
  else return null;
  return [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`].find((name) => Object.hasOwn(sources, name)) ?? null;
}

function describe(file, sources) {
  const imports = []; // { target, name, local } where name is the exported name, or "*" for the whole module
  const reexports = []; // { target, name, as }
  const links = new Set();
  const link = (specifier) => { const target = resolveSpecifier(sources, file.fileName, specifier); if (target) links.add(target); return target; };
  for (const s of file.statements) {
    if (ts.isImportDeclaration(s)) {
      if (s.importClause?.isTypeOnly) continue;
      const named = s.importClause?.namedBindings;
      const elements = named && ts.isNamedImports(named) ? named.elements.filter((e) => !e.isTypeOnly) : [];
      if (named && ts.isNamedImports(named) && named.elements.length && !elements.length && !s.importClause.name) continue;
      const target = link(s.moduleSpecifier.text);
      if (!target || !s.importClause) continue;
      if (s.importClause.name) imports.push({ target, name: "default", local: s.importClause.name });
      if (named && ts.isNamespaceImport(named)) imports.push({ target, name: "*", local: named.name });
      for (const e of elements) imports.push({ target, name: (e.propertyName ?? e.name).text, local: e.name });
    } else if (ts.isExportDeclaration(s) && s.moduleSpecifier && !s.isTypeOnly) {
      const target = link(s.moduleSpecifier.text);
      if (!target) continue;
      if (!s.exportClause) reexports.push({ target, name: "*", as: "*" });
      else if (ts.isNamedExports(s.exportClause)) for (const e of s.exportClause.elements) if (!e.isTypeOnly) reexports.push({ target, name: (e.propertyName ?? e.name).text, as: e.name.text });
    } else if (ts.isExportDeclaration(s) && !s.isTypeOnly && s.exportClause && ts.isNamedExports(s.exportClause)) {
      for (const e of s.exportClause.elements) {
        const source = imports.find((i) => i.local.text === (e.propertyName ?? e.name).text);
        if (source && !e.isTypeOnly) reexports.push({ target: source.target, name: source.name, as: e.name.text });
      }
    }
  }
  const dynamic = (node) => {
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments[0] && ts.isStringLiteralLike(node.arguments[0])) link(node.arguments[0].text);
    ts.forEachChild(node, dynamic);
  };
  dynamic(file);
  return { file, client: directives(file).includes("use client"), action: directives(file).includes("use server"), imports, reexports, links };
}

/** A use that needs no value on the server: a JSX tag, a whole prop, a re-export, or a type. */
function isReferenceOnly(id) {
  const parent = id.parent;
  if (ts.isImportSpecifier(parent) || ts.isImportClause(parent) || ts.isNamespaceImport(parent) || ts.isExportSpecifier(parent)) return true;
  if ((ts.isJsxOpeningLikeElement(parent) || ts.isJsxClosingElement(parent)) && parent.tagName === id) return true;
  if (ts.isJsxExpression(parent) && ts.isJsxAttribute(parent.parent)) return true;
  if (ts.isPropertyAccessExpression(parent) && (ts.isJsxOpeningLikeElement(parent.parent) || ts.isJsxClosingElement(parent.parent))) return true;
  for (let node = parent; node; node = node.parent) if (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node)) return true;
  return false;
}

/** Returns one entry per faulty use: { file, line, name, from, code }. */
export function findClientValueUses(sources) {
  const modules = new Map(Object.entries(sources).map(([name, text]) => [name, describe(ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true, name.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS), sources)]));

  // Modules without a directive belong to whichever side imports them, so walk from the server's entry points and stop at the client boundary.
  const server = new Set();
  const queue = [...modules.keys()].filter((name) => (name.startsWith("app/") && ROUTE_FILE.test(name)) || ROOT_FILES.includes(name) || modules.get(name).action);
  while (queue.length) {
    const name = queue.pop();
    if (server.has(name) || modules.get(name).client) continue;
    server.add(name);
    queue.push(...modules.get(name).links);
  }

  const clientOrigin = (target, name, seen = new Set()) => {
    const source = modules.get(target);
    if (source.client) return target;
    const key = `${target}#${name}`;
    if (seen.has(key)) return null;
    seen.add(key);
    for (const r of source.reexports) {
      if (r.as !== name && r.as !== "*") continue;
      if (r.as === "*" && modules.get(r.target).client && !new RegExp(`\\b${name}\\b`).test(sources[r.target])) continue;
      const origin = clientOrigin(r.target, r.as === "*" ? name : r.name, seen);
      if (origin) return origin;
    }
    return null;
  };

  const suspects = [...server].map((name) => ({ name, values: modules.get(name).imports.map((i) => ({ ...i, origin: clientOrigin(i.target, i.name) })).filter((i) => i.origin) })).filter((s) => s.values.length);
  // Bind only the suspect files: enough to tell an import from a local variable of the same name, without loading any library.
  const program = ts.createProgram(suspects.map((s) => s.name), { noResolve: true, noLib: true, types: [], jsx: ts.JsxEmit.Preserve, target: ts.ScriptTarget.Latest }, {
    getSourceFile: (name) => modules.get(name)?.file, getDefaultLibFileName: () => "lib.d.ts", writeFile() {}, getCurrentDirectory: () => "", getCanonicalFileName: (name) => name,
    useCaseSensitiveFileNames: () => true, getNewLine: () => "\n", fileExists: (name) => modules.has(name), readFile: (name) => sources[name],
  });
  const checker = program.getTypeChecker();
  const found = [];
  for (const { name, values } of suspects) {
    const file = modules.get(name).file;
    const wanted = new Map(values.map((v) => [v.local.text, { ...v, symbol: checker.getSymbolAtLocation(v.local) }]));
    const visit = (node) => {
      if (ts.isIdentifier(node) && wanted.has(node.text) && !isReferenceOnly(node)) {
        const value = wanted.get(node.text);
        const symbol = ts.isShorthandPropertyAssignment(node.parent) ? checker.getShorthandAssignmentValueSymbol(node.parent) : checker.getSymbolAtLocation(node);
        if (symbol && symbol === value.symbol) {
          const { line } = file.getLineAndCharacterOfPosition(node.getStart());
          found.push({ file: name, line: line + 1, name: node.text, from: value.origin, code: node.parent.getText().replace(/\s+/g, " ").slice(0, 100) });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
  }
  return found;
}
