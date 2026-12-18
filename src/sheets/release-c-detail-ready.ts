import { isPilotJobId, pilotUuid } from '../admin/serial-pilot-identity';
import { sha256Hex } from '../shared/ids';
import type { Env, SheetsSyncJob } from '../types';
import { batchUpdateSpreadsheetWithReply } from './client';
import { createGoogleOAuthLease } from './google-auth';
import { InvocationBindingBudget } from './invocation-binding-budget';
import { captureReleaseBAdoptionProfile } from './release-b-adoption';
import { bindReleaseBLeaseScope } from './release-b-queue';
import { loadReleaseCDetailPhysical, loadSealedReleaseCDetailProof, proveReleaseCDetailPhysical,
  type ReleaseCDetailProofEvidence, type ReleaseCDetailProofPins } from './release-c-detail-proof';
import { ReviewRequestBudget } from './review-request-budget';
import { stableNoticeCompareAndSwapRequests, stableNoticeStyleFingerprint, stableNoticeTimestamp } from './stable-edit-notice';
import { readReleaseCDetailReadySource } from './stable-expense-source';

type ReadyEnv=Env&{ISSUE348_ROUND_C_DETAIL_READY_ENABLED?:string};
type Mode='DISPATCH'|'OBSERVE';
export type ReleaseCDetailReadySelection=ReleaseCDetailProofPins&{grantDigest:string;externalFenceDigest:string};
type Selection=ReleaseCDetailReadySelection;
type NoticePins=Pick<ReleaseCDetailProofEvidence,'round_id'|'c_job_id'|'c_epoch_id'|'c_source_revision'|'c_source_digest'|
  'receipt_digest'|'plan_digest'|'detail_pause_digest'|'detail_pause_stamp'|'detail_proof_digest'|'detail_preimage_digest'|
  'operation_token'|'lease_token'|'stage_index'|'first_item_id'|'admitted_at'|'pacing_total_admissions'|'origin_notice_identity'|
  'notice_style_digest'>&{notice_sheet_id:number};
type Scope=Pick<NoticePins,'c_epoch_id'|'c_source_revision'|'c_source_digest'|'detail_pause_stamp'|'detail_preimage_digest'|
  'admitted_at'|'pacing_total_admissions'|'notice_sheet_id'>&{
  next_ready_status:string;observer_attempt_token:string|null;raw_proof_digest:string;ledger_request_digest:string;ledger_journal_rowid:number;
};
type Intent={attempt_token:string;ready_status:string;ready_stamp:string;request_body:string;request_digest:string};
type Spend=Intent&{dispatch_token:string;dispatch_grant_digest:string;dispatch_fence:string;dispatch_worker:string;dispatch_reader:string};
export type ReleaseCDetailReadyEvidence=NoticePins&{
  spreadsheet_id:string;detail_ready_digest:string;detail_ready_verified_at:string;
  detail_ready_attempt_token:string;detail_ready_dispatch_token:string;detail_ready_status:string;detail_ready_stamp:string;
  detail_ready_request_body:string;detail_ready_request_digest:string;
  detail_ready_dispatch_grant_digest:string;detail_ready_dispatch_fence:string;detail_ready_dispatch_worker:string;detail_ready_dispatch_reader:string;
  detail_ready_observer_grant_digest:string;detail_ready_observer_fence:string;detail_ready_observer_worker:string;detail_ready_observer_reader:string;
};

const paused='พักแก้ไฟล์';
const reconcile={outcome:'RECONCILE'} as const;
const digest=/^[a-f0-9]{64}$/;
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const hash=(values:readonly unknown[])=>sha256Hex(new TextEncoder().encode(JSON.stringify(values)).buffer);
const integrity='EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ready_integrity)';
const keyWhere=`a.round_id=? AND a.c_job_id=? AND a.receipt_digest=? AND a.plan_digest=? AND a.detail_pause_digest=?
  AND a.detail_proof_digest=? AND a.operation_token=? AND a.lease_token=? AND a.stage_index=? AND a.first_item_id=?`;
