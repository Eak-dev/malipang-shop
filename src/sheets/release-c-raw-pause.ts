import { isPilotJobId, pilotUuid } from '../admin/serial-pilot-identity';
import { sha256Hex } from '../shared/ids';
import type { Env, SheetsSyncJob } from '../types';
import { batchUpdateSpreadsheetWithReply } from './client';
import { assertContinuousDailyActivated } from './continuous-daily-route';
import { createGoogleOAuthLease } from './google-auth';
import { InvocationBindingBudget } from './invocation-binding-budget';
import { captureReleaseBAdoptionProfile } from './release-b-adoption';
import { bindReleaseBLeaseScope } from './release-b-queue';
import { proveReleaseCDailyPhysical } from './release-c-daily-proof';
import { protectedBDailySpend } from './release-b-daily-proof';
import { releaseCRawAdmissionEvidenceColumns, verifyReleaseCRawAdmissionEvidence, type ReleaseCRawAdmissionEvidence } from './release-c-raw-admission';
import { ReviewRequestBudget } from './review-request-budget';
import { stableNoticeCompareAndSwapRequests, stableNoticeStyleFingerprint, stableNoticeTimestamp } from './stable-edit-notice';
import { readReleaseCRawPauseSource } from './stable-expense-source';

type PauseEnv=Env&{ISSUE348_ROUND_C_RAW_PAUSE_ENABLED?:string};
type Mode='DISPATCH'|'OBSERVE';
export type ReleaseCRawPauseSelection={
  roundId:string;cJobId:string;rawReceiptDigest:string;operationToken:string;leaseToken:string;grantDigest:string;externalFenceDigest:string;
};
type Selection=ReleaseCRawPauseSelection;
type Scope=ReleaseCRawAdmissionEvidence&{observer_attempt_token:string|null};
type Intent={attempt_token:string;pause_stamp:string;request_body:string;request_digest:string};
type Spend=Intent&{dispatch_token:string;dispatch_grant_digest:string;dispatch_fence:string};
export type ReleaseCRawPauseEvidence=ReleaseCRawAdmissionEvidence&{
  raw_pause_attempt_token:string;raw_pause_dispatch_token:string;raw_pause_stamp:string;raw_pause_request_body:string;raw_pause_request_digest:string;
  raw_pause_dispatch_grant_digest:string;raw_pause_dispatch_fence:string;raw_pause_observer_grant_digest:string;raw_pause_observer_fence:string;
  raw_pause_digest:string;raw_pause_verified_at:string;
};

const reconcile={outcome:'RECONCILE'} as const;
const paused='พักแก้ไฟล์';
const digest=/^[a-f0-9]{64}$/;
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const hash=(values:readonly unknown[])=>sha256Hex(new TextEncoder().encode(JSON.stringify(values)).buffer);
const integrity='EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_pause_integrity)';
const keyWhere=`a.round_id=? AND a.c_job_id=? AND a.raw_receipt_digest=? AND a.raw_operation_token=? AND a.raw_lease_token=?`;
const authority=`FROM serial_pilot_release_c_raw_pause_authority a WHERE a.spreadsheet_id=? AND a.pause_worker=? AND a.pause_reader=?
  AND a.c_expense_id=? AND a.c_trace_id=? AND a.notice_sheet_name=? AND a.daily_sheet_id=? AND a.daily_sheet_name=?
  AND a.raw_sheet_id=? AND a.raw_sheet_name=? AND a.detail_sheet_id=? AND a.detail_sheet_name=?
  AND ${keyWhere} AND a.pause_grant_digest=? AND a.pause_fence=? AND a.mode=? AND ${integrity}`;
const witness=`AND a.c_epoch_id=? AND a.c_source_revision=? AND a.c_source_digest=? AND a.preimage_digest=? AND a.c_ready_digest=?
  AND a.c_ready_status=? AND a.c_ready_stamp=? AND a.raw_pacing_admitted_ms=? AND a.raw_pacing_total_admissions=?`;
const fresh='NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_pause_attempts t WHERE t.round_id=a.round_id)';
const original=`EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_pause_attempts t WHERE t.round_id=a.round_id
  AND t.grant_digest=a.pause_grant_digest AND t.attempt_token=? AND t.request_digest=?)`;
const spent=`EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_pause_spent s WHERE s.round_id=a.round_id AND s.raw_receipt_digest=a.raw_receipt_digest
  AND s.raw_operation_token=a.raw_operation_token AND s.raw_lease_token=a.raw_lease_token
  AND s.attempt_token=? AND s.dispatch_token=? AND s.request_digest=?)`;

