import {serialUatDigest,serialUatNamespace} from '../../scripts/issue348-serial-uat-plan.mjs';
import {ReviewRequestBudget} from '../sheets/review-request-budget';
import {STABLE_SHEETS_ADMISSION_GAP_MS} from '../sheets/stable-sheet-pacing';
import {UAT_PAUSE_PREPARED,withStableWorkbookClaim} from '../sheets/stable-workbook-claim';
import {SHEET_SYNC_LEASE_MS} from '../sheets/sync';
import type {SheetsSyncJob} from '../types';
import type {UatCanaryCutoverContext} from './issue348-serial-canary-daily';
import {canaryV1DuplicateReceipt} from './issue348-serial-canary-duplicate';
import type {UatCanaryUndoEnv} from './issue348-serial-canary-undo';
import {parseUatCutoverTabs,uatWorkbookCutoverEnv} from './issue348-serial-cutover-config';

export interface UatCanaryUndoPauseEnv extends UatCanaryUndoEnv {
  ISSUE348_UAT_CANARY_UNDO_PAUSE_ENABLED?:string;
}

const sha=/^[a-f0-9]{64}$/;
const duplicatePattern=/^canary_duplicate_[a-f0-9]{32}$/;
const undoPattern=/^canary_epoch_[a-f0-9]{32}$/;
const requireChange="SELECT CASE WHEN changes()=1 THEN 1 ELSE json_extract('invalid','$') END AS ok";
const unavailable={status:409,body:{error:'CANARY_UNDO_PAUSE_NOT_READY'}};
const unknown={status:503,body:{error:'CANARY_UNDO_PAUSE_UNVERIFIED'}};
const pauseIntegrity=(prefix:string)=>`(SELECT count(*) FROM sqlite_schema WHERE type='trigger' AND
  name IN ('${prefix}_pause_grant_insert','${prefix}_pause_grant_revoke','${prefix}_pause_grant_no_delete',
    '${prefix}_pause_insert','${prefix}_pause_confirm','${prefix}_pause_no_delete'))=6`;
const dailyPrefix='issue348_uat_canary_undo',ledgerPrefix='issue348_uat_canary_undo_ledger';
export type UndoProjection='DAILY'|'EXPENSE_RAW'|'DETAIL';
export function isUndoProjection(value:string|null):value is UndoProjection {
  return value==='DAILY'||value==='EXPENSE_RAW'||value==='DETAIL';
}
export type UndoStage=UndoProjection|'FINAL';
export const undoAttempt=(stage:UndoStage)=>({DAILY:1,EXPENSE_RAW:2,DETAIL:3,FINAL:4})[stage];
type Identity={preimage:string;finalProof:string;duplicateEpoch:string;undoEpoch:string};
type Observation='PAUSED'|'IN_FLIGHT';

