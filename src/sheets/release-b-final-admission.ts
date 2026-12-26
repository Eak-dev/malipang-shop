import { isPilotJobId, pilotUuid } from '../admin/serial-pilot-identity';
import { sha256Hex } from '../shared/ids';
import type { Env, SheetsSyncJob } from '../types';
import { assertContinuousDailyActivated } from './continuous-daily-route';
import { InvocationBindingBudget } from './invocation-binding-budget';
import { captureReleaseBAdoptionProfile } from './release-b-adoption';
import { hasProtectedBDailySpend, protectedBDailySpend } from './release-b-daily-proof';
import { releaseBDetailPlanDigest } from './release-b-detail-admission';
import { proveReleaseBDetailProvider, type ReleaseBDetailProviderScope } from './release-b-detail-postimage';
import { releaseBDetailProofDigest } from './release-b-detail-proof';
import { releaseBDetailReadyCursorDigest } from './release-b-detail-ready';
import { bindReleaseBLeaseScope } from './release-b-queue';
import { proveReleaseBRawProvider, releaseBRawPostimageDigest, type ReleaseBRawProviderScope } from './release-b-raw-postimage';
import { ReviewRequestBudget } from './review-request-budget';
import { planStableExpenseProjections } from './stable-expense-projection-plan';
import { readReleaseBFinalAdmissionSource } from './stable-expense-source';

type FinalEnv = Env & { ISSUE348_ROUND_B_FINAL_ADMISSION_ENABLED?: string };
type SourceStage = 'EXPENSE_RAW'|'DETAIL';
type Selection = {
  roundId:string; fingerprint:string; jobId:string; priorOperationToken:string; sourceStage:SourceStage;
  readyDigest:string; planDigest:string; grantDigest:string; externalFenceDigest:string;
};
type History = {item_count:number;plan_digest:string;plan_ready_digest:string;plan_json:string;source_revision:number;source_digest:string};
type Common = History & {
  lease_token:string; lease_until:string; admitted_at:string; pacing_limit:number; posting_month:string; ledger_request_digest:string; ledger_prepare_token:string; ledger_dispatch_token:string;
  recorded_ready_status:string; recorded_ready_stamp:string; proof_digest:string; preimage_digest:string; proof_grant_digest:string; proof_fence:string;
};
type Scope = Common & (
  ReleaseBRawProviderScope & {source_stage:'EXPENSE_RAW'; stage_index:0; item_id:null}
  | ReleaseBDetailProviderScope & {source_stage:'DETAIL'; attempt_token:string; dispatch_token:string; ready_request_digest:string;
    observation_grant_digest:string; observer_fence:string}
);

const reconcile={outcome:'RECONCILE'} as const;
const digest=/^[a-f0-9]{64}$/;
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const requireLineage=`SELECT CASE WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_dispatches b
  WHERE b.round_id=? AND ${protectedBDailySpend}) THEN 1 ELSE json_extract('invalid-json','$') END AS ok`;
const insert=`INSERT INTO serial_pilot_release_b_final_admissions
  (operation_token,round_id,grant_digest,admission_token,prior_operation_token,prior_ready_digest,prior_proof_digest,
   prior_lease_token,prior_admitted_at,prior_lease_until,prior_pacing_limit,plan_digest,item_count,source_stage,lease_token,
   pacing_limit,admitted_at,lease_until)`;
const integrity='EXISTS(SELECT 1 FROM serial_pilot_release_b_final_admission_integrity)';
const authority=`FROM serial_pilot_release_b_final_admission_authority p
  WHERE p.spreadsheet_id=? AND p.final_admission_worker=? AND p.final_admission_reader=? AND p.expense_id=? AND p.trace_id=?
    AND p.notice_sheet_name=? AND p.daily_sheet_id=? AND p.daily_sheet_name=? AND p.raw_sheet_id=? AND p.raw_sheet_name=?
    AND p.detail_sheet_id=? AND p.detail_sheet_name=? AND p.round_id=? AND p.incident_fingerprint=? AND p.job_id=?
    AND p.operation_token=? AND p.source_stage=? AND p.ready_digest=? AND p.plan_digest=? AND p.final_admission_grant_digest=?
    AND p.final_admission_fence=? AND ${integrity}`;
const witnessed=`AND p.source_revision=? AND p.source_digest=? AND p.lease_token=? AND p.proof_digest=?
  AND p.item_count=? AND p.recorded_ready_status=? AND p.recorded_ready_stamp=?`;