// Keep protected origin independent of the expanded 0104 authority views.
export const protectedCRawPauseOrigin=`SELECT 1 AS ok FROM serial_pilot_release_c_after_b_adoptions adoption
  JOIN serial_pilot_release_c_daily_ready_results r ON r.round_id=adoption.round_id AND r.next_stage='EXPENSE_RAW'
  JOIN serial_pilot_release_c_raw_grants g ON g.round_id=adoption.round_id AND g.c_job_id=adoption.c_job_id
    AND g.ready_digest=r.ready_digest AND g.external_fence_digest=?
  JOIN serial_pilot_release_c_raw_admissions original ON original.round_id=g.round_id AND original.grant_digest=g.grant_digest
  WHERE adoption.round_id=? AND adoption.c_job_id=? AND original.receipt_digest=? AND original.operation_token=? AND original.lease_token=?
    AND (adoption.park_bridge_digest IS NOT NULL OR EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_dispatches b
      WHERE b.round_id=adoption.round_id AND ${protectedBDailySpend}))`;
const requireOrigin=`SELECT CASE WHEN EXISTS(${protectedCRawPauseOrigin}) THEN 1 ELSE json_extract('invalid-json','$') END AS ok`;
const protectedArgs=(s:Selection)=>[s.externalFenceDigest,s.roundId,s.cJobId,s.rawReceiptDigest,s.operationToken,s.leaseToken];
const protectedStage=(env:Env)=>env.APP_ENV==='production'||env.RUNTIME_MODE==='production';
const fenced=(p:ReleaseCRawAdmissionEvidence,fence:string)=>
  p.raw_fence===fence&&p.c_ready_observer_fence===fence&&p.c_ready_dispatch_fence===fence;

// Retain only authenticated evidence, within Workerd's result-column limit.
const priorColumns=releaseCRawAdmissionEvidenceColumns('a').split(',')
  .filter(name=>name!=='a.raw_grant_expires_at'&&name!=='a.raw_grant_revoked_at').join(',');
export const releaseCRawPauseEvidenceColumns=`${priorColumns},a.raw_pause_attempt_token,a.raw_pause_dispatch_token,
  a.raw_pause_stamp,a.raw_pause_request_body,a.raw_pause_request_digest,a.raw_pause_dispatch_grant_digest,
  a.raw_pause_dispatch_fence,a.raw_pause_observer_grant_digest,a.raw_pause_observer_fence,a.raw_pause_digest,a.raw_pause_verified_at`;

function selectionKey(request:Selection) {
  const {roundId,cJobId,rawReceiptDigest,operationToken,leaseToken,grantDigest,externalFenceDigest}=request;
  if(![roundId,operationToken,leaseToken].every(value=>pilotUuid.test(value))||!isPilotJobId(cJobId,false)||
    ![rawReceiptDigest,grantDigest,externalFenceDigest].every(value=>digest.test(value)))return null;
  return [roundId,cJobId,rawReceiptDigest,operationToken,leaseToken,grantDigest,externalFenceDigest] as const;
}

export function releaseCRawPauseReaderDigest(email:string,mode:Mode) {
  return hash(['MP348_RELEASE_C_RAW_PAUSE_AUTHORITY_V1',mode,email]);
}

function priorAdmission(book:string,p:ReleaseCRawAdmissionEvidence) {
  return verifyReleaseCRawAdmissionEvidence(book,{roundId:p.round_id,cJobId:p.c_job_id,readyDigest:p.c_ready_digest,
    grantDigest:p.raw_grant_digest,externalFenceDigest:p.raw_fence},p);
}
function requestsFor(p:ReleaseCRawAdmissionEvidence,stamp:string) {
  return stableNoticeCompareAndSwapRequests(p.notice_sheet_id,[p.c_ready_status,p.c_ready_stamp],[paused,stamp]);
}
function requestDigest(book:string,p:ReleaseCRawAdmissionEvidence,body:string) {
  return hash(['MP348_RELEASE_C_RAW_PAUSE_POST_V1',book,p.round_id,p.c_job_id,p.raw_receipt_digest,p.raw_operation_token,p.raw_lease_token,
    p.c_epoch_id,p.c_ready_digest,p.proof_digest,p.preimage_digest,p.c_source_revision,p.c_source_digest,p.origin_notice_identity,
    p.notice_style_digest,':batchUpdate',body]);
}
function observationDigest(book:string,request:Selection,p:ReleaseCRawAdmissionEvidence,s:Spend) {
  return hash(['MP348_RELEASE_C_RAW_PAUSE_V1',book,...selectionKey(request)!,p.c_ready_digest,p.preimage_digest,p.raw_pacing_admitted_ms,
    p.raw_pacing_total_admissions,s.attempt_token,s.dispatch_token,s.dispatch_grant_digest,s.dispatch_fence,s.request_digest,paused,s.pause_stamp]);
}
async function verifyIntent(book:string,p:ReleaseCRawAdmissionEvidence,i:Intent) {
  return pilotUuid.test(i.attempt_token)&&i.pause_stamp>p.c_ready_stamp&&
    JSON.stringify({requests:requestsFor(p,i.pause_stamp)})===i.request_body&&await requestDigest(book,p,i.request_body)===i.request_digest;
}

