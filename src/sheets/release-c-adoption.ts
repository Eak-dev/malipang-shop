import type { Env, SheetsSyncJob } from '../types';
import { sha256Hex } from '../shared/ids';
import { isPilotJobId, pilotUuid } from '../admin/serial-pilot-identity';
import { cParkReceiptSql, cParkWitnessSql, hasOriginalBParkProof, releaseCParkProofDigest } from '../admin/serial-round-c-reservation';
import { withProviderReadAuthority } from './approved-sheet-read';
import { getSpreadsheetSheetProperties } from './client';
import { assertContinuousDailyActivated } from './continuous-daily-route';
import { createGoogleOAuthLease } from './google-auth';
import { captureReleaseBAdoptionProfile } from './release-b-adoption';
import { bindReleaseBLeaseScope } from './release-b-queue';
import { ReviewRequestBudget } from './review-request-budget';
import { stableNoticeStyleFingerprint } from './stable-edit-notice';
import { stablePacingAdmissionStatements } from './stable-sheet-pacing';

type Selection = {
  roundId: string;
  fingerprint: string;
  jobId: string;
  grantDigest: string;
  externalFenceDigest: string;
};
export type ReleaseCParkAdoptionPinnedSelection = Selection & {bProofDigest:string;cParkReceiptDigest:string};
type ProtectedEnv = Env & {ISSUE348_ROUND_C_PARK_ADOPTION_ENABLED?:string};
type Candidate = {
  c_claim_token: string;
  origin_notice_stamp: string;
  origin_notice_identity: string;
  pause_style_digest: string;
  notice_sheet_id: number;
  notice_sheet_name: string;
  daily_sheet_id: number;
  daily_sheet_name: string;
  raw_sheet_id: number;
  raw_sheet_name: string;
  detail_sheet_id: number;
  detail_sheet_name: string;
};

