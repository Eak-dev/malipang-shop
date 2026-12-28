import { detailStageEnabled } from '../../scripts/issue348-detail-profile.cjs';
import { isPilotJobId, pilotUuid } from '../admin/serial-pilot-identity';
import { sha256Hex } from '../shared/ids';
import type { Env, SheetsSyncJob } from '../types';
import { createGoogleOAuthLease } from './google-auth';
import { InvocationBindingBudget } from './invocation-binding-budget';
import { captureReleaseBAdoptionProfile } from './release-b-adoption';
import { bindReleaseBLeaseScope } from './release-b-queue';
import { loadCDetailContinuationOrigin } from './release-c-detail-continuation';
import { loadReleaseCRecurringDetailPhysical } from './release-c-detail-recurring-pause';
import { loadCRecurringDetailReadyOrigin, loadReleaseCRecurringDetailReadyCheckpoint, proveReleaseCRecurringDetailReadyPhysical, type ReleaseCRecurringDetailReadyEvidence } from './release-c-detail-recurring-ready';
import { ReviewRequestBudget } from './review-request-budget';
import { readReleaseCRecurringDetailContinuationSource } from './stable-expense-source';

type ContinuationEnv=Env&{ISSUE348_ROUND_C_DETAIL_RECURRING_CONTINUATION_ENABLED?:string};
export type ReleaseCRecurringDetailContinuationSelection={
  roundId:string;cJobId:string;receiptDigest:string;planDigest:string;continuationDigest:string;
  priorOperationToken:string;priorLeaseToken:string;priorStageIndex:number;priorItemId:string;priorReadyDigest:string;priorProofDigest:string;
  grantDigest:string;externalFenceDigest:string;
};
type Selection=ReleaseCRecurringDetailContinuationSelection;
type Scope={c_epoch_id:string;c_source_revision:number;c_source_digest:string;prior_admitted_at:string;prior_lease_until:string;
  prior_pacing_total_admissions:number;detail_pause_digest:string;detail_preimage_digest:string;ready_status:string;ready_stamp:string;
  next_stage_index:number;next_item_id:string};
type Next={next_operation_token:string;next_lease_token:string;pacing_limit:number};
type Receipt=Scope&Next&{admission_token:string;continuation_digest:string;continuation_worker:string;continuation_reader:string;
  next_lease_until:string;recorded_at:string};
const prefix='serial_pilot_release_c_detail_recurring_continuation_';
const reconcile={outcome:'RECONCILE'} as const;
const digest=/^[a-f0-9]{64}$/;
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const hash=(values:readonly unknown[])=>sha256Hex(new TextEncoder().encode(JSON.stringify(values)).buffer);
const integrity=`SELECT verified FROM ${prefix}integrity`;
const activeKey=`a.round_id=? AND a.c_job_id=? AND a.receipt_digest=? AND a.plan_digest=? AND a.continuation_digest=?
  AND a.operation_token=? AND a.lease_token=? AND a.stage_index=? AND a.item_id=? AND a.prior_ready_digest=?
  AND a.detail_proof_digest=? AND a.continuation_grant_digest=? AND a.continuation_fence=?`;
const historyKey=`a.round_id=? AND a.c_job_id=? AND a.receipt_digest=? AND a.plan_digest=? AND a.root_continuation_digest=?
  AND a.prior_operation_token=? AND a.prior_lease_token=? AND a.prior_stage_index=? AND a.prior_item_id=? AND a.prior_ready_digest=?
  AND a.prior_proof_digest=? AND a.grant_digest=? AND a.continuation_fence=?`;
const authority=`FROM ${prefix}authority a WHERE a.spreadsheet_id=? AND a.continuation_worker=? AND a.continuation_reader=?
  AND a.c_expense_id=? AND a.c_trace_id=? AND a.notice_sheet_name=? AND a.daily_sheet_id=? AND a.daily_sheet_name=?
  AND a.raw_sheet_id=? AND a.raw_sheet_name=? AND a.detail_sheet_id=? AND a.detail_sheet_name=? AND ${activeKey}`;
const witness=`AND a.c_epoch_id=? AND a.c_source_revision=? AND a.c_source_digest=? AND a.admitted_at=? AND a.lease_until=?
  AND a.pacing_total_admissions=? AND a.detail_pause_digest=? AND a.detail_preimage_digest=? AND a.ready_status=? AND a.ready_stamp=?
  AND a.next_stage_index=? AND a.next_item_id=?`;

