import { isPilotJobId, pilotUuid } from '../admin/serial-pilot-identity';
import { sha256Hex } from '../shared/ids';
import type { Env, SheetsSyncJob } from '../types';
import { assertContinuousDailyActivated } from './continuous-daily-route';
import { InvocationBindingBudget } from './invocation-binding-budget';
import { captureReleaseBAdoptionProfile } from './release-b-adoption';
import { hasProtectedBDailySpend } from './release-b-daily-proof';
import { proveReleaseBDetailProvider, type ReleaseBDetailProviderScope } from './release-b-detail-postimage';
import { bindReleaseBLeaseScope } from './release-b-queue';
import { ReviewRequestBudget } from './review-request-budget';
import { readReleaseBDetailProofSource } from './stable-expense-source';

type DetailProofEnv = Env & { ISSUE348_ROUND_B_DETAIL_PROOF_ENABLED?: string };
type Selection = {
  roundId:string; fingerprint:string; jobId:string; operationToken:string; leaseToken:string; planDigest:string; pauseDigest:string;
  grantDigest:string; externalFenceDigest:string; prepareToken:string; dispatchToken:string; requestDigest:string;
};
type Scope = ReleaseBDetailProviderScope & {ledger_state:'IN_FLIGHT'|'VERIFIED'};
type Receipt = Pick<Scope,'stage_index'|'item_id'|'source_revision'|'source_digest'|'grid_digest'|'ledger_before_digest'|
  'ledger_payload_digest'|'pause_stamp'|'origin_notice_identity'|'notice_style_digest'>;
const reconcile={outcome:'RECONCILE'} as const;
const digest=/^[a-f0-9]{64}$/;
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const integrity='EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_proof_integrity)';
const authority=`FROM serial_pilot_release_b_detail_proof_authority p
  WHERE p.spreadsheet_id=? AND p.proof_worker=? AND p.proof_reader=? AND p.expense_id=? AND p.trace_id=?
  AND p.notice_sheet_name=? AND p.daily_sheet_id=? AND p.daily_sheet_name=? AND p.raw_sheet_id=? AND p.raw_sheet_name=?
  AND p.detail_sheet_id=? AND p.detail_sheet_name=? AND p.round_id=? AND p.incident_fingerprint=? AND p.job_id=?
  AND p.operation_token=? AND p.lease_token=? AND p.plan_digest=? AND p.pause_digest=? AND p.proof_grant_digest=? AND p.proof_fence=?
  AND p.ledger_prepare_token=? AND p.ledger_dispatch_token=? AND p.ledger_request_digest=? AND ${integrity}`;
const witnessed="AND p.stage_index=? AND p.item_id=? AND p.source_revision=? AND p.source_digest=? AND p.ledger_state='IN_FLIGHT'";
const hash=(value:readonly unknown[])=>sha256Hex(new TextEncoder().encode(JSON.stringify(value)).buffer);

export function releaseBDetailProofReaderDigest(email:string) {
  return hash(['MP348_RELEASE_B_DETAIL_PROOF_READER_V1',email]);
}

function selectionKey(selection:Selection) {
  const {roundId,fingerprint,jobId,operationToken,leaseToken,planDigest,pauseDigest,grantDigest,externalFenceDigest,
    prepareToken,dispatchToken,requestDigest}=selection;
  if (![roundId,operationToken,leaseToken,prepareToken,dispatchToken].every(value=>pilotUuid.test(value))||
    !isPilotJobId(jobId,false)||![fingerprint,planDigest,pauseDigest,grantDigest,externalFenceDigest,requestDigest].every(value=>digest.test(value))) return null;
  return [roundId,fingerprint,jobId,operationToken,leaseToken,planDigest,pauseDigest,grantDigest,externalFenceDigest,
    prepareToken,dispatchToken,requestDigest] as const;
}

export function releaseBDetailProofDigest(book:string,key:Omit<Selection,'fingerprint'|'jobId'>,scope:Receipt,preimage:string) {
  return hash(['MP348_RELEASE_B_DETAIL_PROOF_V1',book,key.roundId,key.operationToken,key.leaseToken,key.planDigest,key.pauseDigest,
    scope.stage_index,scope.item_id,key.grantDigest,key.externalFenceDigest,key.prepareToken,key.dispatchToken,key.requestDigest,
    scope.source_revision,scope.source_digest,scope.grid_digest,scope.ledger_before_digest,scope.ledger_payload_digest,
    scope.pause_stamp,scope.origin_notice_identity,scope.notice_style_digest,preimage]);
}

