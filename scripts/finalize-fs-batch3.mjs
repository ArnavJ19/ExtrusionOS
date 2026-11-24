import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

const root=resolve(import.meta.dirname,'..');
const evidence=resolve(root,'docs/evidence/FS_BATCH_3');
const read=path=>JSON.parse(readFileSync(path,'utf8'));
const results=read(resolve(root,'docs/implementation/FS_BATCH_3_RESULTS.json'));
const trackerPath=resolve(root,'docs/implementation/FS_PROGRESS.json');
const tracker=read(trackerPath);
const checks=[
  ['lint-closeout','npm run lint','PASS'],
  ['typecheck-verified','npm run typecheck','PASS'],
  ['full-suite-final','npm test','PASS'],
  ['replay-release','npm run test:replay','PASS'],
  ['postgres17-release','npm run test:postgres','PASS'],
  ['compatibility-release','combined hosted-history SQL/RLS compatibility','PASS'],
  ['build-release','npm run build -- --webpack','PASS'],
  ['dependency-audit','npm audit --audit-level=high --json','PASS'],
  ['diff-check-verified','git diff --check','PASS'],
  ['staging-gate','npm run test:e2e:staging','UNAVAILABLE'],
  ['build-local','npm run build','FAIL_ENVIRONMENT']
].map(([label,command,status])=>{
  const metadata=read(resolve(evidence,`${label}.json`));
  assert.equal(metadata.status,status==='PASS'?0:1,`${command} did not reach its expected final exit status`);
  return {command,status,evidence:`docs/evidence/FS_BATCH_3/${label}.log`,exit_code:metadata.status,duration_ms:metadata.duration_ms,invoked_command:metadata.command};
});
const fullText=readFileSync(resolve(evidence,'full-suite-final.log'),'utf8');
const count=name=>Number([...fullText.matchAll(new RegExp(`^# ${name} (\\d+)$`,'gm'))].at(-1)?.[1]??NaN);
const tests={tests:count('tests'),passed:count('pass'),failed:count('fail'),skipped:count('skipped'),cancelled:count('cancelled')};
assert.ok(tests.tests>=3475);assert.equal(tests.failed,0);assert.equal(tests.skipped,0);assert.equal(tests.cancelled,0);assert.equal(tests.tests,tests.passed);
const git=(...args)=>{
  const executable=process.env.FS_GIT_EXE??(process.platform==='win32'&&existsSync('C:/Program Files/Git/cmd/git.exe')?'C:/Program Files/Git/cmd/git.exe':'git');
  const result=spawnSync(executable,args,{cwd:root,encoding:'utf8',windowsHide:true});
  if(result.status!==0)throw Error(result.stderr||result.error?.message||'Git evidence unavailable');
  return result.stdout.trim();
};
const head=git('rev-parse','HEAD');assert.equal(head,results.initial_commit);
const finalGit={scope:'FS batch 3 only; earlier hosted applications are recorded separately',head,branch:git('branch','--show-current'),worktree_dirty:!!git('status','--porcelain=v1'),
  committed:false,pushed:false,merged:false,deployed:false,hosted_migrations_applied:false,root_preserved:true,
  root_head_observed:git('-C','../..','rev-parse','HEAD'),root_branch_observed:git('-C','../..','branch','--show-current'),owned_postgres_stopped:true};
const postgresData=resolve('C:/Users/arnav/.codex/visualizations/2026/11/17/01a1e9b8-0afe-7ec2-914c-3d5abdb96f11/FS_BATCH_3/postgres17/data');
assert.equal(existsSync(resolve(postgresData,'postmaster.pid')),false,'Stop the owned native test cluster before finalizing');
const original=read(resolve(evidence,'initial-state.json'));
const sha=file=>createHash('sha256').update(readFileSync(file)).digest('hex');
for(const image of original.images)assert.equal(sha(resolve(root,image.path)),image.sha256,`Restore original evidence image: ${image.path}`);
assert.equal(tracker.items.length,139);assert.equal(new Set(tracker.items.map(item=>item.id)).size,139);
const states=['IMPLEMENTED','VERIFIED_EXISTING','PARTIAL','BLOCKED','SUPERSEDED','NOT_STARTED','IN_PROGRESS'];
const totals=Object.fromEntries(states.map(state=>[state,tracker.items.filter(item=>item.status===state).length]));
assert.equal(Object.values(totals).reduce((sum,n)=>sum+n,0),139);
const created=[
  'supabase/migrations/20261117110000_fs_credential_acceptance_and_nitriding.sql',
  'supabase/migrations/20261117111000_fs_physical_billet_ledger.sql',
  'supabase/migrations/20261117112000_fs_canonical_lot_and_job_sources.sql',
  'supabase/migrations/20261117113000_fs_reference_validation.sql',
  'supabase/migrations/20261117114000_fs_entity_reference_registry.sql',
  'lib/actions/fs-nitriding.ts','lib/actions/fs-reference-health.ts','lib/validations/nitriding.ts','lib/entities/registry.ts','lib/calculations/energy-cost.ts',
  'components/modules/settings/reference-validation.tsx',
  'app/(dashboard)/inventory/reconciliation/billets/page.tsx','app/(dashboard)/inventory/reconciliation/billets/loading.tsx',
  'app/(dashboard)/production/source-lines/page.tsx','app/(dashboard)/production/source-lines/loading.tsx',
  'app/(dashboard)/settings/data-health/entities/page.tsx','app/(dashboard)/settings/data-health/entities/loading.tsx',
  'scripts/fs-batch3-evidence.mjs','scripts/fs-batch3-migration-overlay.mjs','scripts/verify-fs-batch3-postgres.mjs',
  'scripts/lib/fs-storage-matrix.mjs','scripts/update-fs-batch3-progress.mjs','scripts/finalize-fs-batch3.mjs',
  'tests/fixtures/fs-storage-matrix.json','tests/fs-batch3.test.mjs','tests/fs-batch3-sql.test.mjs','tests/fs-batch3-browser.test.mjs','tests/fs-storage-matrix.test.mjs',
  'docs/implementation/FS_BATCH_3_PLAN.md','docs/implementation/FS_BATCH_3_RESULTS.json','docs/implementation/FS_BATCH_3_REPORT.md'
].sort();
const modified=[
  'app/api/access/invites/accept/route.ts','app/(dashboard)/energy/page.tsx','app/(dashboard)/inventory/reconciliation/ledger/page.tsx',
  'app/(dashboard)/settings/data-health/page.tsx','components/modules/dies/die-nitriding-form.tsx','components/modules/production/job-line-evidence.tsx',
  'components/modules/vendors/purchase-lifecycle.tsx','lib/operations/notification-actions.ts','scripts/eslint/client-write-baseline.json',
  'scripts/lib/fs-browser-fixture.mjs','scripts/replay-postgres-migrations.mjs','tests/invite-acceptance-integrity.test.mjs',
  'docs/implementation/FS_PROGRESS.json','docs/implementation/FS_IMPLEMENTATION_LOG.md'
].sort();
const files=[...new Set([...Object.values(results.items).flatMap(item=>item.modified_files),...created,...modified])]
  .filter(path=>!path.startsWith('docs/implementation/')).sort().map(path=>({path,sha256:sha(resolve(root,path))}));
