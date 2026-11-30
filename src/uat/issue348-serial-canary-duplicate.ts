import {serialUatDigest,serialUatNamespace} from '../../scripts/issue348-serial-uat-plan.mjs';
import {operateUatCanaryDuplicate} from '../admin/continuous-canary-operator';
import {recordCanaryDuplicateDelivery} from '../sheets/canary-duplicate-receipt';
import {ReviewRequestBudget} from '../sheets/review-request-budget';
import type {SheetsSyncJob} from '../types';
import type {UatCanaryCutoverContext} from './issue348-serial-canary-daily';
import {readCanaryFinalJournalProof,verifyCanaryFinalWorkbook} from './issue348-serial-canary-final-provider';
import {canaryFinalClosureReceipt,type UatCanaryFinalEnv} from './issue348-serial-canary-final';
import {canaryFinalCloseIntegrity} from './issue348-serial-canary-ledger-release';
import {parseUatCutoverTabs,uatWorkbookCutoverEnv} from './issue348-serial-cutover-config';

export interface UatCanaryDuplicateEnv extends UatCanaryFinalEnv {
  ISSUE348_UAT_CANARY_DUPLICATE_ENABLED?:string;
}

type Action='arm'|'deliver'|'verify'|'read';
const sha=/^[a-f0-9]{64}$/;
const duplicateEpoch=/^canary_duplicate_[a-f0-9]{32}$/;
const integrity=`(SELECT count(*) FROM sqlite_schema WHERE type='trigger' AND tbl_name='issue348_uat_canary_duplicate_grants'
  AND name IN ('issue348_uat_canary_duplicate_grant_insert','issue348_uat_canary_duplicate_grant_revoke',
    'issue348_uat_canary_duplicate_grant_no_delete'))=3 AND ${canaryFinalCloseIntegrity}`;
const unavailable={status:409,body:{error:'CANARY_DUPLICATE_NOT_READY'}};
const unknown={status:503,body:{error:'CANARY_DUPLICATE_UNVERIFIED'}};

export function canaryV1DuplicateReceipt(context:UatCanaryCutoverContext,preimage:string,finalProof:string){
  const {scopeArgs,operationScope}=canaryFinalClosureReceipt(context,preimage);
  const scope=`WITH final_pause AS (${operationScope})
    SELECT f.operation_token,f.job_id,f.epoch_id,f.source_digest,c.expense_id,c.trace_id,c.state,c.duplicate_epoch_id,e.state AS duplicate_state,f.source_revision
    FROM final_pause f JOIN issue348_uat_canary_final_closes l ON l.operation_token=f.operation_token
      AND l.final_proof_sha256=? AND l.verified_at IS NOT NULL
    JOIN issue348_uat_canary_final_proofs p ON p.operation_token=f.operation_token AND p.source_revision=f.source_revision
      AND p.proof_sha256=l.final_proof_sha256
    JOIN stable_recovery_epochs prev ON prev.epoch_id=f.epoch_id AND prev.spreadsheet_id=f.spreadsheet_id AND prev.state IN ('COMPLETE','CLOSED')
    JOIN stable_recovery_operations op ON op.operation_token=f.operation_token AND op.epoch_id=prev.epoch_id AND op.state='VERIFIED'
    JOIN sync_jobs j ON j.job_id=f.job_id AND j.entity_type=prev.target_type AND j.entity_key=prev.target_key
      AND j.entity_version=prev.target_version AND j.status='COMPLETED' AND j.lease_token IS NULL AND j.lease_until IS NULL
    JOIN continuous_canary_operator c ON c.spreadsheet_id=f.spreadsheet_id AND c.expense_id=j.entity_key AND c.trace_id=j.trace_id
    LEFT JOIN stable_recovery_epochs e ON e.epoch_id=c.duplicate_epoch_id AND e.spreadsheet_id=c.spreadsheet_id
      AND e.target_type=j.entity_type AND e.target_key=j.entity_key AND e.target_version=j.entity_version
    WHERE ${integrity} AND NOT EXISTS(SELECT 1 FROM stable_workbook_claims w WHERE w.operation_token=f.operation_token)`;
  return {scope,bound:[...scopeArgs,finalProof]};
}

