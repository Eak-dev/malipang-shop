import { isPilotJobId, pilotUuid } from '../admin/serial-pilot-identity';
import { sha256Hex } from '../shared/ids';
import type { Env, SheetsSyncJob } from '../types';
import { resolveCarrierLedgerTarget } from './atomic-expense-ledger-writer';
import { batchUpdateSpreadsheetWithReply } from './client';
import { assertContinuousDailyActivated } from './continuous-daily-route';
import { createGoogleOAuthLease } from './google-auth';
import { InvocationBindingBudget } from './invocation-binding-budget';
import { captureReleaseBAdoptionProfile } from './release-b-adoption';
import { bindReleaseBLeaseScope } from './release-b-queue';
import { protectedCRawProofLineage, protectedCRawProofRetired, loadReleaseCRawProofPause, proveReleaseCRawPhysical, verifyStoredReleaseCRawProof, type ReleaseCRawProofEvidence } from './release-c-raw-proof';
import { ReviewRequestBudget } from './review-request-budget';
import { stableNoticeCompareAndSwapRequests, stableNoticeStyleFingerprint, stableNoticeTimestamp } from './stable-edit-notice';
import { readReleaseCRawReadySource } from './stable-expense-source';

type ReadyEnv=Env&{ISSUE348_ROUND_C_RAW_READY_ENABLED?:string};
type Mode='DISPATCH'|'OBSERVE';
export type ReleaseCRawReadySelection={
  roundId:string;cJobId:string;rawProofDigest:string;operationToken:string;leaseToken:string;grantDigest:string;externalFenceDigest:string;
};
type Selection=ReleaseCRawReadySelection;
type Scope=Pick<ReleaseCRawProofEvidence,'c_epoch_id'|'c_source_revision'|'c_source_digest'|'raw_pause_digest'|'raw_pause_stamp'|
  'raw_receipt_digest'|'raw_pacing_admitted_ms'|'raw_pacing_total_admissions'|'ledger_prepare_token'|'ledger_dispatch_token'|
  'ledger_request_digest'|'ledger_journal_rowid'|'raw_preimage_digest'|'preimage_digest'> & {
  incident_fingerprint:string;posting_month:string;next_ready_status:string;observer_attempt_token:string|null;
};
type Intent={attempt_token:string;ready_status:string;ready_stamp:string;request_body:string;request_digest:string};
type Spend=Intent&{dispatch_token:string;dispatch_grant_digest:string;dispatch_fence:string};
export type ReleaseCRawReadyEvidence=ReleaseCRawProofEvidence&{
  incident_fingerprint:string;raw_ready_digest:string;raw_ready_verified_at:string;raw_ready_next_stage:'DETAIL';
  raw_ready_attempt_token:string;raw_ready_dispatch_token:string;raw_ready_status:string;raw_ready_stamp:string;
  raw_ready_request_body:string;raw_ready_request_digest:string;raw_ready_dispatch_grant_digest:string;
  raw_ready_dispatch_fence:string;raw_ready_observer_grant_digest:string;raw_ready_observer_fence:string;
};
type Proof=ReleaseCRawProofEvidence&{incident_fingerprint:string};

const pause='พักแก้ไฟล์';
const reconcile={outcome:'RECONCILE'} as const;
const digest=/^[a-f0-9]{64}$/;
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const hash=(data:readonly unknown[])=>sha256Hex(new TextEncoder().encode(JSON.stringify(data)).buffer);
const integrity='EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_integrity)';
const keyWhere='a.round_id=? AND a.c_job_id=? AND a.raw_proof_digest=? AND a.raw_operation_token=? AND a.raw_lease_token=?';
const authority=`FROM serial_pilot_release_c_raw_ready_authority a WHERE a.spreadsheet_id=? AND a.ready_worker=?
  AND a.ready_reader=? AND a.c_expense_id=? AND a.c_trace_id=? AND a.notice_sheet_name=?
  AND a.daily_sheet_id=? AND a.daily_sheet_name=? AND a.raw_sheet_id=? AND a.raw_sheet_name=?
  AND a.detail_sheet_id=? AND a.detail_sheet_name=? AND ${keyWhere} AND a.ready_grant_digest=? AND a.ready_fence=? AND a.mode=? AND ${integrity}`;
