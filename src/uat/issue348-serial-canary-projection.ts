import {serialUatDigest,serialUatNamespace} from '../../scripts/issue348-serial-uat-plan.mjs';
import {SHEET_SYNC_LEASE_MS} from '../sheets/sync';
import {STABLE_SHEETS_ADMISSION_GAP_MS} from '../sheets/stable-sheet-pacing';
import {ReviewRequestBudget} from '../sheets/review-request-budget';
import {UAT_PAUSE_PREPARED,withStableWorkbookClaim} from '../sheets/stable-workbook-claim';
import type {SheetsSyncJob} from '../types';
import type {UatCanaryCutoverContext,UatCanaryDailyEnv} from './issue348-serial-canary-daily';
import {canaryNextProjections,canaryNextQuery,type CanaryNextProjection,type CanaryNextRow} from './issue348-serial-canary-next';
import {parseUatCutoverTabs,uatWorkbookCutoverEnv} from './issue348-serial-cutover-config';

export interface UatCanaryProjectionEnv extends UatCanaryDailyEnv {
  ISSUE348_UAT_CANARY_PROJECTION_PAUSE_ENABLED?:string;
}

const sha=/^[a-f0-9]{64}$/;
const unavailable={status:409,body:{error:'CANARY_PROJECTION_PAUSE_NOT_READY'}};
const unknown={status:503,body:{error:'CANARY_PROJECTION_PAUSE_UNVERIFIED'}};
export const canaryProjectionPauseIntegrity=`(SELECT count(*) FROM sqlite_schema WHERE type='trigger'
    AND name IN ('issue348_uat_canary_projection_grant_insert','issue348_uat_canary_projection_grant_revoke',
      'issue348_uat_canary_projection_grant_no_delete','issue348_uat_canary_projection_pause_insert',
      'issue348_uat_canary_projection_pause_confirm','issue348_uat_canary_projection_pause_no_delete'))=6`;
const requireChange="SELECT CASE WHEN changes()=1 THEN 1 ELSE json_extract('invalid','$') END AS ok";

