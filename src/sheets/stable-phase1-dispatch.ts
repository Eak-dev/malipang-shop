import type {ReviewRequestBudget} from './review-request-budget';
import {STABLE_TERMINAL_HOLD} from './sheet-terminal-hold';
import type {Env,SheetsSyncJob} from '../types';
import {claimSheetSyncJob,deletedExpenseOutboxAbsent,ensureSheetSyncOutbox,syncJob,STABLE_NONFINANCIAL_COMPLETION_UNCERTAIN,type SheetSyncOutcome} from './sync';
import {newStableSourcePredicate} from './stable-source-cutover';
import {runStableExpenseJob} from './stable-expense-job';
import {runStablePersonalJob} from './stable-personal-job';
import {stableWorkbookInReview,withStableWorkbookClaim,STABLE_NOTICE_READ_DEFERRED,STABLE_NONFINANCIAL_JOB_CLOSED} from './stable-workbook-claim';
import {stableFaultReason} from './stable-fault';
import {stableRecoveryGateBlocked,STABLE_RECOVERY_BLOCKED} from './stable-recovery-admission';
import {STABLE_SHEETS_PACING_BLOCKED,STABLE_SHEETS_PACING_UNAVAILABLE,pacingPreflightBlocked,stablePacingConfigured} from './stable-sheet-pacing';
import {assertContinuousDailyActivated} from './continuous-daily-route';
import {runStableExpenseCancellationJob} from './stable-expense-cancellation-job';
import {recordCanaryDuplicateDelivery} from './canary-duplicate-receipt';
import {normalNoticeHandoffReady} from './continuous-normal-notice-handoff';
import {assertContinuousNoticeActivation} from './continuous-notice-activation';
import {holdPreCutoverUndoPair} from './continuous-pre-cutover-undo-review';
import {releaseBDeliveryRequiresRetry} from './release-b-queue';

/** BLOCKED: the workbook claim awaits operator review. The durable outbox row
 * is kept unchanged and scheduled recovery re-sends it after the review. */
export type StablePhase1Outcome=SheetSyncOutcome|'REVIEW'|'BLOCKED'|'CONTINUE'|'DEFERRED'|'SCOPED_B_RETRY';
export const isStableWorkbookBusy=(error:unknown):boolean=>error instanceof Error&&error.message==='STABLE_WORKBOOK_BUSY';
export const isStableWorkbookReview=(error:unknown):boolean=>error instanceof Error&&error.message==='STABLE_WORKBOOK_REVIEW';

/** Count the directly updated job, not D1 total changes including alert triggers. */
export async function holdStableSyncJob(env:Env,job:SheetsSyncJob,lease:string,reason:string):Promise<void>{
 const result=await env.DB.prepare("UPDATE sync_jobs SET status='REVIEW',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),next_attempt_at=NULL,lease_until=NULL,lease_token=NULL,last_error=? WHERE entity_type=? AND entity_key=? AND entity_version=? AND status='PROCESSING' AND lease_token=? RETURNING job_id").bind(reason,job.entityType,job.entityKey,job.entityVersion,lease).all<{job_id:string}>();
 if(result.success!==true||!Array.isArray(result.results)||result.results.length!==1||typeof result.results[0]?.job_id!=='string'||!result.results[0].job_id)throw Error('STABLE_JOB_HOLD_UNCERTAIN');
}

/** Default-off routing. An old financial record is held, never sent through
 * its legacy numeric-row writer. Other workers share the workbook claim. */
