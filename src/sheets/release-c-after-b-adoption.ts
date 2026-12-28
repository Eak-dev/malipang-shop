import { isPilotJobId, pilotUuid } from '../admin/serial-pilot-identity';
import { sha256Hex } from '../shared/ids';
import type { Env, SheetsSyncJob } from '../types';
import { assertContinuousDailyActivated } from './continuous-daily-route';
import { createGoogleOAuthLease } from './google-auth';
import { InvocationBindingBudget } from './invocation-binding-budget';
import { captureReleaseBAdoptionProfile } from './release-b-adoption';
import { hasProtectedBDailySpend, protectedBDailySpend } from './release-b-daily-proof';
import { proveScopedFinalProvider } from './release-final-postimage';
import { bindReleaseBLeaseScope } from './release-b-queue';
import { verifyReleaseCPauseEvidence, type ReleaseCPauseEvidence, type ReleaseCPauseSelection } from './release-c-pause';
import { ReviewRequestBudget } from './review-request-budget';
import { planStableExpenseProjections } from './stable-expense-projection-plan';
import { readReleaseCAfterBAdoptionSource } from './stable-expense-source';
import { stablePacingAdmissionStatements } from './stable-sheet-pacing';

type AdoptionEnv=Env&{ ISSUE348_ROUND_C_AFTER_B_ADOPTION_ENABLED?:string };
export type ReleaseCAfterBAdoptionSelection=ReleaseCPauseSelection&{pauseDigest:string};
type Selection=ReleaseCAfterBAdoptionSelection;
type Scope=ReleaseCPauseEvidence&{expense_id:string;trace_id:string;source_version:number};
export type ReleaseCAfterBAdoptionEvidence={
  spreadsheet_id:string;round_id:string;incident_fingerprint:string;b_job_id:string;close_token:string;close_digest:string;
  c_job_id:string;c_claim_token:string;c_epoch_id:string;c_source_revision:number;c_source_digest:string;
  receipt_digest:string;pause_digest:string;c_pause_stamp:string;c_pause_attempt_token:string;c_pause_request_digest:string;
  c_pause_dispatch_token:string;origin_notice_identity:string;notice_style_digest:string;
  grant_digest:string;worker_version:string;writer_digest:string;external_fence_digest:string;
  lease_token:string;lease_until:string;adopted_at:string;pacing_admitted_ms:number;pacing_total_admissions:number;adoption_digest:string;
};

const reconcile={outcome:'RECONCILE'} as const;
const hash=(values:readonly unknown[])=>sha256Hex(new TextEncoder().encode(JSON.stringify(values)).buffer);
const digest=/^[a-f0-9]{64}$/;
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const integrity='EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoption_integrity)';
const keyWhere=`p.round_id=? AND p.incident_fingerprint=? AND p.job_id=? AND p.close_token=? AND p.close_digest=?
  AND p.c_job_id=? AND p.c_claim_token=? AND p.c_epoch_id=? AND p.c_source_digest=? AND p.receipt_digest=? AND p.c_pause_digest=?`;
const authority=`FROM serial_pilot_release_c_after_b_adoption_authority p WHERE p.spreadsheet_id=?
  AND p.adoption_worker=? AND p.adoption_writer=? AND p.c_expense_id=? AND p.c_trace_id=?
  AND p.notice_sheet_name=? AND p.daily_sheet_id=? AND p.daily_sheet_name=? AND p.raw_sheet_id=? AND p.raw_sheet_name=?
  AND p.detail_sheet_id=? AND p.detail_sheet_name=? AND ${keyWhere} AND p.adoption_grant_digest=? AND p.adoption_fence=? AND ${integrity}`;
const witness=`AND p.c_source_revision=? AND p.source_digest=? AND p.provider_digest=? AND p.c_pause_stamp=?
  AND p.notice_style_digest=? AND p.origin_notice_identity=? AND p.c_pause_attempt_token=? AND p.c_pause_request_digest=?`;
const adoptedKeyWhere=`a.round_id=? AND a.incident_fingerprint=? AND a.b_job_id=? AND a.close_token=? AND a.close_digest=?
  AND a.c_job_id=? AND a.c_claim_token=? AND a.c_epoch_id=? AND a.c_source_digest=? AND a.receipt_digest=? AND a.pause_digest=?
  AND a.grant_digest=? AND a.external_fence_digest=?`;
