import { createHash } from 'node:crypto';
import { readFileSync,existsSync } from 'node:fs';
import { resolve,relative } from 'node:path';

const root=resolve(import.meta.dirname,'../..');
const file=resolve(import.meta.dirname,'client-write-baseline.json');
const baseline=existsSync(file)?JSON.parse(readFileSync(file,'utf8')):{};
const projectionFile=resolve(import.meta.dirname,'select-projection-baseline.json');
const projectionBaseline=existsSync(projectionFile)?JSON.parse(readFileSync(projectionFile,'utf8')):{};
const prop=node=>node?.computed?(node.property?.value??null):node?.property?.name;
const hash=text=>createHash('sha256').update(text.replace(/\s+/g,'')).digest('hex');
function fromTable(node,source,seen=new Set()) {
  if(!node||seen.has(node))return false;seen.add(node);
  if(['TSAsExpression','TSNonNullExpression','ChainExpression','AwaitExpression'].includes(node.type))return fromTable(node.expression??node.argument,source,seen);
  if(node.type==='CallExpression'){
    if(node.callee?.type==='MemberExpression'&&prop(node.callee)==='from')return true;
    return fromTable(node.callee,source,seen);
  }
  if(node.type==='MemberExpression')return fromTable(node.object,source,seen);
  if(node.type==='Identifier'){
    let scope=source.getScope(node);
    while(scope){
      const variable=scope.variables.find(value=>value.name===node.name);
      if(variable)return variable.defs.some(def=>fromTable(def.node?.init,source,seen));
      scope=scope.upper;
    }
  }
  return false;
}
export const noClientTableWrites={
  meta:{type:'problem',schema:[],messages:{server:'Use a validated server command for table writes. Legacy key: {{key}}'}},
  create(context){
    let client=false;const source=context.sourceCode;
    return {
      Program(node){client=node.body.some(s=>s.type==='ExpressionStatement'&&s.expression?.value==='use client');},
      CallExpression(node){
        if(!client||node.callee?.type!=='MemberExpression'||!['insert','update','upsert','delete'].includes(prop(node.callee))||!fromTable(node.callee.object,source))return;
        const key=hash(source.getText(node));const name=relative(root,context.filename).replaceAll('\\','/');
        if(context.settings.fsBoundaryBaseline!==false&&baseline[name]?.includes(key))return;
        context.report({node,messageId:'server',data:{key}});
      }
    };
  }
};
export const noWildcardSelect = {
  meta: { type: "problem", schema: [], messages: { projection: "List the fields this read uses. Legacy key: {{key}}" } },
  create(context) {
    const source = context.sourceCode;
    const file = relative(root, context.filename).replaceAll("\\", "/");
    const remaining = context.settings.fsProjectionBaseline === false ? [] : [...(projectionBaseline[file] ?? [])];
    return {
      CallExpression(node) {
        if (node.callee.type !== "MemberExpression" || prop(node.callee) !== "select") return;
        const arg = node.arguments[0];
        const value = arg?.type === "Literal" ? arg.value
          : arg?.type === "TemplateLiteral" ? arg.quasis.map(part => part.value.cooked).join("field")
          : null;
        const wildcard = typeof value === "string" && /(?:^|[,(])\s*\*\s*(?:[,)]|$)/.test(value);
        const implicitWildcard = !arg && fromTable(node.callee.object, source);
        if (!wildcard && !implicitWildcard) return;
        const key = hash(source.getText(node));
        const index = remaining.indexOf(key);
        if (index >= 0) { remaining.splice(index, 1); return; }
        context.report({ node, messageId: "projection", data: { key } });
      },
    };
  },
};
export const pageLinks = {
  meta: { type: "problem", schema: [], messages: {
    download: "Use a plain <a> for a file: Link fetches it as soon as the page opens.",
    register: "Link the register's own page: /tasks/... only redirects single records.",
  } },
  create(context) {
    return {
      JSXAttribute(node) {
        if (node.name.name !== "href") return;
        const value = node.value?.type === "JSXExpressionContainer" ? node.value.expression : node.value;
        const href = value?.type === "Literal" ? value.value : value?.type === "TemplateLiteral" ? value.quasis.map(part => part.value.cooked).join("{}") : null;
        if (typeof href !== "string") return;
        if (node.parent.name.name === "Link" && href.startsWith("/api/")) context.report({ node, messageId: "download" });
        if (/^\/tasks\/(?:operations|assurance|lifecycle|improvement|execution|commercial)\/(?!new\b)[a-z-]+$/.test(href)) context.report({ node, messageId: "register" });
      },
    };
  },
};
const plugin={rules:{'page-links':pageLinks,'no-client-table-writes':noClientTableWrites,'no-wildcard-select':noWildcardSelect}};
export default plugin;
