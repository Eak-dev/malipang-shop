import { isPilotJobId, pilotUuid } from '../admin/serial-pilot-identity';
import { sha256Hex } from '../shared/ids';
import type { Env, SheetsSyncJob } from '../types';
import { assertContinuousDailyActivated } from './continuous-daily-route';
import { createGoogleOAuthLease } from './google-auth';
import { InvocationBindingBudget } from './invocation-binding-budget';
import { captureReleaseBAdoptionProfile } from './release-b-adoption';
import { bindReleaseBLeaseScope } from './release-b-queue';
import { protectedBDailySpend } from './release-b-daily-proof';
import { proveReleaseCDailyPhysical } from './release-c-daily-proof';
import { verifyReleaseCDailyReadyEvidence, type ReleaseCDailyReadyEvidence } from './release-c-daily-ready';
import { ReviewRequestBudget } from './review-request-budget';
import { readReleaseCRawAdmissionSource } from './stable-expense-source';
import { STABLE_SHEETS_ADMISSION_GAP_MS } from './stable-sheet-pacing';

type RawEnv=Env&{ISSUE348_ROUND_C_RAW_ADMISSION_ENABLED?:string};
export type ReleaseCRawAdmissionSelection={roundId:string;cJobId:string;readyDigest:string;grantDigest:string;externalFenceDigest:string};
type Selection=ReleaseCRawAdmissionSelection;
type Authority=ReleaseCDailyReadyEvidence&{raw_grant_digest:string;raw_worker:string;raw_reader:string;raw_fence:string};
export type ReleaseCRawAdmissionEvidence=Authority&{
  raw_operation_token:string;raw_lease_token:string;raw_lease_until:string;raw_admitted_at:string;raw_pacing_limit:number;
  raw_pacing_total_admissions:number;raw_pacing_admitted_ms:number;raw_receipt_digest:string;
};

const reconcile={outcome:'RECONCILE'} as const;
const digest=/^[a-f0-9]{64}$/;
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const hash=(values:readonly unknown[])=>sha256Hex(new TextEncoder().encode(JSON.stringify(values)).buffer);
const integrity='EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_integrity)';
const keyWhere=`a.round_id=? AND a.c_job_id=? AND a.c_ready_digest=? AND a.raw_grant_digest=? AND a.raw_fence=?`;
const authority=`FROM serial_pilot_release_c_raw_authority a WHERE a.spreadsheet_id=? AND a.raw_worker=? AND a.raw_reader=?
  AND a.c_expense_id=? AND a.c_trace_id=? AND a.notice_sheet_name=? AND a.daily_sheet_id=? AND a.daily_sheet_name=?
  AND a.raw_sheet_id=? AND a.raw_sheet_name=? AND a.detail_sheet_id=? AND a.detail_sheet_name=? AND ${keyWhere} AND ${integrity}
  AND CAST(round(unixepoch(${now},'subsec')*1000) AS INTEGER)-a.pacing_admitted_ms>=${STABLE_SHEETS_ADMISSION_GAP_MS}`;
const witness=`AND a.c_claim_token=? AND a.c_epoch_id=? AND a.c_source_revision=? AND a.c_source_digest=?
  AND a.pacing_admitted_ms=? AND a.pacing_total_admissions=? AND a.proof_digest=? AND a.preimage_digest=?
  AND a.c_ready_status=? AND a.c_ready_stamp=? AND a.notice_style_digest=? AND a.origin_notice_identity=?`;

const protectedOrigin=`SELECT 1 AS ok FROM serial_pilot_release_c_after_b_adoptions adoption
  JOIN serial_pilot_release_c_daily_ready_results r ON r.round_id=adoption.round_id AND r.next_stage='EXPENSE_RAW'
  JOIN serial_pilot_release_c_daily_ready_grants observer ON observer.round_id=r.round_id
    AND observer.grant_digest=r.observation_grant_digest AND observer.adoption_digest=adoption.adoption_digest
    AND observer.lease_token=adoption.lease_token AND observer.mode='OBSERVE' AND observer.external_fence_digest=?
  WHERE adoption.round_id=? AND adoption.c_job_id=? AND r.ready_digest=?
    AND (adoption.park_bridge_digest IS NOT NULL OR EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_dispatches b
      WHERE b.round_id=adoption.round_id AND ${protectedBDailySpend}))`;