function selectionKey(request:Selection) {
  const {roundId,cJobId,receiptDigest,planDigest,continuationDigest,priorOperationToken,priorLeaseToken,priorStageIndex,priorItemId,
    priorReadyDigest,priorProofDigest,grantDigest,externalFenceDigest}=request;
  if(![roundId,priorOperationToken,priorLeaseToken].every(value=>pilotUuid.test(value))||!isPilotJobId(cJobId,false)||
    ![receiptDigest,planDigest,continuationDigest,priorReadyDigest,priorProofDigest,grantDigest,externalFenceDigest].every(value=>digest.test(value))||
    !Number.isInteger(priorStageIndex)||priorStageIndex<2||priorStageIndex>499||!/^item_[A-Za-z0-9_-]{1,128}$/.test(priorItemId))return null;
  return [roundId,cJobId,receiptDigest,planDigest,continuationDigest,priorOperationToken,priorLeaseToken,priorStageIndex,priorItemId,
    priorReadyDigest,priorProofDigest,grantDigest,externalFenceDigest] as const;
}

export function releaseCRecurringDetailContinuationReaderDigest(email:string) {
  return hash(['MP348_RELEASE_C_RECURRING_DETAIL_CONTINUATION_AUTHORITY_V1',email]);
}

type Key=NonNullable<ReturnType<typeof selectionKey>>;
function handoffDigest(book:string,key:Key,p:Pick<Scope,'c_epoch_id'|'c_source_revision'|'c_source_digest'|'prior_admitted_at'|
 'prior_lease_until'|'prior_pacing_total_admissions'|'next_stage_index'|'next_item_id'>,next:Next,token:string,worker:string,reader:string) {
  return hash(['MP348_RELEASE_C_RECURRING_DETAIL_HANDOFF_V1',book,...key,p.c_epoch_id,p.c_source_revision,p.c_source_digest,
    p.prior_admitted_at,p.prior_lease_until,p.prior_pacing_total_admissions,p.next_stage_index,p.next_item_id,next.next_operation_token,
    next.next_lease_token,next.pacing_limit,token,worker,reader]);
}

async function checkedRow<T extends object>(db:D1Database,query:D1PreparedStatement,guards:D1PreparedStatement[]=[]):Promise<T|null> {
  const [value,schema,...checks]=await db.batch<T|{verified:number}|{ok:number}>([query,db.prepare(integrity),...guards]);
  if(checks.length!==guards.length||checks.some(q=>!q.success||q.results?.length!==1||
    !q.results[0]||!('ok' in q.results[0])||q.results[0].ok!==1))return null;
  const proof=schema?.results?.[0];
  return value?.success&&value.results?.length===1&&schema?.success&&proof&&'verified' in proof&&proof.verified===1?value.results[0] as T:null;
}

function loadHistory(db:D1Database,book:string,key:Key,guards:D1PreparedStatement[]=[]) {
  return checkedRow<Receipt>(db,db.prepare(`SELECT a.* FROM ${prefix}receipts a WHERE a.spreadsheet_id=? AND ${historyKey}`).bind(book,...key),guards);
}

function summary(key:Key,p:Receipt) {
  return {continuationDigest:key[4],handoffDigest:p.continuation_digest,successorJobId:key[1],stageIndex:p.next_stage_index,
    itemId:p.next_item_id,operationToken:p.next_operation_token,leaseToken:p.next_lease_token,leaseUntil:p.next_lease_until,recordedAt:p.recorded_at};
}

async function verifyReceipt(book:string,key:Key,p:Receipt) {
  return [p.admission_token,p.continuation_worker,p.next_operation_token,p.next_lease_token].every(v=>pilotUuid.test(v))&&
    digest.test(p.continuation_reader)&&p.next_stage_index===key[7]+1&&p.next_item_id!==key[8]&&
    await handoffDigest(book,key,p,p,p.admission_token,p.continuation_worker,p.continuation_reader)===p.continuation_digest;
}

const productionScope=(env:Env)=>env.APP_ENV==='production'||env.RUNTIME_MODE==='production';
type PrefixCursor={round_id:string;continuation_digest:string;operation_token:string|null;lease_token:string|null;
  stage_index:number;item_id:string};