const history=`FROM serial_pilot_release_b_final_admission_lineage p
  WHERE p.spreadsheet_id=? AND p.round_id=? AND p.incident_fingerprint=? AND p.job_id=? AND p.operation_token=?
    AND p.source_stage=? AND p.ready_digest=? AND p.plan_digest=? AND p.final_admission_grant_digest=?
    AND p.final_admission_fence=? AND ${integrity}`;

function selectionKey(selection:Selection) {
  const {roundId,fingerprint,jobId,priorOperationToken,sourceStage,readyDigest,planDigest,grantDigest,externalFenceDigest}=selection;
  if (![roundId,priorOperationToken].every(value=>pilotUuid.test(value))||!isPilotJobId(jobId,false)||
    (sourceStage!=='EXPENSE_RAW'&&sourceStage!=='DETAIL')||
    ![fingerprint,readyDigest,planDigest,grantDigest,externalFenceDigest].every(value=>digest.test(value))) return null;
  return [roundId,fingerprint,jobId,priorOperationToken,sourceStage,readyDigest,planDigest,grantDigest,externalFenceDigest] as const;
}

export function releaseBFinalAdmissionReaderDigest(email:string) {
  return sha256Hex(new TextEncoder().encode(JSON.stringify(['MP348_RELEASE_B_FINAL_ADMISSION_READER_V1',email])).buffer);
}

/** Read the immutable FINAL handoff after an operator or Worker restart. */
export async function readReleaseBFinalAdmission(env:Env,selection:Selection,servedVersion:string) {
  const key=selectionKey(selection),{DB:db,GOOGLE_SPREADSHEET_ID:book}=env;
  const stable=()=>env.DB===db&&env.GOOGLE_SPREADSHEET_ID===book&&env.CF_VERSION_METADATA?.id===servedVersion&&
    env.ISSUE348_ROUND_READ_ENABLED==='true';
  if (!key||!book||!pilotUuid.test(servedVersion)||!stable()) return reconcile;
  try {
    if ((env.APP_ENV==='production'||env.RUNTIME_MODE==='production')&&!await hasProtectedBDailySpend(db,key[0])) return reconcile;
    const row=await db.prepare(`SELECT p.item_count,p.plan_digest,p.plan_ready_digest,p.plan_json,p.source_revision,p.source_digest
      ${history}`).bind(book,...key).first<History>();
    if (!row) return reconcile;
    const ordered:unknown=JSON.parse(row.plan_json);
    if (!Array.isArray(ordered)||ordered.length!==row.item_count||ordered.length>500||
      await releaseBDetailPlanDigest(book,key[0],row.plan_ready_digest,row.source_revision,row.source_digest,ordered)!==row.plan_digest||
      !stable()) return reconcile;
    return {outcome:'FINAL_ADMISSION_RECORDED',stage:'FINAL',itemCount:row.item_count,planDigest:row.plan_digest} as const;
  } catch {
    return reconcile;
  }
}