const authority=`FROM serial_pilot_release_c_detail_ready_authority a WHERE a.spreadsheet_id=? AND a.ready_worker=?
  AND a.ready_reader=? AND a.c_expense_id=? AND a.c_trace_id=? AND a.notice_sheet_name=? AND a.daily_sheet_id=? AND a.daily_sheet_name=?
  AND a.raw_sheet_id=? AND a.raw_sheet_name=? AND a.detail_sheet_id=? AND a.detail_sheet_name=?
  AND ${keyWhere} AND a.ready_grant_digest=? AND a.ready_fence=? AND a.mode=? AND ${integrity}`;
const witness=`AND a.c_epoch_id=? AND a.c_source_revision=? AND a.c_source_digest=? AND a.detail_pause_stamp=?
  AND a.detail_preimage_digest=? AND a.admitted_at=? AND a.pacing_total_admissions=? AND a.notice_sheet_id=? AND a.raw_proof_digest=?
  AND a.ledger_request_digest=? AND a.ledger_journal_rowid=? AND a.next_ready_status=?`;
const fresh='NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ready_attempts t WHERE t.operation_token=a.operation_token)';
const original=`EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ready_attempts t WHERE t.operation_token=a.operation_token
  AND t.grant_digest=a.ready_grant_digest AND t.ready_status=a.next_ready_status AND t.attempt_token=? AND t.request_digest=?)`;
const spent=`EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ready_spent s WHERE s.operation_token=a.operation_token AND s.round_id=a.round_id
  AND s.proof_digest=a.detail_proof_digest AND s.lease_token=a.lease_token AND s.stage_index=a.stage_index AND s.item_id=a.first_item_id
  AND s.ready_status=a.next_ready_status AND s.attempt_token=? AND s.dispatch_token=? AND s.request_digest=?)`;

function selectionKey(request:Selection) {
  const {roundId,cJobId,receiptDigest,planDigest,pauseDigest,proofDigest,operationToken,leaseToken,stageIndex,itemId,
    grantDigest,externalFenceDigest}=request;
  if(![roundId,operationToken,leaseToken].every(value=>pilotUuid.test(value))||!isPilotJobId(cJobId,false)||
    ![receiptDigest,planDigest,pauseDigest,proofDigest,grantDigest,externalFenceDigest].every(value=>digest.test(value))||
    stageIndex!==1||!/^item_[A-Za-z0-9_-]{1,128}$/.test(itemId))return null;
  return [roundId,cJobId,receiptDigest,planDigest,pauseDigest,proofDigest,operationToken,leaseToken,stageIndex,itemId,
    grantDigest,externalFenceDigest] as const;
}

export function releaseCDetailReadyReaderDigest(email:string,mode:Mode) {
  return hash(['MP348_RELEASE_C_DETAIL_READY_AUTHORITY_V1',mode,email]);
}

function requestsFor(p:NoticePins,status:string,stamp:string) {
  return stableNoticeCompareAndSwapRequests(p.notice_sheet_id,[paused,p.detail_pause_stamp],[status,stamp]);
}

function requestDigest(book:string,p:NoticePins,body:string) {
  return hash(['MP348_C_DETAIL_READY_POST_V1',book,p.round_id,p.c_job_id,p.receipt_digest,p.plan_digest,p.c_epoch_id,
    p.detail_proof_digest,p.detail_preimage_digest,p.operation_token,p.lease_token,p.stage_index,p.first_item_id,
    p.detail_pause_digest,p.detail_pause_stamp,p.c_source_revision,p.c_source_digest,p.admitted_at,p.pacing_total_admissions,
    p.origin_notice_identity,p.notice_style_digest,':batchUpdate',body]);
}

function resultDigest(book:string,request:Selection,p:NoticePins,s:Spend,worker:string,reader:string) {
  return hash(['MP348_RELEASE_C_DETAIL_READY_V1',book,...selectionKey(request)!,p.detail_preimage_digest,
    p.detail_pause_stamp,p.admitted_at,p.pacing_total_admissions,worker,reader,s.attempt_token,s.dispatch_token,
    s.dispatch_grant_digest,s.dispatch_fence,s.dispatch_worker,s.dispatch_reader,s.request_digest,s.ready_status,s.ready_stamp]);
}

