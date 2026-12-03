import type { Env, SheetsSyncJob } from '../types';
import { withProviderReadAuthority } from './approved-sheet-read';
import { getSpreadsheetSheetProperties } from './client';
import { assertContinuousDailyActivated } from './continuous-daily-route';
import { createGoogleOAuthLease } from './google-auth';
import { bindReleaseBLeaseScope, exactReleaseBLeaseScope, releaseBLeaseAuthority } from './release-b-queue';
import { ReviewRequestBudget } from './review-request-budget';
import { stableNoticeStyleFingerprint } from './stable-edit-notice';
import { stablePacingAdmissionStatements, stablePacingValid } from './stable-sheet-pacing';

type Candidate = {
  round_id:string; claim_token:string; origin_notice_stamp:string; origin_notice_identity:string; notice_style_digest:string;
  notice_sheet_id:number; notice_sheet_name:string; daily_sheet_id:number; daily_sheet_name:string;
  raw_sheet_id:number; raw_sheet_name:string; detail_sheet_id:number; detail_sheet_name:string;
};

const unadopted = `${releaseBLeaseAuthority}
  WHERE ${exactReleaseBLeaseScope}
    AND EXISTS(SELECT 1 FROM serial_pilot_release_b_adoption_integrity)
    AND EXISTS(SELECT 1 FROM serial_pilot_release_b_unadopted a WHERE a.round_id=b.round_id)
    AND j.status='PENDING' AND j.attempt_count=0 AND j.last_error IS NULL
    AND j.lease_token IS NULL AND j.lease_until IS NULL
    AND (j.next_attempt_at IS NULL OR j.next_attempt_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    AND NOT EXISTS(SELECT 1 FROM sync_jobs other WHERE other.entity_type='EXPENSE'
      AND other.entity_key=j.entity_key AND other.entity_version<>1)`;

const expectOne = "SELECT CASE WHEN changes()=1 THEN 1 ELSE json_extract('invalid-json','$') END AS ok";

/** Internal, read-only Sheets adoption. No route or queue caller enables it.
 * An old reply can be observed only with the token minted by this invocation. */
