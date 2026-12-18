import {serialUatDigest,serialUatNamespace} from '../../scripts/issue348-serial-uat-plan.mjs';
import {pilotUuid} from '../admin/serial-pilot-identity';
import {ReviewRequestBudget} from '../sheets/review-request-budget';
import {holdStableSyncJob} from '../sheets/stable-phase1-dispatch';
import {UAT_PAUSE_PREPARED,withStableWorkbookClaim} from '../sheets/stable-workbook-claim';
import {claimSheetSyncJob} from '../sheets/sync';
import type {SheetsSyncJob} from '../types';
import {parseUatCutoverTabs,uatWorkbookCutoverEnv,type UatCutoverEnv} from './issue348-serial-cutover-config';

export interface UatCanaryDailyEnv extends UatCutoverEnv {
  ISSUE348_UAT_CANARY_DAILY_ENABLED?: string;
}
export type UatCanaryCutoverContext={db:D1Database;book:string;binding:string;claim:string;proof:string;version:string;
  stable:()=>boolean;readySql:string;readyArgs:string[]};
const unavailable={status:409,body:{error:'CANARY_DAILY_NOT_READY'}};
const unknown={status:503,body:{error:'CANARY_DAILY_UNVERIFIED'}};
export const canaryDailyPauseIntegrity=`(SELECT count(*) FROM sqlite_master WHERE type='trigger' AND (
  (tbl_name='issue348_uat_canary_daily_grants' AND name IN ('issue348_uat_canary_daily_grant_insert',
    'issue348_uat_canary_daily_grant_revoke','issue348_uat_canary_daily_grant_no_delete')) OR
  (tbl_name='issue348_uat_canary_daily_pauses' AND name IN ('issue348_uat_canary_daily_pause_insert',
    'issue348_uat_canary_daily_pause_confirm','issue348_uat_canary_daily_pause_no_delete'))))=6`;
const requireChange="SELECT CASE WHEN changes()=1 THEN 1 ELSE json_extract('invalid','$') END AS ok";