export async function controlUatCanaryDuplicate(action:Action,env:UatCanaryDuplicateEnv,context:UatCanaryCutoverContext,
  preimage:string|null,finalProof:string|null,expectedEpoch:string|null){
  if(!preimage||!sha.test(preimage)||!finalProof||!sha.test(finalProof)||
    (expectedEpoch!==null&&!duplicateEpoch.test(expectedEpoch))||((action==='deliver'||action==='verify')&&!expectedEpoch))
    return {status:400,body:{error:'CANARY_DUPLICATE_INPUT_INVALID'}};
  const {db,book,binding,proof,version,stable,readySql,readyArgs}=context;
  const cutover=()=>db.prepare(readySql).bind(...readyArgs);
  const {scope,bound}=canaryV1DuplicateReceipt(context,preimage,finalProof);
  type Row={operation_token:string;job_id:string;epoch_id:string;source_digest:string;expense_id:string;trace_id:string;state:string;duplicate_epoch_id:string|null;
    duplicate_state:string|null;source_revision:number};
  const read=async()=>{
    if(!stable())return null;
    const [released,rows]=await db.batch<Row>([cutover(),db.prepare(scope).bind(...bound)]);
    const row=rows?.results?.[0];
    if(released?.success!==true||released.results?.length!==1||rows?.success!==true||rows.results?.length!==1||!row||!stable()||
      (expectedEpoch&&row.duplicate_epoch_id!==expectedEpoch))return null;
    if(row.state==='ARMED_CONFIRM'&&row.duplicate_epoch_id===null&&row.duplicate_state===null)return row;
    if(row.duplicate_epoch_id&&duplicateEpoch.test(row.duplicate_epoch_id)&&
      (row.state==='DUPLICATE_ARMED'&&row.duplicate_state==='ARMED'||
      ['DUPLICATE_SEEN','DUPLICATE_VERIFIED'].includes(row.state)&&row.duplicate_state==='COMPLETE'))return row;
    return null;
  };
  const observed=(row:Row)=>({status:200,body:{state:row.state,proofSha256:proof,finalProofDigest:finalProof,workerVersion:version,
    ...(row.duplicate_epoch_id?{duplicateEpoch:row.duplicate_epoch_id}:{}),
  }});
  const wanted={arm:['DUPLICATE_ARMED','DUPLICATE_SEEN','DUPLICATE_VERIFIED'],deliver:['DUPLICATE_SEEN','DUPLICATE_VERIFIED'],verify:['DUPLICATE_VERIFIED']};
  const before=await read();
  if(!before)return unavailable;
  if(action==='read'||wanted[action].includes(before.state))return observed(before);

  const writer=env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL,key=env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64,tabs=env.ISSUE348_UAT_CUTOVER_TABS;
  const ids=parseUatCutoverTabs(tabs);
  const valid=()=>stable()&&env.ISSUE348_UAT_CANARY_DUPLICATE_ENABLED==='true'&&env.ISSUE348_UAT_CUTOVER_TABS===tabs&&
    env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL===writer&&env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64===key;
  if(!ids||!writer||!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(writer)||action!=='deliver'&&!key||!valid())return unavailable;
  const phase=action==='arm'?'ARM':action==='deliver'?'DELIVER':'VERIFY';
  const match={ARM:'ARMED_CONFIRM',DELIVER:'DUPLICATE_ARMED',VERIFY:'DUPLICATE_SEEN'}[phase];
  if(before.state!==match)return unavailable;
  const writerHash=await serialUatDigest([serialUatNamespace,'canary-duplicate-writer',writer]);
  const live=`WITH target AS (${scope})
    SELECT g.isolation_sha256,g.expires_at FROM target a JOIN issue348_uat_canary_duplicate_grants g
      ON g.final_operation=a.operation_token AND g.phase=? AND g.worker_version=? AND g.binding_sha256=? AND g.writer_sha256=?
    JOIN stable_source_revision v ON v.singleton=1 AND v.revision=a.source_revision
    JOIN expense_events s ON s.expense_id=a.expense_id AND s.trace_id=a.trace_id AND s.status='CONFIRMED'
      AND s.version=1 AND s.serial_source_namespace IS NULL
    WHERE a.operation_token=? AND a.job_id=? AND a.state=? AND a.duplicate_epoch_id IS NULLIF(?,'')
      AND g.revoked_at IS NULL AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
      AND NOT EXISTS(SELECT 1 FROM stable_workbook_claims)
      AND NOT EXISTS(SELECT 1 FROM serial_pilot_rounds)
      AND NOT EXISTS(SELECT 1 FROM expense_events e WHERE e.expense_id<>s.expense_id)
      AND NOT EXISTS(SELECT 1 FROM sync_jobs other WHERE other.job_id<>a.job_id)
      AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes)
      AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name='malipang-jobs'
        AND f.job_key='EXPENSE:'||a.expense_id||':1' AND f.status='OPEN' AND f.error='DEAD_LETTER_MAX_RETRIES')`;
  const liveArgs=[...bound,phase,version,binding,writerHash,before.operation_token,before.job_id,match,expectedEpoch??''];
  const [released,grants]=await db.batch<{isolation_sha256:string;expires_at:string}>([cutover(),db.prepare(live).bind(...liveArgs)]);
  const grant=released?.success===true&&released.results?.length===1&&grants?.success===true&&grants.results?.length===1?grants.results[0]:null;
  if(!grant||!valid())return unavailable;
  const selected=`WITH grants AS (${live}) SELECT 1 FROM grants WHERE (SELECT count(*) FROM grants)=1 AND isolation_sha256=? AND expires_at=?`;
  const selectedArgs=[...liveArgs,grant.isolation_sha256,grant.expires_at];
  const authorize=async()=>{
    if(!valid())return false;
    const [base,allowed]=await db.batch([cutover(),db.prepare(selected).bind(...selectedArgs)]);
    return base?.success===true&&base.results?.length===1&&allowed?.success===true&&allowed.results?.length===1&&valid();
  };
  const transactionGuard=()=>db.prepare(`SELECT CASE WHEN EXISTS(${selected}) THEN 1 ELSE json_extract('invalid','$') END AS ok`).bind(...selectedArgs);
  const additionalGuards=()=>[db.prepare(`SELECT CASE WHEN EXISTS(${readySql}) THEN 1 ELSE json_extract('invalid','$') END AS ok`).bind(...readyArgs)];
  const sheets=Object.assign(uatWorkbookCutoverEnv(db,book,writer,key??'',ids),{
    CONTINUOUS_CANARY_OPERATOR_ENABLED:'true',CONTINUOUS_DAILY_ENABLED:'true',STABLE_CANCELLATION_PREIMAGE_ENABLED:'true',
    SHEETS_SYNC_ENABLED:'true',SERIAL_JOB_PROVENANCE_ENABLED:'true',
  });
  const job:SheetsSyncJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityVersion:1,entityKey:before.expense_id,traceId:before.trace_id};
  if(!await authorize())return unavailable;
  try{
    if(phase==='DELIVER')await recordCanaryDuplicateDelivery(sheets,job,{valid,transactionGuard,additionalGuards});
    else{
      const verifyProvider=async()=>{
        const retained=await readCanaryFinalJournalProof(sheets,job,{operation:before.operation_token,jobId:before.job_id,
          epochId:before.epoch_id,binding,sourceDigest:before.source_digest,sourceRevision:before.source_revision});
        return retained?.digest===finalProof&&verifyCanaryFinalWorkbook(sheets,job,retained,authorize,new ReviewRequestBudget(48,'invocation'));
      };
      await operateUatCanaryDuplicate(sheets,phase,job.entityKey,job.traceId,{valid,transactionGuard,additionalGuards,verifyProvider});
    }
  }catch{
    const existing=await read();
    return existing&&wanted[action].includes(existing.state)?observed(existing):unknown;
  }
  const after=await read();
  return after&&wanted[action].includes(after.state)?observed(after):unknown;
}
