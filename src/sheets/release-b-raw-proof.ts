import { isPilotJobId, pilotUuid } from '../admin/serial-pilot-identity';
import { sha256Hex } from '../shared/ids';
import type { Env, SheetsSyncJob } from '../types';
import { assertContinuousDailyActivated } from './continuous-daily-route';
import { InvocationBindingBudget } from './invocation-binding-budget';
import { captureReleaseBAdoptionProfile } from './release-b-adoption';
import { hasProtectedBDailySpend } from './release-b-daily-proof';
import { bindReleaseBLeaseScope } from './release-b-queue';
import { proveReleaseBRawProvider, releaseBRawPostimageDigest, type ReleaseBRawProviderScope } from './release-b-raw-postimage';
import { ReviewRequestBudget } from './review-request-budget';
import { readReleaseBRawProofSource } from './stable-expense-source';

type RawProofEnv = Env & { ISSUE348_ROUND_B_RAW_PROOF_ENABLED?: string };
type Selection = {
  roundId:string; fingerprint:string; jobId:string; operationToken:string; leaseToken:string; pauseDigest:string;
  grantDigest:string; externalFenceDigest:string; prepareToken:string; dispatchToken:string; requestDigest:string;
};
type Scope = ReleaseBRawProviderScope & {ledger_state:'IN_FLIGHT'|'VERIFIED'};

const reconcile={outcome:'RECONCILE'} as const;
const recorded={outcome:'PROOF_RECORDED',stage:'EXPENSE_RAW'} as const;
const digest=/^[a-f0-9]{64}$/;
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const scopePredicate=`p.spreadsheet_id=? AND p.proof_worker=? AND p.proof_reader=? AND p.expense_id=? AND p.trace_id=?
  AND p.notice_sheet_name=? AND p.daily_sheet_id=? AND p.daily_sheet_name=? AND p.raw_sheet_id=? AND p.raw_sheet_name=?
  AND p.detail_sheet_id=? AND p.detail_sheet_name=? AND p.round_id=? AND p.incident_fingerprint=? AND p.job_id=?
  AND p.raw_operation_token=? AND p.raw_lease_token=? AND p.pause_digest=? AND p.proof_grant_digest=? AND p.proof_fence=?
  AND p.ledger_prepare_token=? AND p.ledger_dispatch_token=? AND p.ledger_request_digest=?
  AND EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_proof_integrity)`;
const authority=`FROM serial_pilot_release_b_raw_proof_authority p WHERE ${scopePredicate}`;
const hash=(value:readonly unknown[])=>sha256Hex(new TextEncoder().encode(JSON.stringify(value)).buffer);

export function releaseBRawProofReaderDigest(email:string) {
  return hash(['MP348_RELEASE_B_RAW_PROOF_READER_V1',email]);
}