/** Validate every earlier handoff in one bounded relation; never recursively expand prior READY SQL. */
export async function loadCRecurringDetailAdmissionOrigin(db:D1Database,book:string,p:PrefixCursor,live:boolean){
  const root=await loadCDetailContinuationOrigin(db,book,p,live);
  if(!root||!p.operation_token||!p.lease_token||!Number.isInteger(p.stage_index)||p.stage_index<2||p.stage_index>500)return null;
  if(p.stage_index===2)return root;
  const tuple=JSON.stringify([p.round_id,p.continuation_digest,p.operation_token,p.lease_token,p.stage_index,p.item_id,root.fence]);
  const sql=`WITH root_origin AS MATERIALIZED (${root.sql}),bound AS MATERIALIZED (SELECT ? AS data),
    cursor AS MATERIALIZED (SELECT json_extract(data,'$[0]') AS round_id,json_extract(data,'$[1]') AS root,
      json_extract(data,'$[4]') AS ordinal,json_extract(data,'$[6]') AS fence,data FROM bound),
    edges AS MATERIALIZED (SELECT r.* FROM cursor p CROSS JOIN ${prefix}receipts r
      WHERE r.round_id=p.round_id AND r.root_continuation_digest=p.root AND r.prior_stage_index BETWEEN 2 AND p.ordinal-1
        AND r.continuation_fence=p.fence AND r.disposition='DETAIL' AND r.next_stage_index=r.prior_stage_index+1
        ${live?`AND (r.continuation_revoked_at<=${now} OR r.continuation_expires_at<=${now})`:''}),
    protected_items AS MATERIALIZED (
      SELECT e.prior_stage_index FROM edges e CROSS JOIN cursor p
      JOIN serial_pilot_release_c_detail_recurring_pause_positive n ON n.operation_token=e.prior_operation_token
        AND n.round_id=e.round_id AND n.lease_token=e.prior_lease_token AND n.stage_index=e.prior_stage_index
        AND n.item_id=e.prior_item_id AND n.continuation_digest=e.root_continuation_digest
        AND n.receipt_digest=e.receipt_digest AND n.plan_digest=e.plan_digest
        AND n.detail_pause_dispatch_fence=p.fence AND n.detail_pause_observer_fence=p.fence
      JOIN serial_pilot_release_c_detail_recurring_ledger_positive z ON z.operation_token=n.operation_token
        AND z.detail_pause_digest=n.detail_pause_digest AND z.detail_proof_digest=e.prior_proof_digest
        AND z.ledger_fence=p.fence AND z.detail_proof_fence=p.fence
      JOIN serial_pilot_release_c_detail_recurring_ready_positive v ON v.operation_token=n.operation_token
        AND v.detail_proof_digest=e.prior_proof_digest AND v.detail_ready_digest=e.prior_ready_digest
        AND v.detail_ready_dispatch_fence=p.fence AND v.detail_ready_observer_fence=p.fence
        AND v.next_stage_index=e.next_stage_index AND v.next_item_id=e.next_item_id
      WHERE NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_pause_grants g
          WHERE g.operation_token=n.operation_token AND g.expires_at>e.recorded_at
            AND (g.revoked_at IS NULL OR g.revoked_at>e.recorded_at))
        AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ledger_grants g
          WHERE g.operation_token=n.operation_token AND g.expires_at>e.recorded_at
            AND (g.revoked_at IS NULL OR g.revoked_at>e.recorded_at))
        AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ready_grants g
          WHERE g.operation_token=n.operation_token AND g.expires_at>e.recorded_at
            AND (g.revoked_at IS NULL OR g.revoked_at>e.recorded_at))
        AND (e.prior_stage_index=2 AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_continuations first
          WHERE first.round_id=e.round_id AND first.continuation_digest=e.root_continuation_digest
            AND first.next_operation_token=e.prior_operation_token AND first.next_lease_token=e.prior_lease_token
            AND first.next_item_id=e.prior_item_id AND first.next_stage_index=2)
        OR EXISTS(SELECT 1 FROM edges old WHERE old.next_stage_index=e.prior_stage_index AND old.next_item_id=e.prior_item_id
          AND old.next_operation_token=e.prior_operation_token AND old.next_lease_token=e.prior_lease_token
          AND old.recorded_at=e.prior_admitted_at AND old.next_lease_until=e.prior_lease_until
          AND old.prior_pacing_total_admissions+1=e.prior_pacing_total_admissions)))
    SELECT 1 AS ok FROM root_origin CROSS JOIN cursor p CROSS JOIN edges n
      WHERE n.next_stage_index=p.ordinal AND (SELECT count(*) FROM protected_items)=p.ordinal-2
        AND json_array(n.round_id,n.root_continuation_digest,n.next_operation_token,n.next_lease_token,n.next_stage_index,n.next_item_id,n.continuation_fence)=p.data`;
  return {...root,sql,args:[...root.args,tuple]};
}