export async function dispatchStablePhase1(env:Env,job:SheetsSyncJob,attempt=1,invocationBudget?:ReviewRequestBudget):Promise<StablePhase1Outcome>{
 if(await releaseBDeliveryRequiresRetry(env,job))return 'SCOPED_B_RETRY';
 if(await deletedExpenseOutboxAbsent(env,job))return 'IGNORED';
 // Reject the unready experimental route before any outbox, lease, workbook
 // claim or legacy write can mutate a potentially mislabeled live binding.
 await assertContinuousNoticeActivation(env,job);
 const dailyTarget=job.entityType==='EXPENSE'?await assertContinuousDailyActivated(env):null;
 if(env.STABLE_PHASE1_ENABLED!=='true')return syncJob(env,job,attempt);
 if(env.SHEETS_SYNC_ENABLED!=='true')return 'IGNORED';
 // Checked before taking a job lease, so a retained review neither spends an
 // attempt nor rewrites the job on every delivery.
 if(await stableWorkbookInReview(env)){await ensureSheetSyncOutbox(env,job);return 'BLOCKED';}
 if(await stableRecoveryGateBlocked(env,job)||await pacingPreflightBlocked(env)){await ensureSheetSyncOutbox(env,job);return 'BLOCKED';}
 // A deferred preflight has not touched Sheets in that invocation. Before
 // resuming, conservatively hold any prior attempts or projections until they
 // can be positively reverified; a missing row alone is not provider proof.
 if(job.entityType==='EXPENSE'&&env.CONTINUOUS_NORMAL_NOTICE_HANDOFF_ENABLED==='true'){
  const deferred=await env.DB.prepare("SELECT attempt_count FROM sync_jobs WHERE entity_type='EXPENSE' AND entity_key=? AND entity_version=? AND status='PENDING' AND last_error='NORMAL_NOTICE_HANDOFF_NOT_READY'").bind(job.entityKey,job.entityVersion).first<{attempt_count:number}>();
  if(deferred&&await normalNoticeHandoffReady(env)){
   const prior=await env.DB.prepare(`SELECT 1 AS present WHERE ? > 0 OR EXISTS(SELECT 1 FROM stable_projection_writes p WHERE p.entity_type='EXPENSE' AND (p.entity_id=? OR substr(p.entity_id,1,length(?)+1)=?||'|')) OR EXISTS(SELECT 1 FROM stable_expense_cancellation_writes p WHERE p.entity_type='EXPENSE' AND (p.entity_id=? OR substr(p.entity_id,1,length(?)+1)=?||'|')) OR EXISTS(SELECT 1 FROM sheet_row_index i WHERE i.entity_key=? OR substr(i.entity_key,1,length(?)+1)=?||'|') OR EXISTS(SELECT 1 FROM continuous_publication_intents i WHERE i.entity_id=?)`).bind(deferred.attempt_count,job.entityKey,job.entityKey,job.entityKey,job.entityKey,job.entityKey,job.entityKey,job.entityKey,job.entityKey,job.entityKey,job.entityKey).first<{present:number}>();
   if(prior){
    // Close the prior transient incident so a later, materially different
    // hold creates its own durable owner notification even if the first was sent.
    const result=await env.DB.batch([
     env.DB.prepare("UPDATE sync_alert_incidents SET state='CLOSED',closed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE kind='JOB' AND state='OPEN' AND source_id IN (SELECT job_id FROM sync_jobs WHERE entity_type='EXPENSE' AND entity_key=? AND entity_version=? AND status='PENDING' AND last_error='NORMAL_NOTICE_HANDOFF_NOT_READY')").bind(job.entityKey,job.entityVersion),
     env.DB.prepare("UPDATE sync_jobs SET status='REVIEW',last_error='NORMAL_NOTICE_PRIOR_REVERIFY_REQUIRED',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE entity_type='EXPENSE' AND entity_key=? AND entity_version=? AND status='PENDING' AND last_error='NORMAL_NOTICE_HANDOFF_NOT_READY'").bind(job.entityKey,job.entityVersion)
    ]);
    if(result.length!==2||result.some(x=>x.success!==true)||!Number.isSafeInteger(result[1]!.meta?.changes))throw Error('NOTICE_PRIOR_HOLD_UNCERTAIN');return result[1]!.meta.changes===1?'REVIEW':'BUSY';
   }
  }
 }
 if(job.entityType!=='EXPENSE'&&job.entityType!=='PERSONAL_USE'){try{return await withStableWorkbookClaim(env,()=>syncJob(env,job,attempt),job);}catch(error){if(error instanceof Error&&error.message===STABLE_NONFINANCIAL_COMPLETION_UNCERTAIN)return 'REVIEW';if(error instanceof Error&&[STABLE_TERMINAL_HOLD,STABLE_NONFINANCIAL_JOB_CLOSED].includes(error.message))return 'BLOCKED';throw error;}}
 if(dailyTarget&&await holdPreCutoverUndoPair(env,job))return 'REVIEW';
 // An unattempted Undo whose original confirmation already needs review
 // cannot prove an unwritten predecessor. Hold this exact job before taking
 // a workbook claim or writing the notice, so it cannot fence unrelated work.
 // This is not proof that the original provider operation was absent; both
 // versions remain available for separately reviewed reconciliation.
 if(job.entityType==='EXPENSE'&&job.entityVersion===2&&dailyTarget){
  const db=env.DB,book=env.GOOGLE_SPREADSHEET_ID;
  const held=await db.prepare(`UPDATE sync_jobs AS j SET status='REVIEW',last_error='CONTINUOUS_CANCEL_PREDECESSOR_REVIEW',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),next_attempt_at=NULL
   WHERE j.entity_type='EXPENSE' AND j.entity_key=? AND j.entity_version=2 AND j.status='PENDING' AND j.attempt_count=0 AND j.lease_token IS NULL AND j.lease_until IS NULL AND (j.last_error IS NULL OR j.last_error='')
   AND EXISTS(SELECT 1 FROM expense_events e WHERE e.expense_id=j.entity_key AND e.status='CANCELLED' AND e.version=2)
   AND EXISTS(SELECT 1 FROM sync_jobs prior WHERE prior.entity_type='EXPENSE' AND prior.entity_key=j.entity_key AND prior.entity_version=1 AND prior.status='REVIEW')
   AND NOT EXISTS(SELECT 1 FROM stable_projection_writes p WHERE p.entity_type='EXPENSE' AND (p.entity_id=j.entity_key OR substr(p.entity_id,1,length(j.entity_key)+1)=j.entity_key||'|'))
   AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes w WHERE w.entity_type='EXPENSE' AND (w.entity_id=j.entity_key OR substr(w.entity_id,1,length(j.entity_key)+1)=j.entity_key||'|'))
   AND NOT EXISTS(SELECT 1 FROM sheet_row_index i WHERE i.entity_key=j.entity_key OR substr(i.entity_key,1,length(j.entity_key)+1)=j.entity_key||'|')
   AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name='malipang-jobs' AND f.job_key='EXPENSE:'||j.entity_key||':2' AND f.status='OPEN' AND f.error='DEAD_LETTER_MAX_RETRIES')`).bind(job.entityKey).run();
  if(env.DB!==db||env.GOOGLE_SPREADSHEET_ID!==book||held.success!==true||!Number.isSafeInteger(held.meta?.changes))throw Error('CANCEL_PREDECESSOR_HOLD_UNCERTAIN');
  if(Number(held.meta.changes)===1)return 'REVIEW';
 }
 // Local mock containment only: an expired lease is not evidence that a
 // provider request stopped. Preserve the claim and in-flight journal, and
 // stop this exact attested job for reconciliation instead of BUSY redelivery.
 if(env.APP_ENV==='test'&&env.SERIAL_MOCK_CONTINUATION_ENABLED==='true'&&env.STABLE_REDRIVE_HOLD_ENABLED==='true'&&job.entityType==='EXPENSE'){
  const db=env.DB,book=env.GOOGLE_SPREADSHEET_ID,version=env.CF_VERSION_METADATA?.id;
  if(typeof version!=='string'||!version)throw Error('SERIAL_EXPIRED_HOLD_UNCERTAIN');
  const held=await db.prepare(`UPDATE sync_jobs AS j SET status='REVIEW',last_error='SERIAL_EXPIRED_PROVIDER_UNCERTAIN',next_attempt_at=NULL,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
   WHERE j.entity_type='EXPENSE' AND j.entity_key=? AND j.entity_version=? AND j.trace_id=? AND j.status='PROCESSING' AND j.lease_token IS NOT NULL AND j.lease_until IS NOT NULL AND j.lease_until<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
   AND EXISTS(SELECT 1 FROM serial_pilot_attested_handoffs h JOIN stable_recovery_epochs e ON e.epoch_id=h.successor_epoch_id AND e.spreadsheet_id=h.spreadsheet_id AND e.target_type='EXPENSE' AND e.target_key=j.entity_key AND e.target_version=j.entity_version AND e.state='ARMED'
    JOIN stable_workbook_claims c ON c.spreadsheet_id=h.spreadsheet_id AND c.state IN ('HELD','REVIEW') AND ((c.phase='SERIAL_PILOT_ADOPTED' AND c.operation_token=h.claim_token) OR (c.phase='SERIAL_CONTINUATION' AND EXISTS(
      SELECT 1 FROM serial_pilot_continuation_sessions s JOIN serial_pilot_continuation_permits permit ON permit.epoch_id=s.epoch_id AND permit.job_id=s.job_id AND permit.operation_token=c.operation_token AND j.serial_provenance_version=1 AND permit.lease_token=j.lease_token AND permit.lease_generation>0 AND permit.lease_generation<=j.serial_lease_generation AND permit.worker_version=h.worker_version
      JOIN serial_pilot_continuation_authorizations auth ON auth.operation_token=permit.operation_token AND auth.epoch_id=permit.epoch_id AND auth.job_id=permit.job_id AND auth.lease_token=permit.lease_token AND auth.lease_generation=permit.lease_generation AND auth.worker_version=permit.worker_version
      WHERE s.epoch_id=h.successor_epoch_id AND s.job_id=j.job_id AND s.spreadsheet_id=h.spreadsheet_id AND s.nonce=h.nonce)))
    JOIN stable_recovery_operations o ON o.epoch_id=e.epoch_id AND o.operation_token=c.operation_token AND o.state='ADMITTED'
    JOIN stable_projection_writes p ON p.spreadsheet_id=h.spreadsheet_id AND p.operation_token=c.operation_token AND p.entity_type='EXPENSE' AND p.source_version=j.entity_version AND (p.entity_id=j.entity_key OR substr(p.entity_id,1,length(j.entity_key)+1)=j.entity_key||'|') AND p.state IN ('IN_FLIGHT','REVIEW')
    WHERE h.successor_job_id=j.job_id AND h.spreadsheet_id=?) RETURNING job_id`).bind(job.entityKey,job.entityVersion,job.traceId,book).all<{job_id:string}>();
  if(env.DB!==db||env.GOOGLE_SPREADSHEET_ID!==book||env.CF_VERSION_METADATA?.id!==version||env.APP_ENV!=='test'||env.SERIAL_MOCK_CONTINUATION_ENABLED!=='true'||env.STABLE_REDRIVE_HOLD_ENABLED!=='true'||held.success!==true||!Array.isArray(held.results)||held.results.length>1)throw Error('SERIAL_EXPIRED_HOLD_UNCERTAIN');
  if(held.results.length===1)return 'REVIEW';
 }
 const lease=await claimSheetSyncJob(env,job);
 if(!lease){
  // Reservation can win after the initial read; the D1 lease fence lost safely.
  if(await releaseBDeliveryRequiresRetry(env,job))return 'SCOPED_B_RETRY';
  // A terminal financial record blocks the atomic lease CAS; ACK this
  // duplicate without requeueing or resolving the terminal event.
  const current=await env.DB.prepare(`SELECT s.status,EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name='malipang-jobs' AND f.job_key=s.entity_type||':'||s.entity_key||':'||s.entity_version AND f.status='OPEN' AND f.error='DEAD_LETTER_MAX_RETRIES') AS terminal_hold FROM sync_jobs s WHERE s.entity_type=? AND s.entity_key=? AND s.entity_version=?`).bind(job.entityType,job.entityKey,job.entityVersion).first<{status:string;terminal_hold:number}>();
  if(Number(current?.terminal_hold)===1)return 'BLOCKED';
  if(!current&&await deletedExpenseOutboxAbsent(env,job))return 'IGNORED';
  if(current?.status==='COMPLETED'){await recordCanaryDuplicateDelivery(env,job);return 'IGNORED';}
  return current?.status==='REVIEW'?'REVIEW':'BUSY';
 }
 const hold=async(reason:string)=>holdStableSyncJob(env,job,lease,reason);
 try{
  const eligible=await env.DB.prepare(`SELECT 1 AS ok WHERE ${newStableSourcePredicate(job.entityType)}`).bind(job.entityKey).first<{ok:number}>();
  if(!eligible){await hold('STABLE_HISTORICAL_OR_SOURCE_REVIEW');return 'REVIEW';}
  if(job.entityType==='EXPENSE'){
   const current=dailyTarget?await env.DB.prepare("SELECT status,version FROM expense_events WHERE expense_id=?").bind(job.entityKey).first<{status:string;version:number}>():null;
   const result=dailyTarget&&current?.status==='CANCELLED'&&current.version===job.entityVersion
    ?await runStableExpenseCancellationJob(env,job,lease,invocationBudget):await runStableExpenseJob(env,job,lease,invocationBudget);
   return result==='COMPLETED'?'PROCESSED':result==='CONTINUE'?(stablePacingConfigured(env)?'CONTINUE':'BUSY'):'REVIEW';
  }
  await runStablePersonalJob(env,job,lease);return 'PROCESSED';
 }catch(error){
  if(error instanceof Error&&error.message===STABLE_TERMINAL_HOLD){return 'BLOCKED';}
  // The handoff readiness check happens before this invocation acquires a
  // workbook claim or sends a Sheets request. Earlier projections may exist,
  // so retain the expense and report the exact failure rather than cancel it.
  if(error instanceof Error&&error.message==='NORMAL_NOTICE_HANDOFF_NOT_READY'){
   const r=await env.DB.batch([
    env.DB.prepare("UPDATE sync_jobs SET status='PENDING',attempt_count=CASE WHEN attempt_count>0 THEN attempt_count-1 ELSE 0 END,last_error='NORMAL_NOTICE_HANDOFF_NOT_READY',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),next_attempt_at=NULL,lease_until=NULL,lease_token=NULL WHERE entity_type='EXPENSE' AND entity_key=? AND entity_version=? AND status='PROCESSING' AND lease_token=? AND attempt_count>=1").bind(job.entityKey,job.entityVersion,lease),
    env.DB.prepare("INSERT INTO sync_alert_incidents(kind,source_id,category,state,opened_at) SELECT 'JOB',j.job_id,'REVIEW','OPEN',strftime('%Y-%m-%dT%H:%M:%fZ','now') FROM sync_jobs j WHERE j.entity_type='EXPENSE' AND j.entity_key=? AND j.entity_version=? AND j.status='PENDING' AND j.last_error='NORMAL_NOTICE_HANDOFF_NOT_READY' AND changes()=1 AND NOT EXISTS(SELECT 1 FROM sync_alert_incidents i WHERE i.kind='JOB' AND i.source_id=j.job_id AND i.state='OPEN') ON CONFLICT DO NOTHING").bind(job.entityKey,job.entityVersion),
    env.DB.prepare("SELECT CASE WHEN EXISTS(SELECT 1 FROM sync_jobs j JOIN sync_alert_incidents i ON i.kind='JOB' AND i.source_id=j.job_id AND i.state='OPEN' WHERE j.entity_type='EXPENSE' AND j.entity_key=? AND j.entity_version=? AND j.status='PENDING' AND j.last_error='NORMAL_NOTICE_HANDOFF_NOT_READY') THEN 1 ELSE json_extract('invalid-json','$') END AS ok").bind(job.entityKey,job.entityVersion)
   ]);
   if(r.length!==3||r.some(x=>x.success!==true)||r[0]!.meta?.changes!==1)throw Error('NORMAL_NOTICE_DEFER_UNCERTAIN');return 'DEFERRED';
  }
  if(error instanceof Error&&[STABLE_RECOVERY_BLOCKED,STABLE_SHEETS_PACING_BLOCKED,STABLE_SHEETS_PACING_UNAVAILABLE,STABLE_NOTICE_READ_DEFERRED].includes(error.message)){
   const r=await env.DB.prepare("UPDATE sync_jobs SET status='PENDING',attempt_count=CASE WHEN attempt_count>0 THEN attempt_count-1 ELSE 0 END,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),next_attempt_at=NULL,lease_until=NULL,lease_token=NULL,last_error=? WHERE entity_type=? AND entity_key=? AND entity_version=? AND status='PROCESSING' AND lease_token=? AND attempt_count>=1").bind(error.message,job.entityType,job.entityKey,job.entityVersion,lease).run();
   if(r.success!==true||Number(r.meta?.changes)!==1)throw Error('STABLE_RECOVERY_DEFER_UNCERTAIN');
   return [STABLE_SHEETS_PACING_BLOCKED,STABLE_NOTICE_READ_DEFERRED].includes(error.message)?'BUSY':'BLOCKED';
  }
  const busy=isStableWorkbookBusy(error),review=isStableWorkbookReview(error);
  if(busy||review){
   const r=await env.DB.prepare("UPDATE sync_jobs SET status='PENDING',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),next_attempt_at=NULL,lease_until=NULL,lease_token=NULL,last_error=? WHERE entity_type=? AND entity_key=? AND entity_version=? AND status='PROCESSING' AND lease_token=?").bind(busy?'STABLE_WORKBOOK_BUSY':'STABLE_WORKBOOK_REVIEW',job.entityType,job.entityKey,job.entityVersion,lease).run();
   if(r.success!==true||Number(r.meta?.changes)!==1)throw Error('STABLE_JOB_RELEASE_UNCERTAIN');return busy?'BUSY':'BLOCKED';
  }
  // A failed provider or D1 acknowledgement holds the workbook claim. Only
  // this owned job is moved to review; no request is automatically replayed.
  console.error('stable-sync-review',{entityType:job.entityType,reason:stableFaultReason(error)});
  const current=await env.DB.prepare('SELECT status FROM sync_jobs WHERE entity_type=? AND entity_key=? AND entity_version=?').bind(job.entityType,job.entityKey,job.entityVersion).first<{status:string}>();
  if(current?.status==='PROCESSING')await hold('STABLE_SYNC_REVIEW');
  return 'REVIEW';
 }
}
