import type { Env, SheetsSyncJob } from '../types';
import { withProviderReadAuthority } from './approved-sheet-read';
import { getSpreadsheetSheetProperties } from './client';
import { assertContinuousDailyActivated } from './continuous-daily-route';
import { createGoogleOAuthLease } from './google-auth';
import { bindReleaseBLeaseScope, exactReleaseBLeaseScope, releaseBLeaseAuthority, releaseRecoveryModeConfigured } from './release-b-queue';
import { ReviewRequestBudget } from './review-request-budget';
import { stableNoticeStyleFingerprint } from './stable-edit-notice';
import { stablePacingAdmissionStatements, stablePacingValid } from './stable-sheet-pacing';

type AdoptionEnv = Env & { CONTINUOUS_CANARY_OPERATOR_ENABLED?: string };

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
const scopedAdoptionGrant = `AND EXISTS(SELECT 1 FROM issue348_b_adoption_approvals approval
  WHERE approval.grant_digest=? AND approval.round_id=b.round_id AND approval.reservation_grant_digest=b.owner_grant_digest
    AND approval.spreadsheet_id=b.spreadsheet_id AND approval.job_id=b.job_id AND approval.worker_version=b.worker_version
    AND approval.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  AND EXISTS(SELECT 1 FROM issue348_b_adoption_approval_integrity)`;

// The lease binding pins the primary workbook, worker, writer, tabs and
// stable-on flags. Adoption also needs the cutover preimage and a single mode.
const competingFlags = [
  'CONTINUOUS_NORMAL_QUEUE_PILOT_ENABLED','CONTINUOUS_NORMAL_EXPENSE_RECOVERY_ENABLED',
  'CONTINUOUS_PUBLICATION_ENABLED','CONTINUOUS_NORMAL_NOTICE_HANDOFF_ENABLED','CONTINUOUS_CANARY_OPERATOR_ENABLED',
  'CANARY_UNWRITTEN_RECOVERY_ENABLED','EXACT_DAILY_SETTLEMENT_ENABLED',
] as const satisfies readonly (keyof AdoptionEnv)[];
const operatorProfile = [
  'ISSUE348_ROUND_B_RESERVATION_ENABLED','STABLE_RECOVERY_GATE_ENABLED','STABLE_SHEETS_PACING_ENABLED',
  'SHEETS_SYNC_ENABLED','MONTHLY_REPORT_OPERATOR_ENABLED',...competingFlags,
] as const satisfies readonly (keyof AdoptionEnv)[];
const adoptionProfile = [
  'STABLE_CANCELLATION_PREIMAGE_ENABLED','GOOGLE_PRIVATE_KEY_BASE64',
  'STABLE_SHEETS_READ_BUDGET_PER_MINUTE','EXTERNAL_API_TIMEOUT_MS','APP_ENV','RUNTIME_MODE','TIMEZONE',
  'SHEET_EXPENSE_RAW','SHEET_PURCHASE_DETAILS','SHEET_PERSONAL_USE_RAW','SHEET_STAFF_CONFIG','SHEET_ATTENDANCE_RAW',
  'SHEET_DAILY_PAYROLL','SHEET_WEEKLY_PAYROLL','SHEET_WAGE_HISTORY','SHEET_SHIFT_SCHEDULE','SHEET_OT_REQUESTS','SHEET_SYSTEM_LOG',
  'CONTINUOUS_REVOKE_REVIEW_CLOSE_ENABLED','CONTINUOUS_REVIEW_CLOSE_ENABLED','CONTINUOUS_NOTICE_DISPATCH_ENABLED',
  'CONTINUOUS_NOTICE_DEPLOYMENT_ID',
] as const satisfies readonly (keyof AdoptionEnv)[];

export function captureReleaseBOperatorProfile(env: AdoptionEnv): (() => boolean) | null {
  if (env.ISSUE348_ROUND_B_RESERVATION_ENABLED!=='true' || env.STABLE_SHEETS_PACING_ENABLED!=='true' ||
      env.SHEETS_SYNC_ENABLED!=='true' || !releaseRecoveryModeConfigured(env.STABLE_RECOVERY_GATE_ENABLED) ||
      ![undefined,'false','true'].includes(env.MONTHLY_REPORT_OPERATOR_ENABLED) ||
      !competingFlags.every(key => env[key]===undefined || env[key]==='false')) return null;
  const values = operatorProfile.map(key => env[key]);
  return () => operatorProfile.every((key,index) => env[key]===values[index]);
}

export function captureReleaseBAdoptionProfile(env: AdoptionEnv): (() => boolean) | null {
  const operatorUnchanged = captureReleaseBOperatorProfile(env);
  if (!operatorUnchanged || env.STABLE_CANCELLATION_PREIMAGE_ENABLED!=='true' ||
      !env.GOOGLE_PRIVATE_KEY_BASE64 || !stablePacingValid(env)) return null;
  const values = adoptionProfile.map(key => env[key]);
  return () => operatorUnchanged() && adoptionProfile.every((key,index) => env[key]===values[index]);
}

