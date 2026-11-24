import ts from 'typescript';
import { readdirSync,readFileSync,writeFileSync } from 'node:fs';
import { resolve,join,relative } from 'node:path';

// Mechanical migration: edit only matched expression spans and new imports. Keep
// all surrounding source, including pre-existing work and comments, byte-for-byte.
const root=resolve(import.meta.dirname,'..');
const write=process.argv.includes('--write');
const files=dir=>readdirSync(dir,{withFileTypes:true}).flatMap(e=>e.isDirectory()?files(join(dir,e.name)):/\.(tsx?|jsx?)$/.test(e.name)?[join(dir,e.name)]:[]);
let count=0;
for(const file of [...files(join(root,'app')),...files(join(root,'components'))]){
  const source=readFileSync(file,'utf8');
  const ast=ts.createSourceFile(file,source,ts.ScriptTarget.Latest,true,file.endsWith('x')?ts.ScriptKind.TSX:ts.ScriptKind.TS);
  const edits=[];const needed=new Set();
  const method=(node,name)=>ts.isCallExpression(node)&&ts.isPropertyAccessExpression(node.expression)&&node.expression.name.text===name;
  function replacement(node){
    if(ts.isCallExpression(node)&&ts.isIdentifier(node.expression)&&node.expression.text==='Number'&&node.arguments.length===1&&method(node.arguments[0],'toFixed')){
      const fixed=node.arguments[0];needed.add('round');return `roundHalfUp(${render(fixed.expression.expression)}, ${fixed.arguments.length?render(fixed.arguments[0]):'0'})`;
    }
    if(method(node,'toFixed')){needed.add('fixed');return `formatFixedDecimal(${render(node.expression.expression)}, ${node.arguments.length?render(node.arguments[0]):'0'})`;}
    if(method(node,'round')&&ts.isIdentifier(node.expression.expression)&&node.expression.expression.text==='Math'){
      needed.add('round');return `roundHalfUp(${node.arguments.map(render).join(', ')})`;
    }
    return null;
  }
  function render(node){
    const changed=replacement(node);if(changed!==null)return changed;
    const start=node.getStart(ast);let text=source.slice(start,node.end);const children=[];
    ts.forEachChild(node,child=>{const value=render(child);const original=source.slice(child.getStart(ast),child.end);if(value!==original)children.push({start:child.getStart(ast)-start,end:child.end-start,value});});
    for(const e of children.sort((a,b)=>b.start-a.start))text=text.slice(0,e.start)+e.value+text.slice(e.end);
    return text;
  }
  function visit(node){
    const value=replacement(node);if(value!==null){edits.push({start:node.getStart(ast),end:node.end,value});return;}
    ts.forEachChild(node,visit);
  }
  visit(ast);if(!edits.length)continue;
  const imports=ast.statements.filter(ts.isImportDeclaration);let at=imports.at(-1)?.end??0;
  if(!at&&ts.isExpressionStatement(ast.statements[0])&&ts.isStringLiteral(ast.statements[0].expression))at=ast.statements[0].end;
  const extra=[needed.has('round')?'import { roundHalfUp } from "@/lib/calculations/pcda/rounding";':null,
    needed.has('fixed')?'import { formatFixedDecimal } from "@/lib/utils/fixed-decimal";':null].filter(Boolean).join('\n');
  edits.push({start:at,end:at,value:`\n${extra}\n`});
  let result=source;for(const e of edits.sort((a,b)=>b.start-a.start))result=result.slice(0,e.start)+e.value+result.slice(e.end);
  if(write)writeFileSync(file,result);
  count+=edits.length-1;console.log(`${relative(root,file)}: ${edits.length-1} expressions`);
}
console.log(`${write?'Migrated':'Found'} ${count} rounding/formatting expressions`);