const requireProtectedOrigin=`SELECT CASE WHEN EXISTS(${protectedOrigin}) THEN 1 ELSE json_extract('invalid-json','$') END AS ok`;

function protectedArgs(request:Selection) {
  return [request.externalFenceDigest,request.roundId,request.cJobId,request.readyDigest];
}
function productionScope(env:Env) {
  return env.APP_ENV==='production'||env.RUNTIME_MODE==='production';
}
function fencedCursor(request:Selection,p:ReleaseCDailyReadyEvidence) {
  return p.c_ready_dispatch_fence===request.externalFenceDigest&&p.c_ready_observer_fence===request.externalFenceDigest;
}

// D1 limits the result width. Retain every input to the 0100–0103 digest
// chain without projecting the entire expanded historical lineage.
export function releaseCRawAdmissionEvidenceColumns(alias:'a'|'p'){
  const fields=`spreadsheet_id round_id incident_fingerprint c_job_id close_token c_claim_token c_epoch_id
    c_source_revision c_source_digest adoption_digest lease_token pause_digest c_pause_stamp origin_notice_identity
    notice_style_digest notice_sheet_id pacing_admitted_ms pacing_total_admissions posting_month
    daily_grant_digest daily_fence prepare_token dispatch_token request_body request_digest daily_sheet_id
    marker target_row before_rows before_columns blank_tail before_digest payload_digest journal_state
    proof_grant_digest proof_worker proof_reader proof_fence preimage_digest proof_digest
    c_ready_attempt_token c_ready_dispatch_token c_ready_status c_ready_stamp c_ready_request_body c_ready_request_digest
    c_ready_dispatch_grant_digest c_ready_dispatch_fence c_ready_observer_grant_digest c_ready_observer_fence
    c_ready_digest c_ready_verified_at c_ready_next_stage raw_grant_digest raw_worker raw_reader raw_fence
    raw_operation_token raw_lease_token raw_lease_until raw_admitted_at raw_pacing_limit raw_pacing_total_admissions
    raw_pacing_admitted_ms raw_receipt_digest raw_grant_expires_at raw_grant_revoked_at`;
  return fields.split(/\s+/).map(name=>alias+'.'+name).join(',');
}
const receiptColumns=releaseCRawAdmissionEvidenceColumns('a');

function selectionKey(request:Selection) {
  const {roundId,cJobId,readyDigest,grantDigest,externalFenceDigest}=request;
  if(!pilotUuid.test(roundId)||!isPilotJobId(cJobId,false)||![readyDigest,grantDigest,externalFenceDigest].every(value=>digest.test(value)))return null;
  return [roundId,cJobId,readyDigest,grantDigest,externalFenceDigest] as const;
}

export function releaseCRawAdmissionReaderDigest(email:string) {
  return hash(['MP348_RELEASE_C_RAW_ADMISSION_READER_V1',email]);
}

function verifyPrior(book:string,p:ReleaseCDailyReadyEvidence) {
  return verifyReleaseCDailyReadyEvidence(book,{roundId:p.round_id,cJobId:p.c_job_id,adoptionDigest:p.adoption_digest,
    leaseToken:p.lease_token,proofDigest:p.proof_digest,grantDigest:p.c_ready_observer_grant_digest,externalFenceDigest:p.c_ready_observer_fence},p);
}

function receiptDigest(book:string,request:Selection,p:Authority,operation:string,lease:string,pacingLimit:number) {
  return hash(['MP348_RELEASE_C_RAW_ADMISSION_V1',book,...selectionKey(request)!,p.raw_worker,p.raw_reader,p.adoption_digest,p.proof_digest,
    p.c_claim_token,p.c_epoch_id,p.c_source_revision,p.c_source_digest,p.c_ready_status,p.c_ready_stamp,p.notice_style_digest,
    p.origin_notice_identity,p.pacing_admitted_ms,p.pacing_total_admissions+1,pacingLimit,operation,lease,'EXPENSE_RAW']);
}