function recorded(stageIndex:number,itemId:string) {
  return {outcome:'PROOF_RECORDED',stage:'DETAIL',stageIndex,itemId} as const;
}

async function readReceipt(db:D1Database,book:string,selection:Selection,key:NonNullable<ReturnType<typeof selectionKey>>) {
  const row=await db.prepare(`SELECT r.proof_digest,r.preimage_digest,g.worker_version,d.stage_index,d.item_id,
      d.source_revision,d.source_digest,d.grid_digest,d.ledger_before_digest,d.ledger_payload_digest,
      d.pause_stamp,d.origin_notice_identity,d.notice_style_digest
    FROM serial_pilot_release_b_detail_proofs r
    JOIN serial_pilot_release_b_detail_proof_spent d ON d.operation_token=r.operation_token AND d.round_id=r.round_id
      AND d.stage_index=r.stage_index AND d.item_id=r.item_id AND d.ledger_prepare_token=r.prepare_token
      AND d.ledger_dispatch_token=r.dispatch_token AND d.ledger_request_digest=r.request_digest AND d.ledger_state='VERIFIED'
      AND d.ledger_journal_updated_at=r.verified_at AND d.ledger_started_at<=r.verified_at
    JOIN serial_pilot_release_b_detail_proof_grants g ON g.grant_digest=r.grant_digest AND g.operation_token=d.operation_token
      AND g.round_id=d.round_id AND g.stage_index=d.stage_index AND g.lease_token=d.lease_token AND g.owner_grant_digest=d.owner_grant_digest
      AND g.plan_digest=d.plan_digest AND g.pause_digest=d.pause_digest AND g.prepare_token=r.prepare_token
      AND g.dispatch_token=r.dispatch_token AND g.request_digest=r.request_digest AND d.ledger_started_at<=g.approved_at
      AND g.approved_at<=r.verified_at AND r.verified_at<g.expires_at AND (g.revoked_at IS NULL OR r.verified_at<=g.revoked_at)
      AND (d.writer_revoked_at<=g.approved_at OR d.writer_expires_at<=g.approved_at)
    JOIN stable_expense_projection_preimages i ON i.spreadsheet_id=d.spreadsheet_id AND i.entity_type='EXPENSE'
      AND i.entity_id=d.ledger_entity_id AND i.projection='DETAIL' AND i.sheet_id=d.detail_sheet_id AND i.sheet_name=d.detail_sheet_name
      AND i.source_version=d.source_version AND i.source_digest=d.source_digest AND i.preimage_width=26
      AND i.preimage_digest=r.preimage_digest AND i.created_at=r.verified_at
    WHERE d.spreadsheet_id=? AND d.round_id=? AND d.incident_fingerprint=? AND d.job_id=? AND d.operation_token=?
      AND d.lease_token=? AND d.plan_digest=? AND d.pause_digest=? AND r.grant_digest=? AND g.external_fence_digest=?
      AND r.prepare_token=? AND r.dispatch_token=? AND r.request_digest=? AND ${integrity}`)
    .bind(book,...key).first<Receipt&{proof_digest:string;preimage_digest:string;worker_version:string}>();
  if (!row||!pilotUuid.test(row.worker_version)||await releaseBDetailProofDigest(book,selection,row,row.preimage_digest)!==row.proof_digest) return null;
  return row;
}

/** Observe a historical D1 receipt after the original reader or Worker changed. */
export async function readReleaseBDetailProof(env:Env,selection:Selection,servedVersion:string) {
  const request={...selection},key=selectionKey(request),{DB:db,GOOGLE_SPREADSHEET_ID:book}=env;
  const stable=()=>env.DB===db&&env.GOOGLE_SPREADSHEET_ID===book&&env.CF_VERSION_METADATA?.id===servedVersion&&
    env.ISSUE348_ROUND_READ_ENABLED==='true';
  if (!key||!book||!pilotUuid.test(servedVersion)||!stable()) return reconcile;
  try {
    if ((env.APP_ENV==='production'||env.RUNTIME_MODE==='production')&&!await hasProtectedBDailySpend(db,request.roundId)) return reconcile;
    const row=await readReceipt(db,book,request,key);
    return row&&stable()?{...recorded(row.stage_index,row.item_id),proofDigest:row.proof_digest,verifiedByVersion:row.worker_version}:reconcile;
  } catch {
    return reconcile;
  }
}

