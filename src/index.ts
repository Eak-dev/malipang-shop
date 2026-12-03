import {ReviewRequestBudget} from './sheets/review-request-budget';
import {InvocationBindingBudget} from './sheets/invocation-binding-budget';
import { AttendanceCoordinator } from "./durable/attendance-coordinator";
import { handleAdmin } from "./admin/handler";
import { createFailedJob,InboundBusyError,resolveFailedJobs } from "./db/repositories";
import { runScheduledMaintenance } from "./operations/maintenance";
import { processInbound } from "./router/process-event";
import { missingRuntimeConfig } from "./shared/env";
import { deletedExpenseOutboxAbsent,ensureSheetSyncOutbox,sheetSyncOutboxStatement,SHEET_SYNC_BUSY_RETRY_SECONDS,syncJob } from "./sheets/sync";
import {dispatchStablePhase1,isStableWorkbookBusy,isStableWorkbookReview} from './sheets/stable-phase1-dispatch';
import {isReleaseBEpoch,isReleaseBFailureFence,isReleaseBQueueFence,isReleaseBSource,readReleaseBTargets,readCompletedReleaseBDeliveries,readCompletedReleaseCDeliveries,releaseBDeliveryRequiresRetry,releaseBQueueChecksEnabled} from './sheets/release-b-queue';
import {CONTINUOUS_CANCEL_PRE_CUTOVER_HOLD_UNCERTAIN} from './sheets/continuous-pre-cutover-undo-review';
import {withStableWorkbookClaim,STABLE_NOTICE_READ_DEFERRED} from './sheets/stable-workbook-claim';
import {stableRecoveryGateBlocked,STABLE_RECOVERY_BLOCKED,recoveryGateConfigured,recoveryGateValid,activeStableRecoveryTarget,isRecoveryTarget,reserveArmedTargetRedelivery} from './sheets/stable-recovery-admission';
import {stablePacingConfigured,stablePacingValid,persistedStableBusyDelay,STABLE_SHEETS_PACING_BLOCKED,STABLE_SHEETS_PACING_UNAVAILABLE} from './sheets/stable-sheet-pacing';
import { processStaffConfigSyncJob,type StaffConfigSyncJob } from "./sheets/staff-config";
import { pushOwnerAlert } from "./line/api";
import { processLineNotificationMessage } from "./line/attendance-notification";
import { sweepSyncFailureAlerts,wakeSyncFailureAlerts,syncFailureAlertSchemaReady,syncAlertDurableEnabled } from "./line/sync-failure-alerts";
import { queueRetryDelaySeconds } from "./shared/retry";
import type { Env,QueueJob,SheetsSyncJob } from "./types";
import { handleLineWebhook } from "./webhook/handler";
export{AttendanceCoordinator};
function queueMessageAttempt(message:Message<QueueJob>):number{
  const attempts=Number((message as Message<QueueJob>&{attempts?:number}).attempts||1);
  return Number.isFinite(attempts)&&attempts>0?Math.floor(attempts):1;
}
type WorkbookQueueJob=QueueJob|StaffConfigSyncJob;
const isWorkbookQueueJob=(job:WorkbookQueueJob):job is SheetsSyncJob|StaffConfigSyncJob=>job.kind==='SHEETS_SYNC'||job.kind==='STAFF_CONFIG_SYNC';
function scopedExpenseKeys(messages: readonly Message<QueueJob>[]): string[] {
  return [...new Set(messages.flatMap(({body}) =>
    body.kind === 'SHEETS_SYNC' && isReleaseBSource(body) ? [body.entityKey] : []))];
}
async function retryScopedReleaseB(env: Env, message: Message<QueueJob>): Promise<boolean> {
  const job = message.body;
  if (job.kind !== 'SHEETS_SYNC' || !await releaseBDeliveryRequiresRetry(env, job)) return false;
  message.retry({delaySeconds:SHEET_SYNC_BUSY_RETRY_SECONDS});
  return true;
}
function retryDlqFailure(message: Message<QueueJob>, error: unknown): void {
  if (isReleaseBFailureFence(error)||isReleaseBQueueFence(error)) console.warn('RELEASE_B_QUEUE_RECONCILIATION_REQUIRED');
  else console.error('dlq-log', error);
  message.retry();
}
async function operationalBusyDelay(env:Env,job:WorkbookQueueJob):Promise<number>{
 if(!stablePacingConfigured(env)||!isWorkbookQueueJob(job))return SHEET_SYNC_BUSY_RETRY_SECONDS;
 const identity=job.kind==='STAFF_CONFIG_SYNC'?{entityType:'STAFF_CONFIG_SYNC',entityKey:job.employeeId,entityVersion:job.version}:
  job.kind==='SHEETS_SYNC'?{entityType:job.entityType,entityKey:job.entityKey,entityVersion:job.entityVersion}:null;
 return identity?persistedStableBusyDelay(env,identity):SHEET_SYNC_BUSY_RETRY_SECONDS;
}
export default{
  async fetch(request:Request,env:Env,ctx:ExecutionContext):Promise<Response>{
    const url=new URL(request.url),missing=missingRuntimeConfig(env);
    if(request.method==="GET"&&url.pathname==="/health")return Response.json({ok:missing.length===0,service:"malipang-backend-v5.2-solo",version:"5.2.0-rc.2",mode:env.RUNTIME_MODE,configured:missing.length===0,check:"configuration_only",readiness:"/admin/readiness",missing,now:new Date().toISOString()},{status:missing.length?503:200});
    if(missing.length)return Response.json({ok:false,error:"SERVICE_NOT_CONFIGURED",missing},{status:503});
    if(request.method==="POST"&&url.pathname==="/webhook/line")return handleLineWebhook(request,env,ctx);
    if(url.pathname.startsWith("/admin/"))return handleAdmin(request,env,ctx);
    return new Response("Not found",{status:404});
  },
  async queue(batch:MessageBatch<QueueJob>,env:Env,ctx:ExecutionContext):Promise<void>{
    // Experimental accounting only for one expense message in this exact
    // invocation. Mixed batches retain their prior behavior and cannot use
    // this evidence to enable PUBLISH. The hard PUBLISH gate remains closed.
    const single=batch.queue==='malipang-jobs'&&batch.messages.length===1?batch.messages[0]?.body:undefined;
    let bindingBudget=env.CONTINUOUS_PUBLICATION_ENABLED==='true'&&single?.kind==='SHEETS_SYNC'&&single.entityType==='EXPENSE'?new InvocationBindingBudget({d1:850,queue:8}):undefined;
    if(bindingBudget){const scope=bindingBudget.invocationScope();env={...env,DB:bindingBudget.wrapD1(env.DB,scope),JOB_QUEUE:bindingBudget.wrapQueue(env.JOB_QUEUE,scope),...(env.NOTICE_QUEUE?{NOTICE_QUEUE:bindingBudget.wrapQueue(env.NOTICE_QUEUE,scope)}:{})};}
    // Both scoped stages keep unresolved deliveries in the retry path. A
    // terminal receipt and the original request trace allow ACK in either queue.
    const releaseBKeys = releaseBQueueChecksEnabled(env) ? scopedExpenseKeys(batch.messages) : [];
    let scopedReads = 0;
    if (releaseBKeys.length) {
      scopedReads++;
      const targets = await readReleaseBTargets(env.DB, releaseBKeys).catch(() => new Set(releaseBKeys));
      if (targets.size) {
        scopedReads++;
        const completed = await readCompletedReleaseBDeliveries(env, targets).catch(() => new Map<string,string>());
        if (env.ISSUE348_ROUND_C_FINAL_NOTICE_ENABLED==='true') {
          scopedReads++;
          const successor = await readCompletedReleaseCDeliveries(env, targets).catch(() => new Map<string,string>());
          for (const [key,trace] of successor) {
            if (completed.has(key)) completed.delete(key);
            else completed.set(key,trace);
          }
        }
        let pending = false;
        const remaining = batch.messages.filter(message => {
          const job = message.body;
          if (job.kind !== 'SHEETS_SYNC' || !isReleaseBSource(job) || !targets.has(job.entityKey)) return true;
          const completeTrace = completed.get(job.entityKey);
          if (completeTrace && completeTrace===job.traceId) message.ack();
          else {
            pending = true;
            message.retry({delaySeconds: SHEET_SYNC_BUSY_RETRY_SECONDS});
          }
          return false;
        });
        if (pending && batch.queue === 'malipang-jobs-dlq') console.warn('RELEASE_B_QUEUE_RECONCILIATION_REQUIRED');
        if (!remaining.length) return;
        batch = {queue: batch.queue, messages: remaining};
      }
    }
    if(batch.queue==="malipang-jobs-dlq"){
      if(!syncAlertDurableEnabled(env)){
        // Flag off: the pre-candidate DLQ handling, unchanged.
        for(const message of batch.messages){const job=message.body as QueueJob|StaffConfigSyncJob;if(job.kind==='SYNC_ALERT_SWEEP'){message.ack();continue;}try{await createFailedJob(env,"malipang-jobs",job.traceId,job,"DEAD_LETTER_MAX_RETRIES");}catch(error){retryDlqFailure(message,error);continue;}const description=job.kind==="LINE_EVENT"?"LINE_EVENT":job.kind==="LINE_NOTIFICATION"?`LINE_NOTIFICATION ${job.purpose}`:job.kind==="STAFF_CONFIG_SYNC"?`STAFF_CONFIG ${job.employeeId}`:`${job.entityType} ${job.entityKey}`;try{await pushOwnerAlert(env,`🚨 MaliPang DLQ\nงาน: ${description}\nTrace: ${job.traceId}\nตรวจ /admin/status และ failed_jobs`,job.traceId);}catch(error){console.error("dlq-alert",error);}message.ack();}
        return;
      }
      for(const message of batch.messages){const job=message.body as QueueJob|StaffConfigSyncJob;
        if(job.kind==='SYNC_ALERT_SWEEP'){message.ack();continue;}
        try{if(await createFailedJob(env,"malipang-jobs",job.traceId,job,job.kind==='LINE_NOTIFICATION'&&job.purpose==='SYNC_FAILURE'?"LINE_NOTIFICATION_ENQUEUE_FAILED":"DEAD_LETTER_MAX_RETRIES")==='ABSENT'){message.ack();continue;}}catch(error){retryDlqFailure(message,error);continue;}
        if(job.kind==='SHEETS_SYNC'||job.kind==='STAFF_CONFIG_SYNC'){
          // Before migration 0025 (or when its schema cannot be verified),
          // retain the pre-existing DLQ owner alert rather than silently
          // discarding the only alert. Once ready, use the durable incident.
          let ready=false;try{ready=await syncFailureAlertSchemaReady(env);}catch{/* fall back to legacy alert */}
          if(ready)await wakeSyncFailureAlerts(env);
          else {
            const description=job.kind==='STAFF_CONFIG_SYNC'?`STAFF_CONFIG ${job.employeeId}`:`${job.entityType} ${job.entityKey}`;
            try{await pushOwnerAlert(env,`🚨 MaliPang DLQ\nงาน: ${description}\nTrace: ${job.traceId}\nตรวจ /admin/status และ failed_jobs`,job.traceId);}catch(error){console.error('dlq-alert',error);}
          }
        }
        else if(job.kind==='LINE_NOTIFICATION'&&job.purpose==='SYNC_FAILURE'){/* cron re-enqueues the durable alert */}
        else {const description=job.kind==="LINE_EVENT"?"LINE_EVENT":`LINE_NOTIFICATION ${job.purpose}`;try{await pushOwnerAlert(env,`🚨 MaliPang DLQ\nงาน: ${description}\nTrace: ${job.traceId}\nตรวจ /admin/status และ failed_jobs`,job.traceId);}catch(error){console.error("dlq-alert",error);}}
        message.ack();}
      return;
    }
    // When opted into recovery pacing, one batch may process at most ONE
    // workbook writer. LINE work is prioritized; never drop an unprocessed
    // LINE event to make room for Sheets. Park excess writes in their durable
    // outbox and let controlled cron re-deliver them.
    // A burst of wake-up hints is coalesced to one scan per invocation. In a
    // mixed batch park workbook jobs even on installations without pacing, so
    // the scan cannot consume the workbook writer's subrequest budget.
    const chosenSweep=batch.messages.find(m=>(m.body as QueueJob).kind==='SYNC_ALERT_SWEEP');
    const paceBatch=stablePacingConfigured(env)||recoveryGateConfigured(env)||!!chosenSweep;
    if(recoveryGateConfigured(env)&&!recoveryGateValid(env))console.error('stable-recovery-gate-invalid-config');
    if(stablePacingConfigured(env)&&!stablePacingValid(env))console.error('stable-sheets-pacing-invalid-config');
    const includesLine=batch.messages.some(m=>{const j=m.body as WorkbookQueueJob;return j.kind==='LINE_EVENT'||j.kind==='LINE_NOTIFICATION'||j.kind==='SYNC_ALERT_SWEEP';});
    const canaryTarget=recoveryGateConfigured(env)?await activeStableRecoveryTarget(env):null;
    if(canaryTarget&&isReleaseBEpoch(canaryTarget.epochId)){
      const remaining=batch.messages.filter(message=>{
        const job=message.body as WorkbookQueueJob;
        if(!isWorkbookQueueJob(job)||!isRecoveryTarget(job,canaryTarget))return true;
        message.retry({delaySeconds:SHEET_SYNC_BUSY_RETRY_SECONDS});
        return false;
      });
      if(!remaining.length)return;
      batch={queue:batch.queue,messages:remaining};
    }
    let chosenSheet:Message<QueueJob>|null=null;
    if(paceBatch&&!includesLine){
      const eligible=batch.messages.filter(m=>{const j=m.body as WorkbookQueueJob;return isWorkbookQueueJob(j)&&(!recoveryGateConfigured(env)||isRecoveryTarget(j,canaryTarget));});
      const expense=eligible.find(m=>{const j=m.body as WorkbookQueueJob;return j.kind==='SHEETS_SYNC'&&j.entityType==='EXPENSE';});
      const other=eligible.find(m=>{const j=m.body as WorkbookQueueJob;return j.kind==='STAFF_CONFIG_SYNC'||j.kind==='SHEETS_SYNC'&&j.entityType!=='EXPENSE';});
      if(env.WORKBOOK_BATCH_FAIRNESS_ENABLED==='true'&&!recoveryGateConfigured(env)&&expense&&other){
       // A shared D1 CAS prevents either stream from monopolizing sustained
       // mixed batches. If unavailable, park both; never spend the writer budget.
       try{const turn=await env.DB.prepare("INSERT INTO workbook_batch_fairness(singleton,expense_turn) VALUES(1,1) ON CONFLICT(singleton) DO UPDATE SET expense_turn=1-expense_turn RETURNING expense_turn").first<{expense_turn:number}>();if(turn?.expense_turn===1)chosenSheet=expense;else if(turn?.expense_turn===0)chosenSheet=other;}catch{/* park both until fairness state is available */}
      }else chosenSheet=eligible[0]??null;
    }
    // Persist parked workbook hints together. Each Sheets insert is
    // idempotent; staff-config retains its existing exact-outbox check. A
    // failed or unknown batch retries only those original queue messages.
    const parked=paceBatch?batch.messages.filter(m=>m!==chosenSheet&&isWorkbookQueueJob(m.body as WorkbookQueueJob)):[];
    const parkedReady=new Map<Message<QueueJob>,boolean>();let parkedBatchFailed=false;
    if(parked.length){
      const db=env.DB,now=new Date().toISOString();
      try{
       const statements=parked.map(m=>{const j=m.body as WorkbookQueueJob;if(j.kind==='SHEETS_SYNC')return sheetSyncOutboxStatement(env,j,now);if(j.kind==='STAFF_CONFIG_SYNC')return db.prepare("SELECT 1 AS present FROM staff_config_sync_outbox WHERE employee_id=? AND version=?").bind(j.employeeId,j.version);throw Error('PARKED_WORKBOOK_BATCH_INVALID');});
       const results=await db.batch(statements);
       if(env.DB!==db||results.length!==parked.length||results.some((r,i)=>r.success===false||((parked[i]!.body as WorkbookQueueJob).kind==='SHEETS_SYNC'&&(!Number.isSafeInteger(r.meta?.changes)||Number(r.meta.changes)<0||Number(r.meta.changes)>1))))throw Error('PARKED_WORKBOOK_BATCH_UNCERTAIN');
       for(let i=0;i<parked.length;i++){
        const m=parked[i]!,j=m.body as WorkbookQueueJob,r=results[i]!;
        const ok=j.kind==='SHEETS_SYNC'||Array.isArray(r.results)&&r.results.length===1&&(r.results[0] as {present?:number}).present===1;
        parkedReady.set(m,ok);
       }
      }catch{parkedBatchFailed=true;for(const m of parked)parkedReady.set(m,false);}
    }
    // A paced workbook-only batch also has one writer. Account conservatively
    // for pre-wrap D1 calls (recovery target, fairness CAS, parked batch,
    // and scoped B reads for expense hints). All other messages are
    // already persisted and only ack or retry. Never grant this evidence to
    // a LINE batch, invalid pacing, a failed park, unknown job, or an HR writer.
    const selected=chosenSheet?.body as WorkbookQueueJob|undefined;
    if(!bindingBudget&&env.CONTINUOUS_PUBLICATION_ENABLED==='true'&&batch.queue==='malipang-jobs'&&stablePacingValid(env)&&!includesLine&&!parkedBatchFailed&&selected?.kind==='SHEETS_SYNC'&&selected.entityType==='EXPENSE'&&batch.messages.every(m=>isWorkbookQueueJob(m.body as WorkbookQueueJob))&&parked.every(m=>parkedReady.get(m)===true)){
      bindingBudget=new InvocationBindingBudget({d1:850,queue:8});for(let i=0;i<3+scopedReads;i++)bindingBudget.consume('d1');const scope=bindingBudget.invocationScope();
      env={...env,DB:bindingBudget.wrapD1(env.DB,scope),JOB_QUEUE:bindingBudget.wrapQueue(env.JOB_QUEUE,scope),...(env.NOTICE_QUEUE?{NOTICE_QUEUE:bindingBudget.wrapQueue(env.NOTICE_QUEUE,scope)}:{})};
    }
    try{
    const parkedKeys=releaseBQueueChecksEnabled(env)&&!parkedBatchFailed?scopedExpenseKeys(parked):[];
    const lateScoped=await readReleaseBTargets(env.DB,parkedKeys).catch(()=>new Set(parkedKeys));
    await Promise.all(batch.messages.map(async message=>{const job=message.body as QueueJob|StaffConfigSyncJob,attempt=queueMessageAttempt(message),invocationBudget=job.kind==='SHEETS_SYNC'&&job.entityType==='EXPENSE'&&env.CONTINUOUS_PUBLICATION_ENABLED==='true'?new ReviewRequestBudget(48,'invocation',bindingBudget):undefined;
      // If parked outbox persistence failed, do not spend an expense writer's
      // budget alongside individual HR fallback checks in this invocation.
      if(parkedBatchFailed&&message===chosenSheet&&job.kind==='SHEETS_SYNC'&&job.entityType==='EXPENSE'){
       try{await ensureSheetSyncOutbox(env,job);if(isRecoveryTarget(job,canaryTarget)&&await reserveArmedTargetRedelivery(env,job,90))await env.JOB_QUEUE.send(job,{delaySeconds:90});if(!await retryScopedReleaseB(env,message))message.ack();}catch{message.retry({delaySeconds:90});}return;
      }
      if(paceBatch&&isWorkbookQueueJob(job)&&message!==chosenSheet){
        try{
          if(parkedReady.get(message)!==true){
            // Preserve independent HR/staff behavior if a shared batch fails;
            // expense hints retry without touching their provider operation.
            if(!parkedBatchFailed||job.kind==='SHEETS_SYNC'&&job.entityType==='EXPENSE')throw Error('PARKED_WORKBOOK_BATCH_UNCERTAIN');
            if(job.kind==='SHEETS_SYNC')await ensureSheetSyncOutbox(env,job);
            else {const persisted=await env.DB.prepare("SELECT 1 AS present FROM staff_config_sync_outbox WHERE employee_id=? AND version=?").bind(job.employeeId,job.version).first<{present:number}>();if(!persisted)throw Error('STAFF_CONFIG_OUTBOX_UNVERIFIED');}
          }
          // A canary that shares a batch with LINE must not be ACK-parked
          // forever while the broad recovery cron is disabled. Re-send only
          // its exact target with a delay; keep the durable outbox.
          if(includesLine && isRecoveryTarget(job,canaryTarget)){
            // Only the exact ARMED target may CAS-reserve one delayed send.
            // An existing future delivery or a COMPLETED job must not be
            // re-enqueued. A failed send retries this original message.
            if(await reserveArmedTargetRedelivery(env,job,90))
              await (env.JOB_QUEUE as unknown as Queue<WorkbookQueueJob>).send(job,{delaySeconds:90});
          }
          if(job.kind==='SHEETS_SYNC'&&isReleaseBSource(job)&&lateScoped.has(job.entityKey)){
            message.retry({delaySeconds:SHEET_SYNC_BUSY_RETRY_SECONDS});return;
          }
          message.ack();
        }catch{message.retry({delaySeconds:90});}
        return;
      }if(job.kind==="LINE_NOTIFICATION"){await processLineNotificationMessage(env,batch.queue,message,attempt);return;}
      if(job.kind==='SYNC_ALERT_SWEEP'){if(message!==chosenSweep){message.ack();return;}try{await sweepSyncFailureAlerts(env);message.ack();}catch{message.retry({delaySeconds:90});}return;}
      try{if(job.kind==="LINE_EVENT")await processInbound(job,env,ctx);else if(job.kind==="STAFF_CONFIG_SYNC"){if(env.STABLE_PHASE1_ENABLED==='true'){
   if(await stableRecoveryGateBlocked(env,job)){
    const persisted=await env.DB.prepare("SELECT 1 AS present FROM staff_config_sync_outbox WHERE employee_id=? AND version=?").bind(job.employeeId,job.version).first<{present:number}>().catch(()=>null);
    if(!persisted){message.retry({delaySeconds:90});return;}
    message.ack();return;
   }
   await withStableWorkbookClaim(env,()=>processStaffConfigSyncJob(env,job),job);
  }else await processStaffConfigSyncJob(env,job);}else{const outcome=env.STABLE_PHASE1_ENABLED==='true'?await dispatchStablePhase1(env,job,attempt,invocationBudget):await syncJob(env,job,attempt);if(outcome==='SCOPED_B_RETRY'){
 message.retry({delaySeconds:SHEET_SYNC_BUSY_RETRY_SECONDS});return;}if((outcome==='BLOCKED'||outcome==='IGNORED')&&await retryScopedReleaseB(env,message))return;if(outcome==="BUSY"||outcome==='CONTINUE'){
 const delay=outcome==='CONTINUE'?90:await operationalBusyDelay(env,job);
 invocationBudget?.consumeQueue();await env.JOB_QUEUE.send(job,{delaySeconds:delay});message.ack();return;}if(outcome==='REVIEW'||outcome==='DEFERRED'){await wakeSyncFailureAlerts(env,invocationBudget);message.ack();return;}if(outcome==='BLOCKED'){message.ack();return;}}await resolveFailedJobs(env,batch.queue,job.traceId,job);message.ack();}catch(error){if(isReleaseBFailureFence(error)||isReleaseBQueueFence(error)){
 message.retry({delaySeconds:SHEET_SYNC_BUSY_RETRY_SECONDS});return;
 }if(await retryScopedReleaseB(env,message))return;
 if(error instanceof Error&&error.message==='CONTINUOUS_NOTICE_ACTIVATION_BLOCKED'&&job.kind==='SHEETS_SYNC'&&job.entityType==='EXPENSE'){
  try{if(await deletedExpenseOutboxAbsent(env,job)){message.ack();return;}await ensureSheetSyncOutbox(env,job);const held=await env.DB.prepare("UPDATE sync_jobs SET status='REVIEW',last_error='CONTINUOUS_NOTICE_ACTIVATION_BLOCKED',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE entity_type='EXPENSE' AND entity_key=? AND entity_version=? AND status='PENDING' AND EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='sync_alert_incidents') AND (SELECT count(*) FROM sqlite_master WHERE type='trigger' AND tbl_name='sync_jobs' AND name IN ('sync_alert_job_insert','sync_alert_job_update','sync_alert_job_complete','sync_alert_job_delete'))=4").bind(job.entityKey,job.entityVersion).run();if(held.success!==true||!Number.isSafeInteger(held.meta?.changes))throw Error('NOTICE_ACTIVATION_HOLD_UNCERTAIN');if(held.meta.changes===1)await wakeSyncFailureAlerts(env,invocationBudget);else {const state=await env.DB.prepare("SELECT status FROM sync_jobs WHERE entity_type='EXPENSE' AND entity_key=? AND entity_version=?").bind(job.entityKey,job.entityVersion).first<{status:string}>();if(!state||state.status==='PENDING')throw Error('NOTICE_ACTIVATION_HOLD_UNCERTAIN');}message.ack();}catch{message.retry({delaySeconds:SHEET_SYNC_BUSY_RETRY_SECONDS});}return;
 }if(error instanceof Error&&error.message===CONTINUOUS_CANCEL_PRE_CUTOVER_HOLD_UNCERTAIN&&job.kind==='SHEETS_SYNC'&&job.entityType==='EXPENSE'){
  // Only a pre-lease D1 hold may be uncertain. Record no provider failure
  // here, since it would disqualify the pair from the exact retry guard.
  console.warn(CONTINUOUS_CANCEL_PRE_CUTOVER_HOLD_UNCERTAIN);
  message.retry({delaySeconds:SHEET_SYNC_BUSY_RETRY_SECONDS});return;
 }if(error instanceof Error&&[STABLE_RECOVERY_BLOCKED,STABLE_SHEETS_PACING_UNAVAILABLE,'CONTINUOUS_DAILY_LEGACY_WRITE_BLOCKED'].includes(error.message)){
  if(job.kind==='SHEETS_SYNC'){try{await ensureSheetSyncOutbox(env,job);}catch{message.retry({delaySeconds:SHEET_SYNC_BUSY_RETRY_SECONDS});return;}}
  message.ack();return;
 }if(isStableWorkbookBusy(error)||(error instanceof Error&&[STABLE_SHEETS_PACING_BLOCKED,STABLE_NOTICE_READ_DEFERRED].includes(error.message))){
 const delay=await operationalBusyDelay(env,job);
 if(job.kind==='STAFF_CONFIG_SYNC')await (env.JOB_QUEUE as unknown as Queue<StaffConfigSyncJob>).send(job,{delaySeconds:delay});else {invocationBudget?.consumeQueue();await env.JOB_QUEUE.send(job,{delaySeconds:delay});}message.ack();return;}if(isStableWorkbookReview(error)){/* An existing review is already durable; avoid a wake-up for every blocked duplicate. */if(job.kind==='SHEETS_SYNC'){try{await ensureSheetSyncOutbox(env,job);}catch{message.retry({delaySeconds:SHEET_SYNC_BUSY_RETRY_SECONDS});return;}}message.ack();return;}if(error instanceof InboundBusyError){message.retry({delaySeconds:300});return;}try{if(await createFailedJob(env,batch.queue,job.traceId,job,error)==='ABSENT'){message.ack();return;}}catch(logError){if(isReleaseBFailureFence(logError)){message.retry({delaySeconds:SHEET_SYNC_BUSY_RETRY_SECONDS});return;}console.error("failed-job-log",logError);if(env.EXPENSE_OUTBOX_SOURCE_GUARD_ENABLED==='true'&&job.kind==='SHEETS_SYNC'&&job.entityType==='EXPENSE'){message.retry({delaySeconds:SHEET_SYNC_BUSY_RETRY_SECONDS});return;}}console.error("queue",batch.queue,error);if(job.kind==='SHEETS_SYNC'||job.kind==='STAFF_CONFIG_SYNC')await wakeSyncFailureAlerts(env,invocationBudget);const delaySeconds=queueRetryDelaySeconds(error,attempt);message.retry(delaySeconds?{delaySeconds}:undefined);}}));}finally{bindingBudget?.releaseRecovery();}
  },
  async scheduled(_controller:ScheduledController,env:Env,ctx:ExecutionContext):Promise<void>{
    ctx.waitUntil(runScheduledMaintenance(env));
  }
} satisfies ExportedHandler<Env,QueueJob>;
