import test from 'node:test';
import assert from 'node:assert/strict';
import {copyFileSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {localMigrations,pendingMigrations} from '../scripts/prod-ops-snapshot.mjs';
import {migrationFiles} from './helpers/migration-files.mjs';

// The release workflow reads localMigrations() for preflight, migrate and the
// deploy guard. Draft files must never appear there.
const historicalAudit='0068_issue296_historical_daily_audit.sql';
const scopedRounds='0069_issue348_scoped_round_results.sql';
const roundOpen='0070_issue348_scoped_round_open.sql';
const legacyFence='0071_issue348_scoped_round_legacy_fence.sql';
const retirement='0072_issue348_scoped_round_retirement.sql';
const reservation='0073_issue348_release_b_reservation.sql';
const writerGrants='0074_issue348_release_b_writer_grants.sql';
const failureFence='0075_issue348_release_b_failure_fence.sql';
const adoption='0076_issue348_release_b_adoption.sql';
const dailyIntent='0077_issue348_release_b_daily_intent.sql';
const parkedSuccessor='0078_issue348_release_c_park.sql';
const dailyProof='0079_issue348_release_b_daily_proof.sql';
const successorAdoption='0080_issue348_release_c_adoption.sql';
const dailyReady='0081_issue348_release_b_daily_ready.sql';
const rawAdmission='0082_issue348_release_b_raw_admission.sql';
const rawPause='0083_issue348_release_b_raw_pause.sql';
const rawLedger='0084_issue348_release_b_raw_ledger.sql';
const rawProof='0085_issue348_release_b_raw_proof.sql';
const rawReady='0086_issue348_release_b_raw_ready.sql';
const detailAdmission='0087_issue348_release_b_detail_admission.sql';
const detailPause='0088_issue348_release_b_detail_pause.sql';
const detailLedger='0089_issue348_release_b_detail_ledger.sql';
const detailProof='0090_issue348_release_b_detail_proof.sql';
const detailReady='0091_issue348_release_b_detail_ready.sql';
const detailContinuation='0092_issue348_release_b_detail_continuation.sql';
const finalAdmission='0093_issue348_release_b_final_admission.sql';
const finalPause='0094_issue348_release_b_final_pause.sql';
const finalProof='0095_issue348_release_b_final_proof.sql';
const finalClose='0096_issue348_release_b_final_close.sql';
const successorAfterCompletion='0097_issue348_release_c_after_b.sql';
const successorPause='0098_issue348_release_c_pause.sql';
const successorAdoptionAfterB='0099_issue348_release_c_after_b_adoption.sql';
const successorDailyIntent='0100_issue348_release_c_daily_intent.sql';
const successorDailyProof='0101_issue348_release_c_daily_proof.sql';
const successorDailyReady='0102_issue348_release_c_daily_ready.sql';
const successorRawAdmission='0103_issue348_release_c_raw_admission.sql';
const successorRawPause='0104_issue348_release_c_raw_pause.sql';
const successorRawLedger='0105_issue348_release_c_raw_ledger.sql';
const successorRawProof='0106_issue348_release_c_raw_proof.sql';
const successorRawReady='0107_issue348_release_c_raw_ready.sql';
const successorDetailAdmission='0108_issue348_release_c_detail_admission.sql';
const successorDetailPause='0109_issue348_release_c_detail_pause.sql';
const successorDetailLedger='0110_issue348_release_c_detail_ledger.sql';
const successorDetailProof='0111_issue348_release_c_detail_proof.sql';
const successorDetailReady='0112_issue348_release_c_detail_ready.sql';
const successorDetailContinuation='0113_issue348_release_c_detail_continuation.sql';
const successorDetailRecurringPause='0114_issue348_release_c_detail_recurring_pause.sql';
const successorDetailRecurringLedger='0115_issue348_release_c_detail_recurring_ledger.sql';
const successorFinalAdmission='0116_issue348_release_c_final_admission.sql';
const successorFinalNotice='0117_issue348_release_c_final_notice.sql';
const successorFinalClose='0118_issue348_release_c_final_close.sql';
const successorRecurringReady='0119_issue348_release_c_detail_recurring_ready.sql';
const mixedRoundClose='0120_issue348_release_round_mixed_close.sql';
const successorParkBridge='0121_issue348_release_c_park_bridge.sql';
const successorParkExecution='0122_issue348_release_c_park_execution.sql';
const successorRecurringContinuation='0123_issue348_release_c_detail_recurring_continuation.sql';
const successorRecurringFinal='0124_issue348_release_c_final_recurring.sql';
const originSettlement='0125_issue348_round_origin_settlement.sql';
const protectedRoundClose='0126_issue348_protected_round_close.sql';
const protectedRoundOpen='0127_issue348_round_open_approval.sql';
const protectedBAdoption='0128_issue348_b_adoption_approval.sql';
const protectedBDaily='0129_issue348_b_daily_dispatch_approval.sql';
const parkRecurring='0130_issue348_c_park_recurring_detail.sql';
const expectedTail=[historicalAudit,scopedRounds,roundOpen,legacyFence,retirement,reservation,writerGrants,failureFence,
  adoption,dailyIntent,parkedSuccessor,dailyProof,successorAdoption,dailyReady,rawAdmission,rawPause,rawLedger,rawProof,rawReady,detailAdmission,detailPause,detailLedger,detailProof,detailReady,detailContinuation,finalAdmission,finalPause,finalProof,finalClose,successorAfterCompletion,successorPause,successorAdoptionAfterB,successorDailyIntent,successorDailyProof,successorDailyReady,successorRawAdmission,successorRawPause,successorRawLedger,successorRawProof,successorRawReady,successorDetailAdmission,successorDetailPause,successorDetailLedger,successorDetailProof,successorDetailReady,successorDetailContinuation,successorDetailRecurringPause,successorDetailRecurringLedger,successorFinalAdmission,successorFinalNotice,successorFinalClose,successorRecurringReady,mixedRoundClose,successorParkBridge,successorParkExecution,successorRecurringContinuation,successorRecurringFinal,originSettlement,protectedRoundClose,protectedRoundOpen,protectedBAdoption,protectedBDaily,parkRecurring];

test('release inventory includes the scoped mixed-state close and ordered C DETAIL completion and excludes all serial drafts',()=>{
  const local=localMigrations();
  const drafts=migrationFiles({draft:true}).filter(file=>file.url.pathname.includes('/migrations-draft/'));
  assert.deepEqual(local.slice(-expectedTail.length),expectedTail);
  assert.ok(drafts.every(file=>!local.includes(file.name)));
  assert.ok(drafts.some(file=>file.name==='0068_serial_round_evidence.sql'));
  const config=readFileSync(new URL('../wrangler.jsonc',import.meta.url),'utf8');
  assert.match(config,/"migrations_dir":\s*"migrations"/,'wrangler applies migrations/ only');
});

test('the release ledger requires historical audit and all scoped round migrations in order',()=>{
  const local=localMigrations();
  assert.deepEqual(pendingMigrations(local.slice(),local),[]);
  for(let count=1;count<=expectedTail.length;count++)
    assert.deepEqual(pendingMigrations(local.slice(0,-count),local),expectedTail.slice(-count));
});

test('the default test schema applies canonical release files before the twelve serial drafts',()=>{
  const names=migrationFiles({draft:true}).map(file=>file.name),release=localMigrations();
  assert.deepEqual(names.slice(0,release.length),release);
  assert.deepEqual(names.slice(release.length).map(name=>Number(name.slice(0,4))),Array.from({length:12},(_,i)=>68+i));
  assert.deepEqual(migrationFiles({draft:false}).map(file=>file.name),release);
});

test('release-schema check reports unexpected and stale failures, nothing else',async()=>{
  const {failingNames,compare}=await import('../scripts/release-schema-check.mjs');
  const tap=['not ok 1 - top level','    not ok 2 - nested case','ok 3 - passing','not ok 4 - skipped one # SKIP reason'].join('\n');
  const failing=failingNames(tap);
  assert.deepEqual([...failing].sort(),['nested case','skipped one','top level']);
  assert.deepEqual(compare(failing,{'top level':'r','nested case':'r','skipped one':'r'}),{unexpected:[],stale:[]});
  assert.deepEqual(compare(failing,{'top level':'r','gone':'r'}),{unexpected:['nested case','skipped one'],stale:['gone']});
});

test('release-schema check fails when the runner did not finish normally, even if names match',async()=>{
  const {judge}=await import('../scripts/release-schema-check.mjs');
  const expected={'draft only':'needs the draft schema'};
  const tap=(over={})=>{const t={tests:3,pass:2,fail:1,cancelled:0,skipped:0,todo:0,...over};
    return ['ok 1 - a','ok 2 - b','not ok 3 - draft only',...Object.entries(t).map(([k,v])=>`# ${k} ${v}`)].join('\n');};
  const clean={error:undefined,signal:null,status:1,tap:tap()};
  assert.deepEqual(judge(clean,expected).problems,[]);
  assert.deepEqual(judge({...clean,error:Object.assign(Error('x'),{code:'ENOBUFS'})},expected).problems,['RUNNER_ERROR']);
  assert.deepEqual(judge({...clean,signal:'SIGTERM',status:null},expected).problems,['RUNNER_SIGNAL','EXIT_STATUS_UNEXPECTED']);
  assert.deepEqual(judge({...clean,status:0},expected).problems,['EXIT_STATUS_UNEXPECTED'],'failures must give exit 1');
  assert.deepEqual(judge({...clean,status:7},expected).problems,['EXIT_STATUS_UNEXPECTED']);
  assert.deepEqual(judge({...clean,tap:tap().replace('# todo 0\n','').replace(/\n# todo 0$/,'')},expected).problems,['TOTALS_MISSING'],'a truncated stream fails');
  assert.deepEqual(judge({...clean,tap:tap()+'\n# tests 3'},expected).problems,['TOTALS_MISSING'],'duplicated totals fail');
  assert.deepEqual(judge({...clean,tap:tap({tests:4})},expected).problems,['TOTALS_INCONSISTENT']);
  assert.deepEqual(judge({...clean,tap:tap({tests:4,cancelled:1})},expected).problems,['CANCELLED']);
  assert.deepEqual(judge({...clean,tap:tap({fail:2,tests:4})},expected).problems,['FAIL_COUNT_MISMATCH']);
  assert.deepEqual(judge({...clean,tap:tap().replace('ok 2 - b','not ok 2 - b'),status:1},expected).problems,['FAIL_COUNT_MISMATCH','UNEXPECTED_FAILURES'],'an unlisted failure is caught');
  assert.deepEqual(judge({...clean,tap:tap({fail:0,pass:3}).replace('not ok 3','ok 3'),status:0},expected).problems,['STALE_EXPECTED_FAILURES']);
});

test('release-schema partitions require complete inventory and compare reviewed failures across jobs',t=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),'release-schema-parts-')));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  mkdirSync(join(root,'scripts'));
  mkdirSync(join(root,'tests'));
  const script=join(root,'scripts/release-schema-check.mjs');
  copyFileSync(new URL('../scripts/release-schema-check.mjs',import.meta.url),script);
  const env={...process.env,TEST_PART_RESULTS:root,GITHUB_RUN_ID:'123',GITHUB_SHA:'fixture-sha'};
  delete env.NODE_TEST_CONTEXT;
  const run=(...args)=>spawnSync(process.execPath,[script,...args],{cwd:root,env,encoding:'utf8'});
  const success=(...args)=>{
    const child=run(...args);
    assert.equal(child.status,0,child.stderr+child.stdout);
  };
  const parts=JSON.parse(run('--list-parts').stdout);
  assert.deepEqual(parts,['b-daily-raw','b-detail-close','c-handoff-raw','c-detail','c-recurring','c-final',
    'protected-c-raw-detail','protected-c-recurring-final','other']);
  const filename=part=>join(root,'tests',part==='other'?'another.test.mjs':`issue348-round-${part}.test.mjs`);
  const expected={'c-detail':'reviewed round fixture','other':'reviewed other fixture'};
  for(const part of parts){
    const condition=Object.hasOwn(expected,part)?"if(process.env.MALIPANG_TEST_SCHEMA==='release') throw Error('fixture')":'';
    writeFileSync(filename(part),`import test from 'node:test'; test('${part}',()=>{${condition}});`);
  }
  const list=join(root,'tests/release-schema-expected-failures.json');
  writeFileSync(list,JSON.stringify({failures:expected}));
  for(const mode of [[],['--unit']]){
    for(const part of parts) success(...mode,'--part',part);
    success(...mode,'--combine');
  }
  // Poison another part to prove the narrow retry does not execute it.
  writeFileSync(filename('other'),"throw Error('unrelated part was executed')");
  success('--part','c-detail');
  success('--combine');
  env.GITHUB_SHA='different';
  assert.match(run('--combine').stderr,/incomplete release-schema report/);
  env.GITHUB_SHA='fixture-sha';
  env.GITHUB_RUN_ID='456';
  assert.match(run('--unit','--combine').stderr,/incomplete unit report/);
  env.GITHUB_RUN_ID='123';
  assert.notEqual(run('--combine','extra').status,0);
  writeFileSync(join(root,'tests/new.test.mjs'),'');
  assert.match(run('--combine').stderr,/incomplete release-schema report/);
  rmSync(join(root,'tests/new.test.mjs'));
  writeFileSync(list,JSON.stringify({failures:{...expected,missing:'stale expected failure'}}));
  assert.match(run('--combine').stderr,/missing/);
  writeFileSync(list,JSON.stringify({failures:{}}));
  assert.notEqual(run('--part','c-detail').status,0);
  assert.match(run('--combine').stderr,/ENOENT/);
});
