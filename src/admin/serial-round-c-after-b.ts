import { sha256Hex } from '../shared/ids';
import type { Env, SheetsSyncJob } from '../types';
import { assertContinuousDailyActivated } from '../sheets/continuous-daily-route';
import { createGoogleOAuthLease } from '../sheets/google-auth';
import { InvocationBindingBudget } from '../sheets/invocation-binding-budget';
import { captureReleaseBAdoptionProfile } from '../sheets/release-b-adoption';
import { verifyReleaseBFinalCloseEvidence, type ReleaseBFinalCloseEvidence } from '../sheets/release-b-final-close';
import { proveReleaseBFinalProvider } from '../sheets/release-b-final-postimage';
import { bindReleaseBLeaseScope, releaseMonthlyWriterIdle } from '../sheets/release-b-queue';
import { ReviewRequestBudget } from '../sheets/review-request-budget';
import { planStableExpenseProjections } from '../sheets/stable-expense-projection-plan';
import { readReleaseCAfterBSource } from '../sheets/stable-expense-source';
import { isPilotJobId, pilotUuid } from './serial-pilot-identity';

type SuccessorEnv=Env&{ ISSUE348_ROUND_C_AFTER_B_ENABLED?:string };
export type ReleaseCAfterBSelection={
  roundId:string;fingerprint:string;bJobId:string;bCloseToken:string;bCloseDigest:string;
  cJobId:string;cSourceDigest:string;grantDigest:string;externalFenceDigest:string;
};
type Selection=ReleaseCAfterBSelection;
type Scope=ReleaseBFinalCloseEvidence&{
  operation_token:string;lease_token:string;admission_token:string;plan_digest:string;c_job_id:string;c_expense_id:string;
  c_trace_id:string;c_updated_at:string;c_source_digest:string;
};
export type ReleaseCAfterBReservationEvidence=Scope&{
  job_id:string;c_claim_token:string;c_epoch_id:string;c_source_revision:number;receipt_digest:string;reserved_at:string;
  successor_worker:string;successor_grant_digest:string;successor_fence:string;
};
type History=ReleaseCAfterBReservationEvidence;

const reconcile={outcome:'RECONCILE'} as const;
const hash=(values:readonly unknown[])=>sha256Hex(new TextEncoder().encode(JSON.stringify(values)).buffer);
const digest=/^[a-f0-9]{64}$/;
const integrity='EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_integrity)';
const authority=`FROM serial_pilot_release_c_after_b_authority p
  WHERE p.spreadsheet_id=? AND p.successor_worker=? AND p.successor_reader=? AND p.expense_id=? AND p.trace_id=?
    AND p.notice_sheet_name=? AND p.daily_sheet_id=? AND p.daily_sheet_name=? AND p.raw_sheet_id=? AND p.raw_sheet_name=?
    AND p.detail_sheet_id=? AND p.detail_sheet_name=? AND p.round_id=? AND p.incident_fingerprint=? AND p.job_id=?
    AND p.close_token=? AND p.close_digest=? AND p.c_job_id=? AND p.c_source_digest=?
    AND p.successor_grant_digest=? AND p.successor_fence=? AND ${integrity}
    AND ${releaseMonthlyWriterIdle('p.spreadsheet_id')}`;
const witnessed=`AND p.c_expense_id=? AND p.c_trace_id=? AND p.c_updated_at=? AND p.source_revision=?
  AND p.source_digest=? AND p.provider_digest=? AND p.recorded_ready_status=? AND p.recorded_ready_stamp=?`;
const history=`FROM serial_pilot_release_c_after_b_lineage p
  WHERE p.spreadsheet_id=? AND p.round_id=? AND p.incident_fingerprint=? AND p.job_id=?
    AND p.close_token=? AND p.close_digest=? AND p.c_job_id=? AND p.c_source_digest=?
    AND p.successor_grant_digest=? AND p.successor_fence=? AND ${integrity}`;
const current=`AND EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.spreadsheet_id=p.spreadsheet_id AND c.operation_token=p.c_claim_token
    AND c.state='HELD' AND c.phase='SERIAL_PILOT_ADOPTED' AND c.review_reason IS NULL AND c.notice_stamp IS NULL AND c.notice_identity IS NULL
    AND c.created_at=p.reserved_at AND c.updated_at=p.reserved_at)
  AND EXISTS(SELECT 1 FROM stable_recovery_epochs e WHERE e.epoch_id=p.c_epoch_id AND e.state='ARMED' AND e.updated_at=p.reserved_at)
  AND EXISTS(SELECT 1 FROM sync_jobs j WHERE j.job_id=p.c_job_id AND j.entity_type='EXPENSE' AND j.entity_key=p.c_expense_id
    AND j.entity_version=1 AND j.trace_id=p.c_trace_id AND j.updated_at=p.c_updated_at
    AND j.status='PENDING' AND j.attempt_count=0 AND j.lease_token IS NULL AND j.lease_until IS NULL AND j.last_error IS NULL)
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id OR o.operation_token=p.c_claim_token)`;