const production=(env:Env)=>env.APP_ENV==='production'||env.RUNTIME_MODE==='production';
const expectOne="SELECT CASE WHEN changes()=1 THEN 1 ELSE json_extract('invalid-json','$') END AS ok";

function selectionKey(request:Selection) {
  const {roundId,fingerprint,bJobId,bCloseToken,bCloseDigest,cJobId,cClaimToken,cEpochId,cSourceDigest,
    reservationDigest,pauseDigest,grantDigest,externalFenceDigest}=request;
  if(![roundId,bCloseToken,cClaimToken].every(value=>pilotUuid.test(value))||cEpochId!=='normal_scoped348_c_'+roundId||
    bJobId===cJobId||![bJobId,cJobId].every(id=>isPilotJobId(id,false))||
    ![fingerprint,bCloseDigest,cSourceDigest,reservationDigest,pauseDigest,grantDigest,externalFenceDigest].every(value=>digest.test(value))) return null;
  return [roundId,fingerprint,bJobId,bCloseToken,bCloseDigest,cJobId,cClaimToken,cEpochId,cSourceDigest,reservationDigest,
    pauseDigest,grantDigest,externalFenceDigest] as const;
}

function adoptionDigest(book:string,request:Selection,pause:ReleaseCPauseEvidence,version:string,writer:string,
  lease:string,pacingMs:number,pacingTotal:number) {
  return hash(['MP348_RELEASE_C_AFTER_B_ADOPTION_V1',book,...selectionKey(request)!,pause.c_source_revision,pause.c_pause_stamp,
    pause.c_pause_attempt_token,pause.c_pause_request_digest,pause.c_pause_dispatch_token,pause.origin_notice_identity,pause.notice_style_digest,
    version,writer,lease,pacingMs,pacingTotal]);
}

/** Authenticate the completed-B C admission and the PAUSE that granted it. */
export async function verifyReleaseCAfterBAdoptionEvidence(book:string,request:Selection,a:ReleaseCAfterBAdoptionEvidence,p:ReleaseCPauseEvidence) {
  if(!selectionKey(request)||book!==a.spreadsheet_id||a.round_id!==request.roundId||a.incident_fingerprint!==request.fingerprint||
    a.b_job_id!==request.bJobId||a.close_token!==request.bCloseToken||a.close_digest!==request.bCloseDigest||a.c_job_id!==request.cJobId||
    a.c_claim_token!==request.cClaimToken||a.c_epoch_id!==request.cEpochId||a.receipt_digest!==request.reservationDigest||
    a.c_source_digest!==request.cSourceDigest||a.pause_digest!==request.pauseDigest||p.c_pause_digest!==a.pause_digest||
    a.grant_digest!==request.grantDigest||a.external_fence_digest!==request.externalFenceDigest||
    ![a.worker_version,a.lease_token].every(value=>pilotUuid.test(value))||!digest.test(a.writer_digest)||
    a.c_source_revision!==p.c_source_revision||a.c_pause_stamp!==p.c_pause_stamp||a.c_pause_attempt_token!==p.c_pause_attempt_token||
    a.c_pause_request_digest!==p.c_pause_request_digest||a.c_pause_dispatch_token!==p.c_pause_dispatch_token||
    a.origin_notice_identity!==p.origin_notice_identity||a.notice_style_digest!==p.notice_style_digest) return null;
  if(await adoptionDigest(book,request,p,a.worker_version,a.writer_digest,a.lease_token,a.pacing_admitted_ms,a.pacing_total_admissions)!==
    a.adoption_digest) return null;
  return verifyReleaseCPauseEvidence(book,request,p);
}

function receipt(a:ReleaseCAfterBAdoptionEvidence) {
  return {outcome:'C_ADOPTION_RECORDED',successorJobId:a.c_job_id,receiptDigest:a.adoption_digest,adoptedAt:a.adopted_at} as const;
}