export async function verifyCRecurringDetailContinuationReceipt(book:string,request:Selection,p:Receipt){
  const key=selectionKey(request);
  return !!key&&await verifyReceipt(book,key,p);
}

async function readyOrigin(db:D1Database,book:string,key:Key,live:boolean){
  const p=await db.prepare(`SELECT * FROM serial_pilot_release_c_detail_recurring_ready_positive
    WHERE spreadsheet_id=? AND round_id=? AND c_job_id=? AND receipt_digest=? AND plan_digest=? AND continuation_digest=?
      AND operation_token=? AND lease_token=? AND stage_index=? AND item_id=? AND detail_ready_digest=? AND detail_proof_digest=?`)
    .bind(book,...key.slice(0,11)).first<ReleaseCRecurringDetailReadyEvidence>();
  if(!p||p.detail_ready_observer_fence!==key[12]||p.next_stage!=='DETAIL')return null;
  return loadCRecurringDetailReadyOrigin(db,book,p,live);
}

export async function readReleaseCRecurringDetailContinuation(env:Env,selection:Selection,servedVersion:string) {
  const request={...selection},key=selectionKey(request),{DB:db,GOOGLE_SPREADSHEET_ID:book}=env;
  const production=productionScope(env);
  const stable=()=>productionScope(env)===production&&env.DB===db&&env.GOOGLE_SPREADSHEET_ID===book&&env.CF_VERSION_METADATA?.id===servedVersion&&
    env.ISSUE348_ROUND_READ_ENABLED==='true';
  if(!book||!key||!pilotUuid.test(servedVersion)||!stable())return reconcile;
  try {
    const p=await loadHistory(db,book,key);
    if(!p||!await verifyReceipt(book,key,p)||!stable())return reconcile;
    if(production){
      const origin=await readyOrigin(db,book,key,false);
      if(!origin||(await db.prepare(origin.sql).bind(...origin.args).first<{ok:number}>())?.ok!==1||!stable())return reconcile;
    }
    return {outcome:'C_RECURRING_DETAIL_HANDOFF_HISTORY',...summary(key,p)} as const;
  } catch { return reconcile; }
}

function currentReceipt(db:D1Database,book:string,key:Key,p:Pick<Receipt,'admission_token'|'continuation_digest'>,worker:string,reader:string) {
  return db.prepare(`SELECT 1 AS ok FROM ${prefix}receipts a
    WHERE a.spreadsheet_id=? AND ${historyKey} AND a.admission_token=? AND a.continuation_digest=? AND a.continuation_worker=?
      AND a.continuation_reader=? AND a.continuation_revoked_at IS NULL AND a.continuation_expires_at>${now}
      AND EXISTS(SELECT 1 FROM sync_jobs j WHERE j.job_id=a.c_job_id AND j.entity_type='EXPENSE' AND j.entity_key=a.c_expense_id
        AND j.trace_id=a.c_trace_id AND j.entity_version=1 AND j.status='PROCESSING' AND j.attempt_count=a.next_stage_index+2
        AND j.last_error IS NULL AND j.next_attempt_at IS NULL AND j.lease_token=a.next_lease_token AND j.lease_until=a.next_lease_until
        AND j.updated_at=a.recorded_at)
      AND EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.spreadsheet_id=a.spreadsheet_id AND c.operation_token=a.next_operation_token
        AND c.state='HELD' AND c.phase='SERIAL_PILOT_ADOPTED' AND c.review_reason IS NULL AND c.notice_stamp IS NULL
        AND c.notice_identity IS NULL AND c.created_at=a.reserved_at AND c.updated_at=a.recorded_at)
      AND EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=a.c_epoch_id AND o.operation_token=a.next_operation_token
        AND o.state='ADMITTED' AND o.admitted_at=a.recorded_at AND o.verified_at IS NULL)
      AND EXISTS(SELECT 1 FROM stable_source_revision r WHERE r.singleton=1 AND r.revision=a.c_source_revision)
      AND EXISTS(SELECT 1 FROM stable_sheet_pacing w WHERE w.spreadsheet_id=a.spreadsheet_id
        AND w.total_admissions=a.prior_pacing_total_admissions+1 AND w.reserved_units=52
        AND w.window_minute=CAST(unixepoch(a.recorded_at)/60 AS INTEGER)
        AND w.last_admission_ms=CAST(round(unixepoch(a.recorded_at,'subsec')*1000) AS INTEGER))
      AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_pause_attempts t WHERE t.operation_token=a.next_operation_token)`)
    .bind(book,...key,p.admission_token,p.continuation_digest,worker,reader);
}

