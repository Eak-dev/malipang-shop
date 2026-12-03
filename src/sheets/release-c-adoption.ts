import type { Env, SheetsSyncJob } from '../types';
import { isPilotJobId, pilotUuid } from '../admin/serial-pilot-identity';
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
const scopeKey = `s.spreadsheet_id=? AND s.worker_version=? AND s.writer_digest=? AND s.c_expense_id=? AND s.trace_id=?
  AND s.notice_sheet_name=? AND s.daily_sheet_id=? AND s.daily_sheet_name=? AND s.raw_sheet_id=? AND s.raw_sheet_name=?
  AND s.detail_sheet_id=? AND s.detail_sheet_name=? AND s.round_id=? AND s.incident_fingerprint=? AND s.c_job_id=?
  AND s.grant_digest=? AND s.external_fence_digest=? AND EXISTS(SELECT 1 FROM serial_pilot_release_c_adoption_integrity)`;
const candidateKey = `AND s.c_claim_token=? AND s.origin_notice_stamp=? AND s.origin_notice_identity=? AND s.pause_style_digest=?`;
const expectOne = "SELECT CASE WHEN changes()=1 THEN 1 ELSE json_extract('invalid-json','$') END AS ok";

/** Internal stage for the C whose B was parked before adoption. A fresh exact
 * owner grant pins the private external fence. Read the inherited pause, then
 * commit only D1 adoption. Provider writes require a separate future stage.
 */
export async function adoptReleaseC(env: Env, job: SheetsSyncJob, selection: Selection) {
  const { roundId, fingerprint, jobId, grantDigest, externalFenceDigest } = selection;
  const version = env.CF_VERSION_METADATA?.id;
  if (job.kind!=='SHEETS_SYNC' || !version || !pilotUuid.test(version) || !pilotUuid.test(roundId) ||
    !isPilotJobId(jobId,false) || ![fingerprint,grantDigest,externalFenceDigest].every(value => sha256.test(value))) return unverified;
  try {
    const profileUnchanged = captureReleaseBAdoptionProfile(env);
    if (!profileUnchanged) return unverified;
    const bound = await bindReleaseBLeaseScope(env,job);
    if (!bound) return unverified;
    const { db } = bound;
    const stable = () => env.CF_VERSION_METADATA?.id===version && bound.stable() && profileUnchanged();
    if (!stable() || !await assertContinuousDailyActivated(env) || !stable()) return unverified;

    const key = [...bound.args,roundId,fingerprint,jobId,grantDigest,externalFenceDigest];
    const row = await db.prepare(`SELECT c_claim_token,origin_notice_stamp,origin_notice_identity,pause_style_digest,
      notice_sheet_id,notice_sheet_name,daily_sheet_id,daily_sheet_name,raw_sheet_id,raw_sheet_name,detail_sheet_id,detail_sheet_name
      FROM serial_pilot_release_c_unadopted s WHERE ${scopeKey}`).bind(...key).first<Candidate>();
    if (!row || !stable()) return unverified;
    const pins = [...key,row.c_claim_token,row.origin_notice_stamp,row.origin_notice_identity,row.pause_style_digest];
    const unadopted = `FROM serial_pilot_release_c_unadopted s WHERE ${scopeKey} ${candidateKey}`;
    const authorize = async () => stable() &&
      (await db.prepare(`SELECT 1 AS ok ${unadopted}`).bind(...pins).first<{ok:number}>())?.ok===1 && stable();
    if (!await authorize()) return unverified;

    const budget = new ReviewRequestBudget(10,'invocation');
    const oauth = await createGoogleOAuthLease(env,budget,60000);
    const policy = { kind:'continuous-expense',budget,oauthLease:oauth,authorizeRead:authorize,authorizeOnceWithOAuthLease:true } as const;
    const properties = await withProviderReadAuthority(env,policy,checked => getSpreadsheetSheetProperties(env,checked));
    const tabs = [
      [row.notice_sheet_id,row.notice_sheet_name],[row.daily_sheet_id,row.daily_sheet_name],
      [row.raw_sheet_id,row.raw_sheet_name],[row.detail_sheet_id,row.detail_sheet_name],
    ] as const;
    if (!stable() || !tabs.every(([id,title]) => properties.some(current => current.sheetId===id && current.title===title))) return unverified;
    const style = await stableNoticeStyleFingerprint(env,row.origin_notice_identity,'พักแก้ไฟล์',
      row.origin_notice_stamp,budget,true,row.notice_sheet_id,authorize,oauth);
    if (style!==row.pause_style_digest || !await authorize()) return unverified;
    oauth.tokenFor(env);
    if (!stable()) return unverified;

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
    if (!stable()) return unverified;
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