const witness=`AND a.incident_fingerprint=? AND a.c_epoch_id=? AND a.c_source_revision=? AND a.c_source_digest=?
  AND a.raw_pause_digest=? AND a.raw_pause_stamp=? AND a.raw_receipt_digest=? AND a.raw_pacing_admitted_ms=? AND a.raw_pacing_total_admissions=?
  AND a.ledger_prepare_token=? AND a.ledger_dispatch_token=? AND a.ledger_request_digest=? AND a.ledger_journal_rowid=?
  AND a.raw_preimage_digest=? AND a.preimage_digest=? AND a.next_ready_status=?`;
const fresh='NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_attempts t WHERE t.round_id=a.round_id)';
const original=`EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_attempts t WHERE t.round_id=a.round_id
  AND t.grant_digest=a.ready_grant_digest AND t.ready_status=a.next_ready_status AND t.attempt_token=? AND t.request_digest=?)`;
const spent=`EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_spent s WHERE s.round_id=a.round_id AND s.proof_digest=a.raw_proof_digest
  AND s.operation_token=a.raw_operation_token AND s.lease_token=a.raw_lease_token AND s.ready_status=a.next_ready_status
  AND s.attempt_token=? AND s.dispatch_token=? AND s.request_digest=?)`;

const productionReady=(env:Env)=>env.APP_ENV==='production'||env.RUNTIME_MODE==='production';

// Recheck the precise 0105 spend and independent 0106 proof. Only the original
// operation and lease can advance to DETAIL. Permit history after grant retirement.
export const protectedCRawReadyOrigin=protectedCRawProofLineage+`
  AND EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_proofs rp
    JOIN serial_pilot_release_c_raw_proof_grants reader ON reader.round_id=rp.round_id AND reader.grant_digest=rp.grant_digest
    WHERE rp.round_id=raw.round_id AND rp.proof_digest=? AND rp.prepare_token=raw.prepare_token
      AND rp.dispatch_token=spent.dispatch_token AND rp.request_digest=spent.request_digest
      AND reader.raw_operation_token=raw.raw_operation_token AND reader.raw_lease_token=raw.raw_lease_token
      AND reader.external_fence_digest=writer.external_fence_digest AND reader.approved_at<=rp.verified_at
      AND rp.verified_at<reader.expires_at AND (reader.revoked_at IS NULL OR rp.verified_at<=reader.revoked_at))`;
export const priorCRawGrantsInactive=protectedCRawProofRetired+` AND NOT EXISTS(
  SELECT 1 FROM serial_pilot_release_c_raw_proof_grants active WHERE active.round_id=raw.round_id
    AND active.revoked_at IS NULL AND active.expires_at>${now})`;
export function rawReadyOriginArgs(p:ReleaseCRawProofEvidence){
  return [p.round_id,p.c_job_id,p.raw_pause_digest,p.raw_operation_token,p.raw_lease_token,
    p.ledger_prepare_token,p.ledger_dispatch_token,p.ledger_request_digest,p.raw_proof_fence,p.raw_proof_digest];
}

function selectionKey(request:Selection) {
  const {roundId,cJobId,rawProofDigest,operationToken,leaseToken,grantDigest,externalFenceDigest}=request;
  if(![roundId,operationToken,leaseToken].every(value=>pilotUuid.test(value))||!isPilotJobId(cJobId,false)||
    ![rawProofDigest,grantDigest,externalFenceDigest].every(value=>digest.test(value)))return null;
  return [roundId,cJobId,rawProofDigest,operationToken,leaseToken,grantDigest,externalFenceDigest] as const;
}

export function releaseCRawReadyReaderDigest(email:string,mode:Mode) {
  return hash(['MP348_RELEASE_C_RAW_READY_AUTHORITY_V1',mode,email]);
}