/** Authenticate the scoped, once-spent physical PAUSE and its independent observation. */
export async function verifyReleaseCRawPauseEvidence(book:string,request:Selection,p:ReleaseCRawPauseEvidence) {
  if(!selectionKey(request)||book!==p.spreadsheet_id||p.round_id!==request.roundId||p.c_job_id!==request.cJobId||
    p.raw_receipt_digest!==request.rawReceiptDigest||p.raw_operation_token!==request.operationToken||p.raw_lease_token!==request.leaseToken)return false;
  const observation={...request,grantDigest:p.raw_pause_observer_grant_digest,externalFenceDigest:p.raw_pause_observer_fence};
  const spend:Spend={attempt_token:p.raw_pause_attempt_token,dispatch_token:p.raw_pause_dispatch_token,pause_stamp:p.raw_pause_stamp,
    request_body:p.raw_pause_request_body,request_digest:p.raw_pause_request_digest,
    dispatch_grant_digest:p.raw_pause_dispatch_grant_digest,dispatch_fence:p.raw_pause_dispatch_fence};
  return pilotUuid.test(spend.dispatch_token)&&await priorAdmission(book,p)&&await verifyIntent(book,p,spend)&&
    await observationDigest(book,observation,p,spend)===p.raw_pause_digest;
}

function receipt(p:ReleaseCRawPauseEvidence) {
  return {successorJobId:p.c_job_id,pauseDigest:p.raw_pause_digest,verifiedAt:p.raw_pause_verified_at};
}

function loadHistory(db:D1Database,book:string,key:NonNullable<ReturnType<typeof selectionKey>>,attached=false) {
  const relation=attached?'serial_pilot_release_c_raw_pause_attached':'serial_pilot_release_c_raw_pause_positive';
  const observer='a.raw_pause_observer_grant_digest=? AND a.raw_pause_observer_fence=?';
  return db.prepare(`SELECT ${releaseCRawPauseEvidenceColumns} FROM ${relation} a WHERE a.spreadsheet_id=? AND ${keyWhere}
    AND (${attached?observer:`(${observer}) OR (a.raw_pause_dispatch_grant_digest=? AND a.raw_pause_dispatch_fence=?)`}) AND ${integrity}`)
    .bind(book,...key,...(attached?[]:[key[5],key[6]])).first<ReleaseCRawPauseEvidence>();
}

/** D1-only history survives previous Worker or grant changes and confers no provider rights. */
export async function readReleaseCRawPause(env:Env,selection:Selection,servedVersion:string) {
  const request={...selection},key=selectionKey(request),{DB:db,GOOGLE_SPREADSHEET_ID:book}=env;
  const stable=()=>env.DB===db&&env.GOOGLE_SPREADSHEET_ID===book&&env.CF_VERSION_METADATA?.id===servedVersion&&
    env.ISSUE348_ROUND_READ_ENABLED==='true';
  if(!key||!book||!pilotUuid.test(servedVersion)||!stable())return reconcile;
  try {
    const production=protectedStage(env);
    if(production&&!(await db.prepare(protectedCRawPauseOrigin).bind(...protectedArgs(request)).first<{ok:number}>())?.ok)return reconcile;
    const p=await loadHistory(db,book,key);
    if(production&&p&&(!fenced(p,request.externalFenceDigest)||p.raw_pause_dispatch_fence!==p.raw_fence||
      p.raw_pause_observer_fence!==p.raw_fence))return reconcile;
    return p&&await verifyReleaseCRawPauseEvidence(book,request,p)&&stable()?
      {outcome:'C_RAW_PAUSE_HISTORY',...receipt(p)} as const:reconcile;
  } catch {
    return reconcile;
  }
}

