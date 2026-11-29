import type {Env,SheetsSyncJob} from '../types';
import {recoveryGateConfigured} from './stable-recovery-admission';
import {newStableSourcePredicate} from './stable-source-cutover';

export const CONTINUOUS_CANCEL_PRE_CUTOVER_HOLD_UNCERTAIN='CONTINUOUS_CANCEL_PRE_CUTOVER_HOLD_UNCERTAIN';

/** Park both untouched deliveries before either can acquire a job lease or
 * pause the workbook. A review hold does not certify any provider outcome. */
export async function holdPreCutoverUndoPair(env:Env,job:SheetsSyncJob):Promise<boolean>{
 const db=env.DB,book=env.GOOGLE_SPREADSHEET_ID;
 const enabled=()=>env.STABLE_SCOPED_REVIEW_ENABLED==='true'&&!recoveryGateConfigured(env)&&
  env.CONTINUOUS_NORMAL_QUEUE_PILOT_ENABLED!=='true'&&env.CONTINUOUS_NORMAL_NOTICE_HANDOFF_ENABLED!=='true';
 if(!book||!enabled()||job.entityType!=='EXPENSE'||(job.entityVersion!==1&&job.entityVersion!==2))return false;

 let held:D1Result<{entity_version:number}>;
 try{
  held=await db.prepare(`WITH pair AS MATERIALIZED (
   SELECT job_id FROM sync_jobs
   WHERE entity_type='EXPENSE' AND entity_key=? AND entity_version IN (1,2)
     AND status='PENDING' AND attempt_count=0 AND lease_token IS NULL AND lease_until IS NULL
 ), unadmitted AS MATERIALIZED (
   SELECT e.expense_id FROM expense_events e
   JOIN continuous_daily_cutovers cut ON cut.spreadsheet_id=? AND cut.state='ACTIVE'
   WHERE e.expense_id=? AND e.status='CANCELLED' AND e.version=2
     AND julianday(e.created_at)<=julianday(e.updated_at) AND julianday(e.updated_at)<julianday(cut.activated_at)
     AND ${newStableSourcePredicate('EXPENSE')}
     AND NOT EXISTS(SELECT 1 FROM continuous_daily_pre_cutover_expenses p WHERE p.spreadsheet_id=cut.spreadsheet_id AND p.expense_id=e.expense_id)
     AND NOT EXISTS(SELECT 1 FROM continuous_daily_post_cutover_expenses p WHERE p.spreadsheet_id=cut.spreadsheet_id AND p.expense_id=e.expense_id)
     AND NOT EXISTS(SELECT 1 FROM continuous_daily_source_admissions a WHERE a.spreadsheet_id=cut.spreadsheet_id AND a.expense_id=e.expense_id)
     AND NOT EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.spreadsheet_id=cut.spreadsheet_id AND c.state='REVIEW')
     AND NOT EXISTS(SELECT 1 FROM stable_recovery_epochs r WHERE r.spreadsheet_id=cut.spreadsheet_id AND r.state IN ('ARMED','REVIEW'))
     AND NOT EXISTS(SELECT 1 FROM stable_projection_writes p WHERE p.entity_type='EXPENSE' AND (p.entity_id=e.expense_id OR substr(p.entity_id,1,length(e.expense_id)+1)=e.expense_id||'|'))
     AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes w WHERE w.entity_type='EXPENSE' AND (w.entity_id=e.expense_id OR substr(w.entity_id,1,length(e.expense_id)+1)=e.expense_id||'|'))
     AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents i WHERE i.entity_id=e.expense_id)
     AND NOT EXISTS(SELECT 1 FROM sheet_row_index i WHERE i.entity_key=e.expense_id OR substr(i.entity_key,1,length(e.expense_id)+1)=e.expense_id||'|')
     AND NOT EXISTS(SELECT 1 FROM sync_jobs j WHERE j.entity_type='EXPENSE' AND j.entity_key=e.expense_id AND j.entity_version NOT IN (1,2))
     AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name='malipang-jobs' AND f.status='OPEN' AND f.job_key IN ('EXPENSE:'||e.expense_id||':1','EXPENSE:'||e.expense_id||':2'))
 )
 UPDATE sync_jobs
 SET status='REVIEW',last_error='CONTINUOUS_CANCEL_PRE_CUTOVER_REVIEW',
     updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),next_attempt_at=NULL
 WHERE job_id IN (SELECT job_id FROM pair) AND entity_key IN (SELECT expense_id FROM unadmitted)
   AND (SELECT count(*) FROM pair)=2
 RETURNING entity_version`).bind(job.entityKey,book,job.entityKey,job.entityKey).all<{entity_version:number}>();
 }catch(cause){
  throw new Error(CONTINUOUS_CANCEL_PRE_CUTOVER_HOLD_UNCERTAIN,{cause});
 }
 if(env.DB!==db||env.GOOGLE_SPREADSHEET_ID!==book||!enabled()||held.success!==true||!Array.isArray(held.results))throw Error(CONTINUOUS_CANCEL_PRE_CUTOVER_HOLD_UNCERTAIN);
 if(held.results.length===0)return false;
 const versions=new Set(held.results.map(row=>row.entity_version));
 if(held.results.length!==2||!versions.has(1)||!versions.has(2))throw Error(CONTINUOUS_CANCEL_PRE_CUTOVER_HOLD_UNCERTAIN);
 return true;
}