export function armedUndo(context:UatCanaryCutoverContext,identity:Identity,ids:NonNullable<ReturnType<typeof parseUatCutoverTabs>>,
 stage:'before-daily'|'daily'|'retained-daily'|'raw'|'retained-raw'|'detail'|'retained-detail'|'final'|'retained-final'='before-daily'){
  const {book}=context;
  const retained=stage.startsWith('retained-'),final=stage==='final'||stage==='retained-final';
  const detail=final||stage==='detail'||stage==='retained-detail';
  const ledger=detail||stage==='raw'||stage==='retained-raw';
  const priorReady=final?'detail_ready':detail?'raw_ready':ledger?'daily_ready':'ready';
  const priorPause=final?'detail_pause':detail?'raw_pause':ledger?'daily':'prior';
  const v1=canaryV1DuplicateReceipt(context,identity.preimage,identity.finalProof);
  const sql=`WITH confirmed AS (${v1.scope})
    SELECT r.undo_epoch_id,r.undo_job_id,r.source_revision,c.expense_id,c.trace_id,j.status,j.attempt_count,
      j.lease_token,j.lease_until,j.last_error,${priorReady}.ready_stamp,${priorReady}.style_sha256,${priorPause}.notice_identity AS ready_identity,
      ${ledger?`${priorPause}.operation_token`:'NULL'} AS previous_operation,${ledger?'daily.operation_token':'NULL'} AS daily_operation,
      ${detail?"raw_pause.operation_token":'NULL'} AS raw_operation,
      ${detail&&!final?"c.expense_id||'|'||item.item_id":'c.expense_id'} AS target_entity,${detail?'item.item_id':'NULL'} AS item_id
    FROM confirmed c
    JOIN issue348_uat_canary_final_closes ready ON ready.operation_token=c.operation_token AND ready.verified_at IS NOT NULL
    JOIN issue348_uat_canary_projection_pauses prior ON prior.operation_token=ready.operation_token AND prior.projection='FINAL' JOIN issue348_uat_canary_undo_receipts r ON r.final_operation=c.operation_token
      AND r.duplicate_epoch_id=c.duplicate_epoch_id AND r.undo_epoch_id=? AND r.armed_at IS NOT NULL
    JOIN continuous_daily_cutovers cut ON cut.spreadsheet_id=? AND cut.claim_token=? AND cut.state='ACTIVE'
      AND cut.legacy_sheet_id=? AND cut.continuous_sheet_id=? AND cut.raw_sheet_id=? AND cut.detail_sheet_id=?
    ${retained?'':'JOIN stable_source_revision s ON s.singleton=1 AND s.revision=r.source_revision'}
    JOIN sync_jobs j ON j.job_id=r.undo_job_id AND j.entity_key=c.expense_id AND j.trace_id=c.trace_id
      AND j.entity_type='EXPENSE' AND j.entity_version=2 AND j.serial_provenance_version=0 AND j.serial_lease_generation=0
    JOIN stable_recovery_epochs e ON e.epoch_id=r.undo_epoch_id AND e.spreadsheet_id=?
      AND e.target_type=j.entity_type AND e.target_key=j.entity_key AND e.target_version=j.entity_version AND e.state IN (${retained?"'ARMED','COMPLETE','CLOSED'":"'ARMED'"})
    JOIN expense_events x ON x.expense_id=c.expense_id AND x.trace_id=c.trace_id AND x.status='CANCELLED'
      AND x.version=2 AND x.serial_source_namespace IS NULL
    JOIN expense_audit_log a ON a.audit_id=r.audit_id AND a.expense_id=x.expense_id AND a.action='UNDO' AND a.created_at=x.updated_at
    ${ledger?`JOIN issue348_uat_canary_undo_pauses daily ON daily.undo_epoch_id=r.undo_epoch_id AND daily.projection='DAILY'
      AND daily.worker_version=? AND daily.prepared_at IS NOT NULL
    JOIN issue348_uat_canary_undo_daily_releases daily_ready ON daily_ready.operation_token=daily.operation_token
      AND daily_ready.worker_version=daily.worker_version AND daily_ready.verified_at IS NOT NULL
    JOIN issue348_uat_canary_undo_release_grants daily_grant ON daily_grant.operation_token=daily_ready.operation_token
      AND daily_grant.worker_version=daily_ready.worker_version AND daily_grant.isolation_sha256=daily_ready.isolation_sha256
      AND daily_grant.binding_sha256=?
    JOIN issue348_uat_canary_undo_daily_proofs daily_proof ON daily_proof.operation_token=daily.operation_token
      AND daily_proof.proof_sha256=daily_ready.proof_sha256 AND daily_proof.source_revision=r.source_revision
    JOIN stable_recovery_operations daily_op ON daily_op.operation_token=daily.operation_token
      AND daily_op.epoch_id=r.undo_epoch_id AND daily_op.state='VERIFIED'
    JOIN stable_expense_cancellation_writes daily_journal ON daily_journal.spreadsheet_id=cut.spreadsheet_id
      AND daily_journal.entity_id=c.expense_id AND daily_journal.projection='DAILY' AND daily_journal.operation_token=daily.operation_token
      AND daily_journal.cancellation_version=2 AND daily_journal.previous_version=1 AND daily_journal.state='VERIFIED'
    `:''}${detail?`JOIN issue348_uat_canary_undo_ledger_pauses raw_pause ON raw_pause.undo_epoch_id=r.undo_epoch_id
      AND raw_pause.projection='EXPENSE_RAW' AND raw_pause.worker_version=daily.worker_version AND raw_pause.prepared_at IS NOT NULL
    JOIN issue348_uat_canary_undo_ledger_releases raw_ready ON raw_ready.operation_token=raw_pause.operation_token
      AND raw_ready.worker_version=raw_pause.worker_version AND raw_ready.verified_at IS NOT NULL
    JOIN issue348_uat_canary_undo_ledger_release_grants raw_grant ON raw_grant.operation_token=raw_ready.operation_token
      AND raw_grant.worker_version=raw_ready.worker_version AND raw_grant.isolation_sha256=raw_ready.isolation_sha256
      AND raw_grant.binding_sha256=daily_grant.binding_sha256
    JOIN issue348_uat_canary_undo_ledger_proofs raw_proof ON raw_proof.operation_token=raw_pause.operation_token
      AND raw_proof.proof_sha256=raw_ready.proof_sha256 AND raw_proof.source_revision=r.source_revision
    JOIN stable_recovery_operations raw_op ON raw_op.operation_token=raw_pause.operation_token
      AND raw_op.epoch_id=r.undo_epoch_id AND raw_op.state='VERIFIED'
    JOIN stable_expense_cancellation_writes raw_journal ON raw_journal.spreadsheet_id=cut.spreadsheet_id
      AND raw_journal.entity_id=c.expense_id AND raw_journal.projection='EXPENSE_RAW' AND raw_journal.operation_token=raw_pause.operation_token
      AND raw_journal.cancellation_version=2 AND raw_journal.previous_version=1 AND raw_journal.state='VERIFIED'
    JOIN expense_document_items item ON item.expense_id=c.expense_id
      AND NOT EXISTS(SELECT 1 FROM expense_document_items other WHERE other.expense_id=c.expense_id AND other.item_id IS NOT item.item_id)
    JOIN stable_projection_writes original_detail ON original_detail.spreadsheet_id=cut.spreadsheet_id
      AND original_detail.entity_type='EXPENSE' AND original_detail.entity_id=c.expense_id||'|'||item.item_id
      AND original_detail.projection='DETAIL' AND original_detail.sheet_id=cut.detail_sheet_id
      AND original_detail.state='VERIFIED' AND original_detail.source_version=1
    `:''}${final?`JOIN issue348_uat_canary_undo_ledger_pauses detail_pause ON detail_pause.undo_epoch_id=r.undo_epoch_id
      AND detail_pause.projection='DETAIL' AND detail_pause.worker_version=daily.worker_version AND detail_pause.prepared_at IS NOT NULL
    JOIN issue348_uat_canary_undo_ledger_releases detail_ready ON detail_ready.operation_token=detail_pause.operation_token
      AND detail_ready.worker_version=detail_pause.worker_version AND detail_ready.verified_at IS NOT NULL
    JOIN issue348_uat_canary_undo_ledger_release_grants detail_grant ON detail_grant.operation_token=detail_ready.operation_token
      AND detail_grant.worker_version=detail_ready.worker_version AND detail_grant.isolation_sha256=detail_ready.isolation_sha256
      AND detail_grant.binding_sha256=daily_grant.binding_sha256
    JOIN issue348_uat_canary_undo_ledger_proofs detail_proof ON detail_proof.operation_token=detail_pause.operation_token
      AND detail_proof.proof_sha256=detail_ready.proof_sha256 AND detail_proof.source_revision=r.source_revision
    JOIN stable_recovery_operations detail_op ON detail_op.operation_token=detail_pause.operation_token
      AND detail_op.epoch_id=r.undo_epoch_id AND detail_op.state='VERIFIED'
    JOIN stable_expense_cancellation_writes detail_journal ON detail_journal.spreadsheet_id=cut.spreadsheet_id
      AND detail_journal.entity_id=c.expense_id||'|'||item.item_id AND detail_journal.projection='DETAIL'
      AND detail_journal.operation_token=detail_pause.operation_token AND detail_journal.cancellation_version=2
      AND detail_journal.previous_version=1 AND detail_journal.state='VERIFIED'
    `:''}WHERE c.state IN (${retained?"'ARMED_UNDO','VERIFIED'":"'ARMED_UNDO'"})
      AND c.duplicate_epoch_id=? AND c.duplicate_state='COMPLETE' AND ${pauseIntegrity(dailyPrefix)}
      AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=c.duplicate_epoch_id)
      ${retained?'':`AND NOT EXISTS(SELECT 1 FROM serial_pilot_rounds)
      AND NOT EXISTS(SELECT 1 FROM expense_events z WHERE z.expense_id<>x.expense_id)
      AND NOT EXISTS(SELECT 1 FROM sync_jobs z WHERE z.job_id IS NOT c.job_id AND z.job_id IS NOT r.undo_job_id)
      AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes w
        ${stage==='daily'||ledger?`WHERE NOT (w.spreadsheet_id=cut.spreadsheet_id AND w.entity_type='EXPENSE'
          AND w.cancellation_version=2 AND w.previous_version=1 AND ((w.entity_id=c.expense_id AND w.projection='DAILY' AND EXISTS(
            SELECT 1 FROM issue348_uat_canary_undo_pauses p WHERE p.undo_epoch_id=r.undo_epoch_id AND p.operation_token=w.operation_token))
            ${ledger?`OR (w.entity_id=c.expense_id AND w.projection='EXPENSE_RAW' AND EXISTS(SELECT 1 FROM issue348_uat_canary_undo_ledger_pauses p
              WHERE p.undo_epoch_id=r.undo_epoch_id AND p.projection='EXPENSE_RAW' AND p.operation_token=w.operation_token))`:''}
            ${detail?`OR (w.entity_id=c.expense_id||'|'||item.item_id AND w.projection='DETAIL' AND EXISTS(SELECT 1 FROM issue348_uat_canary_undo_ledger_pauses p
              WHERE p.undo_epoch_id=r.undo_epoch_id AND p.projection='DETAIL' AND p.operation_token=w.operation_token))`:''}))`:''})
      AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name='malipang-jobs'
        AND f.job_key IN ('EXPENSE:'||c.expense_id||':1','EXPENSE:'||c.expense_id||':2')
        AND f.status='OPEN' AND f.error='DEAD_LETTER_MAX_RETRIES')`}`;
  return {sql,args:[...v1.bound,identity.undoEpoch,book,context.claim,ids.legacyDailyId,ids.dailyId,ids.rawId,ids.detailId,
    book,...(ledger?[context.version,context.binding]:[]),identity.duplicateEpoch]};
}