async function readReceipt(db:D1Database,book:string,key:Selection) {
  const {roundId,fingerprint,jobId,operationToken,leaseToken,pauseDigest,grantDigest,
    externalFenceDigest,prepareToken,dispatchToken,requestDigest}=key;
  const row=await db.prepare(`SELECT r.proof_digest,g.worker_version
    FROM serial_pilot_release_b_raw_proofs r
    JOIN serial_pilot_release_b_raw_ledger_retained d ON d.round_id=r.round_id AND d.ledger_prepare_token=r.prepare_token
      AND d.ledger_request_digest=r.request_digest AND d.ledger_state='VERIFIED'
    JOIN serial_pilot_release_b_raw_ledger_spends s ON s.round_id=r.round_id AND s.prepare_token=r.prepare_token
      AND s.dispatch_token=r.dispatch_token AND s.request_digest=r.request_digest AND s.started_at<=r.verified_at
    JOIN serial_pilot_release_b_raw_proof_grants g ON g.grant_digest=r.grant_digest AND g.round_id=r.round_id
      AND g.prepare_token=r.prepare_token AND g.dispatch_token=r.dispatch_token AND g.request_digest=r.request_digest
      AND g.owner_grant_digest=d.owner_grant_digest AND g.approved_at<=r.verified_at AND r.verified_at<g.expires_at
      AND (g.revoked_at IS NULL OR r.verified_at<=g.revoked_at)
    JOIN stable_projection_writes j ON j.rowid=d.ledger_journal_rowid AND j.updated_at=r.verified_at
    JOIN stable_expense_projection_preimages i ON i.spreadsheet_id=d.spreadsheet_id AND i.entity_type='EXPENSE'
      AND i.entity_id=d.expense_id AND i.projection='EXPENSE_RAW' AND i.sheet_id=d.raw_sheet_id AND i.sheet_name=d.raw_sheet_name
      AND i.source_version=d.source_version AND i.source_digest=d.source_digest AND i.preimage_width=26
      AND i.preimage_digest=r.preimage_digest AND i.created_at=r.verified_at
    WHERE d.spreadsheet_id=? AND d.round_id=? AND d.incident_fingerprint=? AND d.job_id=? AND d.raw_operation_token=?
      AND d.raw_lease_token=? AND d.pause_digest=? AND r.grant_digest=? AND g.external_fence_digest=?
      AND r.prepare_token=? AND r.dispatch_token=? AND r.request_digest=?
      AND EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_proof_integrity)`)
    .bind(book,roundId,fingerprint,jobId,operationToken,leaseToken,pauseDigest,grantDigest,externalFenceDigest,
      prepareToken,dispatchToken,requestDigest).first<{proof_digest:string;worker_version:string}>();
  return row&&digest.test(row.proof_digest)&&pilotUuid.test(row.worker_version)
    ? {...recorded,proofDigest:row.proof_digest,verifiedByVersion:row.worker_version}
    : reconcile;
}

/** Read historical RAW proof from D1 without live observation authority. */
export async function readReleaseBRawProof(env:Env,selection:Selection,servedVersion:string) {
  const key={...selection};
  const {DB:db,GOOGLE_SPREADSHEET_ID:book}=env;
  const {roundId,operationToken,leaseToken,prepareToken,dispatchToken,jobId,fingerprint,pauseDigest,
    grantDigest,externalFenceDigest,requestDigest}=key;
  const stable=()=>env.DB===db&&env.GOOGLE_SPREADSHEET_ID===book&&env.CF_VERSION_METADATA?.id===servedVersion&&
    env.ISSUE348_ROUND_READ_ENABLED==='true';
  if (!book||!stable()||![roundId,operationToken,leaseToken,prepareToken,dispatchToken,servedVersion].every(value=>pilotUuid.test(value))||
      !isPilotJobId(jobId,false)||![fingerprint,pauseDigest,grantDigest,externalFenceDigest,requestDigest].every(value=>digest.test(value))) return reconcile;
  try {
    if ((env.APP_ENV==='production'||env.RUNTIME_MODE==='production')&&!await hasProtectedBDailySpend(db,roundId)) return reconcile;
    const receipt=await readReceipt(db,book,key);
    return stable()?receipt:reconcile;
  } catch {
    return reconcile;
  }
}

/** Verify an original RAW spend from independent provider readback. The
 * current read grant requires physical writer exclusion across the Sheets
 * calls. This capability cannot write Sheets or release the retained claim.
 */
