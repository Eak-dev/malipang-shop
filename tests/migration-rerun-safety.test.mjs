// R2 (#296): migrations 0048 and 0055 are made re-runnable except their
// ALTER TABLE ... ADD COLUMN statements, with a forward-fix for a partial apply.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {forwardFixSql,alteredColumns,SUPPORTED} from '../scripts/migration-forward-fix.mjs';
import {migrationFiles,RELEASE_DIR,DRAFT_DIR} from './helpers/migration-files.mjs';

// Release files (what Production applies) followed by the local-only draft files.
const files=migrationFiles({draft:true}),names=files.map(f=>f.name),urls=new Map(files.map(f=>[f.name,f.url]));
const INCIDENT_MIGRATION='0062_views_incident_recovery.sql';
const CANARY_INCIDENT_MIGRATION='0063_canary_unwritten_recovery.sql';
const NOTICE_PREFIX_MIGRATION='0064_notice_status_prefix.sql';
const COMPLETED_CANARY_MIGRATION='0065_canary_completed_recovery.sql';
const SCOPED_HOLD_MIGRATION='0066_scoped_hold_incident.sql';
const MONTHLY_REPORT_MIGRATION='0067_monthly_report_journal.sql';
const HISTORICAL_AUDIT_MIGRATION='0068_issue296_historical_daily_audit.sql';
const SCOPED_ROUND_MIGRATION='0069_issue348_scoped_round_results.sql';
const ROUND_OPEN_MIGRATION='0070_issue348_scoped_round_open.sql';
const ROUND_LEGACY_FENCE_MIGRATION='0071_issue348_scoped_round_legacy_fence.sql';
const ROUND_RETIREMENT_MIGRATION='0072_issue348_scoped_round_retirement.sql';
const ROUND_B_RESERVATION_MIGRATION='0073_issue348_release_b_reservation.sql';
const ROUND_B_GRANTS_MIGRATION='0074_issue348_release_b_writer_grants.sql';
const ROUND_B_FAILURE_FENCE_MIGRATION='0075_issue348_release_b_failure_fence.sql';
const ROUND_B_ADOPTION_MIGRATION='0076_issue348_release_b_adoption.sql';
const ROUND_B_DAILY_INTENT_MIGRATION='0077_issue348_release_b_daily_intent.sql';
const ROUND_C_PARK_MIGRATION='0078_issue348_release_c_park.sql';
const ROUND_B_DAILY_PROOF_MIGRATION='0079_issue348_release_b_daily_proof.sql';
const ROUND_C_ADOPTION_MIGRATION='0080_issue348_release_c_adoption.sql';
const ROUND_B_DAILY_READY_MIGRATION='0081_issue348_release_b_daily_ready.sql';
const ROUND_B_RAW_ADMISSION_MIGRATION='0082_issue348_release_b_raw_admission.sql';
const ROUND_B_RAW_PAUSE_MIGRATION='0083_issue348_release_b_raw_pause.sql';
const ROUND_B_RAW_LEDGER_MIGRATION='0084_issue348_release_b_raw_ledger.sql';
const ROUND_B_RAW_PROOF_MIGRATION='0085_issue348_release_b_raw_proof.sql';
const ROUND_B_RAW_READY_MIGRATION='0086_issue348_release_b_raw_ready.sql';
const ROUND_B_DETAIL_ADMISSION_MIGRATION='0087_issue348_release_b_detail_admission.sql';
const ROUND_B_DETAIL_PAUSE_MIGRATION='0088_issue348_release_b_detail_pause.sql';
const ROUND_B_DETAIL_LEDGER_MIGRATION='0089_issue348_release_b_detail_ledger.sql';
const ROUND_B_DETAIL_PROOF_MIGRATION='0090_issue348_release_b_detail_proof.sql';
const ROUND_B_DETAIL_READY_MIGRATION='0091_issue348_release_b_detail_ready.sql';
const ROUND_B_DETAIL_CONTINUATION_MIGRATION='0092_issue348_release_b_detail_continuation.sql';
const ROUND_B_FINAL_ADMISSION_MIGRATION='0093_issue348_release_b_final_admission.sql';
const ROUND_B_FINAL_PAUSE_MIGRATION='0094_issue348_release_b_final_pause.sql';
const ROUND_B_FINAL_PROOF_MIGRATION='0095_issue348_release_b_final_proof.sql';
const ROUND_B_FINAL_CLOSE_MIGRATION='0096_issue348_release_b_final_close.sql';
const ROUND_C_AFTER_B_MIGRATION='0097_issue348_release_c_after_b.sql';
const ROUND_C_PAUSE_MIGRATION='0098_issue348_release_c_pause.sql';
const ROUND_C_AFTER_B_ADOPTION_MIGRATION='0099_issue348_release_c_after_b_adoption.sql';
const ROUND_C_DAILY_INTENT_MIGRATION='0100_issue348_release_c_daily_intent.sql';
const ROUND_C_DAILY_PROOF_MIGRATION='0101_issue348_release_c_daily_proof.sql';
const ROUND_C_DAILY_READY_MIGRATION='0102_issue348_release_c_daily_ready.sql';
const ROUND_C_RAW_ADMISSION_MIGRATION='0103_issue348_release_c_raw_admission.sql';
const ROUND_C_RAW_PAUSE_MIGRATION='0104_issue348_release_c_raw_pause.sql';
const ROUND_C_RAW_LEDGER_MIGRATION='0105_issue348_release_c_raw_ledger.sql';
const ROUND_C_RAW_PROOF_MIGRATION='0106_issue348_release_c_raw_proof.sql';
const ROUND_C_RAW_READY_MIGRATION='0107_issue348_release_c_raw_ready.sql';
const ROUND_C_DETAIL_ADMISSION_MIGRATION='0108_issue348_release_c_detail_admission.sql';
const ROUND_C_DETAIL_PAUSE_MIGRATION='0109_issue348_release_c_detail_pause.sql';
const ROUND_C_DETAIL_LEDGER_MIGRATION='0110_issue348_release_c_detail_ledger.sql';
const ROUND_C_DETAIL_PROOF_MIGRATION='0111_issue348_release_c_detail_proof.sql';
const ROUND_C_DETAIL_READY_MIGRATION='0112_issue348_release_c_detail_ready.sql';
const ROUND_C_DETAIL_CONTINUATION_MIGRATION='0113_issue348_release_c_detail_continuation.sql';
const ROUND_C_DETAIL_RECURRING_PAUSE_MIGRATION='0114_issue348_release_c_detail_recurring_pause.sql';
const ROUND_C_DETAIL_RECURRING_LEDGER_MIGRATION='0115_issue348_release_c_detail_recurring_ledger.sql';
const ROUND_C_FINAL_ADMISSION_MIGRATION='0116_issue348_release_c_final_admission.sql';
const ROUND_C_FINAL_NOTICE_MIGRATION='0117_issue348_release_c_final_notice.sql';
const ROUND_C_FINAL_CLOSE_MIGRATION='0118_issue348_release_c_final_close.sql';
const ROUND_C_RECURRING_READY_MIGRATION='0119_issue348_release_c_detail_recurring_ready.sql';
const ROUND_MIXED_CLOSE_MIGRATION='0120_issue348_release_round_mixed_close.sql';
const ROUND_C_PARK_BRIDGE_MIGRATION='0121_issue348_release_c_park_bridge.sql';
const ROUND_C_PARK_EXECUTION_MIGRATION='0122_issue348_release_c_park_execution.sql';
const ROUND_C_RECURRING_CONTINUATION_MIGRATION='0123_issue348_release_c_detail_recurring_continuation.sql';
const ROUND_C_RECURRING_FINAL_MIGRATION='0124_issue348_release_c_final_recurring.sql';
const ROUND_ORIGIN_SETTLEMENT_MIGRATION='0125_issue348_round_origin_settlement.sql';
const PROTECTED_ROUND_CLOSE_MIGRATION='0126_issue348_protected_round_close.sql';
const PROTECTED_ROUND_OPEN_MIGRATION='0127_issue348_round_open_approval.sql';
const PROTECTED_B_ADOPTION_MIGRATION='0128_issue348_b_adoption_approval.sql';
const PROTECTED_B_DAILY_MIGRATION='0129_issue348_b_daily_dispatch_approval.sql';
const C_PARK_RECURRING_MIGRATION='0130_issue348_c_park_recurring_detail.sql';
const RELEASE_ROUND_MIGRATIONS=[SCOPED_ROUND_MIGRATION,ROUND_OPEN_MIGRATION,ROUND_LEGACY_FENCE_MIGRATION,
  ROUND_RETIREMENT_MIGRATION,ROUND_B_RESERVATION_MIGRATION,ROUND_B_GRANTS_MIGRATION,ROUND_B_FAILURE_FENCE_MIGRATION,
  ROUND_B_ADOPTION_MIGRATION,ROUND_B_DAILY_INTENT_MIGRATION,ROUND_C_PARK_MIGRATION,
  ROUND_B_DAILY_PROOF_MIGRATION,ROUND_C_ADOPTION_MIGRATION,ROUND_B_DAILY_READY_MIGRATION,ROUND_B_RAW_ADMISSION_MIGRATION,
  ROUND_B_RAW_PAUSE_MIGRATION,ROUND_B_RAW_LEDGER_MIGRATION,ROUND_B_RAW_PROOF_MIGRATION,ROUND_B_RAW_READY_MIGRATION,ROUND_B_DETAIL_ADMISSION_MIGRATION,ROUND_B_DETAIL_PAUSE_MIGRATION,ROUND_B_DETAIL_LEDGER_MIGRATION,ROUND_B_DETAIL_PROOF_MIGRATION,ROUND_B_DETAIL_READY_MIGRATION,ROUND_B_DETAIL_CONTINUATION_MIGRATION,ROUND_B_FINAL_ADMISSION_MIGRATION,ROUND_B_FINAL_PAUSE_MIGRATION,ROUND_B_FINAL_PROOF_MIGRATION,ROUND_B_FINAL_CLOSE_MIGRATION,ROUND_C_AFTER_B_MIGRATION,ROUND_C_PAUSE_MIGRATION,ROUND_C_AFTER_B_ADOPTION_MIGRATION,ROUND_C_DAILY_INTENT_MIGRATION,ROUND_C_DAILY_PROOF_MIGRATION,ROUND_C_DAILY_READY_MIGRATION,ROUND_C_RAW_ADMISSION_MIGRATION,ROUND_C_RAW_PAUSE_MIGRATION,ROUND_C_RAW_LEDGER_MIGRATION,ROUND_C_RAW_PROOF_MIGRATION,ROUND_C_RAW_READY_MIGRATION,ROUND_C_DETAIL_ADMISSION_MIGRATION,ROUND_C_DETAIL_PAUSE_MIGRATION,ROUND_C_DETAIL_LEDGER_MIGRATION,ROUND_C_DETAIL_PROOF_MIGRATION,ROUND_C_DETAIL_READY_MIGRATION,ROUND_C_DETAIL_CONTINUATION_MIGRATION,ROUND_C_DETAIL_RECURRING_PAUSE_MIGRATION,ROUND_C_DETAIL_RECURRING_LEDGER_MIGRATION,ROUND_C_FINAL_ADMISSION_MIGRATION,ROUND_C_FINAL_NOTICE_MIGRATION,ROUND_C_FINAL_CLOSE_MIGRATION,ROUND_C_RECURRING_READY_MIGRATION,ROUND_MIXED_CLOSE_MIGRATION,ROUND_C_PARK_BRIDGE_MIGRATION,ROUND_C_PARK_EXECUTION_MIGRATION,ROUND_C_RECURRING_CONTINUATION_MIGRATION,ROUND_C_RECURRING_FINAL_MIGRATION,ROUND_ORIGIN_SETTLEMENT_MIGRATION,PROTECTED_ROUND_CLOSE_MIGRATION,PROTECTED_ROUND_OPEN_MIGRATION,PROTECTED_B_ADOPTION_MIGRATION,PROTECTED_B_DAILY_MIGRATION,C_PARK_RECURRING_MIGRATION];