function requestsFor(p:Proof,status:string,stamp:string) {
  return stableNoticeCompareAndSwapRequests(p.notice_sheet_id,[pause,p.raw_pause_stamp],[status,stamp]);
}

function requestDigest(book:string,p:Proof,body:string) {
  return hash(['MP348_C_RAW_READY_POST_V1',book,p.round_id,p.c_job_id,p.incident_fingerprint,p.c_epoch_id,
    p.raw_proof_digest,p.raw_preimage_digest,p.raw_operation_token,p.raw_lease_token,p.raw_pause_digest,p.raw_pause_stamp,
    p.c_source_revision,p.c_source_digest,p.origin_notice_identity,p.notice_style_digest,':batchUpdate',body]);
}

function observationDigest(book:string,request:Selection,p:Proof,s:Spend) {
  return hash(['MP348_RELEASE_C_RAW_READY_V1',book,...selectionKey(request)!,p.incident_fingerprint,p.raw_preimage_digest,
    p.raw_pause_digest,p.raw_pacing_admitted_ms,p.raw_pacing_total_admissions,s.attempt_token,s.dispatch_token,
    s.dispatch_grant_digest,s.dispatch_fence,s.request_digest,s.ready_status,s.ready_stamp,'DETAIL']);
}

async function verifyIntent(book:string,p:Proof,i:Intent) {
  return pilotUuid.test(i.attempt_token)&&i.ready_stamp>p.raw_pause_stamp&&
    JSON.stringify({requests:requestsFor(p,i.ready_status,i.ready_stamp)})===i.request_body&&
    await requestDigest(book,p,i.request_body)===i.request_digest;
}

/** Validate the immutable RAW proof and only the READY observation of its original send. */
export async function verifyReleaseCRawReadyEvidence(book:string,request:Selection,p:ReleaseCRawReadyEvidence) {
  if(!selectionKey(request)||p.spreadsheet_id!==book||p.round_id!==request.roundId||p.c_job_id!==request.cJobId||
    p.raw_proof_digest!==request.rawProofDigest||p.raw_operation_token!==request.operationToken||p.raw_lease_token!==request.leaseToken||
    p.raw_ready_next_stage!=='DETAIL'||!digest.test(p.incident_fingerprint))return false;
  const writer=request.grantDigest===p.raw_ready_dispatch_grant_digest&&request.externalFenceDigest===p.raw_ready_dispatch_fence;
  const observer=request.grantDigest===p.raw_ready_observer_grant_digest&&request.externalFenceDigest===p.raw_ready_observer_fence;
  if(!writer&&!observer)return false;
  const observation={...request,grantDigest:p.raw_ready_observer_grant_digest,externalFenceDigest:p.raw_ready_observer_fence};
  const s={attempt_token:p.raw_ready_attempt_token,dispatch_token:p.raw_ready_dispatch_token,ready_status:p.raw_ready_status,
    ready_stamp:p.raw_ready_stamp,request_body:p.raw_ready_request_body,request_digest:p.raw_ready_request_digest,
    dispatch_grant_digest:p.raw_ready_dispatch_grant_digest,dispatch_fence:p.raw_ready_dispatch_fence};
  return pilotUuid.test(s.dispatch_token)&&await verifyStoredReleaseCRawProof(book,p)&&await verifyIntent(book,p,s)&&
    await observationDigest(book,observation,p,s)===p.raw_ready_digest;
}

function receipt(p:ReleaseCRawReadyEvidence) {
  return {successorJobId:p.c_job_id,readyDigest:p.raw_ready_digest,verifiedAt:p.raw_ready_verified_at};
}

