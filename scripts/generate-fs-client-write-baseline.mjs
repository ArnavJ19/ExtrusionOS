import { ESLint } from 'eslint';
import { writeFileSync } from 'node:fs';
import { resolve,relative } from 'node:path';

const root=resolve(import.meta.dirname,'..');
const lint=new ESLint({cwd:root,overrideConfig:{settings:{fsBoundaryBaseline:false}}});
const results=await lint.lintFiles(['app/**/*.{ts,tsx}','components/**/*.{ts,tsx}']);
const baseline={};let count=0;
for(const result of results){
  const keys=result.messages.filter(m=>m.ruleId==='fs/no-client-table-writes').map(m=>m.message.match(/Legacy key: ([a-f0-9]{64})$/)?.[1]);
  if(keys.some(k=>!k))throw Error('Unrecognized boundary diagnostic');
  if(keys.length){baseline[relative(root,result.filePath).replaceAll('\\','/')]=keys;count+=keys.length;}
}
if(!count)throw Error('No legacy writes found; do not silently replace the inventory');
writeFileSync(resolve(import.meta.dirname,'eslint/client-write-baseline.json'),JSON.stringify(baseline,null,2)+'\n');
console.log(`Inventoried ${count} remaining legacy table writes in ${Object.keys(baseline).length} client files. These are unfinished FS-89 scope, not approved new writes.`);