/** Authenticate immutable admission lineage. Live RAW PAUSE will require its own authority. */
export async function verifyReleaseCRawAdmissionEvidence(book:string,request:Selection,p:ReleaseCRawAdmissionEvidence) {
  if(!selectionKey(request)||book!==p.spreadsheet_id||p.round_id!==request.roundId||p.c_job_id!==request.cJobId||
    p.c_ready_digest!==request.readyDigest||p.raw_grant_digest!==request.grantDigest||p.raw_fence!==request.externalFenceDigest||
    ![p.raw_worker,p.raw_operation_token,p.raw_lease_token].every(value=>pilotUuid.test(value))||!digest.test(p.raw_reader)||
    p.raw_operation_token===p.c_claim_token||p.raw_lease_token===p.lease_token||p.raw_operation_token===p.raw_lease_token||
    p.raw_pacing_total_admissions!==p.pacing_total_admissions+1||p.raw_pacing_limit<52||p.raw_pacing_limit>60)return false;
  return await verifyPrior(book,p)&&await receiptDigest(book,request,p,p.raw_operation_token,p.raw_lease_token,p.raw_pacing_limit)===p.raw_receipt_digest;
}

function receipt(p:ReleaseCRawAdmissionEvidence) {
  return {successorJobId:p.c_job_id,receiptDigest:p.raw_receipt_digest,admittedAt:p.raw_admitted_at};
}

/** D1-only history is readable across Worker replacement and never grants a lease. */
export async function readReleaseCRawAdmission(env:Env,selection:Selection,servedVersion:string) {
  const request={...selection},key=selectionKey(request),{DB:db,GOOGLE_SPREADSHEET_ID:book}=env;
  const production=productionScope(env);
  const stable=()=>env.DB===db&&env.GOOGLE_SPREADSHEET_ID===book&&env.CF_VERSION_METADATA?.id===servedVersion&&
    productionScope(env)===production&&
    env.ISSUE348_ROUND_READ_ENABLED==='true';
  if(!book||!key||!pilotUuid.test(servedVersion)||!stable())return reconcile;
  try {
    const p=await db.prepare(`SELECT ${receiptColumns} FROM serial_pilot_release_c_raw_lineage a WHERE a.spreadsheet_id=? AND ${keyWhere}
      AND ${integrity}`).bind(book,...key).first<ReleaseCRawAdmissionEvidence>();
    if(!p||production&&(!fencedCursor(request,p)||!(await db.prepare(protectedOrigin)
      .bind(...protectedArgs(request)).first<{ok:number}>())?.ok))return reconcile;
    return await verifyReleaseCRawAdmissionEvidence(book,request,p)&&stable()?
      {outcome:'C_RAW_ADMISSION_RECORDED',...receipt(p)} as const:reconcile;
  } catch {
    return reconcile;
  }
}

