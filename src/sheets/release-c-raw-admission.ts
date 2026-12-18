import { isPilotJobId, pilotUuid } from '../admin/serial-pilot-identity';
import { sha256Hex } from '../shared/ids';
import type { Env, SheetsSyncJob } from '../types';
import { assertContinuousDailyActivated } from './continuous-daily-route';
import { createGoogleOAuthLease } from './google-auth';
import { InvocationBindingBudget } from './invocation-binding-budget';
import { captureReleaseBAdoptionProfile } from './release-b-adoption';
import { bindReleaseBLeaseScope } from './release-b-queue';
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
  const stable=()=>env.DB===db&&env.GOOGLE_SPREADSHEET_ID===book&&env.CF_VERSION_METADATA?.id===servedVersion&&
    env.ISSUE348_ROUND_READ_ENABLED==='true';
  if(!book||!key||!pilotUuid.test(servedVersion)||!stable())return reconcile;
  try {
    const p=await db.prepare(`SELECT a.* FROM serial_pilot_release_c_raw_lineage a WHERE a.spreadsheet_id=? AND ${keyWhere}
      AND ${integrity}`).bind(book,...key).first<ReleaseCRawAdmissionEvidence>();
    return p&&await verifyReleaseCRawAdmissionEvidence(book,request,p)&&stable()?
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
      await db.prepare(`INSERT INTO serial_pilot_release_c_raw_admissions
        (round_id,grant_digest,operation_token,lease_token,pacing_limit,pacing_total_admissions,receipt_digest,admitted_at,lease_until)
        VALUES (?,?,?,?,?,?,?,${now},strftime('%Y-%m-%dT%H:%M:%fZ','now','+15 minutes')) RETURNING receipt_digest`)
        .bind(request.roundId,request.grantDigest,operation,lease,pacingLimit,p.pacing_total_admissions+1,expected).first();
    } catch { /* A lost D1 reply may reveal only this invocation's original lease. */ }
    if(!stable())return reconcile;
    const applied=await db.prepare(`SELECT a.* FROM serial_pilot_release_c_raw_initial a WHERE a.spreadsheet_id=? AND ${keyWhere}
      AND a.raw_worker=? AND a.raw_reader=? AND a.raw_operation_token=? AND a.raw_lease_token=? AND a.raw_receipt_digest=?
      AND a.raw_grant_expires_at>${now} AND a.raw_grant_revoked_at IS NULL AND a.raw_lease_until>${now} AND ${integrity}`)
      .bind(book,...key,version,reader,operation,lease,expected).first<ReleaseCRawAdmissionEvidence>();
    return applied&&await verifyReleaseCRawAdmissionEvidence(book,request,applied)&&stable()?
      {outcome:'C_RAW_ADMITTED',stage:'EXPENSE_RAW',...receipt(applied),operationToken:operation,leaseToken:lease,leaseUntil:applied.raw_lease_until} as const:reconcile;
  } catch {
    return reconcile;
  }
}