/** Guarded handoff from an original verified READY to its one canonical next DETAIL lease. */
export async function continueReleaseCRecurringDetail(env:ContinuationEnv,job:SheetsSyncJob,selection:Selection) {
  try {
    const request={...selection},key=selectionKey(request),version=env.CF_VERSION_METADATA?.id,email=env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
    if(!key||!version||!pilotUuid.test(version)||!email||!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(email))return reconcile;
    const profile=captureReleaseBAdoptionProfile(env);
    if(!profile||!detailStageEnabled(env, 'ISSUE348_ROUND_C_DETAIL_RECURRING_CONTINUATION_ENABLED'))return reconcile;
    const bound=await bindReleaseBLeaseScope(env,job);
    if(!bound)return reconcile;
    const production=productionScope(env);
    const stable=()=>productionScope(env)===production&&bound.stable()&&profile()&&env.CF_VERSION_METADATA?.id===version&&env.GOOGLE_SERVICE_ACCOUNT_EMAIL===email&&
      detailStageEnabled(env, 'ISSUE348_ROUND_C_DETAIL_RECURRING_CONTINUATION_ENABLED');
    const [,,,...physical]=bound.args;
    const sheets={...env,DB:new InvocationBindingBudget({d1:49,queue:1}).wrapD1(bound.db)};
    const {DB:db,GOOGLE_SPREADSHEET_ID:book}=sheets,reader=await releaseCRecurringDetailContinuationReaderDigest(email);
    const pins=[book,version,reader,...physical,...key];
    const scope=await checkedRow<Scope>(db,db.prepare(`SELECT a.c_epoch_id,a.c_source_revision,a.c_source_digest,a.admitted_at AS prior_admitted_at,
      a.lease_until AS prior_lease_until,a.pacing_total_admissions AS prior_pacing_total_admissions,a.detail_pause_digest,
      a.detail_preimage_digest,a.ready_status,a.ready_stamp,a.next_stage_index,a.next_item_id ${authority}`).bind(...pins));
    if(!scope||!stable())return reconcile;
    const prior=await loadReleaseCRecurringDetailReadyCheckpoint(db,book,{...request,pauseDigest:scope.detail_pause_digest,
      proofDigest:request.priorProofDigest,readyDigest:request.priorReadyDigest,operationToken:request.priorOperationToken,
      leaseToken:request.priorLeaseToken,stageIndex:request.priorStageIndex,itemId:request.priorItemId});
    if(!prior||prior.ready.next_stage!=='DETAIL'||prior.ready.next_stage_index!==scope.next_stage_index||
      prior.ready.next_item_id!==scope.next_item_id||prior.ready.detail_ready_status!==scope.ready_status||prior.ready.detail_ready_stamp!==scope.ready_stamp||
      prior.proof.detail_preimage_digest!==scope.detail_preimage_digest||!stable())return reconcile;
    const origin=production?await loadCRecurringDetailReadyOrigin(db,book,prior.ready,true,prior.proof):null;
    if(production&&(!origin||origin.fence!==request.externalFenceDigest||!stable()))return reconcile;
    const context=await loadReleaseCRecurringDetailPhysical(sheets,prior.proof,stable,origin??undefined);
    if(!context||context.ordered[scope.next_stage_index-1]!==scope.next_item_id||!stable())return reconcile;
    const exact=[...pins,scope.c_epoch_id,scope.c_source_revision,scope.c_source_digest,scope.prior_admitted_at,scope.prior_lease_until,
      scope.prior_pacing_total_admissions,scope.detail_pause_digest,scope.detail_preimage_digest,scope.ready_status,scope.ready_stamp,
      scope.next_stage_index,scope.next_item_id];
    const authorize=async()=>{
      if(!stable())return false;
      const active=db.prepare(`SELECT 1 AS ok ${authority} ${witness}`).bind(...exact);
      if(!origin)return (await checkedRow<{ok:number}>(db,active))?.ok===1&&stable();
      const checks=await db.batch<{ok:number}>([db.prepare(origin.sql).bind(...origin.args),active]);
      return checks.length===2&&checks.every(q=>q.success&&q.results?.length===1&&q.results[0]?.ok===1)&&stable();
    };
    if(production&&!await authorize())return reconcile;
    const readSource=()=>readReleaseCRecurringDetailContinuationSource(sheets,job,request.priorOperationToken,{...request,worker:version,reader});
    const budget=new ReviewRequestBudget(36,'invocation'),oauth=await createGoogleOAuthLease(sheets,budget,60_000);
    if(!await proveReleaseCRecurringDetailReadyPhysical(sheets,job,prior.proof,context,{budget,oauth,stable,readSource,authorize},
      {status:scope.ready_status,stamp:scope.ready_stamp})||!stable())return reconcile;
    const token=crypto.randomUUID(),next={next_operation_token:crypto.randomUUID(),next_lease_token:crypto.randomUUID(),
      pacing_limit:Number(sheets.STABLE_SHEETS_READ_BUDGET_PER_MINUTE??55)};
    const sealed=await handoffDigest(book,key,scope,next,token,version,reader);
    oauth.tokenFor(sheets);
    if(!stable())return reconcile;
    try {
      const insert=db.prepare(`INSERT INTO serial_pilot_release_c_detail_recurring_continuations
        (admission_token,round_id,grant_digest,prior_operation_token,prior_lease_token,prior_stage_index,prior_item_id,prior_ready_digest,
         prior_proof_digest,receipt_digest,plan_digest,root_continuation_digest,prior_admitted_at,prior_lease_until,prior_pacing_total_admissions,disposition,
         next_stage_index,next_item_id,next_operation_token,next_lease_token,next_lease_until,pacing_limit,continuation_digest,recorded_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'DETAIL',?,?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now','+15 minutes'),?,?,${now})
        RETURNING admission_token`).bind(token,request.roundId,request.grantDigest,request.priorOperationToken,request.priorLeaseToken,
        request.priorStageIndex,request.priorItemId,request.priorReadyDigest,request.priorProofDigest,request.receiptDigest,request.planDigest,
        request.continuationDigest,scope.prior_admitted_at,scope.prior_lease_until,scope.prior_pacing_total_admissions,scope.next_stage_index,
        scope.next_item_id,next.next_operation_token,next.next_lease_token,next.pacing_limit,sealed);
      if(origin){
        const guard=db.prepare(`WITH lineage AS MATERIALIZED (${origin.sql})
          SELECT CASE WHEN EXISTS(SELECT 1 FROM lineage) THEN 1 ELSE json_extract('invalid-json','$') END AS ok`).bind(...origin.args);
        const result=await db.batch([guard,insert]);
        if(result.length!==2||result.some(q=>!q.success))return reconcile;
      }else await insert.first();
    } catch { /* Only this invocation's original durable admission may supply a lease. */ }
    // Resolve a dropped commit reply against the immutable admission, the
    // inherited lineage and the exact current lease in the same D1 snapshot.
    const current=currentReceipt(db,book,key,{admission_token:token,continuation_digest:sealed},version,reader);
    const stored=await loadHistory(db,book,key,origin?[db.prepare(origin.sql).bind(...origin.args),current]:[]);
    if(stored?.admission_token!==token||stored.continuation_digest!==sealed||!await verifyReceipt(book,key,stored)||!stable()||
      !origin&&(await checkedRow<{ok:number}>(db,current))?.ok!==1||!stable())return reconcile;
    return {outcome:'C_RECURRING_DETAIL_ADMITTED',...summary(key,stored)} as const;
  } catch { return reconcile; }
}
