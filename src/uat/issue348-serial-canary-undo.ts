import {serialUatDigest,serialUatNamespace} from '../../scripts/issue348-serial-uat-plan.mjs';
import {operateUatCanaryUndo} from '../admin/continuous-canary-operator';
import {ReviewRequestBudget} from '../sheets/review-request-budget';
import type {SheetsSyncJob} from '../types';
import type {UatCanaryCutoverContext} from './issue348-serial-canary-daily';
import {canaryV1DuplicateReceipt,type UatCanaryDuplicateEnv} from './issue348-serial-canary-duplicate';
import {readCanaryFinalJournalProof,verifyCanaryFinalWorkbook} from './issue348-serial-canary-final-provider';
import {parseUatCutoverTabs,uatWorkbookCutoverEnv} from './issue348-serial-cutover-config';

export interface UatCanaryUndoEnv extends UatCanaryDuplicateEnv {
  ISSUE348_UAT_CANARY_UNDO_ENABLED?:string;
}

type Action='execute'|'arm'|'read';
type Evidence={operation_token:string;job_id:string;epoch_id:string;expense_id:string;trace_id:string;
  source_digest:string;source_revision:number;current_revision:number;state:string;undo_epoch:string|null};
const sha=/^[a-f0-9]{64}$/;
const duplicateEpoch=/^canary_duplicate_[a-f0-9]{32}$/;
const undoEpoch=/^canary_epoch_[a-f0-9]{32}$/;
const integrity=`(SELECT count(*) FROM sqlite_schema WHERE type='trigger' AND tbl_name='issue348_uat_canary_undo_grants'
  AND name IN ('issue348_uat_canary_undo_grant_insert','issue348_uat_canary_undo_grant_revoke',
    'issue348_uat_canary_undo_grant_no_delete'))=3
  AND (SELECT count(*) FROM sqlite_schema WHERE type='trigger' AND tbl_name='issue348_uat_canary_undo_receipts'
    AND name IN ('issue348_uat_canary_undo_receipt_insert','issue348_uat_canary_undo_receipt_arm',
      'issue348_uat_canary_undo_receipt_no_delete'))=3`;
const unavailable={status:409,body:{error:'CANARY_UNDO_NOT_READY'}};
const unknown={status:503,body:{error:'CANARY_UNDO_UNVERIFIED'}};