/** Read the terminal predecessor while the approved physical writer exclusion is in effect. */
export async function admitReleaseBFinal(env:FinalEnv,job:SheetsSyncJob,selection:Selection) {
  try {
    const request={...selection},key=selectionKey(request),version=env.CF_VERSION_METADATA?.id,email=env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
    if (!key||!version||!pilotUuid.test(version)||!email||!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(email)||
      job.kind!=='SHEETS_SYNC') return reconcile;
    const profile=captureReleaseBAdoptionProfile(env);
    if (!profile||env.ISSUE348_ROUND_B_FINAL_ADMISSION_ENABLED!=='true') return reconcile;
    const bound=await bindReleaseBLeaseScope(env,job);
    if (!bound) return reconcile;
    const stable=()=>bound.stable()&&profile()&&env.CF_VERSION_METADATA?.id===version&&env.GOOGLE_SERVICE_ACCOUNT_EMAIL===email&&
      env.ISSUE348_ROUND_B_FINAL_ADMISSION_ENABLED==='true';
    const [,,,entity,trace,...tabs]=bound.args;
    const sheets={...env,DB:new InvocationBindingBudget({d1:50,queue:1}).wrapD1(bound.db)};
    const {DB:db,GOOGLE_SPREADSHEET_ID:book}=sheets,reader=await releaseBFinalAdmissionReaderDigest(email);
    const pins=[book,version,reader,entity,trace,...tabs,...key];
    const current=await db.prepare(`SELECT p.source_revision,p.source_digest,p.lease_token,p.proof_digest,p.item_count,
      p.recorded_ready_status,p.recorded_ready_stamp ${authority}`).bind(...pins).first<Common>();
    if (!current||!stable()||!await assertContinuousDailyActivated(sheets)||!stable()) return reconcile;
    const {roundId,priorOperationToken,sourceStage,readyDigest,planDigest,grantDigest,externalFenceDigest}=request;
    const production=env.APP_ENV==='production'||env.RUNTIME_MODE==='production';
    if (production&&!await hasProtectedBDailySpend(db,roundId)) return reconcile;
    const grant=await db.prepare(`SELECT expires_at FROM serial_pilot_release_b_final_admission_grants
      WHERE grant_digest=? AND revoked_at IS NULL AND expires_at>${now}`).bind(grantDigest).first<{expires_at:string}>();
    if (!grant) return reconcile;
    const witness=[current.source_revision,current.source_digest,current.lease_token,current.proof_digest,current.item_count,
      current.recorded_ready_status,current.recorded_ready_stamp];
    const scope=await db.prepare(`SELECT p.* FROM serial_pilot_release_b_final_admission_predecessors p
      WHERE p.spreadsheet_id=? AND p.round_id=? AND p.operation_token=? AND p.source_stage=? AND p.ready_digest=? AND p.plan_digest=?
      ${witnessed}`).bind(book,roundId,priorOperationToken,sourceStage,readyDigest,planDigest,...witness).first<Scope>();
    if (!scope||!stable()) return reconcile;
    const deadline=Date.parse(grant.expires_at);
    const active=()=>{
      const clock=Date.now();
      // The terminal cursor can transfer the exact held predecessor within the same posting month.
      return stable()&&clock<deadline&&new Date(clock+7*60*60*1000).toISOString().slice(0,7)===scope.posting_month;
    };
    if (!active()) return reconcile;
    const proofKey={roundId,grantDigest:scope.proof_grant_digest,externalFenceDigest:scope.proof_fence,
      prepareToken:scope.ledger_prepare_token,dispatchToken:scope.ledger_dispatch_token,requestDigest:scope.ledger_request_digest};
    const prior={...proofKey,operationToken:priorOperationToken,leaseToken:scope.lease_token,planDigest};
    if (scope.source_stage==='DETAIL'&&await releaseBDetailReadyCursorDigest(book,
      {...prior,pauseDigest:scope.pause_digest,proofDigest:scope.proof_digest},
      {...scope,detail_preimage_digest:scope.preimage_digest,next_stage:'FINAL',next_stage_index:null,next_item_id:null},scope)!==readyDigest) return reconcile;

    const exact=[...pins,...witness];
    const allow=async()=>active()&&(await db.prepare(`SELECT 1 AS ok ${authority} ${witnessed}`)
      .bind(...exact).first<{ok:number}>())?.ok===1&&active();
    const readSource=async()=>{
      const source=await readReleaseBFinalAdmissionSource(sheets,job,priorOperationToken,
        {roundId,grantDigest,planDigest,readyDigest,sourceStage,worker:version,reader,externalFenceDigest});
      if (!source||scope.source_stage==='DETAIL') return source;
      return planStableExpenseProjections(source).details.length===0&&scope.plan_json==='[]'&&
        await releaseBDetailPlanDigest(book,roundId,scope.plan_ready_digest,source.revision,source.digest,[])===planDigest?source:null;
    };
    const proofAuthority={roundId,operationToken:priorOperationToken,requestDigest:scope.ledger_request_digest,
      notice:{status:scope.recorded_ready_status,stamp:scope.recorded_ready_stamp},budget:new ReviewRequestBudget(24,'invocation'),
      stable:active,allow,readSource};
    let oauth;
    if (scope.source_stage==='EXPENSE_RAW') {
      const verified=await proveReleaseBRawProvider(sheets,scope,proofAuthority);
      if (!verified||verified.preimage!==scope.preimage_digest||
        await releaseBRawPostimageDigest(book,scope,proofKey,verified)!==scope.proof_digest) return reconcile;
      oauth=verified.oauth;
    } else {
      const verified=await proveReleaseBDetailProvider(sheets,scope,proofAuthority);
      if (!verified||verified.preimage!==scope.preimage_digest||
        await releaseBDetailProofDigest(book,{...prior,pauseDigest:scope.pause_digest},scope,verified.preimage)!==scope.proof_digest) return reconcile;
      oauth=verified.oauth;
    }

    const admissionToken=crypto.randomUUID(),operationToken=crypto.randomUUID(),leaseToken=crypto.randomUUID();
    const pacing=Number(sheets.STABLE_SHEETS_READ_BUDGET_PER_MINUTE??55);
    const apply=production
      ? db.prepare(`${insert} VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,${now},strftime('%Y-%m-%dT%H:%M:%fZ','now','+15 minutes'))`)
        .bind(operationToken,roundId,grantDigest,admissionToken,priorOperationToken,readyDigest,scope.proof_digest,scope.lease_token,
          scope.admitted_at,scope.lease_until,scope.pacing_limit,planDigest,scope.item_count,sourceStage,leaseToken,pacing)
      : db.prepare(`${insert}
      SELECT ?,p.round_id,p.final_admission_grant_digest,?,p.operation_token,p.ready_digest,p.proof_digest,
        p.lease_token,p.admitted_at,p.lease_until,p.pacing_limit,p.plan_digest,p.item_count,p.source_stage,?,?,
        ${now},strftime('%Y-%m-%dT%H:%M:%fZ','now','+15 minutes')
      ${authority} ${witnessed}`).bind(operationToken,admissionToken,leaseToken,pacing,...exact);
    oauth.tokenFor(sheets);
    if (!active()) return reconcile;
    try {
      if (production) {
        // Materialize the exact provider witness before enforcing it inside the write transaction.
        const requireWitness=db.prepare(`WITH current_witness AS MATERIALIZED (SELECT 1 AS ok ${authority} ${witnessed})
          SELECT CASE WHEN (SELECT ok FROM current_witness)=1 THEN 1 ELSE json_extract('invalid-json','$') END AS ok`).bind(...exact);
        await db.batch([db.prepare(requireLineage).bind(roundId),requireWitness,apply]);
      } else await apply.run();
    } catch { /* Only this invocation's exact applied handoff may return the lease. */ }
    if (!active()||(production&&!await hasProtectedBDailySpend(db,roundId))||!active()) return reconcile;

    const saved=await db.prepare(`SELECT 1 AS ok ${history}
      AND p.final_admission_token=? AND p.final_operation_token=? AND p.final_lease_token=? AND p.item_count=?
      AND p.source_revision=? AND p.source_digest=? AND p.final_admission_worker=? AND p.final_admission_reader=?
      AND p.final_lease_until>${now} AND p.posting_month=strftime('%Y-%m','now','+7 hours')
      AND EXISTS(SELECT 1 FROM serial_pilot_rounds WHERE round_id=p.round_id AND state='OPEN')
      AND EXISTS(SELECT 1 FROM serial_pilot_release_b_final_admission_grants g WHERE g.grant_digest=p.final_admission_grant_digest
        AND g.revoked_at IS NULL AND g.expires_at>${now})
      AND EXISTS(SELECT 1 FROM stable_source_revision WHERE singleton=1 AND revision=p.source_revision)
      AND EXISTS(SELECT 1 FROM sync_jobs j WHERE j.job_id=p.job_id AND j.status='PROCESSING'
        AND j.attempt_count=p.final_stage_index+2 AND j.last_error IS NULL AND j.next_attempt_at IS NULL
        AND j.lease_token=p.final_lease_token AND j.lease_until=p.final_lease_until AND j.updated_at=p.final_admitted_at)
      AND EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.spreadsheet_id=p.spreadsheet_id AND c.operation_token=p.final_operation_token
        AND c.state='HELD' AND c.phase='SERIAL_PILOT_ADOPTED' AND c.updated_at=p.final_admitted_at
        AND c.review_reason IS NULL AND c.notice_stamp IS NULL AND c.notice_identity IS NULL)
      AND EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.epoch_id AND o.operation_token=p.final_operation_token
        AND o.state='ADMITTED' AND o.admitted_at=p.final_admitted_at AND o.verified_at IS NULL)
      AND EXISTS(SELECT 1 FROM stable_sheet_pacing pace WHERE pace.spreadsheet_id=p.spreadsheet_id AND pace.reserved_units=52
        AND pace.last_admission_ms=CAST(round(unixepoch(p.final_admitted_at,'subsec')*1000) AS INTEGER)
        AND pace.window_minute=CAST(unixepoch(p.final_admitted_at)/60 AS INTEGER))`)
      .bind(book,...key,admissionToken,operationToken,leaseToken,scope.item_count,scope.source_revision,scope.source_digest,version,reader)
      .first<{ok:number}>();
    return saved?.ok===1&&active()?{outcome:'ADMITTED',stage:'FINAL',itemCount:scope.item_count,operationToken,leaseToken} as const:reconcile;
  } catch {
    return reconcile;
  }
}