/** Observe historical completion without disclosing a reusable lease capability. */
export async function readReleaseCAfterBAdoption(env:Env,selection:Selection,servedVersion:string) {
  const request={...selection},key=selectionKey(request),{DB:db,GOOGLE_SPREADSHEET_ID:book}=env,prod=production(env);
  const stable=()=>env.DB===db&&env.GOOGLE_SPREADSHEET_ID===book&&env.CF_VERSION_METADATA?.id===servedVersion&&
    env.ISSUE348_ROUND_READ_ENABLED==='true'&&production(env)===prod;
  if(!key||!book||!pilotUuid.test(servedVersion)||!stable()) return reconcile;
  try {
    if(prod&&!await hasProtectedBDailySpend(db,request.roundId)) return reconcile;
    const a=await db.prepare(`SELECT a.* FROM serial_pilot_release_c_after_b_adoption_lineage a
      WHERE a.spreadsheet_id=? AND ${adoptedKeyWhere} AND ${integrity}`).bind(book,...key).first<ReleaseCAfterBAdoptionEvidence>();
    if(!a||!stable()) return reconcile;
    const p=await db.prepare(`SELECT p.* FROM serial_pilot_release_c_pause_positive p WHERE p.spreadsheet_id=? AND ${keyWhere}
      AND ${integrity}`).bind(book,...key.slice(0,-2)).first<ReleaseCPauseEvidence>();
    return p&&(!prod||p.c_pause_observer_fence===request.externalFenceDigest&&
      p.c_pause_dispatch_fence===request.externalFenceDigest)&&
      await verifyReleaseCAfterBAdoptionEvidence(book,request,a,p)&&stable()?receipt(a):reconcile;
  } catch {
    return reconcile;
  }
}