/** External writer exclusion must cover both independent notice predicates and the final readback. */
export async function transitionReleaseCRawPause(env:PauseEnv,job:SheetsSyncJob,selection:Selection,mode:Mode) {
  try {
    const request={...selection},key=selectionKey(request),version=env.CF_VERSION_METADATA?.id,email=env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
    if(!key||!version||!pilotUuid.test(version)||!email||!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(email)||
      (mode!=='DISPATCH'&&mode!=='OBSERVE'))return reconcile;
    const profile=captureReleaseBAdoptionProfile(env);
    if(!profile||env.ISSUE348_ROUND_C_RAW_PAUSE_ENABLED!=='true')return reconcile;
    const bound=await bindReleaseBLeaseScope(env,job);
    if(!bound)return reconcile;
    const production=protectedStage(env);
    const stable=()=>bound.stable()&&profile()&&env.CF_VERSION_METADATA?.id===version&&env.GOOGLE_SERVICE_ACCOUNT_EMAIL===email&&
      protectedStage(env)===production&&env.ISSUE348_ROUND_C_RAW_PAUSE_ENABLED==='true';
    const [,,,...physical]=bound.args;
    const sheets={...env,DB:new InvocationBindingBudget({d1:50,queue:1}).wrapD1(bound.db)};
    const {DB:db,GOOGLE_SPREADSHEET_ID:book}=sheets,reader=await releaseCRawPauseReaderDigest(email,mode);
    const pins=[book,version,reader,...physical,...key,mode];
    const originArgs=protectedArgs(request);
    const lineage=async()=>!production||(await db.prepare(protectedCRawPauseOrigin).bind(...originArgs).first<{ok:number}>())?.ok===1;
    if(production){
      // Reject bad typed pins before expanding the full provider witness.
      const grant=await db.prepare(`SELECT 1 AS ok FROM serial_pilot_release_c_raw_pause_grants g
        JOIN serial_pilot_release_c_raw_admissions r ON r.round_id=g.round_id AND r.receipt_digest=g.raw_receipt_digest
        WHERE g.worker_version=? AND g.reader_digest=? AND g.mode=? AND g.external_fence_digest=? AND g.round_id=?
          AND g.raw_receipt_digest=? AND g.raw_operation_token=? AND g.raw_lease_token=? AND g.grant_digest=?
          AND g.revoked_at IS NULL AND g.approved_at<=${now} AND g.expires_at>${now} AND g.expires_at<=r.lease_until`)
        .bind(version,reader,mode,request.externalFenceDigest,request.roundId,request.rawReceiptDigest,
          request.operationToken,request.leaseToken,request.grantDigest).first<{ok:number}>();
      if(!grant||!stable())return reconcile;
    }
    const p=await db.prepare(`SELECT ${priorColumns},a.observer_attempt_token,a.daily_sheet_name,a.notice_sheet_name,
      a.raw_sheet_id,a.raw_sheet_name,a.detail_sheet_id,a.detail_sheet_name,a.journal_rowid ${authority} ${mode==='DISPATCH'?`AND ${fresh}`:''}`).bind(...pins).first<Scope>();
    if(!p||!stable()||production&&!fenced(p,request.externalFenceDigest)||!await priorAdmission(book,p)||!await lineage()||!stable())return reconcile;
    const target=await assertContinuousDailyActivated(sheets);
    if(target?.sheetId!==p.daily_sheet_id||target.sheet!==p.daily_sheet_name||p.notice_sheet_name!=='รายวัน'||!stable())return reconcile;
    const live=`${authority} ${witness}`;
    const args=[...pins,p.c_epoch_id,p.c_source_revision,p.c_source_digest,p.preimage_digest,p.c_ready_digest,p.c_ready_status,
      p.c_ready_stamp,p.raw_pacing_admitted_ms,p.raw_pacing_total_admissions];
    const persist=async(statement:D1PreparedStatement):Promise<Record<string,unknown>|null>=>{
      if(!production)return statement.first();
      const replies=await db.batch<Record<string,unknown>>([db.prepare(requireOrigin).bind(...originArgs),statement]);
      return replies[1]?.results?.[0]??null;
    };
    const allow=async(predicate:string,values:string[])=>stable()&&
      (await db.prepare(`SELECT 1 AS ok ${live} AND ${predicate}`).bind(...args,...values).first<{ok:number}>())?.ok===1&&stable();
    const readSource=()=>readReleaseCRawPauseSource(sheets,job,p.raw_operation_token,{...request,worker:version,reader,mode});
    const budget=new ReviewRequestBudget(34,'invocation'),oauth=await createGoogleOAuthLease(sheets,budget,60000);
    const prove=async(status:string,stamp:string,predicate:string,values:string[])=>{
      const source=await readSource();
      if(!source||source.revision!==p.c_source_revision||source.digest!==p.c_source_digest||!stable())return false;
      return await proveReleaseCDailyPhysical(sheets,job,p,source,target,{budget,oauth,stable,readSource,
        authorize:()=>allow(predicate,values)},{status,stamp,verifyNoticeBeforeFinalPostimage:true,verifyRawAbsence:true})===p.preimage_digest&&stable();
    };

    if(mode==='OBSERVE'){
      const s=await db.prepare(`SELECT * FROM serial_pilot_release_c_raw_pause_spent WHERE round_id=? AND attempt_token=?`)
        .bind(request.roundId,p.observer_attempt_token).first<Spend>();
      if(!s||production&&s.dispatch_fence!==request.externalFenceDigest||!await verifyIntent(book,p,s)||!await prove(paused,s.pause_stamp,`a.observer_attempt_token=? AND ${spent}`,
        [s.attempt_token,s.attempt_token,s.dispatch_token,s.request_digest]))return reconcile;
      const observed=await observationDigest(book,request,p,s);
      oauth.tokenFor(sheets);
      if(!stable())return reconcile;
      try {
        await persist(db.prepare(`INSERT INTO serial_pilot_release_c_raw_pause_results
          (round_id,attempt_token,dispatch_token,observation_grant_digest,pause_digest,verified_at)
          VALUES (?,?,?,?,?,${now}) RETURNING pause_digest`)
          .bind(request.roundId,s.attempt_token,s.dispatch_token,request.grantDigest,observed));
      } catch { /* Read back the original attachment if D1 applied before losing its reply. */ }
      const applied=await loadHistory(db,book,key,true);
      return applied?.raw_pause_digest===observed&&await verifyReleaseCRawPauseEvidence(book,request,applied)&&stable()?
        {outcome:'C_RAW_PAUSE_RECORDED',stage:'EXPENSE_RAW',...receipt(applied)} as const:reconcile;
    }

    if(await stableNoticeStyleFingerprint(sheets,p.origin_notice_identity,p.c_ready_status,p.c_ready_stamp,budget,true,p.notice_sheet_id,
      ()=>allow(fresh,[]),oauth)!==p.notice_style_digest||!stable()||!budget.reserveMutation())return reconcile;
    try {
      const stamp=stableNoticeTimestamp();
      if(stamp<=p.c_ready_stamp)return reconcile;
      const requests=requestsFor(p,stamp),body=JSON.stringify({requests}),digest=await requestDigest(book,p,body);
      const attempt=crypto.randomUUID(),dispatch=crypto.randomUUID();
      if(!stable())return reconcile;
      const stored=await persist(db.prepare(`INSERT INTO serial_pilot_release_c_raw_pause_attempts
        (round_id,grant_digest,attempt_token,pause_stamp,request_body,request_digest,prepared_at)
        VALUES (?,?,?,?,?,?,${now}) RETURNING attempt_token`)
        .bind(request.roundId,request.grantDigest,attempt,stamp,body,digest));
      if(stored?.attempt_token!==attempt||!stable())return reconcile;
      const spend=db.prepare(`INSERT INTO serial_pilot_release_c_raw_pause_spends
        (round_id,attempt_token,dispatch_token,request_digest,started_at)
        VALUES (?,?,?,?,${now}) RETURNING dispatch_token`).bind(request.roundId,attempt,dispatch,digest);
      await batchUpdateSpreadsheetWithReply(sheets,requests,async()=>{
        if(!await prove(p.c_ready_status,p.c_ready_stamp,original,[attempt,digest]))throw Error('C_RAW_PAUSE_PREIMAGE');
        oauth.tokenFor(sheets);
        if(!stable()||(await persist(spend))?.dispatch_token!==dispatch||!stable()||
          !await lineage()||!await allow(`${original} AND ${spent}`,[attempt,digest,attempt,dispatch,digest]))throw Error('C_RAW_PAUSE_SPEND');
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
