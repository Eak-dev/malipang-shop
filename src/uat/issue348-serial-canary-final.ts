import {serialUatDigest,serialUatNamespace} from '../../scripts/issue348-serial-uat-plan.mjs';
import {ReviewRequestBudget} from '../sheets/review-request-budget';
import {stableNoticeStyleFingerprint} from '../sheets/stable-edit-notice';
import type {SheetsSyncJob} from '../types';
import type {UatCanaryCutoverContext} from './issue348-serial-canary-daily';
import {canaryLedgerReleaseIntegrity,type UatCanaryLedgerReleaseEnv} from './issue348-serial-canary-ledger-release';
import {readCanaryFinalJournalProof,verifyCanaryFinalWorkbook} from './issue348-serial-canary-final-provider';
import {canaryNextQuery} from './issue348-serial-canary-next';
import {canaryProjectionPauseIntegrity} from './issue348-serial-canary-projection';
import {parseUatCutoverTabs,uatWorkbookCutoverEnv} from './issue348-serial-cutover-config';

export interface UatCanaryFinalEnv extends UatCanaryLedgerReleaseEnv {
  ISSUE348_UAT_CANARY_FINAL_ENABLED?:string;
}

type Action='probe'|'settle'|'read-proof';
const sha=/^[a-f0-9]{64}$/;
const unavailable={status:409,body:{error:'CANARY_FINAL_NOT_READY'}};
const unknown={status:503,body:{error:'CANARY_FINAL_UNVERIFIED'}};
const integrity=`(SELECT count(*) FROM sqlite_schema WHERE type='trigger' AND tbl_name='issue348_uat_canary_final_proofs'
  AND name IN ('issue348_uat_canary_final_proof_insert','issue348_uat_canary_final_proof_no_update',
    'issue348_uat_canary_final_proof_no_delete'))=3 AND ${canaryProjectionPauseIntegrity}`;
const requireChange="SELECT CASE WHEN changes()=1 THEN 1 ELSE json_extract('invalid','$') END AS ok";

function canaryFinalScope(context:UatCanaryCutoverContext,preimage:string){
  const {book,claim,version,binding,proof}=context;
  const scopeArgs=[book,claim,version,preimage,binding,proof];
  const scope=`FROM issue348_uat_canary_projection_pauses p
    JOIN issue348_uat_canary_projection_grants g ON g.claim_token=p.claim_token AND g.job_id=p.job_id
      AND g.projection=p.projection AND g.worker_version=p.worker_version AND g.isolation_sha256=p.isolation_sha256
    JOIN stable_recovery_epochs e ON e.epoch_id=p.epoch_id AND e.spreadsheet_id=? AND e.target_type='EXPENSE' AND e.target_version=1
    JOIN sync_jobs j ON j.job_id=p.job_id AND j.entity_type=e.target_type AND j.entity_key=e.target_key AND j.entity_version=e.target_version`;
  const where=`p.claim_token=? AND p.projection='FINAL' AND p.worker_version=? AND p.daily_preimage_sha256=?
    AND p.prepared_at IS NOT NULL AND g.binding_sha256=? AND g.proof_sha256=? AND ${integrity}`;
  return {scopeArgs,scope,where};
}

export function canaryFinalClosureReceipt(context:UatCanaryCutoverContext,preimage:string){
  const {scopeArgs,scope,where}=canaryFinalScope(context,preimage);
  const operationScope=`SELECT p.*,e.spreadsheet_id,j.entity_key,j.trace_id,g.expires_at ${scope} WHERE ${where}`;
  const receiptSql=`WITH active AS (${operationScope})
    SELECT a.operation_token,f.proof_sha256 AS preimage_digest FROM active a
    JOIN issue348_uat_canary_final_proofs f ON f.operation_token=a.operation_token AND f.source_revision=a.source_revision`;
  return {scopeArgs,operationScope,receiptSql};
}