const baselineNames=names.filter(n=>Number(n.slice(0,4))<=61);
const read=n=>readFileSync(urls.get(n),'utf8');
// Pinned from main b9c3e00 (before this change) so CI needs no git history:
// the other migration files byte for byte, and the schema all files produced.
const OTHERS_SHA256='04e039d567183e3f17454361b6eee507835939ce3de70bb4ab8bb617d69b0e17';
const ORIGINAL_SCHEMA_SHA256='9a96b564624cc4574782d58ec6105fc15183d5cba3228d26a44147d5b60911b9';
const sha=s=>createHash('sha256').update(s).digest('hex');
const schema=db=>db.prepare("SELECT type,name,tbl_name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name").all().map(r=>({type:r.type,name:r.name,tbl_name:r.tbl_name,sql:normalise(r.sql)}));
// IF NOT EXISTS is not kept by SQLite in sqlite_master, but normalise anyway.
const normalise=sql=>sql===null?null:sql.replace(/\bIF NOT EXISTS\s+/gi,'').replace(/\s+/g,' ').trim();
const columns=(db,table)=>db.prepare(`SELECT name FROM pragma_table_info('${table}')`).all().map(r=>r.name);
const build=(source,upto=names.length)=>{const db=new DatabaseSync(':memory:');for(const n of names.slice(0,upto))db.exec(source(n));return db;};

test('every migration other than 0048 and 0055 is byte-identical to main b9c3e00',()=>{
  assert.equal(sha(baselineNames.filter(n=>!SUPPORTED.includes(n)).map(n=>n+'\n'+read(n)).join('\n')),OTHERS_SHA256);
});

test('a clean apply of the edited files yields exactly the original schema and seed rows',()=>{
  const edited=build(read,baselineNames.length);
  assert.equal(sha(JSON.stringify(schema(edited))),ORIGINAL_SCHEMA_SHA256);
  assert.deepEqual(edited.prepare('SELECT * FROM continuous_financial_journal_revision').all().map(r=>({...r})),[{singleton:1,revision:0}]);
});

test('each edited file can be re-applied once its ALTER statements are skipped, without changing anything',()=>{
  const db=build(read),snapshot=schema(db),rows=db.prepare('SELECT * FROM continuous_financial_journal_revision').all();
  for(const n of SUPPORTED){
    // The plain re-run still stops at the column addition, as documented.
    assert.throws(()=>db.exec(read(n)),/duplicate column/i,n);
    const existing=Object.fromEntries(alteredColumns(read(n)).map(({table})=>[table,columns(db,table)]));
    const {sql,skipped}=forwardFixSql(n,read(n),existing);
    assert.equal(skipped.length,alteredColumns(read(n)).length,n);
    db.exec(sql);db.exec(sql);
  }
  assert.deepEqual(schema(db),snapshot);
  assert.deepEqual(db.prepare('SELECT * FROM continuous_financial_journal_revision').all(),rows);
});

test('a partial apply that stopped after the column addition is completed by the forward-fix',()=>{
  const full=schema(build(read));
  for(const n of SUPPORTED){
    const index=names.indexOf(n),db=build(read,index),sql=read(n);
    // Simulate a stop right after the ALTER: run the file up to and including it.
    const cut=sql.search(/^ALTER TABLE [^\n]*;[ \t]*$/m),end=sql.indexOf('\n',cut);
    db.exec(sql.slice(0,end));
    const existing=Object.fromEntries(alteredColumns(sql).map(({table})=>[table,columns(db,table)]));
    db.exec(forwardFixSql(n,sql,existing).sql);
    for(const later of names.slice(index+1))db.exec(read(later));
    assert.deepEqual(schema(db),full,n);
  }
});

test('the forward-fix keeps missing columns and refuses unsupported or incomplete input',()=>{
  const n='0048_continuous_notice_dispatch_owner.sql',sql=read(n);
  const kept=forwardFixSql(n,sql,{continuous_notice_dispatches:['dispatch_id']});
  assert.deepEqual(kept.skipped,[]);assert.match(kept.sql,/^ALTER TABLE continuous_notice_dispatches ADD COLUMN owner_token/m);
  assert.throws(()=>forwardFixSql('0001_initial.sql',sql,{}),/UNSUPPORTED/);
  assert.throws(()=>forwardFixSql(n,sql,{}),/COLUMNS_MISSING/);
});