async function verifyIntent(book:string,p:NoticePins,i:Intent) {
  return pilotUuid.test(i.attempt_token)&&i.ready_stamp>p.detail_pause_stamp&&
    JSON.stringify({requests:requestsFor(p,i.ready_status,i.ready_stamp)})===i.request_body&&
    await requestDigest(book,p,i.request_body)===i.request_digest;
}

export async function verifyReleaseCDetailReadyEvidence(book:string,request:Selection,p:ReleaseCDetailReadyEvidence,
  proof:ReleaseCDetailProofEvidence) {
  if(!selectionKey(request)||p.spreadsheet_id!==book||p.round_id!==request.roundId||p.c_job_id!==request.cJobId||
    p.receipt_digest!==request.receiptDigest||p.plan_digest!==request.planDigest||p.detail_pause_digest!==request.pauseDigest||
    p.detail_proof_digest!==request.proofDigest||p.operation_token!==request.operationToken||p.lease_token!==request.leaseToken||
    p.stage_index!==request.stageIndex||p.first_item_id!==request.itemId||proof.detail_proof_digest!==p.detail_proof_digest||
    proof.detail_preimage_digest!==p.detail_preimage_digest||proof.operation_token!==p.operation_token||
    proof.detail_pause_stamp!==p.detail_pause_stamp)return false;
  const writer=request.grantDigest===p.detail_ready_dispatch_grant_digest&&request.externalFenceDigest===p.detail_ready_dispatch_fence;
  const observer=request.grantDigest===p.detail_ready_observer_grant_digest&&request.externalFenceDigest===p.detail_ready_observer_fence;
  if(!writer&&!observer)return false;
  const read={...request,grantDigest:p.detail_ready_observer_grant_digest,externalFenceDigest:p.detail_ready_observer_fence};
  const s={attempt_token:p.detail_ready_attempt_token,dispatch_token:p.detail_ready_dispatch_token,ready_status:p.detail_ready_status,
    ready_stamp:p.detail_ready_stamp,request_body:p.detail_ready_request_body,request_digest:p.detail_ready_request_digest,
    dispatch_grant_digest:p.detail_ready_dispatch_grant_digest,dispatch_fence:p.detail_ready_dispatch_fence,
    dispatch_worker:p.detail_ready_dispatch_worker,dispatch_reader:p.detail_ready_dispatch_reader};
  return [s.dispatch_token,s.dispatch_worker,p.detail_ready_observer_worker].every(value=>pilotUuid.test(value))&&
    [s.dispatch_reader,p.detail_ready_observer_reader].every(value=>digest.test(value))&&await verifyIntent(book,p,s)&&
    await resultDigest(book,read,p,s,p.detail_ready_observer_worker,p.detail_ready_observer_reader)===p.detail_ready_digest;
}

function receipt(p:ReleaseCDetailReadyEvidence) {
  return {stage:'DETAIL',stageIndex:p.stage_index,itemId:p.first_item_id,successorJobId:p.c_job_id,
    readyDigest:p.detail_ready_digest,verifiedAt:p.detail_ready_verified_at} as const;
}

function loadHistory(db:D1Database,book:string,key:NonNullable<ReturnType<typeof selectionKey>>,current=false) {
  const relation=current?'serial_pilot_release_c_detail_ready_current':'serial_pilot_release_c_detail_ready_positive';
  const observer='a.detail_ready_observer_grant_digest=? AND a.detail_ready_observer_fence=?';
  return db.prepare(`SELECT a.* FROM ${relation} a WHERE a.spreadsheet_id=? AND ${keyWhere}
    AND (${current?observer:`(${observer}) OR (a.detail_ready_dispatch_grant_digest=? AND a.detail_ready_dispatch_fence=?)`}) AND ${integrity}`)
    .bind(book,...key,...(current?[]:[key[10],key[11]])).first<ReleaseCDetailReadyEvidence>();
}