export async function controlUatCanaryProjectionPause(readOnly:boolean,env:UatCanaryProjectionEnv,context:UatCanaryCutoverContext,
  projection:string|null,preimage:string|null){
  const index=canaryNextProjections.indexOf(projection as CanaryNextProjection);
  if(index<0||!preimage||!sha.test(preimage))return {status:400,body:{error:'CANARY_PROJECTION_PAUSE_INPUT_INVALID'}};
  const {db,book,binding,claim,proof,version,stable,readySql,readyArgs}=context;
  const observed=(state:'PAUSED'|'IN_FLIGHT')=>({status:200,body:{state,projection,preimageDigest:preimage,proofSha256:proof,workerVersion:version}});
  const cutover=()=>db.prepare(readySql).bind(...readyArgs);
  const cutoverGuard=()=>db.prepare(`SELECT CASE WHEN EXISTS(${readySql}) THEN 1 ELSE json_extract('invalid','$') END AS ok`)
    .bind(...readyArgs);
  const scope=[claim,projection,version,preimage,binding,proof];
  const bound=`FROM issue348_uat_canary_projection_pauses p
    JOIN issue348_uat_canary_projection_grants g ON g.claim_token=p.claim_token AND g.job_id=p.job_id
      AND g.projection=p.projection AND g.worker_version=p.worker_version AND g.isolation_sha256=p.isolation_sha256
    JOIN stable_recovery_epochs e ON e.epoch_id=p.epoch_id AND e.spreadsheet_id=? AND e.target_type='EXPENSE' AND e.target_version=1
    JOIN sync_jobs j ON j.job_id=p.job_id AND j.entity_type=e.target_type AND j.entity_key=e.target_key AND j.entity_version=e.target_version`;
  const pinned=`p.claim_token=? AND p.projection=? AND p.worker_version=? AND p.daily_preimage_sha256=?
    AND g.binding_sha256=? AND g.proof_sha256=? AND ${canaryProjectionPauseIntegrity}`;
  const observe=async()=>{
    if(!stable())return null;
    const receipt=db.prepare(`SELECT CASE WHEN p.prepared_at IS NOT NULL AND e.state='ARMED'
        AND j.status='PROCESSING' AND j.lease_token=p.lease_token AND j.lease_until>strftime('%Y-%m-%dT%H:%M:%fZ','now')
        AND EXISTS(SELECT 1 FROM stable_workbook_claims w JOIN stable_recovery_operations o ON o.operation_token=w.operation_token
          WHERE w.spreadsheet_id=e.spreadsheet_id AND w.operation_token=p.operation_token AND w.state='HELD'
            AND w.notice_stamp=p.notice_stamp AND w.notice_identity=p.notice_identity AND o.epoch_id=e.epoch_id AND o.state='ADMITTED')
      THEN 'PAUSED' ELSE 'IN_FLIGHT' END AS state ${bound} WHERE ${pinned}`).bind(book,...scope);
    const [released,saved]=await db.batch<{state:'PAUSED'|'IN_FLIGHT'}>([cutover(),receipt]);
    return released?.success===true&&released.results?.length===1&&saved?.success===true&&saved.results?.length===1&&stable()
      ?saved.results[0]!.state:null;
  };
  const previous=await observe();
  if(previous)return observed(previous);
  if(readOnly)return unknown;
  const writer=env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL,key=env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64,tabs=env.ISSUE348_UAT_CUTOVER_TABS;
  const ids=parseUatCutoverTabs(tabs);
  const valid=()=>stable()&&env.ISSUE348_UAT_CANARY_PROJECTION_PAUSE_ENABLED==='true'&&env.ISSUE348_UAT_CUTOVER_TABS===tabs&&
    env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL===writer&&env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64===key;
  if(!ids||!writer||!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(writer)||!key||!valid())return unavailable;
  const writerHash=await serialUatDigest([serialUatNamespace,'canary-projection-writer',writer]);
  const {sql,args}=canaryNextQuery(context,ids,preimage);
  const candidates=`WITH pending AS (${sql})
    SELECT p.*,g.isolation_sha256,g.expires_at FROM pending p
    JOIN issue348_uat_canary_projection_grants g ON g.job_id=p.job_id
    WHERE (SELECT count(*) FROM pending)=1 AND p.attempt_count=? AND p.last_admission_ms BETWEEN 1 AND ?
      AND g.claim_token=? AND g.projection=? AND g.worker_version=? AND g.binding_sha256=? AND g.proof_sha256=?
      AND g.writer_sha256=? AND g.revoked_at IS NULL AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now') AND ${canaryProjectionPauseIntegrity}`;
  const attempt=index+1,now=Date.now();
  const scoped=[...args,attempt,now-STABLE_SHEETS_ADMISSION_GAP_MS,claim,projection,version,binding,proof,writerHash];
  type Grant=CanaryNextRow&{isolation_sha256:string;expires_at:string};
  const [released,grants]=await db.batch<Grant>([cutover(),db.prepare(candidates).bind(...scoped)]);
  const grant=released?.success===true&&released.results?.length===1&&grants?.success===true&&grants.results?.length===1
    ?grants.results[0]:null;
  if(!grant||!valid()||!/^canary_epoch_[a-f0-9]{32}$/.test(grant.epoch_id)||!sha.test(grant.source_digest)||!Number.isSafeInteger(grant.source_revision))return unavailable;

  const operation=crypto.randomUUID(),lease=crypto.randomUUID();
  const reserve=db.prepare(`WITH candidates AS (${candidates})
    INSERT INTO issue348_uat_canary_projection_pauses
      (claim_token,job_id,projection,worker_version,isolation_sha256,operation_token,epoch_id,lease_token,daily_preimage_sha256,source_digest,source_revision,created_at)
    SELECT ?,job_id,?,?,isolation_sha256,?,epoch_id,?,?,source_digest,source_revision,strftime('%Y-%m-%dT%H:%M:%fZ','now')
    FROM candidates
    WHERE (SELECT count(*) FROM candidates)=1 AND job_id=? AND entity_key=? AND epoch_id=? AND isolation_sha256=?
      AND expires_at=? AND source_digest=? AND source_revision=?
      AND NOT EXISTS(SELECT 1 FROM issue348_uat_canary_projection_pauses WHERE claim_token=? AND projection=?)`)
    .bind(...scoped,claim,projection,version,operation,lease,preimage,grant.job_id,grant.entity_key,grant.epoch_id,grant.isolation_sha256,
      grant.expires_at,grant.source_digest,grant.source_revision,claim,projection);
  const leaseJob=db.prepare(`UPDATE sync_jobs SET status='PROCESSING',attempt_count=attempt_count+1,last_error=NULL,
      updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),next_attempt_at=NULL,lease_until=?,lease_token=?
    WHERE job_id=? AND status='PENDING' AND last_error='STABLE_STAGE_CONTINUE' AND attempt_count=?
      AND lease_until IS NULL AND lease_token IS NULL`)
    .bind(new Date(now+SHEET_SYNC_LEASE_MS).toISOString(),lease,grant.job_id,attempt);
  try{
    const result=await db.batch([cutoverGuard(),reserve,db.prepare(requireChange),leaseJob,db.prepare(requireChange)]);
    if(result.length!==5||result.some(row=>row.success!==true)||!valid())return unknown;
  }catch{
    const saved=await observe();
    return saved?observed(saved):unknown;
  }

  const active=canaryNextQuery(context,ids,preimage,{lease,operation});
  const evidence=`SELECT 1 AS ok FROM (${active.sql}) WHERE job_id=? AND entity_key=? AND epoch_id=?
    AND attempt_count=? AND source_digest=? AND source_revision=?`;
  const evidenceArgs=[...active.args,grant.job_id,grant.entity_key,grant.epoch_id,attempt,grant.source_digest,grant.source_revision];
  const owns=`SELECT 1 AS ok ${bound} WHERE ${pinned}
    AND p.operation_token=? AND p.lease_token=? AND p.epoch_id=? AND g.isolation_sha256=? AND g.expires_at=? AND g.writer_sha256=?
    AND g.revoked_at IS NULL AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')`;
  const held=`EXISTS(SELECT 1 FROM stable_workbook_claims w WHERE w.spreadsheet_id=e.spreadsheet_id
    AND w.operation_token=p.operation_token AND w.state='HELD')`;
  const admitted=`EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=e.epoch_id
    AND o.operation_token=p.operation_token AND o.state='ADMITTED')`;
  const ownerArgs=[book,...scope,operation,lease,grant.epoch_id,grant.isolation_sha256,grant.expires_at,writerHash];
  const owners={admission:owns,notice:`${owns} AND ${held}`,dispatch:`${owns} AND ${held} AND ${admitted}`};
  const authorize=async(phase:keyof typeof owners)=>{
    if(!valid())return false;
    const checks=await db.batch<{ok:number}>([cutover(),db.prepare(evidence).bind(...evidenceArgs),db.prepare(owners[phase]).bind(...ownerArgs)]);
    return checks.length===3&&checks.every(value=>value.success===true&&value.results?.length===1)&&valid();
  };
  const guard=(sql:string,bindings:unknown[])=>db.prepare(`SELECT CASE WHEN EXISTS(${sql}) THEN 1 ELSE json_extract('invalid','$') END AS ok`)
    .bind(...bindings);
  const evidenceGuard=()=>guard(evidence,evidenceArgs);
  const ownerGuard=(phase:keyof typeof owners)=>guard(owners[phase],ownerArgs);
  const sheets=Object.assign(uatWorkbookCutoverEnv(db,book,writer,key,ids),{
    SHEETS_SYNC_ENABLED:'true',CONTINUOUS_DAILY_ENABLED:'true',STABLE_CANCELLATION_PREIMAGE_ENABLED:'true',
    SERIAL_JOB_PROVENANCE_ENABLED:'true',EXPENSE_OUTBOX_SOURCE_GUARD_ENABLED:'true',STABLE_REDRIVE_HOLD_ENABLED:'true',
  });
  const job:SheetsSyncJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:grant.entity_key,entityVersion:1,traceId:grant.trace_id};
  try{
    await withStableWorkbookClaim(sheets,async token=>{
      const prepared=db.prepare(`UPDATE issue348_uat_canary_projection_pauses AS p SET
        prepared_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),
        (notice_stamp,notice_identity)=(SELECT notice_stamp,notice_identity FROM stable_workbook_claims w
          WHERE w.spreadsheet_id=? AND w.operation_token=p.operation_token AND w.state='HELD')
        WHERE p.operation_token=? AND p.prepared_at IS NULL`).bind(book,token);
      try{
        const result=await db.batch([cutoverGuard(),evidenceGuard(),ownerGuard('dispatch'),prepared,db.prepare(requireChange)]);
        if(result.length===5&&result.every(row=>row.success===true))return UAT_PAUSE_PREPARED;
      }catch{/* Read the same receipt before the surrounding helper can change the claim state. */}
      if(await observe()==='PAUSED'&&await authorize('dispatch'))return UAT_PAUSE_PREPARED;
      throw Error('CANARY_PROJECTION_PAUSE_UNVERIFIED');
    },job,undefined,new ReviewRequestBudget(48,'invocation'),{job,lease},undefined,
    {operationToken:operation,admitGuards:[cutoverGuard(),evidenceGuard(),ownerGuard('admission')],
      authorizeAdmission:()=>authorize('admission'),notice:{sheetId:ids.legacyDailyId,authorize:()=>authorize('notice'),
        authorizeMutation:()=>authorize('dispatch')}});
  }catch{
    const saved=await observe();
    return saved?observed(saved):unknown;
  }
  const result=await observe();
  return result?observed(result):unknown;
}