/** The reviewed physical writer exclusion spans the read-only proof and checked D1 adoption. */
export async function adoptReleaseCAfterB(env:AdoptionEnv,cJob:SheetsSyncJob,selection:Selection) {
  try {
    const request={...selection},key=selectionKey(request),version=env.CF_VERSION_METADATA?.id;
    if(!key||!version||!pilotUuid.test(version)||cJob.kind!=='SHEETS_SYNC') return reconcile;
    const prod=production(env);
    const profile=captureReleaseBAdoptionProfile(env);
    if(!profile||env.ISSUE348_ROUND_C_AFTER_B_ADOPTION_ENABLED!=='true') return reconcile;
    const bound=await bindReleaseBLeaseScope(env,cJob);
    if(!bound) return reconcile;
    const stable=()=>bound.stable()&&profile()&&env.CF_VERSION_METADATA?.id===version&&
      env.ISSUE348_ROUND_C_AFTER_B_ADOPTION_ENABLED==='true'&&production(env)===prod;
    const writer=bound.args[2];
    if(typeof writer!=='string') return reconcile;
    const sheets={...env,DB:new InvocationBindingBudget({d1:50,queue:1}).wrapD1(bound.db)};
    const {DB:db,GOOGLE_SPREADSHEET_ID:book}=sheets;
    if(prod&&!await hasProtectedBDailySpend(db,request.roundId)) return reconcile;
    const pins=[...bound.args,...key,...(prod?[request.externalFenceDigest,request.externalFenceDigest]:[])];
    const scoped=authority+(prod?' AND p.c_pause_observer_fence=? AND p.c_pause_dispatch_fence=?':'');
    const p=await db.prepare(`SELECT p.* ${scoped}`).bind(...pins).first<Scope>();
    if(!p||!stable()||!await assertContinuousDailyActivated(sheets)||!stable()) return reconcile;
    const args=[...pins,p.c_source_revision,p.source_digest,p.provider_digest,p.c_pause_stamp,p.notice_style_digest,
      p.origin_notice_identity,p.c_pause_attempt_token,p.c_pause_request_digest];
    const live=`${scoped} ${witness}`;
    const allow=async()=>stable()&&(await db.prepare(`SELECT 1 AS ok ${live}`).bind(...args).first<{ok:number}>())?.ok===1&&stable();
    const binding={...request,worker:version,writer};
    const bJob:SheetsSyncJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:p.expense_id,entityVersion:p.source_version,traceId:p.trace_id};
    const readB=()=>readReleaseCAfterBAdoptionSource(sheets,bJob,request.cClaimToken,{...binding,role:'B'});
    const readC=()=>readReleaseCAfterBAdoptionSource(sheets,cJob,request.cClaimToken,{...binding,role:'C'});
    const [source,successor,projects]=await Promise.all([readB(),readC(),verifyReleaseCPauseEvidence(book,request,p)]);
    if(!source||source.revision!==p.source_revision||source.digest!==p.source_digest||!successor||
      successor.revision!==p.c_source_revision||successor.digest!==p.c_source_digest||!projects||
      JSON.stringify(planStableExpenseProjections(source).details.map(item=>item.itemId))!==p.plan_json||!stable()) return reconcile;
    const prior=await db.prepare('SELECT total_admissions FROM stable_sheet_pacing WHERE spreadsheet_id=?')
      .bind(book).first<{total_admissions:number}>();
    const total=(prior?.total_admissions??0)+1;
    if(!Number.isSafeInteger(total)||total<1) return reconcile;

    const budget=new ReviewRequestBudget(32,'invocation'),oauth=await createGoogleOAuthLease(sheets,budget,60_000);
    const verified=await proveScopedFinalProvider('B',sheets,bJob,p,source,projects,{stable,allow,readSource:readB},
      {notice:{status:'พักแก้ไฟล์',stamp:p.c_pause_stamp},budget,oauth,
        absent:{expenseId:p.c_expense_id,itemIds:planStableExpenseProjections(successor).details.map(item=>item.itemId)}});
    if(!verified||verified.providerDigest!==p.provider_digest||!stable()) return reconcile;
    const latest=await readC();
    if(!latest||latest.revision!==successor.revision||latest.digest!==successor.digest||latest.fingerprint!==successor.fingerprint||
      !stable()) return reconcile;
    const at=Date.now(),lease=crypto.randomUUID();
    const pacing=stablePacingAdmissionStatements(sheets,cJob,p.c_claim_token,at);
    if(!pacing) return reconcile;
    const savedDigest=await adoptionDigest(book,request,p,version,writer,lease,at,total);
    const statements=[
      ...pacing,db.prepare(expectOne),
      // Materialize the exact authorization separately from the INSERT so
      // Workerd need not expand the authority again inside the INSERT trigger.
      db.prepare(`WITH witnessed AS MATERIALIZED (SELECT 1 ${live} LIMIT 2)
        SELECT CASE WHEN (SELECT count(*) FROM witnessed)=1 THEN 1 ELSE json_extract('invalid-json','$') END AS ok`).bind(...args),
      ...(prod?[db.prepare(`SELECT CASE WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_dispatches b
        WHERE b.round_id=? AND ${protectedBDailySpend}) THEN 1 ELSE json_extract('invalid-json','$') END AS ok`)
        .bind(request.roundId)]:[]),
      db.prepare(`INSERT INTO serial_pilot_release_c_after_b_adoptions
        (round_id,grant_digest,c_job_id,c_claim_token,c_epoch_id,pause_digest,lease_token,adopted_at,lease_until,
         pacing_admitted_ms,pacing_total_admissions,adoption_digest)
        VALUES(?,?,?,?,?,?,?,${now},strftime('%Y-%m-%dT%H:%M:%fZ','now','+15 minutes'),?,?,?)`)
        .bind(request.roundId,request.grantDigest,request.cJobId,request.cClaimToken,request.cEpochId,
          request.pauseDigest,lease,at,total,savedDigest),
      db.prepare(expectOne),
    ];
    oauth.tokenFor(sheets);
    if(!stable()) return reconcile;
    try { await db.batch(statements); } catch { /* Read back only this invocation's exact lease. */ }
    if(!stable()) return reconcile;
    const applied=await db.prepare(`SELECT a.* FROM serial_pilot_release_c_after_b_adoption_initial a
      WHERE a.spreadsheet_id=? AND ${adoptedKeyWhere} AND a.worker_version=? AND a.writer_digest=? AND a.lease_token=?
        AND a.expires_at>${now} AND a.revoked_at IS NULL AND ${integrity}`)
      .bind(book,...key,version,writer,lease).first<ReleaseCAfterBAdoptionEvidence>();
    return applied&&applied.adoption_digest===savedDigest&&await verifyReleaseCAfterBAdoptionEvidence(book,request,applied,p)&&stable()?
      {outcome:'C_ADOPTED',roundId:request.roundId,successorJobId:request.cJobId,receiptDigest:applied.adoption_digest,
        operationToken:p.c_claim_token,leaseToken:lease,leaseUntil:applied.lease_until} as const:reconcile;
  } catch {
    return reconcile;
  }
}