export async function controlUatCanaryUndo(action:Action,env:UatCanaryUndoEnv,context:UatCanaryCutoverContext,
  preimage:string|null,finalProof:string|null,epoch:string|null,expectedUndo:string|null){
  if(!preimage||!sha.test(preimage)||!finalProof||!sha.test(finalProof)||!epoch||!duplicateEpoch.test(epoch)||
    (expectedUndo!==null&&!undoEpoch.test(expectedUndo)))return {status:400,body:{error:'CANARY_UNDO_INPUT_INVALID'}};
  const {db,book,binding,proof,version,stable,readySql,readyArgs}=context;
  const cutover=()=>db.prepare(readySql).bind(...readyArgs);
  const v1=canaryV1DuplicateReceipt(context,preimage,finalProof);
  const scope=`WITH v1 AS (${v1.scope})
    SELECT a.*,r.revision AS current_revision,x.epoch_id AS undo_epoch FROM v1 a
    JOIN expense_events s ON s.expense_id=a.expense_id AND s.trace_id=a.trace_id AND s.serial_source_namespace IS NULL
    JOIN stable_source_revision r ON r.singleton=1
    LEFT JOIN issue348_uat_canary_undo_receipts receipt ON receipt.final_operation=a.operation_token
      AND receipt.duplicate_epoch_id=a.duplicate_epoch_id
    LEFT JOIN sync_jobs u ON u.entity_type='EXPENSE' AND u.entity_key=s.expense_id AND u.entity_version=2
    LEFT JOIN stable_recovery_epochs x ON x.spreadsheet_id=? AND x.target_type='EXPENSE'
      AND x.target_key=s.expense_id AND x.target_version=2 AND x.state='ARMED'
    WHERE a.duplicate_epoch_id=? AND a.duplicate_state='COMPLETE' AND ${integrity}
      AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=a.duplicate_epoch_id)
      AND NOT EXISTS(SELECT 1 FROM stable_workbook_claims)
      AND NOT EXISTS(SELECT 1 FROM serial_pilot_rounds)
      AND NOT EXISTS(SELECT 1 FROM expense_events other WHERE other.expense_id<>s.expense_id)
      AND NOT EXISTS(SELECT 1 FROM sync_jobs other WHERE other.job_id IS NOT a.job_id
        AND (receipt.undo_job_id IS NULL OR other.job_id IS NOT receipt.undo_job_id))
      AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes)
      AND ((a.state='DUPLICATE_VERIFIED' AND s.status='CONFIRMED' AND s.version=1 AND u.entity_version IS NULL
            AND receipt.final_operation IS NULL AND x.epoch_id IS NULL AND r.revision=a.source_revision)
       OR (s.status='CANCELLED' AND s.version=2 AND u.job_id=receipt.undo_job_id AND u.status='PENDING' AND u.trace_id=s.trace_id
            AND u.attempt_count=0 AND u.lease_token IS NULL AND u.lease_until IS NULL
            AND r.revision=receipt.source_revision AND r.revision>a.source_revision
            AND ((a.state='UNDONE' AND receipt.undo_epoch_id IS NULL AND x.epoch_id IS NULL)
              OR (a.state='ARMED_UNDO' AND x.epoch_id=receipt.undo_epoch_id
                AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=x.epoch_id)))
            AND (SELECT count(*) FROM expense_audit_log z WHERE z.expense_id=s.expense_id AND z.action='UNDO')=1
            AND EXISTS(SELECT 1 FROM expense_audit_log z
              JOIN continuous_canary_operator c ON c.spreadsheet_id=? AND c.expense_id=s.expense_id AND c.trace_id=s.trace_id
              JOIN expense_documents d ON d.document_id=c.document_id AND d.expense_id=s.expense_id AND d.status='CANCELLED'
                AND d.updated_at=s.updated_at
              WHERE z.audit_id=receipt.audit_id AND z.expense_id=s.expense_id AND z.action='UNDO' AND z.created_at=s.updated_at
                AND z.actor_employee_id IS NULL AND z.branch_id IS NULL AND json_valid(z.before_json) AND json_valid(z.after_json)
                AND json_extract(z.before_json,'$.status')='CONFIRMED' AND json_extract(z.before_json,'$.version')=1
                AND json_extract(z.after_json,'$.status')='CANCELLED' AND json_extract(z.after_json,'$.version')=2)))`;
  const bound=[...v1.bound,book,epoch,book];
  const read=async()=>{
    if(!stable())return null;
    const [release,evidence]=await db.batch<Evidence>([cutover(),db.prepare(scope).bind(...bound)]);
    const row=evidence?.results?.[0];
    if(release?.success!==true||release.results?.length!==1||evidence?.success!==true||evidence.results?.length!==1||
      !row||!stable()||(expectedUndo&&row.undo_epoch!==expectedUndo)||
      (row.undo_epoch!==null&&!undoEpoch.test(row.undo_epoch)))return null;
    return row;
  };
  const observed=(row:Evidence)=>({status:200,body:{
    state:row.state,proofSha256:proof,finalProofDigest:finalProof,workerVersion:version,duplicateEpoch:epoch,
    ...(row.undo_epoch?{undoEpoch:row.undo_epoch}:{}),
  }});
  const complete=(row:Evidence)=>row.state==='ARMED_UNDO'||action==='execute'&&row.state==='UNDONE';
  const before=await read();
  if(!before)return unavailable;
  if(action==='read'||complete(before))return observed(before);

  const writer=env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL,key=env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64,tabs=env.ISSUE348_UAT_CUTOVER_TABS;
  const ids=parseUatCutoverTabs(tabs);
  const valid=()=>stable()&&env.ISSUE348_UAT_CANARY_UNDO_ENABLED==='true'&&env.ISSUE348_UAT_CUTOVER_TABS===tabs&&
    env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL===writer&&env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64===key;
  if(!ids||!writer||!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(writer)||(action==='execute'&&!key)||!valid()||
    before.state!==(action==='execute'?'DUPLICATE_VERIFIED':'UNDONE'))return unavailable;
  const phase=action==='execute'?'EXECUTE':'ARM';
  const writerHash=await serialUatDigest([serialUatNamespace,'canary-undo-writer',writer]);
  const live=`WITH target AS (${scope})
    SELECT g.isolation_sha256,g.expires_at FROM target a JOIN issue348_uat_canary_undo_grants g
      ON g.final_operation=a.operation_token AND g.duplicate_epoch_id=a.duplicate_epoch_id AND g.phase=?
        AND g.worker_version=? AND g.binding_sha256=? AND g.writer_sha256=?
    WHERE a.operation_token=? AND a.job_id=? AND a.state=? AND a.current_revision=?
      AND g.revoked_at IS NULL AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
      AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name='malipang-jobs'
        AND f.job_key IN ('EXPENSE:'||a.expense_id||':1','EXPENSE:'||a.expense_id||':2')
        AND f.status='OPEN' AND f.error='DEAD_LETTER_MAX_RETRIES')`;
  const liveArgs=[...bound,phase,version,binding,writerHash,before.operation_token,before.job_id,before.state,before.current_revision];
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
  const require=(sql:string,args:unknown[])=>db.prepare(`SELECT CASE WHEN EXISTS(${sql}) THEN 1 ELSE json_extract('invalid','$') END AS ok`).bind(...args);
  const transactionGuard=()=>require(selected,selectedArgs);
  const additionalGuards=()=>[require(readySql,readyArgs)];
  const sheets=Object.assign(uatWorkbookCutoverEnv(db,book,writer,key??'',ids),{
    CONTINUOUS_CANARY_OPERATOR_ENABLED:'true',CONTINUOUS_DAILY_ENABLED:'true',STABLE_CANCELLATION_PREIMAGE_ENABLED:'true',
    SHEETS_SYNC_ENABLED:'true',SERIAL_JOB_PROVENANCE_ENABLED:'true',
  });
  const job:SheetsSyncJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityVersion:1,entityKey:before.expense_id,traceId:before.trace_id};
  const verifyProvider=async()=>{
    const retained=await readCanaryFinalJournalProof(sheets,job,{operation:before.operation_token,jobId:before.job_id,
      epochId:before.epoch_id,binding,sourceDigest:before.source_digest,sourceRevision:before.source_revision});
    return retained?.digest===finalProof&&verifyCanaryFinalWorkbook(sheets,job,retained,authorize,new ReviewRequestBudget(48,'invocation'));
  };
  const requireChange=()=>db.prepare("SELECT CASE WHEN changes()=1 THEN 1 ELSE json_extract('invalid','$') END AS ok");
  const executionReceipt=(auditId:string)=>[
    db.prepare(`INSERT INTO issue348_uat_canary_undo_receipts(final_operation,duplicate_epoch_id,undo_job_id,audit_id,source_revision,undone_at)
      SELECT ?,?,j.job_id,?,r.revision,strftime('%Y-%m-%dT%H:%M:%fZ','now') FROM stable_source_revision r
      JOIN sync_jobs j ON j.entity_type='EXPENSE' AND j.entity_key=? AND j.entity_version=2 AND j.trace_id=?
      WHERE r.singleton=1 AND j.job_id IS NOT NULL`).bind(before.operation_token,epoch,auditId,job.entityKey,job.traceId),
    requireChange(),
  ];
  const armReceipt=(newEpoch:string)=>[
    db.prepare(`UPDATE issue348_uat_canary_undo_receipts SET undo_epoch_id=?,armed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE final_operation=? AND duplicate_epoch_id=? AND source_revision=? AND undo_epoch_id IS NULL`)
      .bind(newEpoch,before.operation_token,epoch,before.current_revision),
    requireChange(),
  ];
  try{
    await operateUatCanaryUndo(sheets,phase==='EXECUTE'?'UNDO':'ARM',job.entityKey,job.traceId,
      {valid,transactionGuard,additionalGuards,verifyProvider,executionReceipt,armReceipt});
  }catch{
    const existing=await read();
    return existing&&complete(existing)?observed(existing):unknown;
  }
  const after=await read();
  return after&&complete(after)?observed(after):unknown;
}
