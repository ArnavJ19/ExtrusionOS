import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

// Mechanical reconciliation of this batch's explicit evidence with the latest
// tracker. Reload on every run, retaining concurrent hosted-apply records.
const root=resolve(import.meta.dirname,'..');
const path=resolve(root,'docs/implementation/FS_PROGRESS.json');
const results=JSON.parse(readFileSync(resolve(root,'docs/implementation/FS_BATCH_3_RESULTS.json'),'utf8'));
const tracker=JSON.parse(readFileSync(path,'utf8'));
assert.equal(tracker.items.length,139);assert.equal(new Set(tracker.items.map(item=>item.id)).size,139);
const allowed=new Set(['NOT_STARTED','IN_PROGRESS','PARTIAL','IMPLEMENTED','VERIFIED_EXISTING','BLOCKED','SUPERSEDED']);
for(const [id,change] of Object.entries(results.items)){
  const item=tracker.items.find(value=>value.id===id);assert.ok(item,`Unknown ${id}`);assert.ok(allowed.has(change.status));
  if(item.status==='IMPLEMENTED'&&change.status!=='IMPLEMENTED')throw Error(`Reopening ${id} requires an explicit regression record`);
  const prior={status:item.status,acceptance_status:item.acceptance_status,blockers:item.blockers};
  item.batch_evidence??=[];
  const existing=item.batch_evidence.findIndex(entry=>entry.batch_number===3);
  if(existing===-1)item.batch_evidence.push({batch_number:3,prior,...change,commit_reference:null});
  else item.batch_evidence[existing]={...item.batch_evidence[existing],...change,commit_reference:null};
  for(const field of ['implementation_evidence','modified_files','tests'])item[field]=[...new Set([...(item[field]??[]),...(change[field]??[])])];
  item.status=change.status;item.blockers=change.blockers;item.acceptance_status=change.acceptance_status;
  item.last_batch=3;item.commit_reference=null;
}
tracker.batch_number=3;tracker.date=results.date;tracker.selected=Object.keys(results.items);
tracker.initial_commit=results.initial_commit;tracker.current_batch_report=results.report;tracker.batch_report=results.report;
tracker.batch_counts=results.counts;tracker.next_candidates=results.next_candidates;
tracker.next_batch=results.next_candidates;
tracker.status_counts=Object.fromEntries([...allowed].map(status=>[status,tracker.items.filter(item=>item.status===status).length]));
assert.equal(Object.values(tracker.status_counts).reduce((sum,n)=>sum+n,0),139);
const history={batch_number:3,report:results.report,selected:tracker.selected,counts:results.counts,commit_reference:null};
const position=tracker.batch_history.findIndex(entry=>entry.batch_number===3);
if(position===-1)tracker.batch_history.push(history);else tracker.batch_history[position]={...tracker.batch_history[position],...history};
const summary='Batch 3 implements verified safety/integrity stages across ten selected IDs, with zero full parent completions and ten PARTIAL parents. Existing hosted-apply receipts and prior batch evidence are preserved; this run does not apply or deploy batch 3.';
if(!tracker.notes.includes(summary))tracker.notes.push(summary);
// Older trackers use a scalar summary. Preserve that value as history rather
// than spreading its characters into an object during the schema transition.
const oldVerification=typeof tracker.verification_state==='string'?tracker.verification_state:
  Object.keys(tracker.verification_state??{}).filter(key=>/^\d+$/.test(key)).sort((a,b)=>Number(a)-Number(b)).map(key=>tracker.verification_state[key]).join('');
tracker.previous_verification_states??=[];
if(oldVerification&&!tracker.previous_verification_states.includes(oldVerification))tracker.previous_verification_states.push(oldVerification);
tracker.verification_state='LOCAL_BATCH_3_FINAL_GATES_IN_PROGRESS';
writeFileSync(path,JSON.stringify(tracker,null,2)+'\n');
const log=resolve(root,'docs/implementation/FS_IMPLEMENTATION_LOG.md');
const marker='## Batch 3 - 17 November 2026';
const content=existsSync(log)?readFileSync(log,'utf8'):'';
if(!content.includes(marker))writeFileSync(log,content+`\n${marker}\n\nSelected FS-06, 08, 43, 89, 109, 113, 115, 116, 117 and 133. Acceptance and dependency order: FS_BATCH_3_PLAN.md. Implementation evidence, exact files, tests and unresolved parent scope: FS_BATCH_3_RESULTS.json. No full parent completion is claimed: 0 IMPLEMENTED, 10 PARTIAL, 0 BLOCKED and 0 VERIFIED_EXISTING in this batch. Previous batch histories and the concurrently updated hosted migration receipt remain intact. Final quality-gate close-out follows in FS_BATCH_3_REPORT.md.\n`);
console.log(JSON.stringify({batch:3,counts:tracker.batch_counts,global:tracker.status_counts,hosted_receipts_retained:tracker.hosted_migration_runs?.length??0}));
