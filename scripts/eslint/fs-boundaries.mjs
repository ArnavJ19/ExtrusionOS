import { createHash } from 'node:crypto';
import { readFileSync,existsSync } from 'node:fs';
import { resolve,relative } from 'node:path';

const root=resolve(import.meta.dirname,'../..');
const file=resolve(import.meta.dirname,'client-write-baseline.json');
const baseline=existsSync(file)?JSON.parse(readFileSync(file,'utf8')):{};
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
const plugin={rules:{'no-client-table-writes':noClientTableWrites}};
export default plugin;