export async function controlUatCanaryDaily(readOnly:boolean,env:UatCanaryDailyEnv,context:UatCanaryCutoverContext){
  const {db,book,binding,claim,proof,version,stable,readySql,readyArgs}=context;
  const paused={status:200,body:{state:'PAUSED',proofSha256:proof,workerVersion:version}};
  const confirmed=`FROM continuous_canary_operator c JOIN expense_events s ON s.expense_id=c.expense_id
      AND s.status='CONFIRMED' AND s.version=1 AND s.trace_id=c.trace_id AND s.line_user_id=c.line_user_id
      AND s.serial_source_namespace IS NULL AND s.transaction_date=c.transaction_date
      AND s.description='[SYSTEM TEST] Synthetic expense - cancel after verification' AND s.amount_satang=100
      AND s.category='ingredients' AND s.source_wallet='SHOP_BANK' AND s.payment_key='transfer'
    JOIN continuous_canary_confirm_attempts a ON a.spreadsheet_id=c.spreadsheet_id AND a.expense_id=s.expense_id
      AND a.document_id=c.document_id AND a.state='CONFIRMED'
    JOIN sync_jobs j ON j.entity_type='EXPENSE' AND j.entity_key=s.expense_id AND j.trace_id=c.trace_id AND j.entity_version=1
      AND j.serial_provenance_version=0 AND j.serial_lease_generation=0
    JOIN stable_recovery_epochs e ON e.spreadsheet_id=c.spreadsheet_id AND e.target_type=j.entity_type
      AND e.target_key=j.entity_key AND e.target_version=j.entity_version AND e.state='ARMED'`;
  const target="c.spreadsheet_id=? AND c.state='ARMED_CONFIRM'";
  const released=()=>db.prepare(readySql).bind(...readyArgs);
  // Keep the full cutover proof and the canary check in separate statements of
  // the same D1 batch. Nesting the full report proof exceeds SQLite's depth.
  const releaseGuard=()=>db.prepare(`SELECT CASE WHEN EXISTS(${readySql}) THEN 1 ELSE json_extract('invalid','$') END AS ok`)
    .bind(...readyArgs);
  const receipt=()=>db.prepare(`SELECT 1 AS ok ${confirmed}
    JOIN issue348_uat_canary_daily_pauses p ON p.claim_token=? AND p.job_id=j.job_id AND p.epoch_id=e.epoch_id
      AND p.prepared_at IS NOT NULL
    JOIN issue348_uat_canary_daily_grants g ON g.claim_token=p.claim_token AND g.job_id=p.job_id
      AND g.worker_version=p.worker_version AND g.isolation_sha256=p.isolation_sha256 AND g.binding_sha256=? AND g.proof_sha256=?
    JOIN stable_workbook_claims w ON w.spreadsheet_id=c.spreadsheet_id AND w.operation_token=p.operation_token AND w.state='HELD'
      AND w.notice_stamp=p.notice_stamp AND w.notice_identity=p.notice_identity
    JOIN stable_recovery_operations o ON o.operation_token=p.operation_token AND o.epoch_id=p.epoch_id AND o.state='ADMITTED'
    WHERE ${target} AND ${canaryDailyPauseIntegrity} AND j.status='PROCESSING' AND j.attempt_count=1 AND j.lease_token=p.lease_token
      AND j.lease_until>strftime('%Y-%m-%dT%H:%M:%fZ','now')`).bind(claim,binding,proof,book);
  const observe=async()=>{
    if(!stable())return false;
    const [cutover,saved]=await db.batch<{ok:number}>([released(),receipt()]);
    return cutover?.success===true&&cutover.results?.length===1&&saved?.success===true&&saved.results?.length===1&&stable();
  };
  if(readOnly)return await observe()?paused:unknown;

  const writer=env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL,key=env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64,tabs=env.ISSUE348_UAT_CUTOVER_TABS;
  const ids=parseUatCutoverTabs(tabs);
  const valid=()=>stable()&&env.ISSUE348_UAT_CANARY_DAILY_ENABLED==='true'&&env.ISSUE348_UAT_CUTOVER_TABS===tabs&&
    env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL===writer&&env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64===key;
  if(!ids||!writer||!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(writer)||!key||!valid())return unavailable;
  const writerHash=await serialUatDigest([serialUatNamespace,'canary-daily-writer',writer]);
  const live=`SELECT g.job_id,e.epoch_id,c.expense_id,c.trace_id,g.isolation_sha256,g.expires_at ${confirmed}
    JOIN continuous_daily_cutovers d ON d.spreadsheet_id=c.spreadsheet_id AND d.state='ACTIVE' AND d.claim_token=?
      AND d.legacy_sheet_id=? AND d.continuous_sheet_id=? AND d.raw_sheet_id=? AND d.detail_sheet_id=?
    JOIN issue348_uat_canary_daily_grants g ON g.claim_token=d.claim_token AND g.job_id=j.job_id
    WHERE ${target} AND g.worker_version=? AND g.binding_sha256=? AND g.proof_sha256=? AND g.writer_sha256=?
      AND g.revoked_at IS NULL AND strftime('%Y-%m-%dT%H:%M:%fZ','now')<g.expires_at AND ${canaryDailyPauseIntegrity}
      AND NOT EXISTS(SELECT 1 FROM serial_pilot_rounds)
      AND NOT EXISTS(SELECT 1 FROM expense_events other WHERE other.expense_id<>c.expense_id)
      AND NOT EXISTS(SELECT 1 FROM sync_jobs other WHERE other.job_id<>j.job_id)
      AND NOT EXISTS(SELECT 1 FROM stable_projection_writes p WHERE p.spreadsheet_id=c.spreadsheet_id)
      AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes p WHERE p.spreadsheet_id=c.spreadsheet_id)`;
  const args=[claim,ids.legacyDailyId,ids.dailyId,ids.rawId,ids.detailId,book,version,binding,proof,writerHash];
  const [cutover,grants]=await db.batch<{
    job_id:string;epoch_id:string;expense_id:string;trace_id:string;isolation_sha256:string;expires_at:string;
  }>([released(),db.prepare(live).bind(...args)]);
  const grant=cutover?.success&&cutover.results?.length===1&&grants?.success&&grants.results?.length===1?grants.results[0]:null;
  if(!grant||!valid()||!grant.job_id.startsWith('sync_')||!pilotUuid.test(grant.job_id.slice(5)))return unavailable;
  const selected=`WITH active AS (${live}) SELECT 1 FROM active WHERE (SELECT count(*) FROM active)=1
    AND job_id=? AND epoch_id=? AND isolation_sha256=? AND expires_at=?`;
  const granted=[...args,grant.job_id,grant.epoch_id,grant.isolation_sha256,grant.expires_at];
  if(await observe())return valid()?paused:unknown;
  const operation=crypto.randomUUID(),reservation=db.prepare(`INSERT INTO issue348_uat_canary_daily_pauses
    (claim_token,job_id,epoch_id,worker_version,isolation_sha256,operation_token,created_at)
    SELECT ?,?,?,?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE EXISTS(${selected})
      AND NOT EXISTS(SELECT 1 FROM issue348_uat_canary_daily_pauses)
      AND NOT EXISTS(SELECT 1 FROM stable_workbook_claims)
      AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations WHERE state='ADMITTED')`)
    .bind(claim,grant.job_id,grant.epoch_id,version,grant.isolation_sha256,operation,...granted);
  const [checked,reserve]=await db.batch([releaseGuard(),reservation]);
  if(checked?.success!==true||reserve?.success!==true||reserve.meta?.changes!==1||!valid())return unknown;

  const sheets=Object.assign(uatWorkbookCutoverEnv(db,book,writer,key,ids),{
    SHEETS_SYNC_ENABLED:'true',CONTINUOUS_DAILY_ENABLED:'true',STABLE_CANCELLATION_PREIMAGE_ENABLED:'true',
    SERIAL_JOB_PROVENANCE_ENABLED:'true',EXPENSE_OUTBOX_SOURCE_GUARD_ENABLED:'true',STABLE_REDRIVE_HOLD_ENABLED:'true',
  });
  const job:SheetsSyncJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:grant.expense_id,entityVersion:1,traceId:grant.trace_id};
  const lease=await claimSheetSyncJob(sheets,job);
  if(!lease||!valid())return unknown;
  const owns=`SELECT 1 AS ok WHERE EXISTS(${selected})
    AND EXISTS(SELECT 1 FROM issue348_uat_canary_daily_pauses p JOIN sync_jobs j ON j.job_id=p.job_id
      WHERE p.claim_token=? AND p.operation_token=? AND p.epoch_id=? AND p.worker_version=?
        AND j.status='PROCESSING' AND j.attempt_count=1 AND j.lease_token=?
        AND j.lease_until>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    AND NOT EXISTS(SELECT 1 FROM stable_workbook_claims w WHERE w.spreadsheet_id<>? OR w.operation_token<>? OR w.state<>'HELD')`;
  const ownsArgs=[...granted,claim,operation,grant.epoch_id,version,lease,book,operation];
  const authorize=async()=>{
    if(!valid())return false;
    const [cutover,owned]=await db.batch<{ok:number}>([released(),db.prepare(owns).bind(...ownsArgs)]);
    return cutover?.success===true&&cutover.results?.length===1&&owned?.success===true&&owned.results?.[0]?.ok===1&&valid();
  };
  const guard=()=>db.prepare(`SELECT CASE WHEN EXISTS(${owns}) THEN 1 ELSE json_extract('invalid','$') END AS ok`).bind(...ownsArgs);
  try{
    await withStableWorkbookClaim(sheets,async token=>{
      const prepared=db.prepare(`UPDATE issue348_uat_canary_daily_pauses AS p SET
        prepared_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),lease_token=?,
        (notice_stamp,notice_identity)=(SELECT notice_stamp,notice_identity FROM stable_workbook_claims w
          WHERE w.spreadsheet_id=? AND w.operation_token=p.operation_token AND w.state='HELD')
        WHERE p.operation_token=? AND p.prepared_at IS NULL`).bind(lease,book,token);
      const result=await db.batch([releaseGuard(),guard(),prepared,db.prepare(requireChange)]);
      if(result.length!==4||result.some(row=>!row.success))throw Error('CANARY_DAILY_PAUSE_UNVERIFIED');
      return UAT_PAUSE_PREPARED;
    },job,undefined,new ReviewRequestBudget(48,'invocation'),{job,lease},undefined,
      {operationToken:operation,admitGuards:[releaseGuard(),guard()],notice:{sheetId:ids.legacyDailyId,authorize}});
  }catch{
    await holdStableSyncJob(sheets,job,lease,'STABLE_SYNC_REVIEW');
    return unknown;
  }
  return valid()&&await observe()?paused:unknown;
}