export async function adoptReleaseB(env: Env, job: SheetsSyncJob) {
  const held = { outcome:'HELD' } as const;
  const unverified = { outcome:'UNVERIFIED' } as const;
  const privateKey = env.GOOGLE_PRIVATE_KEY_BASE64;
  const pacingBudget = env.STABLE_SHEETS_READ_BUDGET_PER_MINUTE;
  const enabled = () => env.ISSUE348_ROUND_B_RESERVATION_ENABLED === 'true' &&
    env.GOOGLE_PRIVATE_KEY_BASE64 === privateKey && env.STABLE_SHEETS_READ_BUDGET_PER_MINUTE === pacingBudget;
  if (!enabled() || !privateKey || !stablePacingValid(env)) return held;
  const bound = await bindReleaseBLeaseScope(env, job);
  if (!bound) return held;
  const { db, args } = bound;
  const stable = () => enabled() && bound.stable();
  let submitted = false;
  try {
    const target = await assertContinuousDailyActivated(env);
    if (!target || !stable()) return held;
    const row = await db.prepare(`SELECT b.round_id,b.claim_token,b.origin_notice_stamp,b.origin_notice_identity,b.notice_style_digest,
      g.notice_sheet_id,g.notice_sheet_name,g.daily_sheet_id,g.daily_sheet_name,g.raw_sheet_id,g.raw_sheet_name,
      g.detail_sheet_id,g.detail_sheet_name ${unadopted}`).bind(...args).first<Candidate>();
    if (!row || !stable()) return held;

    const pinned = `${unadopted} AND b.round_id=? AND b.claim_token=? AND b.origin_notice_stamp=?
      AND b.origin_notice_identity=? AND b.notice_style_digest=?`;
    const pins = [...args,row.round_id,row.claim_token,row.origin_notice_stamp,row.origin_notice_identity,row.notice_style_digest];
    const authorize = async () => stable() &&
      (await db.prepare(`SELECT 1 AS ok ${pinned}`).bind(...pins).first<{ok:number}>())?.ok === 1 && stable();
    if (!await authorize()) return held;
    const budget = new ReviewRequestBudget(10, 'invocation');
    const oauth = await createGoogleOAuthLease(env,budget,60000);
    const policy = {kind:'continuous-expense',budget,oauthLease:oauth,authorizeRead:authorize,authorizeOnceWithOAuthLease:true} as const;
    const properties = await withProviderReadAuthority(env,policy,checked => getSpreadsheetSheetProperties(env,checked));
    const tabs = [
      [row.notice_sheet_id,row.notice_sheet_name],[row.daily_sheet_id,row.daily_sheet_name],
      [row.raw_sheet_id,row.raw_sheet_name],[row.detail_sheet_id,row.detail_sheet_name],
    ] as const;
    if (!tabs.every(([id,title]) => properties.some(current => current.sheetId===id && current.title===title))) return held;
    const style = await stableNoticeStyleFingerprint(env,row.origin_notice_identity,'พักแก้ไฟล์',
      row.origin_notice_stamp,budget,true,row.notice_sheet_id,authorize,oauth);
    if (style !== row.notice_style_digest || !await authorize()) return held;
    oauth.tokenFor(env);
    if (!stable()) return held;

    const now = Date.now(), token = crypto.randomUUID();
    const pacing = stablePacingAdmissionStatements(env,job,row.claim_token,now);
    if (!pacing) return held;
    const statements = [
      ...pacing,
      db.prepare(expectOne),
      db.prepare(`INSERT INTO serial_pilot_release_b_adoptions(round_id,lease_token,pause_style_digest,pacing_admitted_ms,adopted_at)
        SELECT b.round_id,?,b.notice_style_digest,?,strftime('%Y-%m-%dT%H:%M:%fZ','now') ${pinned}`).bind(token,now,...pins),
      db.prepare(expectOne),
    ];
    submitted = true;
    await db.batch(statements).catch(() => undefined);
    if (!stable()) return unverified;
    const saved = await db.prepare(`SELECT a.round_id FROM serial_pilot_release_b_adoptions a
      JOIN serial_pilot_release_b_reservations b ON b.round_id=a.round_id
      JOIN serial_pilot_release_b_first_leases l ON l.round_id=a.round_id AND l.lease_token=a.lease_token
        AND l.job_id=b.job_id AND l.epoch_id=b.epoch_id AND l.worker_version=b.worker_version
        AND l.writer_digest=b.writer_digest AND l.owner_grant_digest=b.owner_grant_digest
      JOIN serial_pilot_release_b_writer_grants g ON g.grant_digest=b.owner_grant_digest
        AND g.revoked_at IS NULL AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
      JOIN stable_source_revision rev ON rev.singleton=1 AND rev.revision=b.source_revision
      JOIN sync_jobs j ON j.job_id=b.job_id AND j.lease_token=a.lease_token AND j.lease_until=l.lease_until
        AND j.status='PROCESSING' AND j.attempt_count=1
      JOIN stable_workbook_claims c ON c.spreadsheet_id=b.spreadsheet_id AND c.operation_token=b.claim_token
        AND c.state='HELD' AND c.phase='SERIAL_PILOT_ADOPTED'
        AND c.notice_stamp=b.origin_notice_stamp AND c.notice_identity=b.origin_notice_identity
      JOIN stable_recovery_operations o ON o.epoch_id=b.epoch_id AND o.operation_token=b.claim_token
        AND o.state='ADMITTED' AND o.admitted_at=a.adopted_at
      WHERE a.round_id=? AND a.lease_token=? AND a.pause_style_digest=b.notice_style_digest
        AND b.posting_month=strftime('%Y-%m','now','+7 hours')
        AND l.lease_until>strftime('%Y-%m-%dT%H:%M:%fZ','now')
        AND EXISTS(SELECT 1 FROM serial_pilot_release_b_adoption_integrity)`)
      .bind(row.round_id,token).first<{round_id:string}>();
    return stable() && saved ? {outcome:'ADOPTED',roundId:saved.round_id,leaseToken:token} as const : unverified;
  } catch {
    return submitted ? unverified : held;
  }
}
