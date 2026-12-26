import {serialUatDigest,serialUatNamespace} from '../../scripts/issue348-serial-uat-plan.mjs';
import {readCancelledExpenseSource} from '../sheets/cancelled-expense-source';
import {createGoogleOAuthLease} from '../sheets/google-auth';
import {ReviewRequestBudget} from '../sheets/review-request-budget';
import {verifyStableCancellationFinal,type CancelProjection,type CancelWrite} from '../sheets/stable-cancellation-final-check';
import {stableNoticeStyleFingerprint} from '../sheets/stable-edit-notice';
import {stableSourceIntegrity} from '../sheets/stable-source-cutover';
import type {Env,SheetsSyncJob} from '../types';
import type {UatCanaryCutoverContext} from './issue348-serial-canary-daily';
import {armedUndo} from './issue348-serial-canary-undo-pause';
import type {UatCanaryUndoReleaseEnv} from './issue348-serial-canary-undo-release';
import {parseUatCutoverTabs,uatWorkbookCutoverEnv} from './issue348-serial-cutover-config';

export interface UatCanaryUndoFinalEnv extends UatCanaryUndoReleaseEnv {
  ISSUE348_UAT_CANARY_UNDO_FINAL_ENABLED?:string;
  ISSUE348_UAT_CANARY_UNDO_FINAL_CLOSE_ENABLED?:string;
}
type Tabs=NonNullable<ReturnType<typeof parseUatCutoverTabs>>;
type Identity={preimage:string;finalProof:string;duplicateEpoch:string;undoEpoch:string};
export type UndoFinalTarget={operation_token:string;pause_lease:string;expense_id:string;trace_id:string;undo_job_id:string;
  source_revision:number;cancelled_at:string;notice_stamp:string;notice_identity:string;style_sha256:string;manifest:string};
const sha=/^[a-f0-9]{64}$/;
const duplicatePattern=/^canary_duplicate_[a-f0-9]{32}$/;
const undoPattern=/^canary_epoch_[a-f0-9]{32}$/;
const requireChange="SELECT CASE WHEN changes()=1 THEN 1 ELSE json_extract('invalid','$') END AS ok";
const unavailable={status:409,body:{error:'CANARY_UNDO_FINAL_NOT_READY'}};
const unknown={status:503,body:{error:'CANARY_UNDO_FINAL_UNVERIFIED'}};
const integrity=`(SELECT count(*) FROM sqlite_schema WHERE type='trigger' AND
  name IN ('issue348_uat_canary_undo_final_pause_grant_insert','issue348_uat_canary_undo_final_proof_grant_insert',
    'issue348_uat_canary_undo_final_proof_grant_revoke','issue348_uat_canary_undo_final_proof_grant_no_delete',
    'issue348_uat_canary_undo_final_proof_insert','issue348_uat_canary_undo_final_proof_no_update',
    'issue348_uat_canary_undo_final_proof_no_delete'))=7`;

