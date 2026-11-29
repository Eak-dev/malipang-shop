import type {Env} from '../types';
import {sha256Hex} from '../shared/ids';
import {continuousAdmissionIntegrity,continuousDailyCutoverIntegrity,continuousReportCutoverIntegrity} from '../sheets/continuous-daily-cutover';
import {stableSourceIntegrity} from '../sheets/stable-source-cutover';

export interface ExactUndoClaim {
 spreadsheet_id:string;
 claim_token:string;
 claim_created_at:string;
 claim_updated_at:string;
 notice_stamp:string;
 notice_identity:string;
 confirm_job:string;
 confirm_trace:string;
 confirm_updated_at:string;
 undo_job:string;
 undo_trace:string;
 undo_updated_at:string;
 expense_id:string;
 source_date:string;
 source_payment:string;
 source_created_at:string;
 source_updated_at:string;
 cutover_at:string;
 source_revision:number;
}

/** Locates the exact retained shape. Candidate uniqueness and a supplied
 * fingerprint are evidence boundaries, not permission to write. The provider
 * notice and all affected projections still require independent readback. */
export const exactUndoClaimSql=`SELECT
 c.spreadsheet_id,c.operation_token AS claim_token,c.created_at AS claim_created_at,
 c.updated_at AS claim_updated_at,c.notice_stamp,c.notice_identity,
 v1.job_id AS confirm_job,v1.trace_id AS confirm_trace,v1.updated_at AS confirm_updated_at,
 v2.job_id AS undo_job,v2.trace_id AS undo_trace,v2.updated_at AS undo_updated_at,
 e.expense_id,e.transaction_date AS source_date,e.payment_key AS source_payment,e.created_at AS source_created_at,
 e.updated_at AS source_updated_at,cut.activated_at AS cutover_at,r.revision AS source_revision
 FROM stable_workbook_claims c
 JOIN sync_jobs v2 ON v2.entity_type='EXPENSE' AND v2.entity_version=2
   AND v2.status='REVIEW' AND v2.attempt_count=1 AND v2.last_error='STABLE_SYNC_REVIEW'
   AND v2.lease_token IS NULL AND v2.lease_until IS NULL AND v2.next_attempt_at IS NULL
   AND (julianday(v2.updated_at)-julianday(c.updated_at))*86400.0 BETWEEN 0 AND 2
 JOIN sync_jobs v1 ON v1.entity_type=v2.entity_type AND v1.entity_key=v2.entity_key AND v1.entity_version=1
   AND v1.status='PENDING' AND v1.attempt_count=0 AND v1.last_error='STABLE_SHEETS_PACING_BLOCKED'
   AND v1.lease_token IS NULL AND v1.lease_until IS NULL AND v1.next_attempt_at IS NULL
   AND julianday(v1.updated_at)<julianday(c.created_at)
 JOIN expense_events e ON e.expense_id=v2.entity_key AND e.status='CANCELLED' AND e.version=2
 JOIN continuous_daily_cutovers cut ON cut.spreadsheet_id=c.spreadsheet_id AND cut.state='ACTIVE'
 CROSS JOIN stable_source_revision r
 WHERE c.spreadsheet_id=? AND c.state='REVIEW' AND c.phase='OPERATION' AND c.review_reason='UNCLASSIFIED_ERROR'
   AND length(c.notice_stamp)>0 AND length(c.notice_identity)>0
   AND julianday(e.created_at)<=julianday(e.updated_at)
   AND julianday(e.updated_at)<julianday(cut.activated_at)
   AND julianday(cut.activated_at)<julianday(c.created_at) AND julianday(c.created_at)<=julianday(c.updated_at)
   AND (SELECT count(*) FROM expense_audit_log undo WHERE undo.expense_id=e.expense_id AND undo.action='UNDO'
     AND undo.created_at=e.updated_at AND json_extract(undo.before_json,'$.status')='CONFIRMED'
     AND json_extract(undo.before_json,'$.version')=1 AND json_extract(undo.after_json,'$.status')='CANCELLED'
     AND json_extract(undo.after_json,'$.version')=2)=1
   AND r.singleton=1 AND ${stableSourceIntegrity} AND ${continuousDailyCutoverIntegrity}
   AND ${continuousReportCutoverIntegrity} AND ${continuousAdmissionIntegrity}
   AND EXISTS(SELECT 1 FROM stable_sync_cutover WHERE singleton=1 AND state='ACTIVE')
   AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources p WHERE p.entity_type='EXPENSE' AND p.entity_id=e.expense_id)
   AND (SELECT count(*) FROM continuous_report_cutover_attempts a WHERE a.spreadsheet_id=c.spreadsheet_id AND a.state='VERIFIED' AND a.stage IN ('DAILY_J','REPORTS','VIEWS'))=3
   AND NOT EXISTS(SELECT 1 FROM continuous_daily_pre_cutover_expenses p WHERE p.spreadsheet_id=c.spreadsheet_id AND p.expense_id=e.expense_id)
   AND NOT EXISTS(SELECT 1 FROM continuous_daily_post_cutover_expenses p WHERE p.spreadsheet_id=c.spreadsheet_id AND p.expense_id=e.expense_id)
   AND NOT EXISTS(SELECT 1 FROM continuous_daily_source_admissions p WHERE p.spreadsheet_id=c.spreadsheet_id AND p.expense_id=e.expense_id)
   AND NOT EXISTS(SELECT 1 FROM sync_jobs s WHERE s.entity_type='EXPENSE' AND s.entity_key=e.expense_id AND s.entity_version NOT IN (1,2))
   AND NOT EXISTS(SELECT 1 FROM stable_projection_writes p WHERE p.state<>'VERIFIED' OR p.operation_token=c.operation_token OR
     (p.entity_type='EXPENSE' AND (p.entity_id=e.expense_id OR substr(p.entity_id,1,length(e.expense_id)+1)=e.expense_id||'|')))
   AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes w WHERE w.state<>'VERIFIED' OR w.operation_token=c.operation_token OR
     (w.entity_type='EXPENSE' AND (w.entity_id=e.expense_id OR substr(w.entity_id,1,length(e.expense_id)+1)=e.expense_id||'|')))
   AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents i WHERE i.state IN ('IN_FLIGHT','REVIEW') OR i.entity_id=e.expense_id)
   AND NOT EXISTS(SELECT 1 FROM sheet_row_index i WHERE i.entity_key=e.expense_id OR substr(i.entity_key,1,length(e.expense_id)+1)=e.expense_id||'|')
   AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name='malipang-jobs' AND f.job_key IN ('EXPENSE:'||e.expense_id||':1','EXPENSE:'||e.expense_id||':2'))
   AND NOT EXISTS(SELECT 1 FROM continuous_notice_status_attempts n WHERE n.operation_token=c.operation_token)
   AND NOT EXISTS(SELECT 1 FROM continuous_review_notice_close n WHERE n.operation_token=c.operation_token)
   AND NOT EXISTS(SELECT 1 FROM continuous_final_notice_cleanup n WHERE n.operation_token=c.operation_token)
   AND NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs n WHERE n.operation_token=c.operation_token)
   AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches n WHERE n.operation_token=c.operation_token)
   AND NOT EXISTS(SELECT 1 FROM continuous_cutover_notice_release n WHERE n.operation_token=c.operation_token)
   AND NOT EXISTS(SELECT 1 FROM continuous_views_incident_recovery n WHERE n.operation_token=c.operation_token)
   AND NOT EXISTS(SELECT 1 FROM canary_unwritten_recovery n WHERE n.operation_token=c.operation_token)
   AND NOT EXISTS(SELECT 1 FROM canary_completed_recovery n WHERE n.operation_token=c.operation_token)
   AND NOT EXISTS(SELECT 1 FROM scoped_hold_incident_recovery n WHERE n.operation_token=c.operation_token)
   AND NOT EXISTS(SELECT 1 FROM monthly_report_intents WHERE state IN ('IN_FLIGHT','RECEIPT_IN_FLIGHT','REVIEW'))
   AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.operation_token=c.operation_token)
   AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.state='ADMITTED')
   AND (SELECT count(*) FROM stable_workbook_claims)=1
   AND NOT EXISTS(SELECT 1 FROM sync_jobs WHERE status='PROCESSING')
   AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox WHERE status='PROCESSING')
   AND NOT EXISTS(SELECT 1 FROM stable_recovery_epochs WHERE state IN ('ARMED','REVIEW'))`;