function loadHistory(db:D1Database,book:string,key:NonNullable<ReturnType<typeof selectionKey>>,current=false) {
  const relation=current?'serial_pilot_release_c_raw_ready_cursor':'serial_pilot_release_c_raw_ready_positive';
  const observer='a.raw_ready_observer_grant_digest=? AND a.raw_ready_observer_fence=?';
  return db.prepare(`SELECT a.* FROM ${relation} a WHERE a.spreadsheet_id=? AND ${keyWhere}
    AND (${current?observer:`(${observer}) OR (a.raw_ready_dispatch_grant_digest=? AND a.raw_ready_dispatch_fence=?)`}) AND ${integrity}`)
    .bind(book,...key,...(current?[]:[key[5],key[6]])).first<ReleaseCRawReadyEvidence>();
}

/** The old notice can be inspected without a live grant or a current physical cursor. */
export async function readReleaseCRawReady(env:Env,selection:Selection,servedVersion:string) {
  const request={...selection},key=selectionKey(request),{DB:db,GOOGLE_SPREADSHEET_ID:book}=env;
  const production=productionReady(env);
  const stable=()=>productionReady(env)===production&&env.DB===db&&env.GOOGLE_SPREADSHEET_ID===book&&env.CF_VERSION_METADATA?.id===servedVersion&&
    env.ISSUE348_ROUND_READ_ENABLED==='true';
  if(!book||!key||!pilotUuid.test(servedVersion)||!stable())return reconcile;
  try {
    const p=await loadHistory(db,book,key);
    if(production&&(!p||p.raw_ready_dispatch_fence!==p.raw_proof_fence||p.raw_ready_observer_fence!==p.raw_proof_fence||
      !(await db.prepare(protectedCRawReadyOrigin).bind(...rawReadyOriginArgs(p)).first<{ok:number}>())?.ok))return reconcile;
    return p&&await verifyReleaseCRawReadyEvidence(book,request,p)&&stable()?
      {outcome:'C_RAW_READY_HISTORY',...receipt(p)} as const:reconcile;
  } catch {
    return reconcile;
  }
}

