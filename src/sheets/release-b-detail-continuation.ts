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
import { ReviewRequestBudget } from './review-request-budget';
import { readReleaseBDetailContinuationSource } from './stable-expense-source';

type ContinuationEnv = Env & { ISSUE348_ROUND_B_DETAIL_CONTINUATION_ENABLED?: string };
type Selection = {
  roundId:string; fingerprint:string; jobId:string; priorOperationToken:string;
  readyDigest:string; planDigest:string; grantDigest:string; externalFenceDigest:string;
};
type Scope = ReleaseBDetailProviderScope & {
  next_stage:'DETAIL'; next_stage_index:number; next_item_id:string;
  posting_month:string; admitted_at:string; lease_until:string; pacing_limit:number;
  recorded_ready_status:string; recorded_ready_stamp:string; attempt_token:string; dispatch_token:string; ready_request_digest:string;
  observation_grant_digest:string; observer_fence:string; detail_proof_digest:string; detail_preimage_digest:string;
  detail_proof_grant_digest:string; detail_proof_fence:string; ledger_prepare_token:string; ledger_dispatch_token:string; ledger_request_digest:string;
};
type History = {
  stage_index:number; item_id:string; plan_digest:string; plan_ready_digest:string; plan_json:string; source_revision:number; source_digest:string;
};

const reconcile={outcome:'RECONCILE'} as const;
const digest=/^[a-f0-9]{64}$/;
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const requireLineage=`SELECT CASE WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_dispatches b
  WHERE b.round_id=? AND ${protectedBDailySpend}) THEN 1 ELSE json_extract('invalid-json','$') END AS ok`;
const insert=`INSERT INTO serial_pilot_release_b_detail_continuations
  (operation_token,round_id,grant_digest,admission_token,prior_operation_token,prior_ready_digest,prior_proof_digest,
   prior_lease_token,prior_admitted_at,prior_lease_until,prior_pacing_limit,plan_digest,stage_index,item_id,lease_token,
   pacing_limit,admitted_at,lease_until)`;
const integrity='EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuation_integrity)';
const authority=`FROM serial_pilot_release_b_detail_continuation_authority p
  WHERE p.spreadsheet_id=? AND p.continuation_worker=? AND p.continuation_reader=? AND p.expense_id=? AND p.trace_id=?
    AND p.notice_sheet_name=? AND p.daily_sheet_id=? AND p.daily_sheet_name=? AND p.raw_sheet_id=? AND p.raw_sheet_name=?
    AND p.detail_sheet_id=? AND p.detail_sheet_name=? AND p.round_id=? AND p.incident_fingerprint=? AND p.job_id=?
    AND p.operation_token=? AND p.observation_digest=? AND p.plan_digest=? AND p.continuation_grant_digest=?
    AND p.continuation_fence=? AND ${integrity}`;
const observed=`AND p.source_revision=? AND p.source_digest=? AND p.lease_token=? AND p.detail_proof_digest=?
  AND p.stage_index=? AND p.item_id=? AND p.next_stage_index=? AND p.next_item_id=?
  AND p.recorded_ready_status=? AND p.recorded_ready_stamp=?`;
const history=`FROM serial_pilot_release_b_detail_continuations n
  JOIN serial_pilot_release_b_detail_continuation_lineage p ON p.operation_token=n.operation_token
  JOIN serial_pilot_release_b_detail_continuation_grants g ON g.grant_digest=n.grant_digest
  WHERE p.spreadsheet_id=? AND n.round_id=? AND p.incident_fingerprint=? AND p.job_id=? AND n.prior_operation_token=?
    AND n.prior_ready_digest=? AND n.plan_digest=? AND n.grant_digest=? AND g.external_fence_digest=? AND ${integrity}`;

function selectionKey(selection:Selection) {
  const {roundId,fingerprint,jobId,priorOperationToken,readyDigest,planDigest,grantDigest,externalFenceDigest}=selection;
  if (![roundId,priorOperationToken].every(value=>pilotUuid.test(value))||!isPilotJobId(jobId,false)||
    ![fingerprint,readyDigest,planDigest,grantDigest,externalFenceDigest].every(value=>digest.test(value))) return null;
  return [roundId,fingerprint,jobId,priorOperationToken,readyDigest,planDigest,grantDigest,externalFenceDigest] as const;
}

export function releaseBDetailContinuationReaderDigest(email:string) {
  return sha256Hex(new TextEncoder().encode(JSON.stringify(['MP348_RELEASE_B_DETAIL_CONTINUATION_READER_V1',email])).buffer);
}

