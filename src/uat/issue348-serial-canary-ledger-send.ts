import {serialUatDigest,serialUatNamespace} from '../../scripts/issue348-serial-uat-plan.mjs';
import {writeCarrierLedgerUnderClaim} from '../sheets/atomic-expense-ledger-writer';
import {ReviewRequestBudget} from '../sheets/review-request-budget';
import {stableNoticeStyleFingerprint} from '../sheets/stable-edit-notice';
import {readStableExpenseSource} from '../sheets/stable-expense-source';
import {stableFaultReason} from '../sheets/stable-fault';
import type {SheetsSyncJob} from '../types';
import type {UatCanaryCutoverContext} from './issue348-serial-canary-daily';
import {canaryNextQuery} from './issue348-serial-canary-next';
import {canaryProjectionPauseIntegrity,type UatCanaryProjectionEnv} from './issue348-serial-canary-projection';
import {parseUatCutoverTabs,uatWorkbookCutoverEnv} from './issue348-serial-cutover-config';

export interface UatCanaryLedgerSendEnv extends UatCanaryProjectionEnv {
  ISSUE348_UAT_CANARY_PROJECTION_SEND_ENABLED?:string;
}

const sha=/^[a-f0-9]{64}$/;
const unavailable={status:409,body:{error:'CANARY_PROJECTION_SEND_NOT_READY'}};
const unknown={status:503,body:{error:'CANARY_PROJECTION_SEND_UNVERIFIED'}};
const integrity=`(SELECT count(*) FROM sqlite_schema WHERE type='trigger' AND tbl_name='issue348_uat_canary_projection_sends'
  AND name IN ('issue348_uat_canary_projection_send_insert','issue348_uat_canary_projection_send_no_update',
    'issue348_uat_canary_projection_send_no_delete'))=3 AND ${canaryProjectionPauseIntegrity}`;
const requireChange="SELECT CASE WHEN changes()=1 THEN 1 ELSE json_extract('invalid','$') END AS ok";

export function canaryLedgerReceipt(context:UatCanaryCutoverContext,projection:'EXPENSE_RAW'|'DETAIL',preimage:string){
  const {book,claim,version,binding,proof}=context;
  const scopeArgs=[book,claim,projection,version,preimage,binding,proof];
  const operationScope=`SELECT p.*,e.spreadsheet_id,j.entity_key,j.trace_id,c.item_id,g.expires_at,
     CASE p.projection WHEN 'EXPENSE_RAW' THEN d.raw_sheet_id ELSE d.detail_sheet_id END AS sheet_id,
     CASE p.projection WHEN 'EXPENSE_RAW' THEN d.raw_sheet_name ELSE d.detail_sheet_name END AS sheet_name
    FROM issue348_uat_canary_projection_pauses p
    JOIN issue348_uat_canary_projection_grants g ON g.claim_token=p.claim_token AND g.job_id=p.job_id
      AND g.projection=p.projection AND g.worker_version=p.worker_version AND g.isolation_sha256=p.isolation_sha256
    JOIN stable_recovery_epochs e ON e.epoch_id=p.epoch_id AND e.spreadsheet_id=? AND e.target_type='EXPENSE' AND e.target_version=1
    JOIN continuous_daily_cutovers d ON d.spreadsheet_id=e.spreadsheet_id AND d.state='ACTIVE' AND d.claim_token=p.claim_token
    JOIN sync_jobs j ON j.job_id=p.job_id AND j.entity_type=e.target_type AND j.entity_key=e.target_key AND j.entity_version=e.target_version
    JOIN continuous_canary_operator c ON c.spreadsheet_id=e.spreadsheet_id AND c.expense_id=j.entity_key AND c.trace_id=j.trace_id
    WHERE p.claim_token=? AND p.projection=? AND p.worker_version=? AND p.daily_preimage_sha256=? AND p.prepared_at IS NOT NULL
      AND g.binding_sha256=? AND g.proof_sha256=? AND ${integrity}`;
  const receiptSql=`WITH active AS (${operationScope})
      SELECT a.operation_token,i.preimage_digest FROM active a
        JOIN issue348_uat_canary_projection_sends s ON s.operation_token=a.operation_token
        LEFT JOIN stable_projection_writes w ON w.spreadsheet_id=a.spreadsheet_id AND w.entity_type='EXPENSE' AND w.source_version=1
          AND w.operation_token=a.operation_token AND w.projection=a.projection AND w.sheet_id=a.sheet_id AND w.sheet_name=a.sheet_name
          AND w.source_digest=a.source_digest AND w.state='VERIFIED'
          AND w.entity_id=CASE a.projection WHEN 'EXPENSE_RAW' THEN a.entity_key ELSE a.entity_key||'|'||a.item_id END
        LEFT JOIN continuous_ledger_write_evidence l ON l.spreadsheet_id=w.spreadsheet_id AND l.entity_id=w.entity_id AND l.projection=w.projection
          AND l.sheet_id=w.sheet_id AND l.sheet_name=w.sheet_name AND l.source_version=w.source_version
          AND l.operation_token=w.operation_token AND l.operation_kind='CONFIRM'
        LEFT JOIN stable_expense_projection_preimages i ON i.spreadsheet_id=w.spreadsheet_id AND i.entity_type=w.entity_type
          AND i.entity_id=w.entity_id AND i.projection=w.projection AND i.source_version=w.source_version
          AND i.source_digest=w.source_digest AND i.sheet_id=w.sheet_id AND i.sheet_name=w.sheet_name AND l.marker IS NOT NULL`;
  return {scopeArgs,operationScope,receiptSql};
}