export async function observeReleaseBRawProof(env:RawProofEnv,job:SheetsSyncJob,selection:Selection) {
  try {
    const {roundId,fingerprint,jobId,operationToken,leaseToken,pauseDigest,grantDigest,
      externalFenceDigest,prepareToken,dispatchToken,requestDigest}=selection;
    const {DB:dbBinding,GOOGLE_SERVICE_ACCOUNT_EMAIL:email}=env;
    if (job.kind!=='SHEETS_SYNC'||!email||!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(email)||
        ![roundId,operationToken,leaseToken,prepareToken,dispatchToken,env.CF_VERSION_METADATA?.id??''].every(x=>pilotUuid.test(x))||
        !isPilotJobId(jobId,false)||![fingerprint,pauseDigest,grantDigest,externalFenceDigest,requestDigest].every(x=>digest.test(x))) return reconcile;
    const profile=captureReleaseBAdoptionProfile(env);
    if (!profile||env.ISSUE348_ROUND_B_RAW_PROOF_ENABLED!=='true') return reconcile;
    const bound=await bindReleaseBLeaseScope(env,job);
    if (!bound) return reconcile;
    const stable=()=>bound.stable()&&profile()&&env.ISSUE348_ROUND_B_RAW_PROOF_ENABLED==='true';
    const [,worker,,entity,trace,...tabs]=bound.args;
    const sheets={...env,DB:new InvocationBindingBudget({d1:50,queue:1}).wrapD1(dbBinding)};
    const {DB:db,GOOGLE_SPREADSHEET_ID:book}=sheets;
    if ((env.APP_ENV==='production'||env.RUNTIME_MODE==='production')&&!await hasProtectedBDailySpend(db,roundId)) return reconcile;
    const reader=await releaseBRawProofReaderDigest(email);
    const pins=[book,worker,reader,entity,trace,...tabs,roundId,fingerprint,jobId,operationToken,leaseToken,pauseDigest,
      grantDigest,externalFenceDigest,prepareToken,dispatchToken,requestDigest];
    const scope=await db.prepare(`SELECT p.* ${authority}`).bind(...pins).first<Scope>();
    if (!scope||!stable()||!await assertContinuousDailyActivated(sheets)||!stable()) return reconcile;

    const readApplied=async (expected?:string)=>{
      const receipt=await readReceipt(db,String(book),{roundId,fingerprint,jobId,operationToken,leaseToken,pauseDigest,
        grantDigest,externalFenceDigest,prepareToken,dispatchToken,requestDigest});
      return receipt.outcome==='PROOF_RECORDED'&&(expected===undefined||receipt.proofDigest===expected)&&stable();
    };
    if (scope.ledger_state!=='IN_FLIGHT') return await readApplied()?recorded:reconcile;
    const sourceKey={roundId,grantDigest,requestDigest,dispatchToken,worker:String(worker),reader,externalFenceDigest};
    const readSource=()=>readReleaseBRawProofSource(sheets,job,operationToken,sourceKey);
    const allow=async()=>stable()&&(await db.prepare(`SELECT 1 AS ok ${authority} AND p.ledger_state='IN_FLIGHT'`)
      .bind(...pins).first<{ok:number}>())?.ok===1&&stable();
    const verified=await proveReleaseBRawProvider(sheets,scope,{roundId,operationToken,requestDigest,
      notice:{status:'พักแก้ไฟล์',stamp:scope.pause_stamp},budget:new ReviewRequestBudget(24,'invocation'),stable,allow,readSource});
    if (!verified||!stable()) return reconcile;
    const proof=await releaseBRawPostimageDigest(book,scope,{roundId,grantDigest,externalFenceDigest,prepareToken,dispatchToken,requestDigest},verified);
    const apply=db.prepare(`INSERT INTO serial_pilot_release_b_raw_proofs
      (round_id,grant_digest,prepare_token,dispatch_token,request_digest,preimage_digest,proof_digest,verified_at)
      SELECT p.round_id,p.proof_grant_digest,p.ledger_prepare_token,p.ledger_dispatch_token,p.ledger_request_digest,?,?,${now}
      ${authority} AND p.ledger_state='IN_FLIGHT'`).bind(verified.preimage,proof,...pins);
    verified.oauth.tokenFor(sheets);
    if (!stable()) return reconcile;
    try { await apply.run(); } catch { /* Only the exact applied receipt resolves an uncertain D1 reply. */ }
    return await readApplied(proof)?recorded:reconcile;
  } catch {
    return reconcile;
  }
}