/** Dormant readback. The approved writer exclusion covers every Sheets read
 * through the D1 receipt transaction. The current lease and claim are retained. */
export async function observeReleaseBDetailProof(env:DetailProofEnv,job:SheetsSyncJob,selection:Selection) {
  try {
    const request={...selection},key=selectionKey(request);
    const email=env.GOOGLE_SERVICE_ACCOUNT_EMAIL,worker=env.CF_VERSION_METADATA?.id;
    if (!key||job.kind!=='SHEETS_SYNC'||!worker||!pilotUuid.test(worker)||!email||
      !/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(email)) return reconcile;
    const profile=captureReleaseBAdoptionProfile(env);
    if (!profile||env.ISSUE348_ROUND_B_DETAIL_PROOF_ENABLED!=='true') return reconcile;
    const bound=await bindReleaseBLeaseScope(env,job);
    if (!bound) return reconcile;
    const stable=()=>bound.stable()&&profile()&&env.CF_VERSION_METADATA?.id===worker&&env.GOOGLE_SERVICE_ACCOUNT_EMAIL===email&&
      env.ISSUE348_ROUND_B_DETAIL_PROOF_ENABLED==='true';
    const [,,,entity,trace,...tabs]=bound.args;
    const sheets={...env,DB:new InvocationBindingBudget({d1:50,queue:1}).wrapD1(bound.db)};
    const {DB:db,GOOGLE_SPREADSHEET_ID:book}=sheets;
    if ((env.APP_ENV==='production'||env.RUNTIME_MODE==='production')&&!await hasProtectedBDailySpend(db,request.roundId)) return reconcile;
    const reader=await releaseBDetailProofReaderDigest(email);
    const pins=[book,worker,reader,entity,trace,...tabs,...key];
    const scope=await db.prepare(`SELECT p.* ${authority}`).bind(...pins).first<Scope>();
    if (!scope||!stable()||!await assertContinuousDailyActivated(sheets)||!stable()) return reconcile;
    const success=recorded(scope.stage_index,scope.item_id);
    const readApplied=async (expected?:string)=>{
      const row=await readReceipt(db,book,request,key);
      return !!row&&stable()&&(expected===undefined||row.proof_digest===expected);
    };
    if (scope.ledger_state!=='IN_FLIGHT') return await readApplied()?success:reconcile;

    const {roundId,operationToken,grantDigest,planDigest,requestDigest,dispatchToken,externalFenceDigest}=request;
    const live=`${authority} ${witnessed}`,exact=[...pins,scope.stage_index,scope.item_id,scope.source_revision,scope.source_digest];
    const sourceScope={roundId,grantDigest,planDigest,requestDigest,dispatchToken,worker,reader,externalFenceDigest};
    const readSource=()=>readReleaseBDetailProofSource(sheets,job,operationToken,sourceScope);
    const allow=async()=>stable()&&(await db.prepare(`SELECT 1 AS ok ${live}`).bind(...exact).first<{ok:number}>())?.ok===1&&stable();
    const verified=await proveReleaseBDetailProvider(sheets,scope,{roundId,operationToken,requestDigest,
      notice:{status:'พักแก้ไฟล์',stamp:scope.pause_stamp},budget:new ReviewRequestBudget(24,'invocation'),stable,allow,readSource});
    if (!verified||!stable()) return reconcile;
    const proof=await releaseBDetailProofDigest(book,request,scope,verified.preimage);
    const apply=db.prepare(`INSERT INTO serial_pilot_release_b_detail_proofs
      (operation_token,round_id,stage_index,item_id,grant_digest,prepare_token,dispatch_token,request_digest,preimage_digest,proof_digest,verified_at)
      SELECT p.operation_token,p.round_id,p.stage_index,p.item_id,p.proof_grant_digest,p.ledger_prepare_token,p.ledger_dispatch_token,
        p.ledger_request_digest,?,?,${now} ${live}`).bind(verified.preimage,proof,...exact);
    verified.oauth.tokenFor(sheets);
    if (!stable()) return reconcile;
    try { await apply.run(); } catch { /* Resolve an uncertain response only from the exact D1 receipt. */ }
    return await readApplied(proof)?success:reconcile;
  } catch {
    return reconcile;
  }
}