/** The reviewed external writer exclusion spans the read-only provider proof and D1 claim swap. */
export async function admitReleaseCRaw(env:RawEnv,job:SheetsSyncJob,selection:Selection) {
  try {
    const request={...selection},key=selectionKey(request),version=env.CF_VERSION_METADATA?.id,email=env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
    if(!key||!version||!pilotUuid.test(version)||!email||!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(email))return reconcile;
    const profile=captureReleaseBAdoptionProfile(env);
    if(!profile||env.ISSUE348_ROUND_C_RAW_ADMISSION_ENABLED!=='true')return reconcile;
    const bound=await bindReleaseBLeaseScope(env,job);
    if(!bound)return reconcile;
    const stable=()=>bound.stable()&&profile()&&env.CF_VERSION_METADATA?.id===version&&env.ISSUE348_ROUND_C_RAW_ADMISSION_ENABLED==='true';
    const [,,,...physical]=bound.args;
    const sheets={...env,DB:new InvocationBindingBudget({d1:50,queue:1}).wrapD1(bound.db)};
    const {DB:db,GOOGLE_SPREADSHEET_ID:book}=sheets,reader=await releaseCRawAdmissionReaderDigest(email);
    const pins=[book,version,reader,...physical,...key];
    const p=await db.prepare(`SELECT a.* ${authority}`).bind(...pins).first<Authority>();
    if(!p||!stable()||!await verifyPrior(book,p))return reconcile;
    const production=productionScope(env),originArgs=protectedArgs(request);
    const lineage=async()=>!production||(fencedCursor(request,p)&&
      (await db.prepare(protectedOrigin).bind(...originArgs).first<{ok:number}>())?.ok===1);
    if(!await lineage()||!stable())return reconcile;
    const target=await assertContinuousDailyActivated(sheets);
    if(target?.sheetId!==p.daily_sheet_id||target.sheet!==p.daily_sheet_name||p.notice_sheet_name!=='รายวัน'||!stable())return reconcile;
    const args=[...pins,p.c_claim_token,p.c_epoch_id,p.c_source_revision,p.c_source_digest,p.pacing_admitted_ms,p.pacing_total_admissions,
      p.proof_digest,p.preimage_digest,p.c_ready_status,p.c_ready_stamp,p.notice_style_digest,p.origin_notice_identity];
    const authorize=async()=>stable()&&(await db.prepare(`SELECT 1 AS ok ${authority} ${witness}`).bind(...args).first<{ok:number}>())?.ok===1&&stable();
    const readSource=()=>readReleaseCRawAdmissionSource(sheets,job,p.c_claim_token,{...request,worker:version,reader});
    const source=await readSource();
    if(!source||source.revision!==p.c_source_revision||source.digest!==p.c_source_digest||!stable())return reconcile;
    const budget=new ReviewRequestBudget(32,'invocation'),oauth=await createGoogleOAuthLease(sheets,budget,60_000);
    const image=await proveReleaseCDailyPhysical(sheets,job,p,source,target,{budget,oauth,stable,readSource,authorize},
      {status:p.c_ready_status,stamp:p.c_ready_stamp,verifyNoticeBeforeFinalPostimage:true});
    if(image!==p.preimage_digest||!stable())return reconcile;
    const operation=crypto.randomUUID(),lease=crypto.randomUUID(),pacingLimit=Number(sheets.STABLE_SHEETS_READ_BUDGET_PER_MINUTE??55);
    const expected=await receiptDigest(book,request,p,operation,lease,pacingLimit);
    oauth.tokenFor(sheets);
    if(!stable())return reconcile;
    try {
      const insert=db.prepare(`INSERT INTO serial_pilot_release_c_raw_admissions
        (round_id,grant_digest,operation_token,lease_token,pacing_limit,pacing_total_admissions,receipt_digest,admitted_at,lease_until)
        VALUES (?,?,?,?,?,?,?,${now},strftime('%Y-%m-%dT%H:%M:%fZ','now','+15 minutes')) RETURNING receipt_digest`)
        .bind(request.roundId,request.grantDigest,operation,lease,pacingLimit,p.pacing_total_admissions+1,expected);
      if(production){
        // Keep the complete READY witness and protected origin in the same
        // transaction as the unique 0103 operation. Materialization bounds D1 expression depth.
        const current=db.prepare(`WITH predecessor AS MATERIALIZED (SELECT 1 ${authority} ${witness})
          SELECT CASE WHEN EXISTS(SELECT 1 FROM predecessor) THEN 1 ELSE json_extract('invalid-json','$') END AS ok`).bind(...args);
        await db.batch([db.prepare(requireProtectedOrigin).bind(...originArgs),current,insert]);
      }else await insert.first();
    } catch { /* A lost D1 reply may reveal only this invocation's original lease. */ }
    if(!stable())return reconcile;
    const applied=await db.prepare(`SELECT ${receiptColumns} FROM serial_pilot_release_c_raw_initial a WHERE a.spreadsheet_id=? AND ${keyWhere}
      AND a.raw_worker=? AND a.raw_reader=? AND a.raw_operation_token=? AND a.raw_lease_token=? AND a.raw_receipt_digest=?
      AND a.raw_grant_expires_at>${now} AND a.raw_grant_revoked_at IS NULL AND a.raw_lease_until>${now} AND ${integrity}`)
      .bind(book,...key,version,reader,operation,lease,expected).first<ReleaseCRawAdmissionEvidence&{raw_grant_expires_at:string}>();
    if(!applied||!await verifyReleaseCRawAdmissionEvidence(book,request,applied)||!stable())return reconcile;
    // A late acknowledgement is history only. Never mint a replacement lease.
    if(production){
      const clock=Date.now();
      if(!fencedCursor(request,applied)||!(clock<Date.parse(applied.raw_lease_until)&&clock<Date.parse(applied.raw_grant_expires_at))||
        new Date(clock+7*60*60*1000).toISOString().slice(0,7)!==applied.posting_month)return reconcile;
    }
    return stable()?
      {outcome:'C_RAW_ADMITTED',stage:'EXPENSE_RAW',...receipt(applied),operationToken:operation,leaseToken:lease,leaseUntil:applied.raw_lease_until} as const:reconcile;
  } catch {
    return reconcile;
  }
}