/** Internal, read-only Sheets adoption. No route or queue caller enables it.
 * An old reply can be observed only with the token minted by this invocation. */
export async function adoptReleaseB(env: AdoptionEnv, job: SheetsSyncJob, roundId?:string, approvalDigest?:string) {
  const unverified = { outcome:'UNVERIFIED' } as const;
  try {
    const production = env.APP_ENV==='production'||env.RUNTIME_MODE==='production';
    if ((production && !approvalDigest) || (approvalDigest!==undefined && !/^[a-f0-9]{64}$/.test(approvalDigest))) return unverified;
    const authority = approvalDigest ? `${unadopted} ${scopedAdoptionGrant}` : unadopted;
    const profileUnchanged = captureReleaseBAdoptionProfile(env);
    if (!profileUnchanged) return unverified;
    const bound = await bindReleaseBLeaseScope(env,job);
    if (!bound) return unverified;
    const { db, args } = bound;
    const authorityPins = approvalDigest ? [...args,approvalDigest] : args;
    const stable = () => bound.stable() && profileUnchanged();
    if (!stable()) return unverified;
    const target = await assertContinuousDailyActivated(env);
    if (!target || !stable()) return unverified;
    const row = await db.prepare(`SELECT b.round_id,b.claim_token,b.origin_notice_stamp,b.origin_notice_identity,b.notice_style_digest,
      g.notice_sheet_id,g.notice_sheet_name,g.daily_sheet_id,g.daily_sheet_name,g.raw_sheet_id,g.raw_sheet_name,
      g.detail_sheet_id,g.detail_sheet_name ${authority}`).bind(...authorityPins).first<Candidate>();
    if (!row || (roundId!==undefined&&row.round_id!==roundId) || !stable()) return unverified;

    const pinned = `${authority} AND b.round_id=? AND b.claim_token=? AND b.origin_notice_stamp=?
      AND b.origin_notice_identity=? AND b.notice_style_digest=?`;
    const pins = [...authorityPins,row.round_id,row.claim_token,row.origin_notice_stamp,row.origin_notice_identity,row.notice_style_digest];
    const authorize = async () => stable() &&
      (await db.prepare(`SELECT 1 AS ok ${pinned}`).bind(...pins).first<{ok:number}>())?.ok === 1 && stable();
    if (!await authorize()) return unverified;
    const budget = new ReviewRequestBudget(10, 'invocation');
    const oauth = await createGoogleOAuthLease(env,budget,60000);
    const policy = {kind:'continuous-expense',budget,oauthLease:oauth,authorizeRead:authorize,authorizeOnceWithOAuthLease:true} as const;
    const properties = await withProviderReadAuthority(env,policy,checked => getSpreadsheetSheetProperties(env,checked));
    const tabs = [
      [row.notice_sheet_id,row.notice_sheet_name],[row.daily_sheet_id,row.daily_sheet_name],
      [row.raw_sheet_id,row.raw_sheet_name],[row.detail_sheet_id,row.detail_sheet_name],
    ] as const;
    if (!stable() || !tabs.every(([id,title]) => properties.some(current => current.sheetId===id && current.title===title))) return unverified;
    const style = await stableNoticeStyleFingerprint(env,row.origin_notice_identity,'พักแก้ไฟล์',
      row.origin_notice_stamp,budget,true,row.notice_sheet_id,authorize,oauth);
    if (style !== row.notice_style_digest || !await authorize()) return unverified;
    oauth.tokenFor(env);
    if (!stable()) return unverified;

    const now = Date.now(), token = crypto.randomUUID();
    const pacing = stablePacingAdmissionStatements(env,job,row.claim_token,now);
    if (!pacing) return unverified;
    const statements = [
      ...pacing,
      db.prepare(expectOne),
      db.prepare(`INSERT INTO serial_pilot_release_b_adoptions(round_id,lease_token,pause_style_digest,pacing_admitted_ms,adopted_at)
        SELECT b.round_id,?,b.notice_style_digest,?,strftime('%Y-%m-%dT%H:%M:%fZ','now') ${pinned}`).bind(token,now,...pins),
      db.prepare(expectOne),
      ...(approvalDigest ? [db.prepare('INSERT INTO issue348_b_adoption_approval_uses(round_id,grant_digest,lease_token) VALUES(?,?,?)')
        .bind(row.round_id,approvalDigest,token)] : []),
    ];
    if (!stable()) return unverified;
    try {
      await db.batch(statements);
    } catch { /* Resolve an unacknowledged batch using only the minted token. */ }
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
        AND EXISTS(SELECT 1 FROM serial_pilot_release_b_adoption_integrity)
        ${approvalDigest ? `AND EXISTS(SELECT 1 FROM issue348_b_adoption_approval_uses used
          WHERE used.round_id=a.round_id AND used.lease_token=a.lease_token AND used.grant_digest=?)` : ''}`)
      .bind(row.round_id,token,...(approvalDigest?[approvalDigest]:[])).first<{round_id:string}>();
    return stable() && saved ? {outcome:'ADOPTED',roundId:saved.round_id,leaseToken:token} as const : unverified;
  } catch {
    return unverified;
  }
}