test('issue296 incident migrations are append-only and preserve trigger names on rerun',()=>{
 const incident=[INCIDENT_MIGRATION,CANARY_INCIDENT_MIGRATION,NOTICE_PREFIX_MIGRATION,COMPLETED_CANARY_MIGRATION,SCOPED_HOLD_MIGRATION,MONTHLY_REPORT_MIGRATION,HISTORICAL_AUDIT_MIGRATION];
 assert.deepEqual(names.slice(baselineNames.length,baselineNames.length+incident.length),incident);
 const scoped=RELEASE_ROUND_MIGRATIONS;
 const offset=baselineNames.length+incident.length;
 assert.deepEqual(names.slice(offset,offset+scoped.length),scoped);
 assert.deepEqual(names.slice(offset+scoped.length).map(n=>Number(n.slice(0,4))),Array.from({length:12},(_,i)=>68+i));
 // Release and draft files may share a number; Wrangler sees only the release directory.
 const sql=dir=>readdirSync(dir).filter(n=>n.endsWith('.sql')).sort();
 assert.deepEqual(sql(RELEASE_DIR).slice(-(1+scoped.length)),[HISTORICAL_AUDIT_MIGRATION,...scoped]);
 assert.deepEqual(sql(DRAFT_DIR).map(n=>Number(n.slice(0,4))),Array.from({length:12},(_,i)=>68+i));
 const db=build(read);
 assert.equal(db.prepare("SELECT count(*) n FROM sqlite_master WHERE type='trigger' AND tbl_name='continuous_cutover_operator'").get().n,4);
 assert.equal(db.prepare("SELECT count(*) n FROM sqlite_master WHERE type='trigger' AND tbl_name='continuous_views_incident_recovery'").get().n,4);
 assert.equal(db.prepare("SELECT count(*) n FROM continuous_views_incident_recovery").get().n,0);
 const before=schema(db);db.exec(read(CANARY_INCIDENT_MIGRATION));db.exec(read(NOTICE_PREFIX_MIGRATION));db.exec(read(COMPLETED_CANARY_MIGRATION));db.exec(read(SCOPED_HOLD_MIGRATION));db.exec(read(MONTHLY_REPORT_MIGRATION));
 db.exec(read(HISTORICAL_AUDIT_MIGRATION));db.exec(read(ROUND_ORIGIN_SETTLEMENT_MIGRATION));db.exec(read(PROTECTED_ROUND_CLOSE_MIGRATION));db.exec(read(PROTECTED_ROUND_OPEN_MIGRATION));db.exec(read(PROTECTED_B_ADOPTION_MIGRATION));db.exec(read(PROTECTED_B_DAILY_MIGRATION));db.exec(read(C_PARK_RECURRING_MIGRATION));
 assert.deepEqual(schema(db),before);
 assert.equal(db.prepare("SELECT count(*) n FROM sqlite_master WHERE type='trigger' AND tbl_name='admin_audit' AND name GLOB 'issue296_historical_daily_audit_*'").get().n,3);
 assert.equal(db.prepare("SELECT count(*) n FROM sqlite_master WHERE type='trigger' AND tbl_name IN ('monthly_report_runs','monthly_report_intents','monthly_report_receipts')").get().n,12);
 assert.equal(db.prepare("SELECT count(*) n FROM sqlite_master WHERE type='trigger' AND tbl_name='scoped_hold_incident_recovery'").get().n,4);
 assert.equal(db.prepare("SELECT count(*) n FROM sqlite_master WHERE type='trigger' AND tbl_name='canary_unwritten_recovery'").get().n,4);
 assert.equal(db.prepare("SELECT count(*) n FROM canary_unwritten_recovery").get().n,0);
});

test('the historical audit migration adds only three guards and preserves existing audit rows',()=>{
 const db=build(read,names.indexOf(HISTORICAL_AUDIT_MIGRATION));
 assert.equal(names[names.indexOf(HISTORICAL_AUDIT_MIGRATION)-1],MONTHLY_REPORT_MIGRATION);
 const insert=db.prepare("INSERT INTO admin_audit(id,action,entity_key,reason,created_at) VALUES(?,'fixture','fixture','fixture','now')");
 insert.run('issue296:historical-daily:synthetic');insert.run('unrelated');
 const snapshots=()=>db.prepare('SELECT * FROM admin_audit ORDER BY id').all();
 const rows=snapshots(),initial=schema(db);
 db.exec(read(HISTORICAL_AUDIT_MIGRATION));
 const applied=schema(db),added=applied.filter(entry=>!initial.some(before=>before.name===entry.name));
 assert.deepEqual(applied.filter(entry=>!added.includes(entry)),initial);
 assert.deepEqual(added.map(({type,tbl_name,name})=>[type,tbl_name,name]),['no_delete','no_replace','no_update']
  .map(suffix=>['trigger','admin_audit','issue296_historical_daily_audit_'+suffix]));
 assert.deepEqual(snapshots(),rows);
 db.exec(read(HISTORICAL_AUDIT_MIGRATION));
 assert.deepEqual(schema(db),applied);
 assert.deepEqual(snapshots(),rows);
 assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
 assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
 const remove=db.prepare('DELETE FROM admin_audit WHERE id=?');
 assert.throws(()=>remove.run('issue296:historical-daily:synthetic'),/historical daily audit is immutable/);
 assert.equal(remove.run('unrelated').changes,1);
});

