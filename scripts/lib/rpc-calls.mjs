// FS-41: every database command the app calls, checked against the generated function signatures.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import ts from "typescript";

const parse = (file, text = readFileSync(file, "utf8")) => ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
const nameOf = node => node?.text ?? node?.getText();

/** name -> list of overloads, each { required, optional } argument names. */
export function functionSignatures(file = "types/database.generated.ts") {
  const source = parse(file), signatures = new Map();
  const member = (type, name) => type.members.find(item => nameOf(item.name) === name)?.type;
  const database = source.statements.find(item => ts.isTypeAliasDeclaration(item) && item.name.text === "Database").type;
  for (const entry of member(member(database, "public"), "Functions").members) {
    const types = ts.isUnionTypeNode(entry.type) ? entry.type.types : [entry.type];
    signatures.set(nameOf(entry.name), types.map(type => ts.isParenthesizedTypeNode(type) ? type.type : type).filter(ts.isTypeLiteralNode).map(type => {
      const args = member(type, "Args");
      const fields = args && ts.isTypeLiteralNode(args) ? args.members : [];
      return { required: fields.filter(item => !item.questionToken).map(item => nameOf(item.name)), optional: fields.filter(item => item.questionToken).map(item => nameOf(item.name)) };
    }));
  }
  return signatures;
}

/** Every .rpc("name", {...}) in the app. `args` is null when the arguments are built elsewhere. */
export function rpcCalls(files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "app", "lib", "components"], { encoding: "utf8" }).split("\n")) {
  const calls = [];
  const bare = node => ts.isAsExpression(node) || ts.isParenthesizedExpression(node) || ts.isSatisfiesExpression(node) ? bare(node.expression) : node;
  for (const file of files.filter(name => /\.tsx?$/.test(name) && existsSync(name))) {
    const text = readFileSync(file, "utf8");
    if (!text.includes(".rpc(")) continue;
    const source = parse(file, text);
    (function visit(node) {
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "rpc" && node.arguments[0]) {
        const target = bare(node.arguments[0]), given = node.arguments[1] ? bare(node.arguments[1]) : undefined;
        const names = ts.isStringLiteralLike(target) ? [target.text]
          : ts.isConditionalExpression(target) && ts.isStringLiteralLike(target.whenTrue) && ts.isStringLiteralLike(target.whenFalse) ? [target.whenTrue.text, target.whenFalse.text] : [];
        const whole = given && ts.isObjectLiteralExpression(given) && !given.properties.some(ts.isSpreadAssignment);
        const args = !given ? [] : whole ? given.properties.map(item => nameOf(item.name)) : null;
        for (const name of names.length ? names : [null]) calls.push({ file, line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1, name, args });
      }
      ts.forEachChild(node, visit);
    })(source);
  }
  return calls;
}

export function rpcProblems(calls, signatures) {
  return calls.filter(call => call.name).flatMap(call => {
    const at = `${call.file}:${call.line} ${call.name}`, overloads = signatures.get(call.name);
    if (!overloads) return [`${at}: no such database command`];
    if (!call.args) return [];
    const fits = overloads.some(({ required, optional }) => required.every(name => call.args.includes(name)) && call.args.every(name => required.includes(name) || optional.includes(name)));
    return fits ? [] : [`${at}: sends (${call.args.join(", ")}), expects ${overloads.map(({ required, optional }) => `(${[...required, ...optional.map(name => `${name}?`)].join(", ")})`).join(" or ")}`];
  });
}