const unverified = { outcome:'UNVERIFIED' } as const;
const sha256 = /^[a-f0-9]{64}$/;
const iso=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const nowSql="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const scopeKey = `s.spreadsheet_id=? AND s.worker_version=? AND s.writer_digest=? AND s.c_expense_id=? AND s.trace_id=?
  AND s.notice_sheet_name=? AND s.daily_sheet_id=? AND s.daily_sheet_name=? AND s.raw_sheet_id=? AND s.raw_sheet_name=?
  AND s.detail_sheet_id=? AND s.detail_sheet_name=? AND s.round_id=? AND s.incident_fingerprint=? AND s.c_job_id=?
  AND s.grant_digest=? AND s.external_fence_digest=? AND EXISTS(SELECT 1 FROM serial_pilot_release_c_adoption_integrity)`;
const candidateKey = `AND s.c_claim_token=? AND s.origin_notice_stamp=? AND s.origin_notice_identity=? AND s.pause_style_digest=?`;
const expectOne = "SELECT CASE WHEN changes()=1 THEN 1 ELSE json_extract('invalid-json','$') END AS ok";

/** Authenticate the immutable 0078 receipt, which can outlive C's first lease. */
export async function readProtectedCParkPredecessor(db:D1Database,book:string,roundId:string,fingerprint:string,current=false){
  const scope=[roundId,book,fingerprint];
  const w=await db.prepare(cParkWitnessSql).bind(...scope).first<Parameters<typeof hasOriginalBParkProof>[0]>();
  if(!w||!await hasOriginalBParkProof(w))return null;
  const edge=await db.prepare(`SELECT p.grant_digest,p.pause_style_digest,g.proof_digest,g.external_fence_digest
    FROM serial_pilot_release_c_park_reservations p JOIN serial_pilot_release_c_park_grants g
      ON g.grant_digest=p.grant_digest AND g.round_id=p.round_id AND g.c_job_id=p.c_job_id AND g.c_expense_id=p.c_expense_id
    WHERE p.round_id=? AND p.c_job_id=?`).bind(roundId,w.c_job_id).first<{
      grant_digest:string;pause_style_digest:string;proof_digest:string;external_fence_digest:string;
    }>();
  if(!edge||w.notice_style_digest!==edge.pause_style_digest||!sha256.test(edge.external_fence_digest)||
    await releaseCParkProofDigest(w,edge.external_fence_digest)!==edge.proof_digest)return null;
  const receipt=await db.prepare(cParkReceiptSql(current)).bind(...scope,w.job_id,w.c_job_id,edge.grant_digest,edge.proof_digest,
    edge.external_fence_digest,edge.pause_style_digest).first<{
      c_claim_token:string;c_epoch_id:string;reservedAt:string;reservedByVersion:string;
    }>();
  if(!receipt||!pilotUuid.test(receipt.c_claim_token)||receipt.c_epoch_id!=='normal_scoped348_c_'+roundId||
    !iso.test(receipt.reservedAt)||receipt.reservedByVersion!==w.worker_version)return null;
  const cParkReceiptDigest=await sha256Hex(new TextEncoder().encode(JSON.stringify(['MP348_RELEASE_C_FROM_PARK_RECEIPT_V1',
    roundId,book,fingerprint,w.provider_proof_digest,w.job_id,w.claim_token,w.c_job_id,receipt.c_claim_token,receipt.c_epoch_id,
    edge.grant_digest,edge.proof_digest,edge.external_fence_digest,receipt.reservedAt])).buffer);
  return {bProofDigest:w.provider_proof_digest,cParkReceiptDigest,bJobId:w.job_id,cJobId:w.c_job_id,cExpenseId:w.c_expense_id,
    cTraceId:w.c_trace_id,sourceRevision:w.source_revision,postingMonth:w.posting_month,claimToken:receipt.c_claim_token,
    epochId:receipt.c_epoch_id,parkedAt:receipt.reservedAt,parkGrant:edge.grant_digest,parkProof:edge.proof_digest};
}

const production=(env:Env)=>env.APP_ENV==='production'||env.RUNTIME_MODE==='production';
type Outcome=typeof unverified|{outcome:'ADOPTED';roundId:string;leaseToken:string};

/** Internal stage for the C whose B was parked before adoption. A fresh exact
 * owner grant pins the private external fence. Read the inherited pause, then
 * commit only D1 adoption. Provider writes require a separate future stage.
 */
export function adoptReleaseC(env:ProtectedEnv,job:SheetsSyncJob,selection:ReleaseCParkAdoptionPinnedSelection):Promise<Outcome>;
export function adoptReleaseC(env:ProtectedEnv,job:SheetsSyncJob,selection:Selection):Promise<Outcome>;
export async function adoptReleaseC(env: ProtectedEnv, job: SheetsSyncJob, selection: Selection&Partial<ReleaseCParkAdoptionPinnedSelection>) {
  const { roundId, fingerprint, jobId, grantDigest, externalFenceDigest } = selection;
  const version = env.CF_VERSION_METADATA?.id;
  const isProduction=production(env);
  const bProofDigest=selection.bProofDigest,cParkReceiptDigest=selection.cParkReceiptDigest;
  if (job.kind!=='SHEETS_SYNC' || !version || !pilotUuid.test(version) || !pilotUuid.test(roundId) ||
    !isPilotJobId(jobId,false) || ![fingerprint,grantDigest,externalFenceDigest].every(value => sha256.test(value))) return unverified;
  if(isProduction&&(env.ISSUE348_ROUND_C_PARK_ADOPTION_ENABLED!=='true'||!bProofDigest||!cParkReceiptDigest||
    !sha256.test(bProofDigest)||!sha256.test(cParkReceiptDigest)))return unverified;
  try {
    const profileUnchanged = captureReleaseBAdoptionProfile(env);
    if (!profileUnchanged) return unverified;
    const bound = await bindReleaseBLeaseScope(env,job);
    if (!bound) return unverified;
    const { db } = bound;
    const stable = () => env.CF_VERSION_METADATA?.id===version && bound.stable() && profileUnchanged()&&production(env)===isProduction&&
      (!isProduction||env.ISSUE348_ROUND_C_PARK_ADOPTION_ENABLED==='true');
    if (!stable() || !await assertContinuousDailyActivated(env) || !stable()) return unverified;

    const key = [...bound.args,roundId,fingerprint,jobId,grantDigest,externalFenceDigest];
    const row = await db.prepare(`SELECT c_claim_token,origin_notice_stamp,origin_notice_identity,pause_style_digest,
      notice_sheet_id,notice_sheet_name,daily_sheet_id,daily_sheet_name,raw_sheet_id,raw_sheet_name,detail_sheet_id,detail_sheet_name
      FROM serial_pilot_release_c_unadopted s WHERE ${scopeKey}`).bind(...key).first<Candidate>();
    if (!row || !stable()) return unverified;
    let grantUntil=0,postingMonth='';
    if(isProduction){
      const [book]=bound.args;
      if(typeof book!=='string')return unverified;
      const predecessor=await readProtectedCParkPredecessor(db,book,roundId,fingerprint,true);
      if(!predecessor||predecessor.bProofDigest!==bProofDigest||predecessor.cParkReceiptDigest!==cParkReceiptDigest||
        predecessor.cJobId!==jobId||predecessor.claimToken!==row.c_claim_token)return unverified;
      const grant=await db.prepare(`SELECT g.expires_at FROM serial_pilot_release_c_adoption_grants g
        WHERE g.grant_digest=? AND g.round_id=? AND g.c_job_id=? AND g.revoked_at IS NULL AND g.expires_at>${nowSql}
          AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_adoption_grants other WHERE other.round_id=g.round_id
            AND other.grant_digest<>g.grant_digest AND other.revoked_at IS NULL AND other.expires_at>${nowSql})`)
        .bind(grantDigest,roundId,jobId).first<{expires_at:string}>();
      if(!grant)return unverified;
      grantUntil=Date.parse(grant.expires_at);
      postingMonth=predecessor.postingMonth;
    }
    const active=()=>{
      if(!stable())return false;
      if(!isProduction)return true;
      const clock=Date.now();
      return clock<grantUntil&&new Date(clock+7*60*60*1000).toISOString().slice(0,7)===postingMonth;
    };
    const pins = [...key,row.c_claim_token,row.origin_notice_stamp,row.origin_notice_identity,row.pause_style_digest];
    const unadopted = `FROM serial_pilot_release_c_unadopted s WHERE ${scopeKey} ${candidateKey}`;
    const authorize = async () => active() &&
      (await db.prepare(`SELECT 1 AS ok ${unadopted}`).bind(...pins).first<{ok:number}>())?.ok===1 && active();
    if (!await authorize()) return unverified;

    const budget = new ReviewRequestBudget(10,'invocation');
    const oauth = await createGoogleOAuthLease(env,budget,60000);
    const policy = { kind:'continuous-expense',budget,oauthLease:oauth,authorizeRead:authorize,authorizeOnceWithOAuthLease:true } as const;
    const properties = await withProviderReadAuthority(env,policy,checked => getSpreadsheetSheetProperties(env,checked));
    const tabs = [
      [row.notice_sheet_id,row.notice_sheet_name],[row.daily_sheet_id,row.daily_sheet_name],
      [row.raw_sheet_id,row.raw_sheet_name],[row.detail_sheet_id,row.detail_sheet_name],
    ] as const;
    if (!active() || !tabs.every(([id,title]) => properties.filter(current=>current.sheetId===id||current.title===title).length===1&&
      properties.some(current => current.sheetId===id && current.title===title))) return unverified;
    const style = await stableNoticeStyleFingerprint(env,row.origin_notice_identity,'พักแก้ไฟล์',
      row.origin_notice_stamp,budget,true,row.notice_sheet_id,authorize,oauth);
    if (style!==row.pause_style_digest || !await authorize()) return unverified;
    oauth.tokenFor(env);
    if (!active()) return unverified;

    const now = Date.now(), token = crypto.randomUUID();
    const pacing = stablePacingAdmissionStatements(env,job,row.c_claim_token,now);
    if (!pacing) return unverified;
    const statements = [
      ...pacing,
      db.prepare(expectOne),
      db.prepare(`INSERT INTO serial_pilot_release_c_adoptions(round_id,grant_digest,lease_token,adopted_at,lease_until,pacing_admitted_ms)
        SELECT s.round_id,s.grant_digest,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'),
          strftime('%Y-%m-%dT%H:%M:%fZ','now','+15 minutes'),? ${unadopted}`).bind(token,now,...pins),
      db.prepare(expectOne),
    ];
    if (!active()) return unverified;
    try {
      await db.batch(statements);
    } catch { /* Only this invocation's token may establish a committed result. */ }
    if (!stable()) return unverified;
    const saved = await db.prepare(`SELECT a.round_id FROM serial_pilot_release_c_adoptions a
      JOIN serial_pilot_release_c_adoption_scope s ON s.round_id=a.round_id AND s.grant_digest=a.grant_digest
      JOIN sync_jobs j ON j.job_id=s.c_job_id AND j.status='PROCESSING' AND j.attempt_count=1 AND j.last_error IS NULL
        AND j.lease_token=a.lease_token AND j.lease_until=a.lease_until AND j.updated_at=a.adopted_at
      JOIN stable_workbook_claims c ON c.spreadsheet_id=s.spreadsheet_id AND c.operation_token=s.c_claim_token
        AND c.state='HELD' AND c.phase='SERIAL_PILOT_ADOPTED' AND c.review_reason IS NULL AND c.created_at=s.parked_at
        AND c.notice_stamp=s.origin_notice_stamp AND c.notice_identity=s.origin_notice_identity AND c.updated_at=a.adopted_at
      JOIN stable_recovery_operations o ON o.epoch_id=s.c_epoch_id AND o.operation_token=s.c_claim_token
        AND o.state='ADMITTED' AND o.admitted_at=a.adopted_at
      WHERE ${scopeKey} ${candidateKey} AND a.lease_token=? AND a.lease_until>strftime('%Y-%m-%dT%H:%M:%fZ','now')`)
      .bind(...pins,token).first<{round_id:string}>();
    return stable() && saved ? { outcome:'ADOPTED',roundId:saved.round_id,leaseToken:token } as const : unverified;
  } catch {
    return unverified;
  }
}