test('the scoped round migrations are additive and retry-safe on existing release databases',()=>{
 const db=build(read,names.indexOf(SCOPED_ROUND_MIGRATION));
 try{
  db.exec(`INSERT INTO admin_audit(id,action,entity_key,reason,created_at)
    VALUES('issue296:historical-daily:synthetic','ISSUE296_HISTORICAL_DAILY_SETTLE','legacy','fixture','now')`);
  const old=schema(db),audit=db.prepare('SELECT * FROM admin_audit');
  const rows=audit.all();
  db.exec(read(SCOPED_ROUND_MIGRATION));
  const resultsSchema=schema(db);
  assert.deepEqual(resultsSchema.filter(entry=>old.some(before=>before.name===entry.name)),old);
  assert.equal(db.prepare('SELECT verified FROM serial_pilot_release_round_integrity').get().verified,1);
  db.exec(read(ROUND_OPEN_MIGRATION));
  const openSchema=schema(db);
  assert.deepEqual(openSchema.filter(entry=>resultsSchema.some(before=>before.name===entry.name)),resultsSchema);
  assert.equal(db.prepare('SELECT verified FROM serial_pilot_release_round_open_integrity').get().verified,1);
  db.exec(read(ROUND_LEGACY_FENCE_MIGRATION));
  const current=schema(db);
  assert.deepEqual(current.filter(entry=>openSchema.some(before=>before.name===entry.name)),openSchema);
  assert.deepEqual(audit.all(),rows);
  assert.equal(db.prepare('SELECT verified FROM serial_pilot_release_round_open_fenced').get().verified,1);
  db.exec(read(ROUND_RETIREMENT_MIGRATION));
  const retirement=schema(db);
  assert.deepEqual(retirement.filter(entry=>current.some(before=>before.name===entry.name) &&
    entry.name!=='serial_pilot_release_receipt_insert'),current.filter(entry=>entry.name!=='serial_pilot_release_receipt_insert'));
  assert.equal(db.prepare('SELECT verified FROM serial_pilot_release_round_retirement_integrity').get().verified,1);
  db.exec(read(ROUND_B_RESERVATION_MIGRATION));
  const reservation=schema(db);
  assert.deepEqual(reservation.filter(entry=>retirement.some(before=>before.name===entry.name)),retirement);
  assert.equal(db.prepare('SELECT verified FROM serial_pilot_release_b_integrity').get().verified,1);
  db.exec(read(ROUND_B_GRANTS_MIGRATION));
  const grants=schema(db);
  assert.deepEqual(grants.filter(entry=>reservation.some(before=>before.name===entry.name)),reservation);
  db.exec(read(ROUND_B_FAILURE_FENCE_MIGRATION));
  const failureFence=schema(db);
  const strengthened='serial_pilot_release_b_job_insert';
  const unchangedGrants=grants.filter(entry=>entry.name!==strengthened);
  assert.deepEqual(failureFence.filter(entry=>unchangedGrants.some(before=>before.name===entry.name)),unchangedGrants);
  assert.match(failureFence.find(entry=>entry.name===strengthened).sql,/RELEASE_B_QUEUE_FENCED/);
  assert.equal(db.prepare('SELECT verified FROM serial_pilot_release_b_queue_integrity').get().verified,1);
  assert.equal(db.prepare('SELECT verified FROM serial_pilot_release_b_grant_integrity').get().verified,1);
  db.exec(read(ROUND_B_ADOPTION_MIGRATION));
  const adoption=schema(db);
  const replaced=new Set(['serial_pilot_release_b_provider_fence','serial_pilot_release_b_claim_update']);
  assert.deepEqual(adoption.filter(entry=>failureFence.some(before=>before.name===entry.name) && !replaced.has(entry.name)),
    failureFence.filter(entry=>!replaced.has(entry.name)));
  assert.equal(db.prepare('SELECT verified FROM serial_pilot_release_b_adoption_integrity').get().verified,1);
  db.exec(read(ROUND_B_DAILY_INTENT_MIGRATION));
  const final=schema(db), strengthenedProjection='serial_pilot_release_b_adoption_no_projection';
  const unchangedAdoption=adoption.filter(entry=>entry.name!==strengthenedProjection);
  assert.deepEqual(final.filter(entry=>unchangedAdoption.some(before=>before.name===entry.name)),unchangedAdoption);
  assert.equal(db.prepare('SELECT verified FROM serial_pilot_release_b_daily_integrity').get().verified,1);
  db.exec(read(ROUND_C_PARK_MIGRATION));
  const park=schema(db);
  const parkExtensions=new Set(['serial_pilot_release_b_job_update','serial_pilot_release_b_epoch_update',
    'serial_pilot_release_b_claim_delete','serial_pilot_release_b_protected_failures']);
  const unchangedDaily=final.filter(entry=>!parkExtensions.has(entry.name));
  assert.deepEqual(park.filter(entry=>unchangedDaily.some(before=>before.name===entry.name)),unchangedDaily);
  assert.equal(db.prepare('SELECT verified FROM serial_pilot_release_c_park_integrity').get().verified,1);
  db.exec(read(ROUND_B_DAILY_PROOF_MIGRATION));
  const dailyProof=schema(db);
  const proofTransition='serial_pilot_release_b_daily_no_projection_update';
  const unchangedPark=park.filter(entry=>entry.name!==proofTransition);
  assert.deepEqual(dailyProof.filter(entry=>unchangedPark.some(before=>before.name===entry.name)),unchangedPark);
  assert.equal(db.prepare('SELECT verified FROM serial_pilot_release_b_daily_proof_integrity').get().verified,1);
  db.exec(read(ROUND_C_ADOPTION_MIGRATION));
  const cAdoption=schema(db);
  const cAdoptionExtensions=new Set(['serial_pilot_release_c_job_update','serial_pilot_release_c_claim_update','serial_pilot_release_c_no_operation']);
  const unchangedDailyProof=dailyProof.filter(entry=>!cAdoptionExtensions.has(entry.name));
  assert.deepEqual(cAdoption.filter(entry=>unchangedDailyProof.some(before=>before.name===entry.name)),unchangedDailyProof);
  assert.equal(db.prepare('SELECT verified FROM serial_pilot_release_c_adoption_integrity').get().verified,1);
  db.exec(read(ROUND_B_DAILY_READY_MIGRATION));
  const dailyReady=schema(db);
  const readyExtensions=new Set(['serial_pilot_release_b_job_update','serial_pilot_release_b_adoption_no_operation_update']);
  const unchangedCAdoption=cAdoption.filter(entry=>!readyExtensions.has(entry.name));
  assert.deepEqual(dailyReady.filter(entry=>unchangedCAdoption.some(before=>before.name===entry.name)),unchangedCAdoption);
  assert.equal(db.prepare('SELECT verified FROM serial_pilot_release_b_daily_ready_integrity').get().verified,1);
  db.exec(read(ROUND_B_RAW_ADMISSION_MIGRATION));
  const raw=schema(db);
  const rawExtensions=new Set(['serial_pilot_release_b_job_update','serial_pilot_release_b_claim_update','serial_pilot_release_b_provider_fence']);
  const unchangedReady=dailyReady.filter(entry=>!rawExtensions.has(entry.name));
  assert.deepEqual(raw.filter(entry=>unchangedReady.some(before=>before.name===entry.name)),unchangedReady);
  assert.equal(db.prepare('SELECT verified FROM serial_pilot_release_b_raw_integrity').get().verified,1);
  db.exec(read(ROUND_B_RAW_PAUSE_MIGRATION));
  const rawPause=schema(db);
  assert.deepEqual(rawPause.filter(entry=>raw.some(before=>before.name===entry.name)),raw);
  assert.equal(db.prepare('SELECT verified FROM serial_pilot_release_b_raw_pause_integrity').get().verified,1);
  db.exec(read(ROUND_B_RAW_LEDGER_MIGRATION));
  const ledger=schema(db);
  const ledgerExtensions=new Set(['serial_pilot_release_b_adoption_no_projection','serial_pilot_release_b_daily_marker_fence',
    'serial_pilot_release_b_raw_no_projection','serial_pilot_release_b_raw_no_marker']);
  const unchangedPause=rawPause.filter(entry=>!ledgerExtensions.has(entry.name));
  assert.deepEqual(ledger.filter(entry=>unchangedPause.some(before=>before.name===entry.name)),unchangedPause);
  assert.equal(db.prepare('SELECT verified FROM serial_pilot_release_b_raw_ledger_integrity').get().verified,1);
  db.exec(read(ROUND_B_RAW_PROOF_MIGRATION));
  const proof=schema(db);
  const proofUpdateGuard='serial_pilot_release_b_daily_no_projection_update';
  const unchangedLedger=ledger.filter(entry=>entry.name!==proofUpdateGuard);
  assert.deepEqual(proof.filter(entry=>unchangedLedger.some(before=>before.name===entry.name)),unchangedLedger);
  assert.equal(db.prepare('SELECT verified FROM serial_pilot_release_b_raw_proof_integrity').get().verified,1);
  db.exec(read(ROUND_B_RAW_READY_MIGRATION));
  const rawReady=schema(db);
  assert.deepEqual(rawReady.filter(entry=>proof.some(before=>before.name===entry.name)),proof);
  assert.equal(db.prepare('SELECT verified FROM serial_pilot_release_b_raw_ready_integrity').get().verified,1);
  db.exec(read(ROUND_B_DETAIL_ADMISSION_MIGRATION));
  const detailAdmission=schema(db);
  const updatedDetailGuards=new Set(['serial_pilot_release_b_job_update','serial_pilot_release_b_claim_update',
    'serial_pilot_release_b_adoption_no_operation_update','serial_pilot_release_b_provider_fence']);
  const unchangedRawReady=rawReady.filter(entry=>!updatedDetailGuards.has(entry.name));
  assert.deepEqual(detailAdmission.filter(entry=>unchangedRawReady.some(before=>before.name===entry.name)),unchangedRawReady);
  assert.equal(db.prepare('SELECT verified FROM serial_pilot_release_b_detail_admission_integrity').get().verified,1);
  db.exec(read(ROUND_B_DETAIL_PAUSE_MIGRATION));
  const detailPause=schema(db);
  assert.deepEqual(detailPause.filter(entry=>detailAdmission.some(before=>before.name===entry.name)),detailAdmission);
  assert.equal(db.prepare('SELECT verified FROM serial_pilot_release_b_detail_pause_integrity').get().verified,1);
  db.exec(read(ROUND_B_DETAIL_LEDGER_MIGRATION));
  const detailLedger=schema(db);
  const detailLedgerExtensions=new Set(['serial_pilot_release_b_detail_no_projection','serial_pilot_release_b_detail_no_marker',
    'serial_pilot_release_b_detail_no_ledger_evidence','serial_pilot_release_b_adoption_no_projection',
    'serial_pilot_release_b_raw_ledger_evidence_fence','serial_pilot_release_b_detail_admission_integrity']);
  const unchangedDetailPause=detailPause.filter(entry=>!detailLedgerExtensions.has(entry.name));
  assert.deepEqual(detailLedger.filter(entry=>unchangedDetailPause.some(before=>before.name===entry.name)),unchangedDetailPause);
  assert.equal(db.prepare('SELECT verified FROM serial_pilot_release_b_detail_admission_integrity').get().verified,1);
  assert.equal(db.prepare('SELECT verified FROM serial_pilot_release_b_detail_ledger_integrity').get().verified,1);
  db.exec(read(ROUND_B_DETAIL_PROOF_MIGRATION));
  const detailProof=schema(db);
  const detailProofExtensions=new Set(['serial_pilot_release_b_daily_no_projection_update',
    'serial_pilot_release_b_raw_proof_integrity']);
  const unchangedDetailLedger=detailLedger.filter(entry=>!detailProofExtensions.has(entry.name));
  assert.deepEqual(detailProof.filter(entry=>unchangedDetailLedger.some(before=>before.name===entry.name)),unchangedDetailLedger);
  assert.equal(db.prepare('SELECT verified FROM serial_pilot_release_b_raw_proof_integrity').get().verified,1);
  assert.equal(db.prepare('SELECT verified FROM serial_pilot_release_b_detail_proof_integrity').get().verified,1);
  db.exec(read(ROUND_B_DETAIL_READY_MIGRATION));
  const detailReady=schema(db);
  assert.deepEqual(detailReady.filter(entry=>detailProof.some(before=>before.name===entry.name)),detailProof);
  assert.equal(db.prepare('SELECT verified FROM serial_pilot_release_b_detail_ready_integrity').get().verified,1);
  db.exec(read(ROUND_B_DETAIL_CONTINUATION_MIGRATION));
  const detailContinuation=schema(db);
  const continuationExtensions=new Set(['serial_pilot_release_b_job_update','serial_pilot_release_b_claim_update',
    'serial_pilot_release_b_adoption_no_operation_update','serial_pilot_release_b_provider_fence',
    'serial_pilot_release_b_detail_admission_integrity','serial_pilot_release_b_detail_pause_lineage',
    'serial_pilot_release_b_detail_pause_integrity','serial_pilot_release_b_detail_ready_verified_lineage',
    'serial_pilot_release_b_detail_ready_integrity']);
  const unchangedDetailReady=detailReady.filter(entry=>!continuationExtensions.has(entry.name));
  assert.deepEqual(detailContinuation.filter(entry=>unchangedDetailReady.some(before=>before.name===entry.name)),unchangedDetailReady);
  assert.equal(db.prepare('SELECT verified FROM serial_pilot_release_b_detail_admission_integrity').get().verified,1);
  assert.equal(db.prepare('SELECT verified FROM serial_pilot_release_b_detail_pause_integrity').get().verified,1);
  assert.equal(db.prepare('SELECT verified FROM serial_pilot_release_b_detail_ready_integrity').get().verified,1);
  assert.equal(db.prepare('SELECT verified FROM serial_pilot_release_b_detail_continuation_integrity').get().verified,1);
  db.exec(read(ROUND_B_FINAL_ADMISSION_MIGRATION));
  const finalAdmission=schema(db);
  const finalExtensions=new Set(['serial_pilot_release_b_detail_continuation_intents',
    'serial_pilot_release_b_detail_continuation_catalogue']);
  const unchangedDetailContinuation=detailContinuation.filter(entry=>!finalExtensions.has(entry.name));
  assert.deepEqual(finalAdmission.filter(entry=>unchangedDetailContinuation.some(before=>before.name===entry.name)),unchangedDetailContinuation);
  assert.equal(db.prepare('SELECT verified FROM serial_pilot_release_b_detail_continuation_integrity').get().verified,1);
  assert.equal(db.prepare('SELECT verified FROM serial_pilot_release_b_final_admission_integrity').get().verified,1);
  db.exec(read(ROUND_B_FINAL_PAUSE_MIGRATION));
  const finalPause=schema(db);
  assert.deepEqual(finalPause.filter(entry=>finalAdmission.some(before=>before.name===entry.name)),finalAdmission);
  assert.equal(db.prepare('SELECT verified FROM serial_pilot_release_b_final_pause_integrity').get().verified,1);
  db.exec(read(ROUND_B_FINAL_PROOF_MIGRATION));
  const finalProof=schema(db);
  assert.deepEqual(finalProof.filter(entry=>finalPause.some(before=>before.name===entry.name)),finalPause);
  assert.equal(db.prepare('SELECT verified FROM serial_pilot_release_b_final_proof_integrity').get().verified,1);
  db.exec(read(ROUND_B_FINAL_CLOSE_MIGRATION));
  const finalClose=schema(db);
  const finalCloseExtensions=new Set(['serial_pilot_release_b_adoption_no_operation_update','serial_pilot_release_b_epoch_update',
    'serial_pilot_release_b_job_update','serial_pilot_release_b_final_admission_claim_delete',
    'serial_pilot_release_b_detail_admission_integrity','serial_pilot_release_b_final_admission_catalogue']);
  const unchangedFinalProof=finalProof.filter(entry=>!finalCloseExtensions.has(entry.name));
  assert.deepEqual(finalClose.filter(entry=>unchangedFinalProof.some(before=>before.name===entry.name)),unchangedFinalProof);
  assert.equal(db.prepare('SELECT verified FROM serial_pilot_release_b_detail_admission_integrity').get().verified,1);
  assert.equal(db.prepare('SELECT verified FROM serial_pilot_release_b_final_admission_integrity').get().verified,1);
  assert.equal(db.prepare('SELECT verified FROM serial_pilot_release_b_final_close_integrity').get().verified,1);
  db.exec(read(ROUND_C_AFTER_B_MIGRATION));
  const successorAfterCompletion=schema(db);
  const successorExtensions=new Set(['serial_pilot_release_b_raw_claim_replace','serial_pilot_release_b_protected_failures']);
  const unchangedFinalClose=finalClose.filter(entry=>!successorExtensions.has(entry.name));
  assert.deepEqual(successorAfterCompletion.filter(entry=>unchangedFinalClose.some(before=>before.name===entry.name)),unchangedFinalClose);
  db.exec(read(ROUND_C_PAUSE_MIGRATION));
  const successorPause=schema(db);
  assert.deepEqual(successorPause.filter(entry=>successorAfterCompletion.some(before=>before.name===entry.name)),successorAfterCompletion);
  db.exec(read(ROUND_C_AFTER_B_ADOPTION_MIGRATION));
  const successorAdopted=schema(db);
  const adoptedExtensions=new Set(['serial_pilot_release_c_after_b_job_update','serial_pilot_release_c_after_b_no_operation',
    'serial_pilot_release_c_after_b_claim_update','serial_pilot_release_c_after_b_catalogue']);
  const unchangedSuccessorPause=successorPause.filter(entry=>!adoptedExtensions.has(entry.name));
  assert.deepEqual(successorAdopted.filter(entry=>unchangedSuccessorPause.some(before=>before.name===entry.name)),unchangedSuccessorPause);
  db.exec(read(ROUND_C_DAILY_INTENT_MIGRATION));
  const successorDaily=schema(db);
  const successorDailyExtensions=new Set(['serial_pilot_release_c_after_b_no_marker','serial_pilot_release_c_after_b_no_projection',
    'serial_pilot_release_c_after_b_no_daily_evidence','serial_pilot_release_c_after_b_catalogue']);
  const unchangedSuccessorAdoption=successorAdopted.filter(entry=>!successorDailyExtensions.has(entry.name));
  assert.deepEqual(successorDaily.filter(entry=>unchangedSuccessorAdoption.some(before=>before.name===entry.name)),unchangedSuccessorAdoption);
  db.exec(read(ROUND_C_DAILY_PROOF_MIGRATION));
  const successorDailyProof=schema(db);
  const successorProofExtensions=new Set(['serial_pilot_release_c_daily_projection_update','serial_pilot_release_c_daily_catalogue']);
  const unchangedSuccessorDaily=successorDaily.filter(entry=>!successorProofExtensions.has(entry.name));
  assert.deepEqual(successorDailyProof.filter(entry=>unchangedSuccessorDaily.some(before=>before.name===entry.name)),unchangedSuccessorDaily);
  db.exec(read(ROUND_C_DAILY_READY_MIGRATION));
  const successorDailyReady=schema(db);
  const successorReadyExtensions=new Set(['serial_pilot_release_c_after_b_job_update','serial_pilot_release_c_after_b_adoption_no_operation_update',
    'serial_pilot_release_c_after_b_catalogue','serial_pilot_release_c_after_b_adoption_catalogue']);
  const unchangedSuccessorDailyProof=successorDailyProof.filter(entry=>!successorReadyExtensions.has(entry.name));
  assert.deepEqual(successorDailyReady.filter(entry=>unchangedSuccessorDailyProof.some(before=>before.name===entry.name)),unchangedSuccessorDailyProof);
  db.exec(read(ROUND_C_RAW_ADMISSION_MIGRATION));
  const successorRawAdmission=schema(db);
  const successorRawExtensions=new Set(['serial_pilot_release_c_after_b_job_update','serial_pilot_release_c_after_b_claim_update',
    'serial_pilot_release_c_after_b_no_operation','serial_pilot_release_c_after_b_catalogue',
    'serial_pilot_release_c_after_b_adoption_catalogue','serial_pilot_release_c_daily_ready_catalogue']);
  const unchangedSuccessorDailyReady=successorDailyReady.filter(entry=>!successorRawExtensions.has(entry.name));
  assert.deepEqual(successorRawAdmission.filter(entry=>unchangedSuccessorDailyReady.some(before=>before.name===entry.name)),unchangedSuccessorDailyReady);
  db.exec(read(ROUND_C_RAW_PAUSE_MIGRATION));
  const successorRawPause=schema(db);
  const rawPauseExtensions=new Set(['serial_pilot_release_c_raw_claim_update','serial_pilot_release_c_raw_catalogue']);
  const unchangedSuccessorRaw=successorRawAdmission.filter(entry=>!rawPauseExtensions.has(entry.name));
  assert.deepEqual(successorRawPause.filter(entry=>unchangedSuccessorRaw.some(before=>before.name===entry.name)),unchangedSuccessorRaw);
  db.exec(read(ROUND_C_RAW_LEDGER_MIGRATION));
  const successorRawLedger=schema(db);
  const rawLedgerExtensions=new Set([
    'serial_pilot_release_c_after_b_no_marker','serial_pilot_release_c_after_b_no_projection',
    'serial_pilot_release_c_after_b_no_ledger_evidence','serial_pilot_release_c_raw_no_marker',
    'serial_pilot_release_c_raw_no_projection','serial_pilot_release_c_raw_no_ledger_evidence',
    'serial_pilot_release_c_daily_catalogue','serial_pilot_release_c_after_b_catalogue','serial_pilot_release_c_raw_catalogue',
  ]);
  const unchangedSuccessorRawPause=successorRawPause.filter(entry=>!rawLedgerExtensions.has(entry.name));
  assert.deepEqual(successorRawLedger.filter(entry=>unchangedSuccessorRawPause.some(before=>before.name===entry.name)),unchangedSuccessorRawPause);
  db.exec(read(ROUND_C_RAW_PROOF_MIGRATION));
  const successorRawProof=schema(db);
  const rawProofExtensions=new Set([
    'serial_pilot_release_c_raw_ledger_journal_update','serial_pilot_release_c_daily_projection_update',
    'serial_pilot_release_c_raw_ledger_catalogue','serial_pilot_release_c_daily_proof_catalogue',
    'serial_pilot_release_c_daily_catalogue',
  ]);
  const unchangedSuccessorRawLedger=successorRawLedger.filter(entry=>!rawProofExtensions.has(entry.name));
  assert.deepEqual(successorRawProof.filter(entry=>unchangedSuccessorRawLedger.some(before=>before.name===entry.name)),unchangedSuccessorRawLedger);
  db.exec(read(ROUND_C_RAW_READY_MIGRATION));
  const successorRawReady=schema(db);
  assert.deepEqual(successorRawReady.filter(entry=>successorRawProof.some(before=>before.name===entry.name)),successorRawProof);
  db.exec(read(ROUND_C_DETAIL_ADMISSION_MIGRATION));
  const successorDetailAdmission=schema(db);
  const detailAdmissionExtensions=new Set([
    'serial_pilot_release_c_after_b_job_update','serial_pilot_release_c_raw_claim_update',
    'serial_pilot_release_c_after_b_adoption_no_operation_update','serial_pilot_release_c_after_b_no_operation',
    'serial_pilot_release_c_after_b_catalogue','serial_pilot_release_c_after_b_adoption_catalogue',
    'serial_pilot_release_c_daily_ready_catalogue','serial_pilot_release_c_raw_catalogue',
    'serial_pilot_release_c_raw_pause_catalogue',
  ]);
  const unchangedSuccessorRawReady=successorRawReady.filter(entry=>!detailAdmissionExtensions.has(entry.name));
  assert.deepEqual(successorDetailAdmission.filter(entry=>unchangedSuccessorRawReady.some(before=>before.name===entry.name)),unchangedSuccessorRawReady);
  db.exec(read(ROUND_C_DETAIL_PAUSE_MIGRATION));
  const successorDetailPause=schema(db);
  const detailPauseExtensions=new Set([
    'serial_pilot_release_c_detail_claim_update','serial_pilot_release_c_detail_admission_integrity',
  ]);
  const unchangedSuccessorDetailAdmission=successorDetailAdmission.filter(entry=>!detailPauseExtensions.has(entry.name));
  assert.deepEqual(successorDetailPause.filter(entry=>unchangedSuccessorDetailAdmission.some(before=>before.name===entry.name)),unchangedSuccessorDetailAdmission);
  db.exec(read(ROUND_C_DETAIL_LEDGER_MIGRATION));
  const successorDetailLedger=schema(db);
  const cDetailLedgerExtensions=new Set([
    'serial_pilot_release_c_after_b_no_projection','serial_pilot_release_c_after_b_no_ledger_evidence',
    'serial_pilot_release_c_after_b_catalogue','serial_pilot_release_c_daily_catalogue','serial_pilot_release_c_raw_ledger_catalogue',
  ]);
  const unchangedSuccessorDetailPause=successorDetailPause.filter(entry=>!cDetailLedgerExtensions.has(entry.name));
  assert.deepEqual(successorDetailLedger.filter(entry=>unchangedSuccessorDetailPause.some(before=>before.name===entry.name)),unchangedSuccessorDetailPause);
  db.exec(read(ROUND_C_DETAIL_PROOF_MIGRATION));
  const successorDetailProof=schema(db);
  const cDetailProofExtensions=new Set([
    'serial_pilot_release_c_daily_projection_update','serial_pilot_release_c_daily_catalogue',
    'serial_pilot_release_c_daily_proof_catalogue','serial_pilot_release_c_raw_proof_catalogue',
  ]);
  const unchangedSuccessorDetailLedger=successorDetailLedger.filter(entry=>!cDetailProofExtensions.has(entry.name));
  assert.deepEqual(successorDetailProof.filter(entry=>unchangedSuccessorDetailLedger.some(before=>before.name===entry.name)),unchangedSuccessorDetailLedger);
  db.exec(read(ROUND_C_DETAIL_READY_MIGRATION));
  const successorDetailReady=schema(db);
  const successorDetailProofNames=new Set(successorDetailProof.map(entry=>entry.name));
  assert.deepEqual(successorDetailReady.filter(entry=>successorDetailProofNames.has(entry.name)),successorDetailProof);
  db.exec(read(ROUND_C_DETAIL_CONTINUATION_MIGRATION));
  const successorDetailContinuation=schema(db);
  const cDetailContinuationExtensions=new Set([
    'serial_pilot_release_c_after_b_job_update','serial_pilot_release_c_detail_claim_update',
    'serial_pilot_release_c_after_b_adoption_no_operation_update','serial_pilot_release_c_after_b_no_operation',
    'serial_pilot_release_c_after_b_adoption_catalogue','serial_pilot_release_c_daily_ready_catalogue',
    'serial_pilot_release_c_raw_catalogue','serial_pilot_release_c_detail_admission_integrity',
    'serial_pilot_release_c_detail_pause_integrity','serial_pilot_release_c_after_b_catalogue',
  ]);
  assert.equal(successorDetailReady.filter(entry=>cDetailContinuationExtensions.has(entry.name)).length,cDetailContinuationExtensions.size);
  assert.equal(successorDetailContinuation.filter(entry=>cDetailContinuationExtensions.has(entry.name)).length,cDetailContinuationExtensions.size);
  const unchangedSuccessorDetailReady=successorDetailReady.filter(entry=>!cDetailContinuationExtensions.has(entry.name));
  const unchangedSuccessorDetailReadyNames=new Set(unchangedSuccessorDetailReady.map(entry=>entry.name));
  assert.deepEqual(successorDetailContinuation.filter(entry=>unchangedSuccessorDetailReadyNames.has(entry.name)),unchangedSuccessorDetailReady);
  db.exec(read(ROUND_C_DETAIL_RECURRING_PAUSE_MIGRATION));
  const successorDetailRecurringPause=schema(db);
  const cDetailRecurringPauseExtensions=new Set([
    'serial_pilot_release_c_detail_continuation_claim_update',
    'serial_pilot_release_c_detail_continuation_integrity',
  ]);
  assert.equal(successorDetailContinuation.filter(entry=>cDetailRecurringPauseExtensions.has(entry.name)).length,cDetailRecurringPauseExtensions.size);
  assert.equal(successorDetailRecurringPause.filter(entry=>cDetailRecurringPauseExtensions.has(entry.name)).length,cDetailRecurringPauseExtensions.size);
  const unchangedSuccessorDetailContinuation=successorDetailContinuation.filter(entry=>!cDetailRecurringPauseExtensions.has(entry.name));
  const unchangedSuccessorDetailContinuationNames=new Set(unchangedSuccessorDetailContinuation.map(entry=>entry.name));
  assert.deepEqual(successorDetailRecurringPause.filter(entry=>unchangedSuccessorDetailContinuationNames.has(entry.name)),unchangedSuccessorDetailContinuation);
  db.exec(read(ROUND_C_DETAIL_RECURRING_LEDGER_MIGRATION));
  const successorDetailRecurringLedger=schema(db);
  const cDetailRecurringLedgerExtensions=new Set([
    'serial_pilot_release_c_detail_continuation_no_projection','serial_pilot_release_c_after_b_no_projection',
    'serial_pilot_release_c_detail_continuation_no_marker','serial_pilot_release_c_detail_ledger_marker_insert_fence',
    'serial_pilot_release_c_detail_continuation_no_ledger_evidence','serial_pilot_release_c_after_b_no_ledger_evidence',
    'serial_pilot_release_c_daily_projection_update','serial_pilot_release_c_raw_ledger_catalogue',
    'serial_pilot_release_c_detail_ledger_integrity','serial_pilot_release_c_daily_catalogue','serial_pilot_release_c_daily_proof_catalogue',
    'serial_pilot_release_c_raw_proof_catalogue','serial_pilot_release_c_detail_proof_integrity',
    'serial_pilot_release_c_after_b_catalogue','serial_pilot_release_c_detail_continuation_integrity',
  ]);
  assert.equal(successorDetailRecurringPause.filter(entry=>cDetailRecurringLedgerExtensions.has(entry.name)).length,cDetailRecurringLedgerExtensions.size);
  assert.equal(successorDetailRecurringLedger.filter(entry=>cDetailRecurringLedgerExtensions.has(entry.name)).length,cDetailRecurringLedgerExtensions.size);
  const unchangedSuccessorDetailRecurringPause=successorDetailRecurringPause.filter(entry=>!cDetailRecurringLedgerExtensions.has(entry.name));
  const unchangedSuccessorDetailRecurringPauseNames=new Set(unchangedSuccessorDetailRecurringPause.map(entry=>entry.name));
  assert.deepEqual(successorDetailRecurringLedger.filter(entry=>unchangedSuccessorDetailRecurringPauseNames.has(entry.name)),unchangedSuccessorDetailRecurringPause);
  db.exec(read(ROUND_C_FINAL_ADMISSION_MIGRATION));
  db.exec(read(ROUND_C_FINAL_NOTICE_MIGRATION));
  const successorFinalNotice=schema(db);
  const successorDetailRecurringLedgerNames=new Set(successorDetailRecurringLedger.map(entry=>entry.name));
  assert.deepEqual(successorFinalNotice.filter(entry=>successorDetailRecurringLedgerNames.has(entry.name)),successorDetailRecurringLedger);
  db.exec(read(ROUND_C_FINAL_CLOSE_MIGRATION));
  const successorFinalClose=schema(db);
  const successorCloseExtensions=new Set([
    'serial_pilot_release_c_after_b_adoption_no_operation_update','serial_pilot_release_c_after_b_epoch_update',
    'serial_pilot_release_c_after_b_job_update','serial_pilot_release_c_raw_claim_delete','serial_pilot_release_c_detail_claim_delete',
    'serial_pilot_release_c_detail_continuation_claim_delete','serial_pilot_release_c_final_notice_grant_insert',
    'serial_pilot_release_c_after_b_adoption_catalogue','serial_pilot_release_c_after_b_catalogue','serial_pilot_release_c_daily_ready_catalogue',
    'serial_pilot_release_c_detail_admission_integrity','serial_pilot_release_c_detail_continuation_integrity',
    'serial_pilot_release_c_final_notice_integrity','serial_pilot_release_c_raw_catalogue',
  ]);
  assert.equal(successorFinalNotice.filter(entry=>successorCloseExtensions.has(entry.name)).length,successorCloseExtensions.size);
  assert.equal(successorFinalClose.filter(entry=>successorCloseExtensions.has(entry.name)).length,successorCloseExtensions.size);
  const unchangedSuccessorFinalNotice=successorFinalNotice.filter(entry=>!successorCloseExtensions.has(entry.name));
  const unchangedSuccessorFinalNoticeNames=new Set(unchangedSuccessorFinalNotice.map(entry=>entry.name));
  assert.deepEqual(successorFinalClose.filter(entry=>unchangedSuccessorFinalNoticeNames.has(entry.name)),unchangedSuccessorFinalNotice);
  db.exec(read(ROUND_C_RECURRING_READY_MIGRATION));
  const successorRecurringReady=schema(db);
  const successorFinalCloseNames=new Set(successorFinalClose.map(entry=>entry.name));
  assert.deepEqual(successorRecurringReady.filter(entry=>successorFinalCloseNames.has(entry.name)),successorFinalClose);
  db.exec(read(ROUND_MIXED_CLOSE_MIGRATION));
  db.exec(read(ROUND_C_PARK_BRIDGE_MIGRATION));
  const roundMixedClose=schema(db);
  const mixedChanged=new Set(['serial_pilot_release_close_guard','serial_pilot_release_reconcile_result']);
  const unchangedBeforeMixed=successorRecurringReady.filter(entry=>!mixedChanged.has(entry.name));
  const unchangedBeforeMixedNames=new Set(unchangedBeforeMixed.map(entry=>entry.name));
  assert.deepEqual(roundMixedClose.filter(entry=>unchangedBeforeMixedNames.has(entry.name)),unchangedBeforeMixed);
  assert.equal(db.prepare('SELECT verified FROM serial_pilot_release_round_mixed_integrity').get()?.verified,1);
  db.exec(read(ROUND_C_PARK_EXECUTION_MIGRATION));
  const successorParkExecution=schema(db);
  const parkExecutionChanged=new Set([
    'adoption_no_operation_update','after_b_adoption_apply','after_b_adoption_catalogue',
    'after_b_adoption_grant_guard','after_b_adoption_grant_update','after_b_adoption_guard',
    'after_b_adoption_lineage','after_b_apply','after_b_catalogue',
    'after_b_grant_guard','after_b_grant_update','after_b_guard',
    'claim_update','detail_continuation_hold','detail_continuation_integrity',
    'detail_ledger_integrity','detail_ledger_scope','detail_pause_hold',
    'detail_pause_integrity','detail_ready_hold','detail_ready_integrity',
    'detail_recurring_hold','detail_recurring_pause_integrity','epoch_update',
    'job_update','no_marker','no_operation',
    'no_projection','raw_catalogue','raw_ledger_catalogue',
    'raw_ledger_scope','raw_pause_catalogue','raw_pause_pending',
    'raw_pending','raw_proof_catalogue','raw_proof_scope',
    'raw_ready_hold','raw_ready_integrity','raw_transition',
  ].map(name=>'serial_pilot_release_c_'+name));
  assert.equal(roundMixedClose.filter(entry=>parkExecutionChanged.has(entry.name)).length,parkExecutionChanged.size);
  assert.equal(successorParkExecution.filter(entry=>parkExecutionChanged.has(entry.name)).length,parkExecutionChanged.size);
  const unchangedBeforePark=roundMixedClose.filter(entry=>!parkExecutionChanged.has(entry.name));
  const unchangedBeforeParkNames=new Set(unchangedBeforePark.map(entry=>entry.name));
  assert.deepEqual(successorParkExecution.filter(entry=>unchangedBeforeParkNames.has(entry.name)),unchangedBeforePark);
  db.exec(read(ROUND_C_RECURRING_CONTINUATION_MIGRATION));
  const successorRecurringContinuation=schema(db);
  const successorRecurringContinuationChanged=new Set([
    'serial_pilot_release_c_after_b_adoption_catalogue','serial_pilot_release_c_after_b_adoption_no_operation_update',
    'serial_pilot_release_c_after_b_catalogue','serial_pilot_release_c_after_b_job_update',
    'serial_pilot_release_c_after_b_no_operation','serial_pilot_release_c_daily_ready_catalogue',
    'serial_pilot_release_c_detail_admission_integrity','serial_pilot_release_c_detail_claim_update',
    'serial_pilot_release_c_detail_continuation_claim_delete','serial_pilot_release_c_detail_continuation_claim_insert',
    'serial_pilot_release_c_detail_continuation_claim_update','serial_pilot_release_c_detail_continuation_integrity',
    'serial_pilot_release_c_detail_continuation_no_cancellation','serial_pilot_release_c_detail_continuation_no_ledger_evidence',
    'serial_pilot_release_c_detail_continuation_no_marker','serial_pilot_release_c_detail_continuation_no_notice',
    'serial_pilot_release_c_detail_continuation_no_projection','serial_pilot_release_c_detail_continuation_no_publication',
    'serial_pilot_release_c_detail_pause_integrity','serial_pilot_release_c_detail_recurring_hold',
    'serial_pilot_release_c_detail_recurring_ledger_integrity','serial_pilot_release_c_detail_recurring_ledger_scope',
    'serial_pilot_release_c_detail_recurring_lineage','serial_pilot_release_c_detail_recurring_pause_integrity',
    'serial_pilot_release_c_detail_recurring_ready_hold','serial_pilot_release_c_detail_recurring_ready_integrity',
    'serial_pilot_release_c_final_close_integrity','serial_pilot_release_c_park_bridge_integration_schema_4',
    'serial_pilot_release_c_raw_catalogue',
  ]);
  assert.equal(successorParkExecution.filter(entry=>successorRecurringContinuationChanged.has(entry.name)).length,successorRecurringContinuationChanged.size);
  assert.equal(successorRecurringContinuation.filter(entry=>successorRecurringContinuationChanged.has(entry.name)).length,successorRecurringContinuationChanged.size);
  const unchangedsuccessorRecurringContinuation=successorParkExecution.filter(entry=>!successorRecurringContinuationChanged.has(entry.name));
  const unchangedsuccessorRecurringContinuationNames=new Set(unchangedsuccessorRecurringContinuation.map(entry=>entry.name));
  assert.deepEqual(successorRecurringContinuation.filter(entry=>unchangedsuccessorRecurringContinuationNames.has(entry.name)),unchangedsuccessorRecurringContinuation);
  db.exec(read(ROUND_C_RECURRING_FINAL_MIGRATION));
  const successorRecurringFinal=schema(db);
  const successorRecurringFinalChanged=new Set([
    'serial_pilot_release_c_final_admission_detail_guard','serial_pilot_release_c_final_admission_grant_detail',
    'serial_pilot_release_c_final_admission_integrity','serial_pilot_release_c_final_admission_manifest_guard',
  ]);
  assert.equal(successorRecurringContinuation.filter(entry=>successorRecurringFinalChanged.has(entry.name)).length,successorRecurringFinalChanged.size);
  assert.equal(successorRecurringFinal.filter(entry=>successorRecurringFinalChanged.has(entry.name)).length,successorRecurringFinalChanged.size);
  const unchangedsuccessorRecurringFinal=successorRecurringContinuation.filter(entry=>!successorRecurringFinalChanged.has(entry.name));
  const unchangedsuccessorRecurringFinalNames=new Set(unchangedsuccessorRecurringFinal.map(entry=>entry.name));
  assert.deepEqual(successorRecurringFinal.filter(entry=>unchangedsuccessorRecurringFinalNames.has(entry.name)),unchangedsuccessorRecurringFinal);
  for(const integrity of ['c_park','c_adoption','b_final_close','c_after_b','c_pause','c_after_b_adoption','c_daily','c_daily_proof','c_daily_ready','c_raw','c_raw_pause','c_raw_ledger','c_raw_proof','c_raw_ready','c_detail_admission','c_detail_pause','c_detail_ledger','c_detail_proof','c_detail_ready','c_detail_continuation','c_detail_recurring_pause','c_detail_recurring_ledger','c_final_admission','c_final_notice','c_final_close','c_detail_recurring_ready','c_park_bridge','c_park_bridge_integration','c_detail_recurring_continuation']){
    assert.equal(db.prepare(`SELECT verified FROM serial_pilot_release_${integrity}_integrity`).get().verified,1);
  }

  db.exec(read(SCOPED_ROUND_MIGRATION));
  db.exec(read(ROUND_OPEN_MIGRATION));
  db.exec(read(ROUND_LEGACY_FENCE_MIGRATION));
  db.exec(read(ROUND_RETIREMENT_MIGRATION));
  db.exec(read(ROUND_B_RESERVATION_MIGRATION));
  db.exec(read(ROUND_B_GRANTS_MIGRATION));
  db.exec(read(ROUND_B_FAILURE_FENCE_MIGRATION));
  db.exec(read(ROUND_B_ADOPTION_MIGRATION));
  db.exec(read(ROUND_B_DAILY_INTENT_MIGRATION));
  db.exec(read(ROUND_C_PARK_MIGRATION));
  db.exec(read(ROUND_B_DAILY_PROOF_MIGRATION));
  db.exec(read(ROUND_C_ADOPTION_MIGRATION));
  db.exec(read(ROUND_B_DAILY_READY_MIGRATION));
  db.exec(read(ROUND_B_RAW_ADMISSION_MIGRATION));
  db.exec(read(ROUND_B_RAW_PAUSE_MIGRATION));
  db.exec(read(ROUND_B_RAW_LEDGER_MIGRATION));
  db.exec(read(ROUND_B_RAW_PROOF_MIGRATION));
  db.exec(read(ROUND_B_RAW_READY_MIGRATION));
  db.exec(read(ROUND_B_DETAIL_ADMISSION_MIGRATION));
  db.exec(read(ROUND_B_DETAIL_PAUSE_MIGRATION));
  db.exec(read(ROUND_B_DETAIL_LEDGER_MIGRATION));
  db.exec(read(ROUND_B_DETAIL_PROOF_MIGRATION));
  db.exec(read(ROUND_B_DETAIL_READY_MIGRATION));
  db.exec(read(ROUND_B_DETAIL_CONTINUATION_MIGRATION));
  db.exec(read(ROUND_B_FINAL_ADMISSION_MIGRATION));
  db.exec(read(ROUND_B_FINAL_PAUSE_MIGRATION));
  db.exec(read(ROUND_B_FINAL_PROOF_MIGRATION));
  db.exec(read(ROUND_B_FINAL_CLOSE_MIGRATION));
  db.exec(read(ROUND_C_AFTER_B_MIGRATION));
  db.exec(read(ROUND_C_PAUSE_MIGRATION));
  db.exec(read(ROUND_C_AFTER_B_ADOPTION_MIGRATION));
  db.exec(read(ROUND_C_DAILY_INTENT_MIGRATION));
  db.exec(read(ROUND_C_DAILY_PROOF_MIGRATION));
  db.exec(read(ROUND_C_DAILY_READY_MIGRATION));
  db.exec(read(ROUND_C_RAW_ADMISSION_MIGRATION));
  db.exec(read(ROUND_C_RAW_PAUSE_MIGRATION));
  db.exec(read(ROUND_C_RAW_LEDGER_MIGRATION));
  db.exec(read(ROUND_C_RAW_PROOF_MIGRATION));
  db.exec(read(ROUND_C_RAW_READY_MIGRATION));
  db.exec(read(ROUND_C_DETAIL_ADMISSION_MIGRATION));
  db.exec(read(ROUND_C_DETAIL_PAUSE_MIGRATION));
  db.exec(read(ROUND_C_DETAIL_LEDGER_MIGRATION));
  db.exec(read(ROUND_C_DETAIL_PROOF_MIGRATION));
  db.exec(read(ROUND_C_DETAIL_READY_MIGRATION));
  db.exec(read(ROUND_C_DETAIL_CONTINUATION_MIGRATION));
  db.exec(read(ROUND_C_DETAIL_RECURRING_PAUSE_MIGRATION));
  db.exec(read(ROUND_C_DETAIL_RECURRING_LEDGER_MIGRATION));
  db.exec(read(ROUND_C_FINAL_ADMISSION_MIGRATION));
  db.exec(read(ROUND_C_FINAL_NOTICE_MIGRATION));
  db.exec(read(ROUND_C_FINAL_CLOSE_MIGRATION));
  db.exec(read(ROUND_C_RECURRING_READY_MIGRATION));
  db.exec(read(ROUND_MIXED_CLOSE_MIGRATION));
  db.exec(read(ROUND_C_PARK_BRIDGE_MIGRATION));
  db.exec(read(ROUND_C_PARK_EXECUTION_MIGRATION));
  db.exec(read(ROUND_C_RECURRING_CONTINUATION_MIGRATION));
  db.exec(read(ROUND_C_RECURRING_FINAL_MIGRATION));
  assert.deepEqual(schema(db),successorRecurringFinal);
  assert.deepEqual(audit.all(),rows);
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
 }finally{db.close();}
});

test('the Wrangler-installed RAW admission recognizes only the exact apply trigger', async ()=>{
  const {default:wrangler}=await import('wrangler');
  const db=new DatabaseSync(':memory:');
  try {
    for(const {name} of migrationFiles({draft:false})){
      for(const statement of wrangler.unstable_splitSqlQuery(read(name)))db.exec(statement);
      if(name===ROUND_B_RAW_ADMISSION_MIGRATION)break;
    }
    const integrity=db.prepare('SELECT verified FROM serial_pilot_release_b_raw_integrity');
    assert.equal(integrity.get()?.verified,1);
    db.exec(`DROP TRIGGER serial_pilot_release_b_raw_admission_apply;
      CREATE TRIGGER serial_pilot_release_b_raw_admission_apply
      AFTER INSERT ON serial_pilot_release_b_raw_admissions BEGIN SELECT 1; END;`);
    assert.equal(integrity.get(),undefined);
  }finally{db.close();}
});