export async function controlUatCanaryUndoPause(readOnly:boolean,env:UatCanaryUndoPauseEnv,context:UatCanaryCutoverContext,
  projection:string|null,preimage:string|null,finalProof:string|null,duplicateEpoch:string|null,undoEpoch:string|null){
  if((projection!=='FINAL'&&!isUndoProjection(projection))||!preimage||!sha.test(preimage)||!finalProof||!sha.test(finalProof)||!duplicateEpoch||
    !duplicatePattern.test(duplicateEpoch)||!undoEpoch||!undoPattern.test(undoEpoch))return {status:400,body:{error:'CANARY_UNDO_PAUSE_INPUT_INVALID'}};
  const {db,book,binding,version,stable,readySql,readyArgs,proof}=context;
  const ledger=projection!=='DAILY',prefix=ledger?ledgerPrefix:dailyPrefix;
  const grantTable=`${prefix}_pause_grants`,pauseTable=`${prefix}_pauses`;
  const attempt=undoAttempt(projection),beforeAttempt=attempt-1;
  const priorReason=ledger?"'STABLE_CANCELLATION_STAGE_CONTINUE'":'NULL';
  const nextStageTrigger=projection==='FINAL'?'issue348_uat_canary_undo_final_pause_grant_insert':
    projection==='DETAIL'?'issue348_uat_canary_undo_detail_pause_grant_insert':null;
  const nextStageGuard=nextStageTrigger?`AND EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger'
    AND tbl_name='issue348_uat_canary_undo_ledger_pause_grants' AND name='${nextStageTrigger}')`:'';
  const tabs=env.ISSUE348_UAT_CUTOVER_TABS,ids=parseUatCutoverTabs(tabs);
  if(!ids)return unavailable;
  const observed=(state:Observation)=>({status:200,body:{state,projection,duplicateEpoch,undoEpoch,
    finalProofDigest:finalProof,proofSha256:proof,workerVersion:version}});
  const cutover=()=>db.prepare(readySql).bind(...readyArgs);
  const guard=(sql:string,args:unknown[])=>db.prepare(`SELECT CASE WHEN EXISTS(${sql}) THEN 1 ELSE json_extract('invalid','$') END AS ok`).bind(...args);
  const cutoverGuard=()=>guard(readySql,readyArgs);
  const stage=armedUndo(context,{preimage,finalProof,duplicateEpoch,undoEpoch},ids,projection==='FINAL'?'final':projection==='DETAIL'?'detail':ledger?'raw':'before-daily');
  const receiptProof=`FROM (${stage.sql}) j JOIN ${pauseTable} p ON p.undo_epoch_id=j.undo_epoch_id
    JOIN ${grantTable} g ON g.undo_epoch_id=p.undo_epoch_id AND g.projection=p.projection
      AND g.worker_version=p.worker_version AND g.isolation_sha256=p.isolation_sha256
    WHERE p.worker_version=? AND p.projection=? AND g.binding_sha256=? AND ${pauseIntegrity(prefix)} ${nextStageGuard}`;
  const receiptArgs=[...stage.args,version,projection,binding];
  const observe=async()=>{
    if(!stable()||env.ISSUE348_UAT_CUTOVER_TABS!==tabs)return null;
    const saved=db.prepare(`SELECT CASE WHEN p.prepared_at IS NOT NULL AND j.status='PROCESSING'
      AND j.lease_token=p.lease_token AND j.lease_until>strftime('%Y-%m-%dT%H:%M:%fZ','now')
      AND EXISTS(SELECT 1 FROM stable_workbook_claims w JOIN stable_recovery_operations o ON o.operation_token=w.operation_token
        WHERE w.spreadsheet_id=? AND w.operation_token=p.operation_token AND w.state='HELD' AND w.notice_stamp=p.notice_stamp
          AND w.notice_identity=p.notice_identity AND o.epoch_id=p.undo_epoch_id AND o.state='ADMITTED')
      THEN 'PAUSED' ELSE 'IN_FLIGHT' END AS state ${receiptProof}`).bind(book,...receiptArgs);
    const [released,result]=await db.batch<{state:Observation}>([cutover(),saved]);
    return released?.success===true&&released.results?.length===1&&result?.success===true&&result.results?.length===1&&stable()&&env.ISSUE348_UAT_CUTOVER_TABS===tabs
      ?result.results[0]!.state:null;
  };
  const known=await observe();
  if(known)return observed(known);
  if(readOnly)return unknown;
  const writer=env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL,key=env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64;
  const valid=()=>stable()&&env.ISSUE348_UAT_CANARY_UNDO_PAUSE_ENABLED==='true'&&env.ISSUE348_UAT_CUTOVER_TABS===tabs&&
    env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL===writer&&env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64===key;
  if(!writer||!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(writer)||!key||!valid())return unavailable;
  const writerHash=await serialUatDigest([serialUatNamespace,'canary-undo-pause-writer',writer]);
  const now=Date.now();
  const candidate=`SELECT j.*,g.isolation_sha256,g.expires_at FROM (${stage.sql}) j
    JOIN ${grantTable} g ON g.undo_epoch_id=j.undo_epoch_id
    JOIN stable_sheet_pacing pacing ON pacing.spreadsheet_id=?
    WHERE j.status='PENDING' AND j.attempt_count=${beforeAttempt} AND j.last_error IS ${priorReason}
      AND j.lease_token IS NULL AND j.lease_until IS NULL
      AND g.worker_version=? AND g.projection=? AND g.binding_sha256=? AND g.writer_sha256=?
      AND g.revoked_at IS NULL AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
      AND pacing.last_admission_ms BETWEEN 1 AND ?
      AND NOT EXISTS(SELECT 1 FROM stable_workbook_claims)
      AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations WHERE state='ADMITTED')
      AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=j.undo_epoch_id
        AND NOT (o.state='VERIFIED' AND coalesce(o.operation_token IN (j.previous_operation,j.daily_operation,j.raw_operation),0)))
      AND NOT EXISTS(SELECT 1 FROM ${pauseTable} WHERE undo_epoch_id=j.undo_epoch_id AND projection=g.projection)`;
  const candidateArgs=[...stage.args,book,version,projection,binding,writerHash,now-STABLE_SHEETS_ADMISSION_GAP_MS];
  type Grant={undo_job_id:string;expense_id:string;trace_id:string;isolation_sha256:string;expires_at:string;source_revision:number;
    ready_stamp:string;style_sha256:string;ready_identity:string};
  const [released,grants]=await db.batch<Grant>([cutover(),db.prepare(candidate).bind(...candidateArgs)]);
  const grant=released?.success===true&&released.results?.length===1&&grants?.success===true&&grants.results?.length===1?grants.results[0]:null;
  if(!grant||!valid()||!Number.isSafeInteger(grant.source_revision)||grant.ready_stamp.length!==19||
    !sha.test(grant.style_sha256)||!grant.ready_identity)return unavailable;
  const operation=crypto.randomUUID(),lease=crypto.randomUUID();
  const reserve=db.prepare(`WITH selected AS (${candidate}) INSERT INTO ${pauseTable}
    (undo_epoch_id,projection,worker_version,isolation_sha256,operation_token,lease_token,created_at)
    SELECT undo_epoch_id,?,?,isolation_sha256,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now') FROM selected
    WHERE (SELECT count(*) FROM selected)=1 AND undo_job_id=? AND isolation_sha256=? AND expires_at=? AND source_revision=?`)
    .bind(...candidateArgs,projection,version,operation,lease,grant.undo_job_id,grant.isolation_sha256,grant.expires_at,grant.source_revision);
  const leaseJob=db.prepare(`UPDATE sync_jobs SET status='PROCESSING',attempt_count=${attempt},last_error=NULL,
    updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),next_attempt_at=NULL,lease_until=?,lease_token=?
    WHERE job_id=? AND status='PENDING' AND attempt_count=${beforeAttempt} AND last_error IS ${priorReason} AND lease_until IS NULL AND lease_token IS NULL`)
    .bind(new Date(now+SHEET_SYNC_LEASE_MS).toISOString(),lease,grant.undo_job_id);
  try{
    const batch=await db.batch([cutoverGuard(),reserve,db.prepare(requireChange),leaseJob,db.prepare(requireChange)]);
    if(batch.length!==5||batch.some(row=>row.success!==true)||!valid())return unknown;
  }catch{
    const saved=await observe();
    return saved?observed(saved):unknown;
  }

  const owns=`SELECT 1 ${receiptProof} AND p.operation_token=? AND p.lease_token=? AND j.undo_job_id=? AND j.source_revision=?
    AND j.status='PROCESSING' AND j.attempt_count=${attempt} AND j.lease_token=p.lease_token
    AND j.lease_until>strftime('%Y-%m-%dT%H:%M:%fZ','now') AND g.isolation_sha256=? AND g.expires_at=?
    AND g.writer_sha256=? AND g.revoked_at IS NULL AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
    AND j.ready_stamp=? AND j.style_sha256=? AND j.ready_identity=?
    AND NOT EXISTS(SELECT 1 FROM stable_workbook_claims w
      WHERE w.spreadsheet_id IS NOT ? OR w.operation_token IS NOT p.operation_token OR w.state IS NOT 'HELD')
    AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE (o.epoch_id=p.undo_epoch_id OR o.state='ADMITTED')
      AND NOT (o.epoch_id IS p.undo_epoch_id AND o.state='VERIFIED'
        AND coalesce(o.operation_token IN (j.previous_operation,j.daily_operation,j.raw_operation),0))
      AND (o.epoch_id IS NOT p.undo_epoch_id OR o.operation_token IS NOT p.operation_token OR o.state IS NOT 'ADMITTED'))`;
  const held=" AND EXISTS(SELECT 1 FROM stable_workbook_claims w WHERE w.spreadsheet_id=? AND w.operation_token=p.operation_token AND w.state='HELD')";
  const admitted=" AND EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.undo_epoch_id AND o.operation_token=p.operation_token AND o.state='ADMITTED')";
  const ownerArgs=[...receiptArgs,operation,lease,grant.undo_job_id,grant.source_revision,grant.isolation_sha256,grant.expires_at,writerHash,
    grant.ready_stamp,grant.style_sha256,grant.ready_identity,book];
  const guards={
    admission:{sql:owns,args:ownerArgs},
    notice:{sql:owns+held,args:[...ownerArgs,book]},
    dispatch:{sql:owns+held+admitted,args:[...ownerArgs,book]},
  };
  const authorize=async(phase:keyof typeof guards)=>{
    if(!valid())return false;
    const current=guards[phase];
    const checks=await db.batch([cutover(),db.prepare(current.sql).bind(...current.args)]);
    return checks.length===2&&checks.every(row=>row.success===true&&row.results?.length===1)&&valid();
  };
  const sheets=Object.assign(uatWorkbookCutoverEnv(db,book,writer,key,ids),{
    SHEETS_SYNC_ENABLED:'true',CONTINUOUS_DAILY_ENABLED:'true',STABLE_CANCELLATION_PREIMAGE_ENABLED:'true',
    SERIAL_JOB_PROVENANCE_ENABLED:'true',STABLE_REDRIVE_HOLD_ENABLED:'true',
  });
  const job:SheetsSyncJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:grant.expense_id,entityVersion:2,traceId:grant.trace_id};
  try{
    await withStableWorkbookClaim(sheets,async token=>{
      const prepared=db.prepare(`UPDATE ${pauseTable} AS p SET prepared_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),
        (notice_stamp,notice_identity)=(SELECT notice_stamp,notice_identity FROM stable_workbook_claims w
          WHERE w.spreadsheet_id=? AND w.operation_token=p.operation_token AND w.state='HELD')
        WHERE p.operation_token=? AND p.prepared_at IS NULL`).bind(book,token);
      try{
        const result=await db.batch([cutoverGuard(),guard(guards.dispatch.sql,guards.dispatch.args),prepared,db.prepare(requireChange)]);
        if(result.length===4&&result.every(row=>row.success===true))return UAT_PAUSE_PREPARED;
      }catch{/* The same D1 receipt classifies a lost commit response. */}
      if(await observe()==='PAUSED'&&await authorize('dispatch'))return UAT_PAUSE_PREPARED;
      throw Error('CANARY_UNDO_PAUSE_UNVERIFIED');
    },job,undefined,new ReviewRequestBudget(48,'invocation'),{job,lease},undefined,{
      operationToken:operation,admitGuards:[cutoverGuard(),guard(guards.admission.sql,guards.admission.args)],
      authorizeAdmission:()=>authorize('admission'),notice:{sheetId:ids.legacyDailyId,authorize:()=>authorize('notice'),
        authorizeMutation:()=>authorize('dispatch'),
        expectedReady:{stamp:grant.ready_stamp,identity:grant.ready_identity,style:grant.style_sha256}},
    });
  }catch{
    const saved=await observe();
    return saved?observed(saved):unknown;
  }
  const result=await observe();
  return result?observed(result):unknown;
}