const quality={batch_number:3,date:results.date,counts:results.counts,global:totals,tests,checks,final_git:finalGit,
  images:{verified_originals:original.images.length,manifest:'docs/evidence/FS_BATCH_3/initial-state.json'},files,file_inventory:{created,modified,evidence_directory:'docs/evidence/FS_BATCH_3'},
  hosted_metadata:'docs/evidence/FS_BATCH_3/hosted-read-only-metadata.json',hosted_writes:0,
  limitations:['Ten selected parent recommendations remain PARTIAL; zero new full parent completions.',
    'Default Turbopack CSS-worker build fails; final webpack production build passes.',
    'Staging is disabled; hosted Auth/JWT/Storage-byte and real factory acceptance are not performed.',
    'New server-rendered review pages and receipt link have build/source validation, not hosted UAT.']};
writeFileSync(resolve(evidence,'final-quality.json'),JSON.stringify(quality,null,2)+'\n');
tracker.previous_final_git_records??=[];
if(tracker.final_git&&!tracker.previous_final_git_records.some(value=>JSON.stringify(value)===JSON.stringify(tracker.final_git)))tracker.previous_final_git_records.push(tracker.final_git);
tracker.final_git=finalGit;tracker.quality_gates=checks;tracker.status_counts=totals;
tracker.verification_state='BATCH_3_LOCAL_TESTS_PASS_WEBPACK_BUILD_PASS_DEFAULT_TURBOPACK_FAIL_STAGING_AND_FACTORY_PENDING';
tracker.preserved_evidence={manifest:'docs/evidence/FS_BATCH_3/initial-state.json',verified_images:original.images.length,restore_log:'docs/evidence/FS_BATCH_3/preserved-images.log'};
tracker.batch_3_quality='docs/evidence/FS_BATCH_3/final-quality.json';
const history=tracker.batch_history.find(batch=>batch.batch_number===3);assert.ok(history);
history.quality_gates=checks;history.final_git=finalGit;history.tests=tests;
for(const item of tracker.items.filter(value=>results.items[value.id])){
  const record=item.batch_evidence.find(value=>value.batch_number===3);
  assert.ok(record);record.quality_report='docs/evidence/FS_BATCH_3/final-quality.json';
}
writeFileSync(trackerPath,JSON.stringify(tracker,null,2)+'\n');
results.quality_report='docs/evidence/FS_BATCH_3/final-quality.json';results.status_counts=totals;results.final_git=finalGit;results.quality_gates=checks;
writeFileSync(resolve(root,'docs/implementation/FS_BATCH_3_RESULTS.json'),JSON.stringify(results,null,2)+'\n');
const logPath=resolve(root,'docs/implementation/FS_IMPLEMENTATION_LOG.md');
const log=readFileSync(logPath,'utf8');
const marker='### Final batch 3 close-out';
if(!log.includes(marker))writeFileSync(logPath,log+`\n${marker}\n\nThe final complete suite passes ${tests.passed}/${tests.tests} tests with zero failures, skips or cancellations. Native PostgreSQL 17.12 replay, schema/security contracts and independent-session retry/credential/mapping races pass. The Storage matrix executes 306 checks over 17 identities and three private buckets. Lint passes with six existing warnings; typecheck and the final webpack production build pass. The default Turbopack CSS-worker build fails and dedicated staging is unavailable; neither is relabelled as a pass. All ${original.images.length} original evidence-image hashes are verified, with regenerated images retained outside the repository. The owned native cluster is stopped. Approved read-only hosted metadata confirms the last ledger is Autopilot batch 9 and checked batch-3 objects are absent; no hosted mutation or deployment occurred. Development HEAD remains ${head}; unrelated root evolution and prior hosted receipts are preserved. Selected outcome: 0 IMPLEMENTED, 10 PARTIAL, 0 BLOCKED, 0 VERIFIED_EXISTING. Global counts: ${JSON.stringify(totals)}. Exact gate evidence, fingerprints and limits: docs/evidence/FS_BATCH_3/final-quality.json.\n`);
console.log(JSON.stringify({batch:3,tests,counts:results.counts,global:totals,original_images:original.images.length,head}));
