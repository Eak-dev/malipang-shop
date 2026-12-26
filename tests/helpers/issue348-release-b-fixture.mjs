import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';

import { cutoverReadySql } from './cutover-ready.mjs';
import { expenseSqlite } from './expense-sqlite.mjs';

const round = '64444444-4444-4444-8444-444444444444';
const worker = '65555555-5555-4555-8555-555555555555';
const claim = '66666666-6666-4666-8666-666666666666';
const jobId = 'sync_63333333-3333-4333-8333-333333333333';
const successorJobId = 'sync_69999999-9999-4999-8999-999999999999';
const epoch = 'normal_scoped348_' + round;
const email = 'writer@synthetic-book.iam.gserviceaccount.com';
const stamp = '2026-12-03 12:00:00';
const identity = JSON.stringify([1, 'pause-status', 'pause-time']);
const sha = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const style = sha(Array.from({ length: 2 }, () => Array(5).fill(null)));
const fingerprint = 'a'.repeat(64);
const grant = 'b'.repeat(64);
const stubPreimage = 'c'.repeat(64);
const require=createRequire(import.meta.url);
const proof = 'd'.repeat(64);
const fence = 'e'.repeat(64);
const source = 'f'.repeat(64);
const job = { kind:'SHEETS_SYNC', entityType:'EXPENSE', entityKey:'exp_b', entityVersion:1, traceId:'trace-b' };