export async function controlUatCanaryLedgerSend(readOnly:boolean,env:UatCanaryLedgerSendEnv,context:UatCanaryCutoverContext,
  projection:string|null,preimage:string|null){
  if((projection!=='EXPENSE_RAW'&&projection!=='DETAIL')||!preimage||!sha.test(preimage))
    return {status:400,body:{error:'CANARY_PROJECTION_SEND_INPUT_INVALID'}};
  const {db,book,proof,version,stable,readySql,readyArgs}=context;
  const attempt=projection==='EXPENSE_RAW'?1:2;
  const observed=(projectionPreimageDigest:string|null)=>({status:200,body:{
    state:projectionPreimageDigest?'VERIFIED':'IN_FLIGHT',projection,preimageDigest:preimage,proofSha256:proof,workerVersion:version,
    ...(projectionPreimageDigest?{projectionPreimageDigest}:{}),
  }});
  const cutover=()=>db.prepare(readySql).bind(...readyArgs);
  const guard=(sql:string,args:unknown[])=>db.prepare(`SELECT CASE WHEN EXISTS(${sql}) THEN 1 ELSE json_extract('invalid','$') END AS ok`)
    .bind(...args);
  const {scopeArgs,operationScope,receiptSql}=canaryLedgerReceipt(context,projection,preimage);
  const read=async()=>{
    if(!stable())return null;
    const receipt=db.prepare(receiptSql).bind(...scopeArgs);
    const [released,retained]=await db.batch<{preimage_digest:string|null}>([cutover(),receipt]);
    const row=retained?.results?.[0];
    return released?.success===true&&released.results?.length===1&&retained?.success===true&&retained.results?.length===1&&row&&
      (row.preimage_digest===null||sha.test(row.preimage_digest))&&stable()?row:null;
  };
  const prior=await read();
  if(prior)return observed(prior.preimage_digest);
  if(readOnly)return unknown;

  const writer=env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL,key=env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64,tabs=env.ISSUE348_UAT_CUTOVER_TABS;
  const ids=parseUatCutoverTabs(tabs);
  const valid=()=>stable()&&env.ISSUE348_UAT_CANARY_PROJECTION_SEND_ENABLED==='true'&&env.ISSUE348_UAT_CUTOVER_TABS===tabs&&
    env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL===writer&&env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64===key;
  if(!ids||!writer||!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(writer)||!key||!valid())return unavailable;
  const writerHash=await serialUatDigest([serialUatNamespace,'canary-projection-writer',writer]);
  const live=`WITH active AS (${operationScope})
    SELECT a.* FROM active a
      JOIN issue348_uat_canary_projection_grants g ON g.claim_token=a.claim_token AND g.job_id=a.job_id
        AND g.projection=a.projection AND g.worker_version=a.worker_version AND g.isolation_sha256=a.isolation_sha256
      JOIN stable_workbook_claims c ON c.spreadsheet_id=a.spreadsheet_id AND c.operation_token=a.operation_token AND c.state='HELD'
        AND c.notice_stamp=a.notice_stamp AND c.notice_identity=a.notice_identity
      JOIN stable_recovery_operations o ON o.epoch_id=a.epoch_id AND o.operation_token=c.operation_token AND o.state='ADMITTED'
    WHERE g.writer_sha256=? AND g.revoked_at IS NULL AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')`;
  const liveArgs=[...scopeArgs,writerHash];
  type Target={operation_token:string;lease_token:string;epoch_id:string;entity_key:string;trace_id:string;item_id:string;
    job_id:string;notice_stamp:string;notice_identity:string;expires_at:string;source_digest:string;source_revision:number};
  const [released,targets]=await db.batch<Target>([cutover(),db.prepare(live).bind(...liveArgs)]);
  const target=released?.success===true&&released.results?.length===1&&targets?.success===true&&targets.results?.length===1?targets.results[0]:null;
  if(!target||!valid())return unavailable;
  const expiry=Date.parse(target.expires_at);
  if(!Number.isFinite(expiry)||Date.now()>=expiry)return unavailable;
  const operation=target.operation_token,lease=target.lease_token;
  const selected=`SELECT 1 FROM (${live}) WHERE operation_token=? AND lease_token=? AND expires_at=?`;
  const selectedArgs=[...liveArgs,operation,lease,target.expires_at];
  const prefix=canaryNextQuery(context,ids,preimage,{lease,operation,ledger:projection,sourceDigest:target.source_digest});
  const evidence=`SELECT 1 FROM (${prefix.sql}) WHERE job_id=? AND epoch_id=? AND attempt_count=?
    AND source_revision=? AND source_digest=?`;
  const evidenceArgs=[...prefix.args,target.job_id,target.epoch_id,attempt,target.source_revision,target.source_digest];
  const sent="EXISTS(SELECT 1 FROM issue348_uat_canary_projection_sends WHERE operation_token=?)";
  const scopeGuard=(started:boolean)=>guard(`${selected} AND ${started?'':'NOT '}${sent}`,[...selectedArgs,operation]);
  const authorityGuards=(started:boolean)=>[guard(readySql,readyArgs),guard(evidence,evidenceArgs),scopeGuard(started)];
  const authorize=async()=>{
    if(!valid()||Date.now()>=expiry)return false;
    const checks=await db.batch([cutover(),db.prepare(evidence).bind(...evidenceArgs),
      db.prepare(`${selected} AND ${sent}`).bind(...selectedArgs,operation)]);
    return checks.length===3&&checks.every(value=>value.success===true&&value.results?.length===1)&&valid();
  };
  try{
    const reserve=db.prepare(`INSERT INTO issue348_uat_canary_projection_sends (operation_token,started_at)
      VALUES (?,strftime('%Y-%m-%dT%H:%M:%fZ','now'))`).bind(operation);
    const result=await db.batch([...authorityGuards(false),reserve,db.prepare(requireChange)]);
    if(result.length!==5||result.some(value=>value.success!==true)||!valid())return unknown;
  }catch{
    const existing=await read();
    return existing?observed(existing.preimage_digest):unknown;
  }

  const sheets=Object.assign(uatWorkbookCutoverEnv(db,book,writer,key,ids),{
    SHEETS_SYNC_ENABLED:'true',CONTINUOUS_DAILY_ENABLED:'true',STABLE_CANCELLATION_PREIMAGE_ENABLED:'true',
    SERIAL_JOB_PROVENANCE_ENABLED:'true',EXPENSE_OUTBOX_SOURCE_GUARD_ENABLED:'true',STABLE_REDRIVE_HOLD_ENABLED:'true',
  });
  const job:SheetsSyncJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:target.entity_key,entityVersion:1,traceId:target.trace_id};
  const budget=new ReviewRequestBudget(48,'invocation');
  const paused=async()=>!!await stableNoticeStyleFingerprint(sheets,target.notice_identity,'พักแก้ไฟล์',
    target.notice_stamp,budget,true,ids.legacyDailyId,authorize);
  const holdUnsettled=async(error:unknown)=>{
    if(!stable())return;
    const incomplete=`NOT EXISTS(SELECT 1 FROM (${receiptSql}) WHERE preimage_digest IS NOT NULL)`;
    const result=await db.batch([
      db.prepare(`UPDATE stable_workbook_claims SET state='REVIEW',phase='OPERATION',review_reason=?,
        updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE spreadsheet_id=? AND operation_token=? AND state='HELD'
        AND EXISTS(SELECT 1 FROM sync_jobs WHERE job_id=? AND status='PROCESSING' AND lease_token=?)
        AND ${incomplete}`).bind(stableFaultReason(error),book,operation,target.job_id,lease,...scopeArgs),
      db.prepare(`UPDATE sync_jobs SET status='REVIEW',lease_token=NULL,lease_until=NULL,next_attempt_at=NULL,last_error='STABLE_SYNC_REVIEW',
        updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE job_id=? AND status='PROCESSING' AND lease_token=?
        AND changes()=1 AND EXISTS(SELECT 1 FROM stable_workbook_claims WHERE spreadsheet_id=? AND operation_token=? AND state='REVIEW')
        AND ${incomplete}`).bind(target.job_id,lease,book,operation,...scopeArgs),
    ]);
    if(result.length!==2||result.some(value=>value.success!==true)||
      result[0]!.meta?.changes!==result[1]!.meta?.changes)throw Error('CANARY_PROJECTION_HOLD_UNVERIFIED');
  };
  try{
    const source=await readStableExpenseSource(sheets,job,lease,operation);
    if(!source||source.digest!==target.source_digest||source.revision!==target.source_revision)throw Error('CANARY_LEDGER_SOURCE_UNVERIFIED');
    await writeCarrierLedgerUnderClaim(sheets,job,lease,operation,source,projection,projection==='DETAIL'?target.item_id:undefined,
      undefined,budget,{authorize,authorizeRead:authorize,paused,guards:()=>authorityGuards(true)});
  }catch(error){
    await holdUnsettled(error).catch(()=>undefined);
    const current=await read().catch(()=>null);
    return current?observed(current.preimage_digest):unknown;
  }
  const verified=await read();
  return verified?observed(verified.preimage_digest):unknown;
}