/** Read the immutable handoff result after an operator or Worker restart. */
export async function readReleaseBDetailContinuation(env:Env,selection:Selection,servedVersion:string) {
  const key=selectionKey(selection),{DB:db,GOOGLE_SPREADSHEET_ID:book}=env;
  const stable=()=>env.DB===db&&env.GOOGLE_SPREADSHEET_ID===book&&env.CF_VERSION_METADATA?.id===servedVersion&&
    env.ISSUE348_ROUND_READ_ENABLED==='true';
  if (!key||!book||!pilotUuid.test(servedVersion)||!stable()) return reconcile;
  try {
    if ((env.APP_ENV==='production'||env.RUNTIME_MODE==='production')&&!await hasProtectedBDailySpend(db,key[0])) return reconcile;
    const row=await db.prepare(`SELECT n.stage_index,n.item_id,p.plan_digest,p.plan_ready_digest,p.plan_json,p.source_revision,p.source_digest
      ${history}`).bind(book,...key).first<History>();
    if (!row) return reconcile;
    const ordered:unknown=JSON.parse(row.plan_json);
    if (!Array.isArray(ordered)||ordered.length>500||ordered[row.stage_index-1]!==row.item_id||
      await releaseBDetailPlanDigest(book,key[0],row.plan_ready_digest,row.source_revision,row.source_digest,ordered)!==row.plan_digest||
      !stable()) return reconcile;
    return {outcome:'CONTINUATION_RECORDED',stage:'DETAIL',stageIndex:row.stage_index,itemId:row.item_id,planDigest:row.plan_digest} as const;
  } catch {
    return reconcile;
  }
}

