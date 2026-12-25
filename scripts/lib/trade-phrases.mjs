// Every phrase the dealer screens can show, read from the source itself. Used by the Hindi coverage test.
import fs from "node:fs"; import path from "node:path"; import ts from "typescript";
import { TRADE_NAV, TRADE_ROLES, DOC_TYPES, CHARGES, PAY_MODES, PROFILE_UNITS, DISPATCH_STAGES, BUSINESS_TYPES, ACCOUNT_KINDS, ONBOARDING_FIELDS } from "../../lib/trade/model.ts";
import { TRADE_REPORTS } from "../../lib/trade/reports.ts"; import { MESSAGE_KINDS, MESSAGE_STATES, SALES_STATES, SALES_STEPS, messageKind } from "../../lib/trade/message-text.ts"; import { LEDGER_PERIODS } from "../../lib/trade/movement-ledger.ts"; import { OFFLINE_COMMANDS } from "../../lib/trade/offline.ts"; import { biPhrases } from "./trade-bi-phrases.mjs";
const ROOTS = ["app/(dashboard)/ims", "app/(auth)/pin", "components/modules/trade"], SPOKEN = new Set(["label", "hint", "title", "submit", "description", "caption", "button", "confirm", "placeholder", "backLabel", "what", "place"]);
const CODE = new Set(["Enter", "Escape", "English"]);
const readable = s => /[A-Za-z]{2}/.test(s) && !/^(\/|https?:)/.test(s);
export function screenPhrases(root = process.cwd()) {
  const found = new Map(), add = (s, where) => { if (typeof s === "string" && readable(s) && !found.has(s)) found.set(s, where); }, files = [];
  const walk = d => { for (const e of fs.readdirSync(path.join(root, d), { withFileTypes: true })) { const p = `${d}/${e.name}`; if (e.isDirectory()) walk(p); else if (/\.tsx$/.test(e.name)) files.push(p); } }; ROOTS.forEach(walk); files.push("lib/trade/pdf.ts", "lib/trade/money-pdf.ts", "lib/trade/movement-pdf.ts", "lib/trade/floor.ts", "lib/trade/live-checks.ts", "lib/trade/packs.ts", "lib/trade/pack-pdf.ts", "lib/trade/pack-words.ts", "lib/trade/inbox.ts", "lib/trade/inbox-files.ts");
  for (const file of files) {
    const src = ts.createSourceFile(file, fs.readFileSync(path.join(root, file), "utf8"), ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const literals = n => { if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) add(n.text, file); else if (ts.isConditionalExpression(n)) { literals(n.whenTrue); literals(n.whenFalse); } else if (ts.isBinaryExpression(n)) { literals(n.left); literals(n.right); } else if (ts.isParenthesizedExpression(n) || ts.isJsxExpression(n)) { if (n.expression) literals(n.expression); } };
    (function visit(n) {
      if (ts.isCallExpression(n) && n.expression.getText(src) === "t" && n.arguments[0]) literals(n.arguments[0]);
      if (ts.isCallExpression(n) && n.expression.getText(src) === "say" && n.arguments[0]) literals(n.arguments[0]);
      if (ts.isJsxAttribute(n) && SPOKEN.has(n.name.getText(src)) && n.initializer) literals(n.initializer);
      if (ts.isPropertyAssignment(n) && SPOKEN.has(n.name.getText(src))) { let meta = false; for (let p = n.parent; p; p = p.parent) if (ts.isVariableDeclaration(p) && p.name.getText(src) === "metadata") meta = true; if (!meta) literals(n.initializer); }
      if (/inbox(-files)?\.ts$/.test(file) && ts.isPropertyAssignment(n) && n.name.getText(src) === "note") literals(n.initializer);
      if (file.endsWith("live-checks.ts") && ts.isPropertyAssignment(n) && n.name.getText(src) === "text") literals(n.initializer);
      if (ts.isPropertyAssignment(n) && n.name.getText(src) === "options") (function opts(x) { if (ts.isArrayLiteralExpression(x) && x.elements.length === 2 && x.elements.every(ts.isStringLiteral)) add(x.elements[1].text, file); else ts.forEachChild(x, opts); })(n.initializer);
      if (ts.isJsxAttribute(n) && n.name.getText(src) === "items" && ["Facts", "Tiles"].includes(n.parent.parent.tagName.getText(src))) (function keys(x) { if (ts.isArrayLiteralExpression(x) && x.elements.length >= 2 && x.elements[0].kind === ts.SyntaxKind.StringLiteral) add(x.elements[0].text, file); ts.forEachChild(x, keys); })(n);
      if (ts.isStringLiteral(n) && /^[A-Z][a-z]+(?:[ ,.'’()₹%-]|$)/.test(n.text) && !CODE.has(n.text)) { let code = false; for (let p = n.parent; p; p = p.parent) if (ts.isImportDeclaration(p) || (ts.isJsxAttribute(p) && ["className", "href", "key"].includes(p.name.getText(src))) || (ts.isVariableDeclaration(p) && p.name.getText(src) === "metadata") || (ts.isNewExpression(p) && p.expression.getText(src) === "Error")) code = true; if (!code) add(n.text, file); }
      if (file === "lib/trade/packs.ts" && ts.isStringLiteral(n) && /^[a-z_0-9]+\|/.test(n.text)) for (const c of n.text.split(";")) add(c.split("|")[1], file);
      if (file === "lib/trade/packs.ts" && ts.isStringLiteral(n) && /^([A-Z][a-z]+:|\{a\})/.test(n.text)) add(n.text, file);
      ts.forEachChild(n, visit); })(src);
  }
  for (const s of TRADE_NAV) { add(s.title, "menu"); for (const i of s.items) if (!i.hi) add(i.label, "menu"); } Object.values(TRADE_ROLES).forEach(x => add(x, "roles")); for (const d of Object.values(DOC_TYPES)) { add(d.label, "documents"); add(d.plural, "documents"); add(d.print, "printed documents"); if (d.create) add(d.create.label, "documents"); }
  for (const r of TRADE_REPORTS) { add(r.title, "reports"); add(r.group, "reports"); if (r.note) add(r.note, "reports"); for (const c of r.columns ?? []) add(c.label, "reports"); }
  for (const l of Object.values(LEDGER_PERIODS)) add(l, "movement ledger");
  for (const [, l] of [...CHARGES, ...PAY_MODES, ...PROFILE_UNITS, ...DISPATCH_STAGES, ...BUSINESS_TYPES, ...ACCOUNT_KINDS, ...Object.entries(ONBOARDING_FIELDS), ["", "Onboarding pending"]]) add(l, "lists"); ["live records at {a}", "MATERIAL PICKING LIST", "STATEMENT OF ACCOUNT", "SUPPLIER LEDGER", "PAYMENT RECEIPT", "REFUND VOUCHER", "reversed", "BILL OF SUPPLY", "Task for a person", "pieces", "quotation", "proforma invoice", "sales order", "proforma", "{a} free", "Cancelled bill", "Cancelled receipt", "Cancelled issue", "Cancelled cutting", "Reversed entry", "Stock count", "Correction request", "Other correction", "and {a} kg on the way"].forEach(x => add(x, "words")); for (const k of Object.values(MESSAGE_KINDS)) { add(k.label, "messages"); add(k.when, "messages"); } [...Object.values(MESSAGE_STATES), ...Object.values(SALES_STATES), ...Object.values(SALES_STEPS), ...["reply", "ask", "confirm"].map(messageKind)].forEach(x => add(x, "messages")); Object.values(OFFLINE_COMMANDS).forEach(x => add(x, "offline"));
  biPhrases(add, root);
  return found;
}