/** External writer exclusion is required during the whole provider read and across the two separate cell predicates. */
export async function transitionReleaseCRawReady(env:ReadyEnv,job:SheetsSyncJob,selection:Selection,mode:Mode) {
  try {
    const request={...selection},key=selectionKey(request),version=env.CF_VERSION_METADATA?.id,email=env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
    if(!key||!version||!pilotUuid.test(version)||!email||!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(email)||
      (mode!=='DISPATCH'&&mode!=='OBSERVE'))return reconcile;
    const production=productionReady(env),profile=captureReleaseBAdoptionProfile(env);
    if(!profile||env.ISSUE348_ROUND_C_RAW_READY_ENABLED!=='true')return reconcile;
    const bound=await bindReleaseBLeaseScope(env,job);
    if(!bound)return reconcile;
    const profileStable=()=>productionReady(env)===production&&bound.stable()&&profile()&&env.CF_VERSION_METADATA?.id===version&&env.ISSUE348_ROUND_C_RAW_READY_ENABLED==='true';
    const [,,,...physical]=bound.args;
    const sheets={...env,DB:new InvocationBindingBudget({d1:50,queue:1}).wrapD1(bound.db)};
    const {DB:db,GOOGLE_SPREADSHEET_ID:book}=sheets,reader=await releaseCRawReadyReaderDigest(email,mode);
    const pins=[book,version,reader,...physical,...key,mode];
    const live=await db.prepare(`SELECT a.* ${authority} ${mode==='DISPATCH'?`AND ${fresh}`:''}`).bind(...pins).first<Scope>();
    if(!live||!profileStable())return reconcile;
    const prior=await db.prepare(`SELECT a.* FROM serial_pilot_release_c_raw_proof_positive a WHERE a.spreadsheet_id=? AND ${keyWhere}
      AND a.ledger_prepare_token=? AND a.ledger_dispatch_token=? AND a.ledger_request_digest=? AND a.ledger_journal_rowid=?
      AND a.raw_preimage_digest=? AND a.preimage_digest=? AND ${integrity}`)
      .bind(book,...key.slice(0,5),live.ledger_prepare_token,live.ledger_dispatch_token,live.ledger_request_digest,live.ledger_journal_rowid,
        live.raw_preimage_digest,live.preimage_digest).first<ReleaseCRawProofEvidence>();
    if(!prior||!await verifyStoredReleaseCRawProof(book,prior)||!profileStable())return reconcile;
    const p={...prior,incident_fingerprint:live.incident_fingerprint};
    const lineage=protectedCRawReadyOrigin+' '+priorCRawGrantsInactive;
    const origin=rawReadyOriginArgs(p);
    const expiry=production?await db.prepare(`SELECT expires_at FROM serial_pilot_release_c_raw_ready_grants
      WHERE round_id=? AND grant_digest=? AND mode=? AND revoked_at IS NULL`).bind(request.roundId,request.grantDigest,mode)
      .first<{expires_at:string}>():null;
    const deadline=expiry?Date.parse(expiry.expires_at):NaN;
    const stable=()=>{
      const at=Date.now();
      return profileStable()&&(!production||(at<deadline&&new Date(at+7*3600000).toISOString().slice(0,7)===live.posting_month));
    };
    if(!stable()||production&&(p.raw_proof_fence!==request.externalFenceDigest||
      !(await db.prepare(lineage).bind(...origin).first<{ok:number}>())?.ok)||!stable())return reconcile;
    const parent=await loadReleaseCRawProofPause(db,book,p);
    const target=await assertContinuousDailyActivated(sheets),raw=resolveCarrierLedgerTarget(sheets,'EXPENSE_RAW');
    if(!parent||target?.sheetId!==p.daily_sheet_id||target.sheet!==p.daily_sheet_name||p.notice_sheet_name!=='รายวัน'||
      raw.sheetId!==p.raw_sheet_id||raw.sheet!==p.raw_sheet_name||!stable())return reconcile;
    const args=[...pins,live.incident_fingerprint,live.c_epoch_id,live.c_source_revision,live.c_source_digest,live.raw_pause_digest,
      live.raw_pause_stamp,live.raw_receipt_digest,live.raw_pacing_admitted_ms,live.raw_pacing_total_admissions,
      live.ledger_prepare_token,live.ledger_dispatch_token,live.ledger_request_digest,live.ledger_journal_rowid,live.raw_preimage_digest,
      live.preimage_digest,live.next_ready_status];
    const allow=async(predicate:string,values:string[])=>stable()&&
      (await db.prepare(`SELECT 1 AS ok ${authority} ${witness} AND ${predicate}`).bind(...args,...values).first<{ok:number}>())?.ok===1&&stable();
    const apply=async<T>(statement:D1PreparedStatement,predicate:string,values:string[])=>{
      if(!production)return statement.first<T>();
      // Recheck the immutable authority and the live monthly witness in the same
      // transaction. Expanding these joins into the 0107 triggers exceeds D1 depth.
      const ancestor=db.prepare(`SELECT CASE WHEN EXISTS(${lineage}) THEN 1 ELSE json_extract('invalid-json','$') END AS ok`)
        .bind(...origin);
      const exact=db.prepare(`WITH witness AS MATERIALIZED (SELECT 1 ${authority} ${witness} AND ${predicate})
        SELECT CASE WHEN EXISTS(SELECT 1 FROM witness) THEN 1 ELSE json_extract('invalid-json','$') END AS ok`)
        .bind(...args,...values);
      const result=await db.batch<T>([ancestor,exact,statement]);
      return result[2]?.results?.[0];
    };
    const readSource=()=>readReleaseCRawReadySource(sheets,job,p.raw_operation_token,{...request,worker:version,reader,mode});
    const budget=new ReviewRequestBudget(34,'invocation'),oauth=await createGoogleOAuthLease(sheets,budget,60_000);
    const prove=async(status:string,stamp:string,predicate:string,values:string[])=>{
      const source=await readSource();
      if(!source||source.revision!==p.c_source_revision||source.digest!==p.c_source_digest||!stable())return false;
      const image=await proveReleaseCRawPhysical(sheets,job,p,parent,source,target,{budget,oauth,stable,readSource,
        authorize:()=>allow(predicate,values)},{status,stamp});
      return image===p.raw_preimage_digest&&stable();
    };

    if(mode==='OBSERVE'){
      const s=await db.prepare(`SELECT * FROM serial_pilot_release_c_raw_ready_spent WHERE round_id=? AND attempt_token=?
        AND proof_digest=? AND operation_token=? AND lease_token=?`)
        .bind(request.roundId,live.observer_attempt_token,request.rawProofDigest,request.operationToken,request.leaseToken).first<Spend>();
      if(!s||s.ready_status!==live.next_ready_status||production&&s.dispatch_fence!==request.externalFenceDigest||!await verifyIntent(book,p,s)||
        !await prove(s.ready_status,s.ready_stamp,`a.observer_attempt_token=? AND ${spent}`,
          [s.attempt_token,s.attempt_token,s.dispatch_token,s.request_digest]))return reconcile;
      const observed=await observationDigest(book,request,p,s);
      oauth.tokenFor(sheets);
      if(!stable())return reconcile;
      try {
        await apply(db.prepare(`INSERT INTO serial_pilot_release_c_raw_ready_results
          (round_id,attempt_token,dispatch_token,observation_grant_digest,ready_digest,next_stage,verified_at)
          VALUES (?,?,?,?,?,'DETAIL',${now}) RETURNING ready_digest`)
          .bind(request.roundId,s.attempt_token,s.dispatch_token,request.grantDigest,observed),`a.observer_attempt_token=? AND ${spent}`,
          [s.attempt_token,s.attempt_token,s.dispatch_token,s.request_digest]);
      } catch { /* Only the exact applied cursor resolves an uncertain result. */ }
      const applied=await loadHistory(db,book,key,true);
      return applied?.raw_ready_digest===observed&&await verifyReleaseCRawReadyEvidence(book,request,applied)&&stable()?
        {outcome:'C_RAW_READY_RECORDED',nextStage:'DETAIL',...receipt(applied)} as const:reconcile;
    }

    if(await stableNoticeStyleFingerprint(sheets,p.origin_notice_identity,pause,p.raw_pause_stamp,budget,true,p.notice_sheet_id,
      ()=>allow(fresh,[]),oauth)!==p.notice_style_digest||!stable()||!budget.reserveMutation())return reconcile;
    try {
      const stamp=stableNoticeTimestamp();
      if(stamp<=p.raw_pause_stamp)return reconcile;
      const requests=requestsFor(p,live.next_ready_status,stamp),body=JSON.stringify({requests}),digest=await requestDigest(book,p,body);
      const attempt=crypto.randomUUID(),dispatch=crypto.randomUUID();
      if(!stable())return reconcile;
      const stored=await apply<{attempt_token:string}>(db.prepare(`INSERT INTO serial_pilot_release_c_raw_ready_attempts
        (round_id,grant_digest,attempt_token,ready_status,ready_stamp,request_body,request_digest,prepared_at)
        VALUES (?,?,?,?,?,?,?,${now}) RETURNING attempt_token`)
        .bind(request.roundId,request.grantDigest,attempt,live.next_ready_status,stamp,body,digest),fresh,[]);
      if(stored?.attempt_token!==attempt||!stable())return reconcile;
      const spend=db.prepare(`INSERT INTO serial_pilot_release_c_raw_ready_spends
        (round_id,attempt_token,dispatch_token,request_digest,started_at)
        VALUES (?,?,?,?,${now}) RETURNING dispatch_token`).bind(request.roundId,attempt,dispatch,digest);
      await batchUpdateSpreadsheetWithReply(sheets,requests,async()=>{
        if(!await prove(pause,p.raw_pause_stamp,original,[attempt,digest]))throw Error('C_RAW_READY_PREIMAGE');
        oauth.tokenFor(sheets);
        if(!stable()||(await apply<{dispatch_token:string}>(spend,original,[attempt,digest]))?.dispatch_token!==dispatch||!stable()||
          !await allow(`${original} AND ${spent}`,[attempt,digest,attempt,dispatch,digest]))throw Error('C_RAW_READY_SPEND');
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