export function canaryUndoFinalScope(context:UatCanaryCutoverContext,identity:Identity,ids:Tabs,retained=false){
  const {book,version,binding}=context;
  const stage=armedUndo(context,identity,ids,retained?'retained-final':'final');
  const scope=`WITH candidate AS (${stage.sql}) SELECT j.*,p.operation_token,p.lease_token AS pause_lease,p.notice_stamp,p.notice_identity,
    e.updated_at AS cancelled_at,
    (SELECT json_group_array(json_array(entity_id,projection,sheet_id,sheet_name,source_version,source_digest,
      confirmed_token,cancellation_version,previous_version,preimage_digest,cancel_token))
     FROM (SELECT x.entity_id,x.projection,x.sheet_id,x.sheet_name,x.source_version,x.source_digest,
       x.operation_token AS confirmed_token,w.cancellation_version,w.previous_version,w.preimage_digest,
       w.operation_token AS cancel_token
       FROM stable_projection_writes x
       JOIN stable_expense_cancellation_writes w ON w.spreadsheet_id=x.spreadsheet_id AND w.entity_type=x.entity_type
         AND w.entity_id=x.entity_id AND w.projection=x.projection AND w.previous_version=x.source_version
         AND w.cancellation_version=2 AND w.state='VERIFIED'
       JOIN stable_expense_projection_preimages pi ON pi.spreadsheet_id=x.spreadsheet_id AND pi.entity_type=x.entity_type
         AND pi.entity_id=x.entity_id AND pi.projection=x.projection AND pi.source_version=x.source_version
         AND pi.sheet_id=x.sheet_id AND pi.sheet_name=x.sheet_name AND pi.source_digest=x.source_digest
         AND pi.preimage_digest=w.preimage_digest
       WHERE x.spreadsheet_id=? AND x.entity_type='EXPENSE' AND x.state='VERIFIED' AND x.source_version=1
         AND (x.entity_id=j.expense_id OR x.entity_id=j.expense_id||'|'||j.item_id)
         AND ((x.projection='DAILY' AND w.operation_token=j.daily_operation)
           OR (x.projection='EXPENSE_RAW' AND w.operation_token=j.raw_operation)
           OR (x.projection='DETAIL' AND w.operation_token=j.previous_operation))
       ORDER BY x.projection,x.entity_id)) AS manifest
    FROM candidate j JOIN issue348_uat_canary_undo_ledger_pauses p ON p.undo_epoch_id=j.undo_epoch_id
      AND p.projection='FINAL' AND p.worker_version=? AND p.prepared_at IS NOT NULL
    JOIN issue348_uat_canary_undo_ledger_pause_grants grant ON grant.undo_epoch_id=p.undo_epoch_id AND grant.projection=p.projection
      AND grant.worker_version=p.worker_version AND grant.isolation_sha256=p.isolation_sha256 AND grant.binding_sha256=?
    JOIN expense_events e ON e.expense_id=j.expense_id AND e.version=2 AND e.status='CANCELLED'
    WHERE ${integrity} AND ${stableSourceIntegrity}
      AND (SELECT count(*) FROM stable_projection_writes x
        WHERE x.spreadsheet_id=? AND x.entity_type='EXPENSE'
         AND (x.entity_id=j.expense_id OR substr(x.entity_id,1,length(j.expense_id)+1)=j.expense_id||'|'))=3`;
  return {scope,args:[...stage.args,book,version,binding,book]};
}

export async function verifyCanaryUndoFinalProvider(sheets:Env,context:UatCanaryCutoverContext,ids:Tabs,target:UndoFinalTarget,
  authorize:()=>Promise<boolean>,budget:ReviewRequestBudget,lease:Awaited<ReturnType<typeof createGoogleOAuthLease>>,readyStamp?:string){
  const job:SheetsSyncJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:target.expense_id,entityVersion:2,traceId:target.trace_id};
  const paused=()=>stableNoticeStyleFingerprint(sheets,target.notice_identity,readyStamp?'พร้อมแก้ไข':'พักแก้ไฟล์',readyStamp??target.notice_stamp,
    budget,true,ids.legacyDailyId,authorize,lease);
  const policy={kind:'continuous-expense',budget,oauthLease:lease,authorizeRead:authorize,authorizeOnceWithOAuthLease:true} as const;
  if(await paused()!==target.style_sha256)return null;
  const source=await readCancelledExpenseSource(sheets,job,target.operation_token,target.pause_lease);
  if(!source||source.revision!==target.source_revision||!await authorize())return null;
  const rows=JSON.parse(target.manifest) as Array<[string,CancelProjection['projection'],number,string,number,string,string,number,number,string,string]>;
  if(rows.length!==3||new Set(rows.map(row=>row[1])).size!==3)return null;
  const projections:CancelProjection[]=rows.map(([entity,projection,sheetId,sheet,version,digest,op])=>({
    entity_id:entity,projection,sheet_id:sheetId,sheet_name:sheet,source_version:version,source_digest:digest,operation_token:op,state:'VERIFIED',
  }));
  const writes:CancelWrite[]=rows.map(([entity,projection,,,,,,version,previous,image,op])=>({
    entity_id:entity,projection,cancellation_version:version,previous_version:previous,preimage_digest:image,operation_token:op,state:'VERIFIED',
  }));
  await verifyStableCancellationFinal(sheets,job,projections,writes,target.cancelled_at,target.operation_token,undefined,policy);
  // Stage authorization pins the monotonic source revision and its triggers
  // throughout provider reads and the final D1 transaction.
  if(await paused()!==target.style_sha256||!await authorize())return null;
  return serialUatDigest([serialUatNamespace,'canary-undo-final-proof',context.binding,target.operation_token,target.undo_job_id,
    source.revision,source.digest,target.manifest,target.cancelled_at,target.notice_identity,target.notice_stamp,target.style_sha256]);
}