/** Inspect the original READY receipt from D1 after replacement or lease expiry. */
export async function readReleaseCDetailReady(env:Env,selection:Selection,servedVersion:string) {
  const request={...selection},key=selectionKey(request),{DB:db,GOOGLE_SPREADSHEET_ID:book}=env;
  const stable=()=>env.DB===db&&env.GOOGLE_SPREADSHEET_ID===book&&env.CF_VERSION_METADATA?.id===servedVersion&&
    env.ISSUE348_ROUND_READ_ENABLED==='true';
  if(!book||!key||!pilotUuid.test(servedVersion)||!stable())return reconcile;
  try {
    const p=await loadHistory(db,book,key);
    const proof=p&&await loadSealedReleaseCDetailProof(db,book,request);
    return p&&proof&&await verifyReleaseCDetailReadyEvidence(book,request,p,proof)&&stable()?
      {outcome:'C_DETAIL_READY_HISTORY',...receipt(p)} as const:reconcile;
  } catch {
    return reconcile;
  }
}

/** The independent physical writer exclusion spans both cell predicates and all grouped reads. */
export async function transitionReleaseCDetailReady(env:ReadyEnv,job:SheetsSyncJob,selection:Selection,mode:Mode) {
  try {
    const request={...selection},key=selectionKey(request),version=env.CF_VERSION_METADATA?.id,email=env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
    if(!key||!version||!pilotUuid.test(version)||!email||!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(email)||
      (mode!=='DISPATCH'&&mode!=='OBSERVE'))return reconcile;
    const profile=captureReleaseBAdoptionProfile(env);
    if(!profile||env.ISSUE348_ROUND_C_DETAIL_READY_ENABLED!=='true')return reconcile;
    const bound=await bindReleaseBLeaseScope(env,job);
    if(!bound)return reconcile;
    const stable=()=>bound.stable()&&profile()&&env.CF_VERSION_METADATA?.id===version&&env.GOOGLE_SERVICE_ACCOUNT_EMAIL===email&&
      env.ISSUE348_ROUND_C_DETAIL_READY_ENABLED==='true';
    const [,,,...physical]=bound.args;
    const sheets={...env,DB:new InvocationBindingBudget({d1:50,queue:1}).wrapD1(bound.db)};
    const {DB:db,GOOGLE_SPREADSHEET_ID:book}=sheets,reader=await releaseCDetailReadyReaderDigest(email,mode);
    const pins=[book,version,reader,...physical,...key,mode];
    const live=await db.prepare(`SELECT a.c_epoch_id,a.c_source_revision,a.c_source_digest,a.detail_pause_stamp,a.detail_preimage_digest,
      a.admitted_at,a.pacing_total_admissions,a.notice_sheet_id,a.raw_proof_digest,a.ledger_request_digest,a.ledger_journal_rowid,
      a.next_ready_status,a.observer_attempt_token ${authority} ${mode==='DISPATCH'?`AND ${fresh}`:''}`).bind(...pins).first<Scope>();
    if(!live||!stable())return reconcile;
    const proof=await loadSealedReleaseCDetailProof(db,book,request);
    if(!proof||proof.detail_preimage_digest!==live.detail_preimage_digest||proof.ledger_journal_rowid!==live.ledger_journal_rowid||!stable())
      return reconcile;
    const context=await loadReleaseCDetailPhysical(sheets,request,proof,stable);
    if(!context||context.ready.notice_sheet_id!==live.notice_sheet_id||!stable())return reconcile;
    const p={...proof,notice_sheet_id:live.notice_sheet_id};
    const args=[...pins,live.c_epoch_id,live.c_source_revision,live.c_source_digest,live.detail_pause_stamp,live.detail_preimage_digest,
      live.admitted_at,live.pacing_total_admissions,live.notice_sheet_id,live.raw_proof_digest,live.ledger_request_digest,
      live.ledger_journal_rowid,live.next_ready_status];
    const allow=async(predicate:string,values:string[])=>stable()&&(await db.prepare(`SELECT 1 AS ok ${authority} ${witness} AND ${predicate}`)
      .bind(...args,...values).first<{ok:number}>())?.ok===1&&stable();
    const readSource=()=>readReleaseCDetailReadySource(sheets,job,request.operationToken,{...request,worker:version,reader,mode});
    const budget=new ReviewRequestBudget(38,'invocation'),oauth=await createGoogleOAuthLease(sheets,budget,60_000);
    const prove=async(status:string,stamp:string,predicate:string,values:string[])=>{
      const image=await proveReleaseCDetailPhysical(sheets,job,p,context,{budget,oauth,stable,readSource,
        authorize:()=>allow(predicate,values)},{status,stamp});
      return image===p.detail_preimage_digest&&stable();
    };

    if(mode==='OBSERVE'){
      const s=await db.prepare(`SELECT attempt_token,ready_status,ready_stamp,request_body,request_digest,dispatch_token,
        dispatch_grant_digest,dispatch_fence,dispatch_worker,dispatch_reader FROM serial_pilot_release_c_detail_ready_spent
        WHERE round_id=? AND operation_token=? AND lease_token=? AND proof_digest=? AND attempt_token=? AND stage_index=? AND item_id=?`)
        .bind(request.roundId,request.operationToken,request.leaseToken,request.proofDigest,live.observer_attempt_token,
          request.stageIndex,request.itemId).first<Spend>();
      if(!s||s.ready_status!==live.next_ready_status||!await verifyIntent(book,p,s)||
        !await prove(s.ready_status,s.ready_stamp,`a.observer_attempt_token=? AND ${spent}`,
          [s.attempt_token,s.attempt_token,s.dispatch_token,s.request_digest]))return reconcile;
      const observed=await resultDigest(book,request,p,s,version,reader);
      oauth.tokenFor(sheets);
      if(!stable())return reconcile;
      try {
        await db.prepare(`INSERT INTO serial_pilot_release_c_detail_ready_results
          (operation_token,attempt_token,dispatch_token,observation_grant_digest,ready_digest,verified_at)
          VALUES (?,?,?,?,?,${now}) RETURNING ready_digest`)
          .bind(request.operationToken,s.attempt_token,s.dispatch_token,request.grantDigest,observed).first();
      } catch { /* Resolve an uncertain result only from the exact applied receipt. */ }
      const applied=await loadHistory(db,book,key,true);
      return applied?.detail_ready_digest===observed&&await verifyReleaseCDetailReadyEvidence(book,request,applied,proof)&&stable()?
        {outcome:'C_DETAIL_READY_RECORDED',...receipt(applied)} as const:reconcile;
    }

    if(await stableNoticeStyleFingerprint(sheets,p.origin_notice_identity,paused,p.detail_pause_stamp,budget,true,p.notice_sheet_id,
      ()=>allow(fresh,[]),oauth)!==p.notice_style_digest||!stable()||!budget.reserveMutation())return reconcile;
    try {
      const stamp=stableNoticeTimestamp();
      if(stamp<=p.detail_pause_stamp)return reconcile;
      const requests=requestsFor(p,live.next_ready_status,stamp),body=JSON.stringify({requests}),bodyDigest=await requestDigest(book,p,body);
      const attempt=crypto.randomUUID(),dispatch=crypto.randomUUID();
      if(!stable())return reconcile;
      const stored=await db.prepare(`INSERT INTO serial_pilot_release_c_detail_ready_attempts
        (operation_token,grant_digest,attempt_token,ready_status,ready_stamp,request_body,request_digest,prepared_at)
        VALUES (?,?,?,?,?,?,?,${now}) RETURNING attempt_token`)
        .bind(request.operationToken,request.grantDigest,attempt,live.next_ready_status,stamp,body,bodyDigest).first<{attempt_token:string}>();
      if(stored?.attempt_token!==attempt||!stable())return reconcile;
      const spend=db.prepare(`INSERT INTO serial_pilot_release_c_detail_ready_spends
        (operation_token,attempt_token,dispatch_token,request_digest,started_at)
        VALUES (?,?,?,?,${now}) RETURNING dispatch_token`).bind(request.operationToken,attempt,dispatch,bodyDigest);
      await batchUpdateSpreadsheetWithReply(sheets,requests,async()=>{
        if(!await prove(paused,p.detail_pause_stamp,original,[attempt,bodyDigest]))throw Error('C_DETAIL_READY_PREIMAGE');
        oauth.tokenFor(sheets);
        if(!stable()||(await spend.first<{dispatch_token:string}>())?.dispatch_token!==dispatch||!stable()||
          !await allow(`${original} AND ${spent}`,[attempt,bodyDigest,attempt,dispatch,bodyDigest]))throw Error('C_DETAIL_READY_SPEND');
        oauth.tokenFor(sheets);
      },budget,oauth);
      return reconcile;
    } finally {
      budget.releaseMutation();
    }
  } catch {
    return reconcile;
  }
}