/** Advance to one committed next ordinal under a read grant and continuous physical writer exclusion. */
export async function continueReleaseBDetail(env:ContinuationEnv,job:SheetsSyncJob,selection:Selection) {
  try {
    const request={...selection},key=selectionKey(request),version=env.CF_VERSION_METADATA?.id,email=env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
    if (!key||!version||!pilotUuid.test(version)||!email||!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(email)||
      job.kind!=='SHEETS_SYNC') return reconcile;
    const profile=captureReleaseBAdoptionProfile(env);
    if (!profile||env.ISSUE348_ROUND_B_DETAIL_CONTINUATION_ENABLED!=='true') return reconcile;
    const bound=await bindReleaseBLeaseScope(env,job);
    if (!bound) return reconcile;
    const stable=()=>bound.stable()&&profile()&&env.CF_VERSION_METADATA?.id===version&&env.GOOGLE_SERVICE_ACCOUNT_EMAIL===email&&
      env.ISSUE348_ROUND_B_DETAIL_CONTINUATION_ENABLED==='true';
    const [,,,entity,trace,...tabs]=bound.args;
    const sheets={...env,DB:new InvocationBindingBudget({d1:50,queue:1}).wrapD1(bound.db)};
    const {DB:db,GOOGLE_SPREADSHEET_ID:book}=sheets,reader=await releaseBDetailContinuationReaderDigest(email);
    const pins=[book,version,reader,entity,trace,...tabs,...key];
    const scope=await db.prepare(`SELECT p.* ${authority}`).bind(...pins).first<Scope>();
    if (!scope||!stable()||!await assertContinuousDailyActivated(sheets)||!stable()) return reconcile;
    const {roundId,priorOperationToken,readyDigest,planDigest,grantDigest,externalFenceDigest}=request;
    const production=env.APP_ENV==='production'||env.RUNTIME_MODE==='production';
    if (production&&!await hasProtectedBDailySpend(db,roundId)) return reconcile;
    const grant=await db.prepare(`SELECT expires_at FROM serial_pilot_release_b_detail_continuation_grants
      WHERE grant_digest=? AND revoked_at IS NULL AND expires_at>${now}`).bind(grantDigest).first<{expires_at:string}>();
    if (!grant) return reconcile;
    const deadline=Date.parse(grant.expires_at);
    const active=()=>{
      const clock=Date.now();
      // The grant can hand off the exact same-month held cursor after the prior lease ends.
      return stable()&&clock<deadline&&new Date(clock+7*60*60*1000).toISOString().slice(0,7)===scope.posting_month;
    };
    const previous={roundId,operationToken:priorOperationToken,leaseToken:scope.lease_token,planDigest,pauseDigest:scope.pause_digest};
    if (await releaseBDetailReadyCursorDigest(book,{...previous,proofDigest:scope.detail_proof_digest},scope,scope)!==readyDigest||
      !active()) return reconcile;
    const exact=[...pins,scope.source_revision,scope.source_digest,scope.lease_token,scope.detail_proof_digest,
      scope.stage_index,scope.item_id,scope.next_stage_index,scope.next_item_id,scope.recorded_ready_status,scope.recorded_ready_stamp];
    const allow=async()=>active()&&(await db.prepare(`SELECT 1 AS ok ${authority} ${observed}`)
      .bind(...exact).first<{ok:number}>())?.ok===1&&active();
    const readSource=()=>readReleaseBDetailContinuationSource(sheets,job,priorOperationToken,
      {roundId,grantDigest,planDigest,readyDigest,worker:version,reader,externalFenceDigest});
    const verified=await proveReleaseBDetailProvider(sheets,scope,{roundId,operationToken:priorOperationToken,
      requestDigest:scope.ledger_request_digest,notice:{status:scope.recorded_ready_status,stamp:scope.recorded_ready_stamp},
      budget:new ReviewRequestBudget(24,'invocation'),stable:active,allow,readSource});
    if (!verified||verified.preimage!==scope.detail_preimage_digest||await releaseBDetailProofDigest(book,{
      ...previous,grantDigest:scope.detail_proof_grant_digest,externalFenceDigest:scope.detail_proof_fence,
      prepareToken:scope.ledger_prepare_token,dispatchToken:scope.ledger_dispatch_token,requestDigest:scope.ledger_request_digest,
    },scope,verified.preimage)!==scope.detail_proof_digest||!active()) return reconcile;

    const admissionToken=crypto.randomUUID(),operationToken=crypto.randomUUID(),leaseToken=crypto.randomUUID();
    const pacing=Number(sheets.STABLE_SHEETS_READ_BUDGET_PER_MINUTE??55);
    const apply=production
      ? db.prepare(`${insert} VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,${now},strftime('%Y-%m-%dT%H:%M:%fZ','now','+15 minutes'))`)
        .bind(operationToken,roundId,grantDigest,admissionToken,priorOperationToken,readyDigest,scope.detail_proof_digest,
          scope.lease_token,scope.admitted_at,scope.lease_until,scope.pacing_limit,planDigest,scope.next_stage_index,
          scope.next_item_id,leaseToken,pacing)
      : db.prepare(`${insert}
      SELECT ?,p.round_id,p.continuation_grant_digest,?,p.operation_token,p.observation_digest,p.detail_proof_digest,
        p.lease_token,p.admitted_at,p.lease_until,p.pacing_limit,p.plan_digest,p.next_stage_index,p.next_item_id,?,?,
        ${now},strftime('%Y-%m-%dT%H:%M:%fZ','now','+15 minutes')
      ${authority} ${observed}`).bind(operationToken,admissionToken,leaseToken,pacing,...exact);
    verified.oauth.tokenFor(sheets);
    if (!active()) return reconcile;
    try {
      if (production) {
        // Materialize the retained scope in a separate assertion to keep the 0092 insert below D1's expression limit.
        const requireObserved=db.prepare(`SELECT CASE WHEN EXISTS(SELECT 1 ${authority} ${observed})
          THEN 1 ELSE json_extract('invalid-json','$') END AS ok`).bind(...exact);
        await db.batch([db.prepare(requireLineage).bind(roundId),requireObserved,apply]);
      } else await apply.run();
    } catch { /* Only this invocation's exact applied handoff may return the lease. */ }
    if (!active()||(production&&!await hasProtectedBDailySpend(db,roundId))||!active()) return reconcile;

    const saved=await db.prepare(`SELECT 1 AS ok ${history}
      AND n.admission_token=? AND n.operation_token=? AND n.lease_token=? AND n.stage_index=? AND n.item_id=?
      AND p.source_revision=? AND p.source_digest=? AND g.worker_version=? AND g.reader_digest=?
      AND g.revoked_at IS NULL AND g.expires_at>${now} AND n.lease_until>${now}
      AND p.posting_month=strftime('%Y-%m','now','+7 hours')
      AND EXISTS(SELECT 1 FROM serial_pilot_rounds WHERE round_id=p.round_id AND state='OPEN')
      AND EXISTS(SELECT 1 FROM stable_source_revision WHERE singleton=1 AND revision=p.source_revision)
      AND EXISTS(SELECT 1 FROM sync_jobs j WHERE j.job_id=p.job_id AND j.status='PROCESSING'
        AND j.attempt_count=n.stage_index+2 AND j.last_error IS NULL AND j.next_attempt_at IS NULL
        AND j.lease_token=n.lease_token AND j.lease_until=n.lease_until AND j.updated_at=n.admitted_at)
      AND EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.spreadsheet_id=p.spreadsheet_id AND c.operation_token=n.operation_token
        AND c.state='HELD' AND c.phase='SERIAL_PILOT_ADOPTED' AND c.updated_at=n.admitted_at
        AND c.review_reason IS NULL AND c.notice_stamp IS NULL AND c.notice_identity IS NULL)
      AND EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.epoch_id AND o.operation_token=n.operation_token
        AND o.state='ADMITTED' AND o.admitted_at=n.admitted_at AND o.verified_at IS NULL)
      AND EXISTS(SELECT 1 FROM stable_sheet_pacing pace WHERE pace.spreadsheet_id=p.spreadsheet_id AND pace.reserved_units=52
        AND pace.last_admission_ms=CAST(round(unixepoch(n.admitted_at,'subsec')*1000) AS INTEGER)
        AND pace.window_minute=CAST(unixepoch(n.admitted_at)/60 AS INTEGER))`)
      .bind(book,...key,admissionToken,operationToken,leaseToken,scope.next_stage_index,scope.next_item_id,
        scope.source_revision,scope.source_digest,version,reader).first<{ok:number}>();
    return saved?.ok===1&&active()
      ? {outcome:'ADMITTED',stage:'DETAIL',stageIndex:scope.next_stage_index,itemId:scope.next_item_id,operationToken,leaseToken} as const
      : reconcile;
  } catch {
    return reconcile;
  }
}