export async function controlUatCanaryUndoFinalProof(readOnly:boolean,env:UatCanaryUndoFinalEnv,context:UatCanaryCutoverContext,
  preimage:string|null,finalProof:string|null,duplicateEpoch:string|null,undoEpoch:string|null){
  if(!preimage||!sha.test(preimage)||!finalProof||!sha.test(finalProof)||!duplicateEpoch||!duplicatePattern.test(duplicateEpoch)||
    !undoEpoch||!undoPattern.test(undoEpoch))return {status:400,body:{error:'CANARY_UNDO_FINAL_INPUT_INVALID'}};
  const {db,book,binding,version,stable,readySql,readyArgs,proof}=context;
  const tabs=env.ISSUE348_UAT_CUTOVER_TABS,ids=parseUatCutoverTabs(tabs);
  if(!ids)return unavailable;
  const identity={preimage,finalProof,duplicateEpoch,undoEpoch};
  const sameScope=()=>stable()&&env.ISSUE348_UAT_CUTOVER_TABS===tabs;
  const observed=(cancellationProofDigest:string)=>({status:200,body:{state:'VERIFIED',projection:'FINAL',duplicateEpoch,undoEpoch,
    cancellationProofDigest,finalProofDigest:finalProof,proofSha256:proof,workerVersion:version}});
  const cutover=()=>db.prepare(readySql).bind(...readyArgs);
  const guard=(sql:string,args:unknown[])=>db.prepare(`SELECT CASE WHEN EXISTS(${sql}) THEN 1 ELSE json_extract('invalid','$') END AS ok`).bind(...args);
  const historical=canaryUndoFinalScope(context,identity,ids,true);
  const observe=async()=>{
    const receipt=db.prepare(`WITH scoped AS (${historical.scope}) SELECT proof.proof_sha256 FROM scoped p
      JOIN issue348_uat_canary_undo_final_proofs proof ON proof.operation_token=p.operation_token
        AND proof.worker_version=? AND proof.source_revision=p.source_revision
      JOIN issue348_uat_canary_undo_final_proof_grants g ON g.operation_token=proof.operation_token
        AND g.worker_version=proof.worker_version AND g.isolation_sha256=proof.isolation_sha256 AND g.binding_sha256=?`)
      .bind(...historical.args,version,binding);
    const [released,result]=await db.batch<{proof_sha256:string}>([cutover(),receipt]);
    const digest=result?.results?.[0]?.proof_sha256;
    return released?.success===true&&released.results?.length===1&&result?.success===true&&result.results?.length===1&&
      digest&&sha.test(digest)&&sameScope()?digest:null;
  };
  const known=await observe();
  if(known)return observed(known);
  if(readOnly)return unknown;

  const writer=env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL,key=env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64;
  const valid=()=>sameScope()&&env.ISSUE348_UAT_CANARY_UNDO_FINAL_ENABLED==='true'&&
    env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL===writer&&env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64===key;
  if(!writer||!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(writer)||!key||!valid())return unavailable;
  const writerHash=await serialUatDigest([serialUatNamespace,'canary-undo-final-proof-writer',writer]);
  const stage=canaryUndoFinalScope(context,identity,ids);
  const live=`WITH scoped AS (${stage.scope}) SELECT p.*,g.isolation_sha256,g.expires_at
    FROM scoped p JOIN issue348_uat_canary_undo_final_proof_grants g ON g.operation_token=p.operation_token
    JOIN stable_workbook_claims c ON c.spreadsheet_id=? AND c.operation_token=p.operation_token AND c.state='HELD'
      AND c.review_reason IS NULL AND c.notice_stamp=p.notice_stamp AND c.notice_identity=p.notice_identity
    JOIN stable_recovery_operations o ON o.epoch_id=p.undo_epoch_id AND o.operation_token=c.operation_token AND o.state='ADMITTED'
    WHERE p.status='PROCESSING' AND p.attempt_count=4 AND p.last_error IS NULL AND p.lease_token=p.pause_lease
      AND p.lease_until>strftime('%Y-%m-%dT%H:%M:%fZ','now') AND json_array_length(p.manifest)=3
      AND g.worker_version=? AND g.binding_sha256=? AND g.writer_sha256=? AND g.revoked_at IS NULL
      AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
      AND NOT EXISTS(SELECT 1 FROM stable_workbook_claims w WHERE w.spreadsheet_id IS NOT c.spreadsheet_id OR w.operation_token IS NOT c.operation_token)
      AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations x WHERE (x.epoch_id=p.undo_epoch_id OR x.state='ADMITTED')
         AND NOT (x.epoch_id=p.undo_epoch_id AND x.state='VERIFIED'
           AND x.operation_token IN (p.daily_operation,p.raw_operation,p.previous_operation))
         AND (x.epoch_id IS NOT p.undo_epoch_id OR x.operation_token IS NOT p.operation_token OR x.state IS NOT 'ADMITTED'))`;
  const liveArgs=[...stage.args,book,version,binding,writerHash];
  const [released,targets]=await db.batch<UndoFinalTarget&{isolation_sha256:string;expires_at:string}>([cutover(),db.prepare(live).bind(...liveArgs)]);
  const target=released?.success===true&&released.results?.length===1&&targets?.success===true&&targets.results?.length===1?targets.results[0]:null;
  if(!target||!valid()||!sha.test(target.style_sha256))return unavailable;
  const selected=`WITH matches AS (${live}) SELECT 1 FROM matches WHERE (SELECT count(*) FROM matches)=1 AND operation_token=?
    AND undo_job_id=? AND source_revision=? AND manifest=? AND cancelled_at=? AND isolation_sha256=? AND expires_at=?`;
  const args=[...liveArgs,target.operation_token,target.undo_job_id,target.source_revision,target.manifest,target.cancelled_at,
    target.isolation_sha256,target.expires_at];
  const authorize=async()=>valid()&&await db.batch([cutover(),db.prepare(selected).bind(...args)])
    .then(rows=>rows.length===2&&rows.every(r=>r.success===true&&r.results?.length===1))&&valid();
  const sheets=Object.assign(uatWorkbookCutoverEnv(db,book,writer,key,ids),{
    SHEETS_SYNC_ENABLED:'true',CONTINUOUS_DAILY_ENABLED:'true',STABLE_CANCELLATION_PREIMAGE_ENABLED:'true',
    SERIAL_JOB_PROVENANCE_ENABLED:'true',STABLE_REDRIVE_HOLD_ENABLED:'true',
  });
  const budget=new ReviewRequestBudget(48,'invocation');
  try{
    if(!await authorize())return unknown;
    const lease=await createGoogleOAuthLease(sheets,budget,60000);
    const digest=await verifyCanaryUndoFinalProvider(sheets,context,ids,target,authorize,budget,lease);
    if(!digest)return unknown;
    const commands=[guard(readySql,readyArgs),guard(selected,args),
      db.prepare(`INSERT INTO issue348_uat_canary_undo_final_proofs
        (operation_token,worker_version,isolation_sha256,source_revision,proof_sha256,verified_at)
        VALUES(?,?,?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'))`)
        .bind(target.operation_token,version,target.isolation_sha256,target.source_revision,digest),db.prepare(requireChange)];
    const result=await db.batch(commands);
    if(result.length!==commands.length||result.some(row=>row.success!==true)||!valid())return unknown;
  }catch{/* Retained evidence distinguishes a committed proof from an uncertain reply. */}
  const saved=await observe();
  return saved?observed(saved):unknown;
}