function selectionKey(selection:Selection) {
  const {roundId,fingerprint,bJobId,bCloseToken,bCloseDigest,cJobId,cSourceDigest,grantDigest,externalFenceDigest}=selection;
  if(![roundId,bCloseToken].every(value=>pilotUuid.test(value))||![bJobId,cJobId].every(id=>isPilotJobId(id,false))||
    bJobId===cJobId||![fingerprint,bCloseDigest,cSourceDigest,grantDigest,externalFenceDigest].every(value=>digest.test(value))) return null;
  return [roundId,fingerprint,bJobId,bCloseToken,bCloseDigest,cJobId,cSourceDigest,grantDigest,externalFenceDigest] as const;
}

export function releaseCAfterBReaderDigest(email:string) {
  return hash(['MP348_RELEASE_C_AFTER_B_READER_V1',email]);
}

function verifyPredecessor(book:string,request:Selection,p:Scope) {
  return verifyReleaseBFinalCloseEvidence(book,{roundId:request.roundId,fingerprint:request.fingerprint,jobId:request.bJobId,
    operationToken:p.operation_token,leaseToken:p.lease_token,admissionToken:p.admission_token,planDigest:p.plan_digest,
    pauseDigest:p.pause_digest,proofSealToken:p.seal_token,proofDigest:p.proof_digest,grantDigest:p.close_observer_grant_digest,
    externalFenceDigest:p.close_observer_fence},p);
}

function reservationDigest(book:string,p:Scope,request:Selection,token:string,cEpoch:string,worker:string) {
  return hash(['MP348_RELEASE_C_AFTER_B_RECEIPT_V1',book,request.roundId,request.fingerprint,request.bJobId,p.operation_token,
    request.bCloseToken,request.bCloseDigest,p.recorded_ready_status,p.recorded_ready_stamp,p.origin_notice_identity,p.notice_style_digest,
    p.provider_digest,p.source_revision,request.cJobId,p.c_expense_id,p.c_trace_id,p.c_updated_at,request.cSourceDigest,
    request.grantDigest,request.externalFenceDigest,worker,token,cEpoch]);
}

function receipt(p:History) {
  return {outcome:'C_RESERVED',predecessor:'COMPLETED_B',predecessorJobId:p.job_id,successorJobId:p.c_job_id,
    receiptDigest:p.receipt_digest,reservedAt:p.reserved_at} as const;
}
export async function verifyReleaseCAfterBReservationEvidence(book:string,request:Selection,p:ReleaseCAfterBReservationEvidence) {
  if(await reservationDigest(book,p,request,p.c_claim_token,p.c_epoch_id,p.successor_worker)!==p.receipt_digest) return null;
  return verifyPredecessor(book,request,p);
}

async function originalReceipt(db:D1Database,book:string,key:NonNullable<ReturnType<typeof selectionKey>>,request:Selection,live=false) {
  const p=await db.prepare(`SELECT p.* ${history} ${live?current:''}`).bind(book,...key).first<History>();
  return p&&await verifyReleaseCAfterBReservationEvidence(book,request,p)?p:null;
}

/** Reads the immutable completed-B successor edge for the exact original grant. */
export async function readReleaseCAfterB(env:Env,selection:Selection,servedVersion:string) {
  const request={...selection},key=selectionKey(request),{DB:db,GOOGLE_SPREADSHEET_ID:book}=env;
  const stable=()=>env.DB===db&&env.GOOGLE_SPREADSHEET_ID===book&&env.CF_VERSION_METADATA?.id===servedVersion&&
    env.ISSUE348_ROUND_READ_ENABLED==='true';
  if(!key||!book||!pilotUuid.test(servedVersion)||!stable()) return reconcile;
  try {
    const known=await originalReceipt(db,book,key,request);
    return known&&stable()?receipt(known):reconcile;
  } catch {
    return reconcile;
  }
}