export function releaseBFixture(t,{canonicalLegacy=false,reports,views,detailItems=[],successor=false,successorDetailItems=[],originDailyBefore,extraRoundMembers=false}={}) {
  const legacy=canonicalLegacy ? 'รายวัน' : 'old';
  const h = expenseSqlite({ draft:false });
  t.after(() => h.close());
  Object.assign(h.env, {
    GOOGLE_SPREADSHEET_ID:'book', SHEET_EXPENSE_DAILY:legacy, CF_VERSION_METADATA:{id:worker},
    GOOGLE_SERVICE_ACCOUNT_EMAIL:email, GOOGLE_PRIVATE_KEY_BASE64:'synthetic-key',
    STABLE_PHASE1_ENABLED:'true', STABLE_SHEETS_PACING_ENABLED:'true', STABLE_RECOVERY_GATE_ENABLED:'true',
    STABLE_CANCELLATION_PREIMAGE_ENABLED:'true', CONTINUOUS_DAILY_ENABLED:'true',
    CONTINUOUS_DAILY_SHEET:'draft', CONTINUOUS_DAILY_SHEET_ID:'2',
    CONTINUOUS_RAW_SHEET:'raw_new', CONTINUOUS_RAW_SHEET_ID:'3',
    CONTINUOUS_DETAIL_SHEET:'detail_new', CONTINUOUS_DETAIL_SHEET_ID:'4',
    ISSUE348_ROUND_B_RESERVATION_ENABLED:'true',
  });
  const sql = h.sqlite;
  sql.exec(`
    UPDATE stable_sync_cutover SET state='ACTIVE',activated_at='now';
    INSERT INTO expense_events(expense_id,message_id,line_user_id,description,amount_satang,payment_key,source_wallet,category,transaction_date,status,created_at,version)
      VALUES('exp_a','msg-a','synthetic','A',100,'transfer','SHOP_BANK','ingredients',date('now','+7 hours'),'CONFIRMED','now',1);
    INSERT INTO stable_workbook_claims(spreadsheet_id,operation_token,state,created_at,updated_at)
      VALUES('book','cutover','HELD','now','now');
    INSERT INTO continuous_cutover_operator(spreadsheet_id,operation_token,origin,state,created_at,updated_at)
      VALUES('book','cutover','NEW','STARTING','now','now');
    UPDATE continuous_cutover_operator SET state='HELD';
    UPDATE continuous_cutover_operator SET state='RELEASING';
    UPDATE continuous_cutover_operator SET state='COMPLETE';
    INSERT INTO continuous_daily_cutovers(spreadsheet_id,legacy_sheet_id,legacy_sheet_name,continuous_sheet_id,continuous_sheet_name,
      raw_sheet_id,raw_sheet_name,detail_sheet_id,detail_sheet_name,claim_token,source_revision,state,prepared_at)
      SELECT 'book',1,'${legacy}',2,'draft',3,'raw_new',4,'detail_new','cutover',revision,'PREPARED','now' FROM stable_source_revision;
    INSERT INTO continuous_daily_pre_cutover_expenses VALUES('book','exp_a');
    ${cutoverReadySql('cutover',{reports,views})}
    UPDATE continuous_daily_cutovers SET state='ACTIVE',activated_at='now';
    DELETE FROM stable_workbook_claims WHERE spreadsheet_id='book';
    INSERT INTO continuous_canary_operator(spreadsheet_id,expense_id,document_id,item_id,line_user_id,transaction_date,trace_id,state,created_at,updated_at)
      VALUES('book','exp_canary_test','doc_canary_test','item_canary_test','CANARY_NO_LINE_test','2026-11-15','trace_canary_test','DRAFT','now','now');
    UPDATE continuous_canary_operator SET state='CONFIRMING';
    UPDATE continuous_canary_operator SET state='CONFIRMED';
    UPDATE continuous_canary_operator SET state='ARMED_CONFIRM';
    UPDATE continuous_canary_operator SET state='DUPLICATE_ARMED',duplicate_epoch_id='duplicate_epoch';
    UPDATE continuous_canary_operator SET state='DUPLICATE_SEEN';
    UPDATE continuous_canary_operator SET state='DUPLICATE_VERIFIED';
    UPDATE continuous_canary_operator SET state='UNDOING';
    UPDATE continuous_canary_operator SET state='UNDONE';
    UPDATE continuous_canary_operator SET state='ARMED_UNDO';
    UPDATE continuous_canary_operator SET state='VERIFIED';
    INSERT INTO expense_events(expense_id,message_id,line_user_id,description,amount_satang,payment_key,source_wallet,category,transaction_date,status,created_at,version)
      VALUES('exp_b','msg-b','synthetic','B',100,'transfer','SHOP_BANK','ingredients',date('now','+7 hours'),'CONFIRMED','now',1);
    INSERT INTO sync_jobs(job_id,entity_type,entity_key,entity_version,trace_id,status,updated_at)
      VALUES('a-job','EXPENSE','exp_a',1,'trace-a','REVIEW','now');
  `);
  sql.prepare("INSERT INTO sync_jobs(job_id,entity_type,entity_key,entity_version,trace_id,status,updated_at) VALUES(?,'EXPENSE','exp_b',1,?,'PENDING','now')").run(jobId,job.traceId);
  if(detailItems.length) {
    sql.exec(`INSERT INTO expense_documents(document_id,message_id,line_user_id,document_type,status,created_at,expense_id)
        VALUES('doc_detail_b','detail-doc-b','synthetic','RECEIPT','CONFIRMED','now','exp_b');
      INSERT INTO expense_document_links(link_id,expense_id,document_id,relation_type,match_method,created_at)
        VALUES('link_detail_b','exp_b','doc_detail_b','PRIMARY_PURCHASE_DOCUMENT','MANUAL','now');`);
    const insert=sql.prepare(`INSERT INTO expense_document_items(item_id,document_id,expense_id,description,line_total_satang,created_at,updated_at)
      VALUES(?,'doc_detail_b','exp_b','synthetic item',10,?,?)`);
    for(const [id,created] of detailItems) insert.run(id,created,created);
  }
  sql.prepare(`INSERT INTO stable_workbook_claims(spreadsheet_id,operation_token,state,phase,review_reason,notice_stamp,notice_identity,created_at,updated_at)
    VALUES('book','origin-a','REVIEW','OPERATION','INSERT_DAILY_SNAPSHOT_UNVERIFIED',?,?,'now','now')`).run(stamp,identity);
  // A full provider fixture also retains the original A row. Older narrow
  // fixtures use only the acknowledged D1 edge and do not check all carriers.
  let originDaily;
  if(originDailyBefore){
    const {transaction_date:date}=sql.prepare("SELECT transaction_date FROM expense_events WHERE expense_id='exp_a'").get();
    const [year,month,day]=date.split('-').map(Number);
    const {verifiedInsertDailyPayment}=require('../../dist/sheets/insert-daily-writer.js');
    const {appendDailyRowFormulas}=require('../../dist/sheets/append-daily-template.js');
    const {encodeAtomicDailyPayload}=require('../../dist/sheets/atomic-daily-template.js');
    const {legacySourceWallet}=require('../../dist/sheets/daily-expense.js');
    const {stableDailyExpenseKey}=require('../../dist/sheets/daily-stable-row-plan.js');
    const payment=verifiedInsertDailyPayment(originDailyBefore,'transfer',year,month,day);
    const marker='INSERT_'+ 'ac'.repeat(16),wallet=legacySourceWallet('transfer','SHOP_BANK');
    const payload=encodeAtomicDailyPayload({expenseId:'exp_a',postingYear:payment.postingYear,postingMonth:payment.postingMonth,
      postingDay:payment.postingDay,description:'A',amountColumn:payment.amountColumn,amountSatang:100,
      category:'ingredients',wallet,operationMarker:marker});
    const formula=Object.assign(Array(25).fill(null),appendDailyRowFormulas(),{24:payload});
    const effective=Object.assign(Array(25).fill(null),{
      0:payment.postingYear,1:payment.postingMonth,2:payment.postingDay,3:'A',8:1,9:99,18:99,
      20:Math.floor((Date.UTC(payment.postingYear,payment.postingMonth-1,payment.postingDay)-Date.UTC(1899,11,30))/86400000),
      21:'ingredients',22:wallet,23:stableDailyExpenseKey('exp_a'),24:payload,[payment.amountColumn.charCodeAt(0)-65]:1,
    });
    sql.prepare("INSERT INTO atomic_daily_marker_reservations VALUES('book',2,?,'exp_a',1,'origin-a','now')").run(marker);
    originDaily={formula,effective};
  }
  const preimage=originDaily?sha(Array.from({length:29},(_,i)=>originDaily.formula[i]??null)):stubPreimage;
  sql.prepare(`INSERT INTO stable_projection_writes VALUES('book','EXPENSE','exp_a','DAILY',2,'draft',1,?,'origin-a','VERIFIED','now')`).run(source);
  sql.prepare(`INSERT INTO stable_expense_projection_preimages
    (spreadsheet_id,entity_id,projection,sheet_id,sheet_name,source_version,source_digest,preimage_width,preimage_digest,created_at)
    VALUES('book','exp_a','DAILY',2,'draft',1,?,29,?,'now')`).run(source,preimage);
  if(successor){
    sql.exec(`INSERT INTO expense_events(expense_id,message_id,line_user_id,description,amount_satang,payment_key,source_wallet,category,transaction_date,status,created_at,version)
      VALUES('exp_c','msg-c','synthetic','C',200,'transfer','SHOP_BANK','ingredients',date('now','+7 hours'),'CONFIRMED','now',1)`);
    sql.prepare("INSERT INTO sync_jobs(job_id,entity_type,entity_key,entity_version,trace_id,status,updated_at) VALUES(?,'EXPENSE','exp_c',1,'trace-c','PENDING','now')")
      .run(successorJobId);
    if(successorDetailItems.length){
      sql.exec(`INSERT INTO expense_documents(document_id,message_id,line_user_id,document_type,status,created_at,expense_id)
          VALUES('doc_detail_c','detail-doc-c','synthetic','RECEIPT','CONFIRMED','now','exp_c');
        INSERT INTO expense_document_links(link_id,expense_id,document_id,relation_type,match_method,created_at)
          VALUES('link_detail_c','exp_c','doc_detail_c','PRIMARY_PURCHASE_DOCUMENT','MANUAL','now');`);
      const insert=sql.prepare(`INSERT INTO expense_document_items(item_id,document_id,expense_id,description,line_total_satang,created_at,updated_at)
        VALUES(?,'doc_detail_c','exp_c','synthetic C item',20,?,?)`);
      for(const [id,created] of successorDetailItems) insert.run(id,created,created);
    }
  }
  const extras=extraRoundMembers?[
    {id:'e1c2d333-3333-4333-8333-333333333333',expense:'exp_reconcile',state:'REVIEW'},
    {id:'e1c2d444-4444-4444-8444-444444444444',expense:'exp_not_started',state:'PENDING'},
  ]:[];
  for(const member of extras){
    sql.prepare(`INSERT INTO expense_events(expense_id,message_id,line_user_id,description,amount_satang,payment_key,source_wallet,category,
      transaction_date,status,created_at,version) VALUES(?,?,'synthetic',?,100,'transfer','SHOP_BANK','ingredients',
      date('now','+7 hours'),'CONFIRMED','now',1)`).run(member.expense,'msg_'+member.expense,member.expense);
    sql.prepare(`INSERT INTO sync_jobs(job_id,entity_type,entity_key,entity_version,trace_id,status,updated_at)
      VALUES(?,'EXPENSE',?,1,?,?,'now')`).run(member.id,member.expense,'trace_'+member.expense,member.state);
  }
  sql.prepare("INSERT INTO serial_pilot_rounds(round_id,selected_count,state,created_at) VALUES(?,?,'PREPARING','now')")
    .run(round,(successor?2:1)+extras.length);
  sql.prepare('INSERT INTO serial_pilot_round_items VALUES(?,0,?)').run(round,jobId);
  if(successor) sql.prepare('INSERT INTO serial_pilot_round_items VALUES(?,1,?)').run(round,successorJobId);
  for(const [index,member] of extras.entries()) sql.prepare('INSERT INTO serial_pilot_round_items VALUES(?,?,?)')
    .run(round,(successor?2:1)+index,member.id);
  sql.prepare("INSERT INTO serial_pilot_round_bindings VALUES(?,'book',?)").run(round,fingerprint);
  sql.prepare("INSERT INTO serial_pilot_release_round_scopes SELECT ?,'book',?,revision FROM stable_source_revision").run(round,fingerprint);
  sql.prepare("INSERT INTO serial_pilot_release_round_open_receipts VALUES(?,'book','a-job','origin-a',?,?)").run(round,preimage,worker);
  sql.prepare("UPDATE serial_pilot_rounds SET state='OPEN' WHERE round_id=?").run(round);
  const writer = sha(['MP348_RELEASE_B_WRITER_V1',email]);
  const month = sql.prepare("SELECT strftime('%Y-%m','now','+7 hours') AS month").get().month;
  sql.prepare(`INSERT INTO serial_pilot_release_b_writer_grants
    (grant_digest,round_id,spreadsheet_id,incident_fingerprint,origin_job_id,origin_claim_token,preimage_digest,source_revision,
      job_id,expense_id,source_version,trace_id,posting_month,worker_version,notice_sheet_id,notice_sheet_name,daily_sheet_id,daily_sheet_name,
      raw_sheet_id,raw_sheet_name,detail_sheet_id,detail_sheet_name,writer_digest,external_fence_digest,provider_proof_digest,
      notice_style_digest,approved_at,expires_at)
    SELECT ?,?,'book',?,'a-job','origin-a',?,revision,?,'exp_b',1,?,?,?,1,'${legacy}',2,'draft',3,'raw_new',4,'detail_new',?,?,?,?,
      strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 minute'),strftime('%Y-%m-%dT%H:%M:%fZ','now','+5 minutes') FROM stable_source_revision`)
    .run(grant,round,fingerprint,preimage,jobId,job.traceId,month,worker,writer,fence,proof,style);
  sql.prepare(`INSERT INTO serial_pilot_release_b_reservations
    (round_id,spreadsheet_id,incident_fingerprint,origin_job_id,origin_claim_token,origin_notice_stamp,origin_notice_identity,
     preimage_digest,source_revision,ordinal,job_id,expense_id,source_version,trace_id,posting_month,worker_version,
     daily_sheet_id,raw_sheet_id,detail_sheet_id,notice_sheet_id,writer_digest,owner_grant_digest,provider_proof_digest,
     notice_style_digest,claim_token,epoch_id,audit_id,reserved_at)
    SELECT round_id,spreadsheet_id,incident_fingerprint,origin_job_id,origin_claim_token,?,?,
     preimage_digest,source_revision,0,job_id,expense_id,source_version,trace_id,posting_month,worker_version,
     daily_sheet_id,raw_sheet_id,detail_sheet_id,notice_sheet_id,writer_digest,grant_digest,provider_proof_digest,
     notice_style_digest,?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now') FROM serial_pilot_release_b_writer_grants`)
    .run(stamp,identity,claim,epoch,'issue348:release-b:'+round);
  return {...h,originDaily};
}

export { round, worker, claim, jobId, successorJobId, epoch, email, stamp, identity, source, job };

export async function workerdFixture(t,sql) {
  const { Miniflare } = await import('miniflare');
  const { mkdtempSync,readdirSync,copyFileSync,rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(),'release-b-adopt-d1-')), snapshot=join(dir,'fixture.sqlite');
  sql.exec(`VACUUM INTO '${snapshot.replaceAll("'","''")}'`);
  const options={modules:true,compatibilityDate:'2026-07-20',d1Databases:{DB:'release-b-adopt'},d1Persist:dir,
    script:'export default {async fetch(_r,e){await e.DB.prepare("SELECT 1").first();return new Response("ok")}}'};
  let mf=new Miniflare(options);
  t.after(async()=>{await mf.dispose();rmSync(dir,{recursive:true,force:true});});
  await mf.dispatchFetch('http://local/');
  await mf.dispose();
  const folder=join(dir,'miniflare-D1DatabaseObject'),file=readdirSync(folder).find(name=>name.endsWith('.sqlite'));
  for(const extension of ['-wal','-shm'])rmSync(join(folder,file+extension),{force:true});
  copyFileSync(snapshot,join(folder,file));
  mf=new Miniflare(options);
  return mf.getD1Database('DB');
}