export async function controlUatCanaryFinal(action:Action,env:UatCanaryFinalEnv,context:UatCanaryCutoverContext,
  preimage:string|null,expected:string|null){
  if(!preimage||!sha.test(preimage)||(expected!==null&&!sha.test(expected))||(action==='settle'&&!expected))
    return {status:400,body:{error:'CANARY_FINAL_INPUT_INVALID'}};
  const {db,book,claim,binding,proof,version,stable,readySql,readyArgs}=context;
  const observed=(state:'MATCHED'|'VERIFIED',finalProofDigest:string)=>({status:200,body:{
    state,preimageDigest:preimage,finalProofDigest,proofSha256:proof,workerVersion:version,
  }});
  const cutover=()=>db.prepare(readySql).bind(...readyArgs);
  const guard=(sql:string,args:unknown[])=>db.prepare(`SELECT CASE WHEN EXISTS(${sql}) THEN 1 ELSE json_extract('invalid','$') END AS ok`)
    .bind(...args);
  const {scopeArgs,scope,where}=canaryFinalScope(context,preimage);
  const read=async()=>{
    if(!stable())return null;
    const receipt=db.prepare(`SELECT f.proof_sha256 ${scope}
      JOIN issue348_uat_canary_final_proofs f ON f.operation_token=p.operation_token AND f.source_revision=p.source_revision
      WHERE ${where} AND (? IS NULL OR f.proof_sha256=?)`).bind(...scopeArgs,expected,expected);
    const [released,saved]=await db.batch<{proof_sha256:string}>([cutover(),receipt]);
    const row=saved?.results?.[0];
    return released?.success===true&&released.results?.length===1&&saved?.success===true&&saved.results?.length===1&&row&&
      sha.test(row.proof_sha256)&&stable()?row.proof_sha256:null;
  };
  if(action!=='probe'){
    const known=await read();
    if(known)return observed('VERIFIED',known);
    if(action==='read-proof')return unknown;
  }

  const writer=env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL,key=env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64,tabs=env.ISSUE348_UAT_CUTOVER_TABS;
  const ids=parseUatCutoverTabs(tabs);
  const valid=()=>stable()&&env.ISSUE348_UAT_CANARY_FINAL_ENABLED==='true'&&env.ISSUE348_UAT_CUTOVER_TABS===tabs&&
    env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL===writer&&env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64===key;
  if(!ids||!writer||!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(writer)||!key||!valid())return unavailable;
  const writerHash=await serialUatDigest([serialUatNamespace,'canary-projection-writer',writer]);
  const live=`SELECT p.*,g.expires_at,j.entity_key,j.trace_id ${scope}
    JOIN stable_workbook_claims c ON c.spreadsheet_id=e.spreadsheet_id AND c.operation_token=p.operation_token AND c.state='HELD'
      AND c.notice_stamp=p.notice_stamp AND c.notice_identity=p.notice_identity
    JOIN stable_recovery_operations o ON o.epoch_id=e.epoch_id AND o.operation_token=c.operation_token AND o.state='ADMITTED'
    WHERE ${where} AND g.writer_sha256=? AND g.revoked_at IS NULL AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')`;
  const liveArgs=[...scopeArgs,writerHash];
  type Target={operation_token:string;epoch_id:string;lease_token:string;job_id:string;entity_key:string;trace_id:string;
    notice_stamp:string;notice_identity:string;source_revision:number;source_digest:string;expires_at:string};
  const [released,targetRows]=await db.batch<Target>([cutover(),db.prepare(live).bind(...liveArgs)]);
  const target=released?.success===true&&released.results?.length===1&&targetRows?.success===true&&targetRows.results?.length===1?
    targetRows.results[0]:null;
  if(!target||!valid())return unavailable;
  const operation=target.operation_token,lease=target.lease_token;
  const prefix=canaryNextQuery(context,ids,preimage,{lease,operation});
  const exactPrefix=`SELECT 1 FROM (${prefix.sql}) WHERE job_id=? AND epoch_id=? AND attempt_count=3 AND source_revision=? AND source_digest=?`;
  const prefixArgs=[...prefix.args,target.job_id,target.epoch_id,target.source_revision,target.source_digest];
  const priorReleases=`SELECT 1 WHERE (SELECT count(*) FROM issue348_uat_canary_projection_pauses p
    JOIN issue348_uat_canary_projection_releases r ON r.operation_token=p.operation_token AND r.verified_at IS NOT NULL
    JOIN stable_projection_writes w ON w.operation_token=p.operation_token AND w.spreadsheet_id=?
      AND w.projection=p.projection AND w.source_version=1 AND w.source_digest=p.source_digest AND w.state='VERIFIED'
    JOIN stable_expense_projection_preimages i ON i.spreadsheet_id=w.spreadsheet_id AND i.entity_type=w.entity_type
      AND i.entity_id=w.entity_id AND i.projection=w.projection AND i.source_version=w.source_version AND i.source_digest=w.source_digest
      AND i.sheet_id=w.sheet_id AND i.sheet_name=w.sheet_name AND i.preimage_digest=r.projection_preimage_sha256
    WHERE p.claim_token=? AND p.job_id=? AND p.epoch_id=? AND p.daily_preimage_sha256=? AND p.source_revision=?
      AND p.source_digest=? AND p.projection IN ('EXPENSE_RAW','DETAIL'))=2 AND ${canaryLedgerReleaseIntegrity}`;
  const releaseArgs=[book,claim,target.job_id,target.epoch_id,preimage,target.source_revision,target.source_digest];
  const chosen=`SELECT 1 FROM (${live}) WHERE operation_token=? AND lease_token=? AND expires_at=? AND notice_stamp=? AND notice_identity=?`;
  const chosenArgs=[...liveArgs,operation,lease,target.expires_at,target.notice_stamp,target.notice_identity];
  const authorize=async()=>{
    if(!valid())return false;
    const checks=await db.batch([cutover(),db.prepare(exactPrefix).bind(...prefixArgs),
      db.prepare(priorReleases).bind(...releaseArgs),db.prepare(chosen).bind(...chosenArgs)]);
    return checks.length===4&&checks.every(row=>row.success===true&&row.results?.length===1)&&valid();
  };

  const sheets=Object.assign(uatWorkbookCutoverEnv(db,book,writer,key,ids),{
    SHEETS_SYNC_ENABLED:'true',CONTINUOUS_DAILY_ENABLED:'true',STABLE_CANCELLATION_PREIMAGE_ENABLED:'true',
    SERIAL_JOB_PROVENANCE_ENABLED:'true',EXPENSE_OUTBOX_SOURCE_GUARD_ENABLED:'true',STABLE_REDRIVE_HOLD_ENABLED:'true',
  });
  const job:SheetsSyncJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:target.entity_key,entityVersion:1,traceId:target.trace_id};
  const budget=new ReviewRequestBudget(48,'invocation');
  const pause=()=>stableNoticeStyleFingerprint(sheets,target.notice_identity,'พักแก้ไฟล์',target.notice_stamp,budget,true,ids.legacyDailyId,authorize);
  if(!await authorize())return unavailable;
  const final=await readCanaryFinalJournalProof(sheets,job,{
    operation,lease,binding,sourceRevision:target.source_revision,sourceDigest:target.source_digest,
  });
  if(!final||(expected&&final.digest!==expected)||!await authorize())return unavailable;
  const {digest,source}=final;
  const before=await pause();
  if(!before||!await verifyCanaryFinalWorkbook(sheets,job,final,authorize,budget))return unavailable;
  if(await pause()!==before||!await authorize())return unknown;
  if(action==='probe')return observed('MATCHED',digest);

  const insert=db.prepare(`INSERT INTO issue348_uat_canary_final_proofs (operation_token,proof_sha256,source_revision,verified_at)
    VALUES (?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'))`).bind(operation,digest,source.revision);
  try{
    const result=await db.batch([guard(readySql,readyArgs),guard(exactPrefix,prefixArgs),guard(priorReleases,releaseArgs),
      guard(chosen,chosenArgs),insert,db.prepare(requireChange)]);
    if(result.length!==6||result.some(row=>row.success!==true)||!valid())return unknown;
  }catch{
    const retained=await read();
    return retained===digest?observed('VERIFIED',retained):unknown;
  }
  return await read()===digest?observed('VERIFIED',digest):unknown;
}