export async function readExactUndoClaim(env:Env):Promise<ExactUndoClaim|null>{
 const db=env.DB,book=env.GOOGLE_SPREADSHEET_ID;
 if(!book)return null;
 const result=await db.prepare(exactUndoClaimSql+' LIMIT 2').bind(book).all<ExactUndoClaim>();
 if(env.DB!==db||env.GOOGLE_SPREADSHEET_ID!==book||result.success!==true||!Array.isArray(result.results)||result.results.length!==1)return null;
 const claim=result.results[0];
 if(!claim||claim.spreadsheet_id!==book||!Number.isSafeInteger(claim.source_revision)||claim.source_revision<0||
    !/^exp_[A-Za-z0-9_-]{1,128}$/.test(claim.expense_id)||!/^\d{4}-\d{2}-\d{2}$/.test(claim.source_date))return null;
 return claim;
}

const preimageVersion='issue296-pre-cutover-undo-v1';
const preimageFields=[
 'spreadsheet_id','claim_token','claim_created_at','claim_updated_at','notice_stamp','notice_identity',
 'confirm_job','confirm_trace','confirm_updated_at','undo_job','undo_trace','undo_updated_at',
 'expense_id','source_date','source_payment','source_created_at','source_updated_at','cutover_at',
] as const;

export type ExactUndoPreimage=Omit<ExactUndoClaim,'source_revision'>;
export const exactUndoClaimJsonSql=`json_array('${preimageVersion}',${preimageFields.map(name=>`p.${name}`).join(',')})`;
export const exactUndoClaimJson=(claim:ExactUndoPreimage):string=>JSON.stringify([preimageVersion,...preimageFields.map(name=>claim[name])]);

export function parseExactUndoPreimage(json:string):ExactUndoPreimage|null{
 const values:unknown=JSON.parse(json);
 if(!Array.isArray(values)||values[0]!==preimageVersion||values.length!==preimageFields.length+1||
    values.slice(1).some(value=>typeof value!=='string'||value.length===0))return null;
 return Object.fromEntries(preimageFields.map((name,index)=>[name,values[index+1]])) as ExactUndoPreimage;
}

export function exactUndoClaimFingerprint(claim:ExactUndoPreimage):Promise<string>{
 return sha256Hex(new TextEncoder().encode(exactUndoClaimJson(claim)).buffer);
}