/** The reviewed external writer exclusion covers the whole fresh B/C proof and reservation. */
export async function reserveReleaseCAfterB(env:SuccessorEnv,bJob:SheetsSyncJob,selection:Selection) {
  let recover:()=>Promise<ReturnType<typeof receipt>|typeof reconcile>=async()=>reconcile;
  try {
    const request={...selection},key=selectionKey(request),version=env.CF_VERSION_METADATA?.id,email=env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
    if(!key||!version||!pilotUuid.test(version)||!email||!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(email)||
      bJob.kind!=='SHEETS_SYNC') return reconcile;
    const profile=captureReleaseBAdoptionProfile(env);
    if(!profile||env.ISSUE348_ROUND_C_AFTER_B_ENABLED!=='true') return reconcile;
    const bound=await bindReleaseBLeaseScope(env,bJob);
    if(!bound) return reconcile;
    const stable=()=>bound.stable()&&profile()&&env.CF_VERSION_METADATA?.id===version&&env.GOOGLE_SERVICE_ACCOUNT_EMAIL===email&&
      env.ISSUE348_ROUND_C_AFTER_B_ENABLED==='true';
    const [,,,entity,trace,...tabs]=bound.args;
    const sheets={...env,DB:new InvocationBindingBudget({d1:50,queue:1}).wrapD1(bound.db)};
    const {DB:db,GOOGLE_SPREADSHEET_ID:book}=sheets,reader=await releaseCAfterBReaderDigest(email);
    const pins=[book,version,reader,entity,trace,...tabs,...key];
    recover=async()=>{
      if(!stable()) return reconcile;
      try {
        const known=await originalReceipt(db,book,key,request,true);
        return known&&stable()?receipt(known):reconcile;
      } catch {
        return reconcile;
      }
    };
    const p=await db.prepare(`SELECT p.* ${authority}`).bind(...pins).first<Scope>();
    if(!p) return recover();
    if(!stable()||!await assertContinuousDailyActivated(sheets)||!stable()) return reconcile;

    const {roundId,bCloseToken,bCloseDigest,cJobId,grantDigest,externalFenceDigest}=request;
    const args=[...pins,p.c_expense_id,p.c_trace_id,p.c_updated_at,p.source_revision,p.source_digest,p.provider_digest,p.recorded_ready_status,p.recorded_ready_stamp];
    const live=`${authority} ${witnessed}`;
    const allow=async()=>stable()&&(await db.prepare(`SELECT 1 AS ok ${live}`).bind(...args).first<{ok:number}>())?.ok===1&&stable();
    const cJob:SheetsSyncJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:p.c_expense_id,entityVersion:1,traceId:p.c_trace_id};
    const binding={roundId,closeDigest:bCloseDigest,cJobId,authority:{grantDigest,worker:version,reader,externalFenceDigest}};
    const readB=()=>readReleaseCAfterBSource(sheets,bJob,bCloseToken,{...binding,role:'B'});
    const readC=()=>readReleaseCAfterBSource(sheets,cJob,bCloseToken,{...binding,role:'C'});
    const [source,successor]=await Promise.all([readB(),readC()]);
    if(!source||source.revision!==p.source_revision||source.digest!==p.source_digest||
      !successor||successor.revision!==p.source_revision||successor.digest!==request.cSourceDigest||!stable()) return recover();
    const projects=await verifyPredecessor(book,request,p);
    if(!projects||JSON.stringify(planStableExpenseProjections(source).details.map(item=>item.itemId))!==p.plan_json||!stable()) return reconcile;

    const budget=new ReviewRequestBudget(32,'invocation'),oauth=await createGoogleOAuthLease(sheets,budget,60_000);
    const verified=await proveReleaseBFinalProvider(sheets,bJob,p,source,projects,{stable,allow,readSource:readB},
      {budget,oauth,notice:{status:p.recorded_ready_status,stamp:p.recorded_ready_stamp},
        absent:{expenseId:cJob.entityKey,itemIds:planStableExpenseProjections(successor).details.map(item=>item.itemId)}});
    if(!verified||verified.providerDigest!==p.provider_digest||!stable()) return recover();
    const latest=await readC();
    if(!latest||latest.revision!==successor.revision||latest.digest!==successor.digest||latest.fingerprint!==successor.fingerprint||!stable()) return recover();

    const token=crypto.randomUUID(),cEpoch='normal_scoped348_c_'+roundId;
    const proof=await reservationDigest(book,p,request,token,cEpoch,version);
    const apply=db.prepare(`INSERT INTO serial_pilot_release_c_after_b_reservations
      (round_id,grant_digest,b_close_token,b_close_digest,c_job_id,c_expense_id,c_claim_token,c_epoch_id,
       c_source_revision,c_source_digest,provider_digest,receipt_digest,reserved_at)
      SELECT p.round_id,p.successor_grant_digest,p.close_token,p.close_digest,p.c_job_id,p.c_expense_id,?,?,
        p.source_revision,p.c_source_digest,p.provider_digest,?,strftime('%Y-%m-%dT%H:%M:%fZ','now') ${live}`)
      .bind(token,cEpoch,proof,...args);
    oauth.tokenFor(sheets);
    if(!stable()) return reconcile;
    try { await apply.run(); } catch { /* Concurrent or lost replies resolve only to the original exact receipt. */ }
    return await recover();
  } catch {
    return recover();
  }
}
