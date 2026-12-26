import type { Env, SheetsSyncJob } from '../types';
import { isPilotJobId, pilotUuid } from '../admin/serial-pilot-identity';
import { sha256Hex } from '../shared/ids';
import { withProviderReadAuthority } from './approved-sheet-read';
import { getSpreadsheetSheetProperties } from './client';
import { assertContinuousDailyActivated } from './continuous-daily-route';
import { verifyInstalledReportFormulas } from './continuous-report-health';
import { createGoogleOAuthLease } from './google-auth';
import { captureReleaseBAdoptionProfile } from './release-b-adoption';
import { protectedBDailySpendFor } from './release-b-daily-proof';
import { bindReleaseBLeaseScope } from './release-b-queue';
import { ReviewRequestBudget } from './review-request-budget';
import { stableNoticeStyleFingerprint } from './stable-edit-notice';

type RawEnv = Env & { ISSUE348_ROUND_B_RAW_ADMISSION_ENABLED?: string };
type Selection = {
  roundId: string;
  fingerprint: string;
  jobId: string;
  readyDigest: string;
  grantDigest: string;
  externalFenceDigest: string;
};
type Candidate = {
  claim_token: string;
  ready_status: string;
  ready_stamp: string;
  origin_notice_identity: string;
  notice_style_digest: string;
  notice_sheet_id: number;
  notice_sheet_name: string;
  daily_sheet_id: number;
  daily_sheet_name: string;
  raw_sheet_id: number;
  raw_sheet_name: string;
  detail_sheet_id: number;
  detail_sheet_name: string;
};
type Receipt = { roundId:string; jobId:string; admittedAt:string; admittedByVersion:string };

const unverified = {outcome:'UNVERIFIED'} as const;
const sha256 = /^[a-f0-9]{64}$/;
const integrity = 'EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_integrity)';
const scopeKey = `s.spreadsheet_id=? AND s.raw_worker=? AND s.raw_reader=? AND s.expense_id=? AND s.trace_id=?
  AND s.notice_sheet_name=? AND s.daily_sheet_id=? AND s.daily_sheet_name=? AND s.raw_sheet_id=? AND s.raw_sheet_name=?
  AND s.detail_sheet_id=? AND s.detail_sheet_name=? AND s.round_id=? AND s.incident_fingerprint=? AND s.job_id=?
  AND s.ready_digest=? AND s.grant_digest=? AND s.raw_fence=? AND ${integrity}`;
const observed = `AND s.claim_token=? AND s.ready_status=? AND s.ready_stamp=? AND s.origin_notice_identity=? AND s.notice_style_digest=?`;
const activeAdmission = `FROM serial_pilot_release_b_raw_admissions a
  JOIN serial_pilot_release_b_raw_scope s ON s.round_id=a.round_id AND s.grant_digest=a.grant_digest
  JOIN sync_jobs j ON j.job_id=s.job_id AND j.entity_type='EXPENSE' AND j.entity_key=s.expense_id AND j.entity_version=1
    AND j.trace_id=s.trace_id AND j.status='PROCESSING' AND j.attempt_count=2 AND j.last_error IS NULL
    AND j.lease_token=a.lease_token AND j.lease_until=a.lease_until AND j.updated_at=a.admitted_at
  JOIN stable_workbook_claims c ON c.spreadsheet_id=s.spreadsheet_id AND c.operation_token=a.operation_token
    AND c.state='HELD' AND c.phase='SERIAL_PILOT_ADOPTED' AND c.review_reason IS NULL AND c.notice_stamp IS NULL
    AND c.notice_identity IS NULL AND c.updated_at=a.admitted_at
  JOIN stable_recovery_operations o ON o.epoch_id=s.epoch_id AND o.operation_token=a.operation_token
    AND o.state='ADMITTED' AND o.admitted_at=a.admitted_at
  WHERE ${scopeKey} ${observed} AND a.stage_index=0 AND a.operation_token=? AND a.lease_token=?
    AND a.lease_until>strftime('%Y-%m-%dT%H:%M:%fZ','now')`;

function selectionKey(selection: Selection) {
  const {roundId,fingerprint,jobId,readyDigest,grantDigest,externalFenceDigest}=selection;
  if (!pilotUuid.test(roundId) || !isPilotJobId(jobId,false) ||
    ![fingerprint,readyDigest,grantDigest,externalFenceDigest].every(value=>sha256.test(value))) return null;
  return [roundId,fingerprint,jobId,readyDigest,grantDigest,externalFenceDigest];
}

export function releaseBRawReaderDigest(email: string): Promise<string> {
  return sha256Hex(new TextEncoder().encode(JSON.stringify(['MP348_RELEASE_B_RAW_READER_V1',email])).buffer);
}

/** An immutable RAW admission observation. It carries no active lease, claim,
 * PAUSE or provider authority. A changed Worker can read the same receipt.
 */
export async function readReleaseBRawAdmission(env: Env, selection: Selection) {
  const {DB:db,GOOGLE_SPREADSHEET_ID:book}=env;
  const key=selectionKey(selection);
  if (!book || !key) return unverified;
  try {
    const receipt=await db.prepare(`SELECT a.round_id AS roundId,p.job_id AS jobId,a.admitted_at AS admittedAt,
      g.worker_version AS admittedByVersion FROM serial_pilot_release_b_raw_admissions a
      JOIN serial_pilot_release_b_raw_predecessor p ON p.round_id=a.round_id
      JOIN serial_pilot_release_b_raw_grants g ON g.grant_digest=a.grant_digest AND g.round_id=a.round_id
        AND g.job_id=p.job_id AND g.ready_digest=p.ready_digest
        AND p.ready_verified_at<=g.approved_at AND g.approved_at<=a.admitted_at AND a.admitted_at<g.expires_at
        AND (g.revoked_at IS NULL OR a.admitted_at<=g.revoked_at)
      JOIN stable_recovery_operations applied ON applied.operation_token=a.operation_token AND applied.epoch_id=p.epoch_id
        AND applied.admitted_at=a.admitted_at
        AND ((applied.state='ADMITTED' AND applied.verified_at IS NULL)
          OR (applied.state='VERIFIED' AND strftime('%Y-%m-%dT%H:%M:%fZ',applied.verified_at)=applied.verified_at
            AND applied.verified_at>=applied.admitted_at))
      WHERE p.spreadsheet_id=? AND a.round_id=? AND p.incident_fingerprint=? AND p.job_id=?
        AND p.ready_digest=? AND a.grant_digest=? AND g.external_fence_digest=? AND a.stage_index=0 AND ${integrity}
        ${env.APP_ENV==='production'||env.RUNTIME_MODE==='production'? `AND ${protectedBDailySpendFor('p')}`:''}`)
      .bind(book,...key).first<Receipt>();
    return receipt && env.DB===db && env.GOOGLE_SPREADSHEET_ID===book
      ? {outcome:'ADMISSION_RECORDED',...receipt} as const : unverified;
  } catch {
    return unverified;
  }
}

/** Dormant RAW acquisition. It checks Google read-only, then swaps the
 * retained sentinel and acquires exactly one RAW lease in D1.
 */
export async function admitReleaseBRaw(env: RawEnv, job: SheetsSyncJob, selection: Selection) {
  const key=selectionKey(selection),version=env.CF_VERSION_METADATA?.id,email=env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
  if (!key || job.kind!=='SHEETS_SYNC' || !version || !pilotUuid.test(version) ||
    !email || !/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(email)) return unverified;
  try {
    const profile=captureReleaseBAdoptionProfile(env);
    if (!profile || env.ISSUE348_ROUND_B_RAW_ADMISSION_ENABLED!=='true') return unverified;
    const bound=await bindReleaseBLeaseScope(env,job);
    if (!bound) return unverified;
    const {db,args}=bound;
    const stable=()=>env.CF_VERSION_METADATA?.id===version && env.GOOGLE_SERVICE_ACCOUNT_EMAIL===email &&
      env.ISSUE348_ROUND_B_RAW_ADMISSION_ENABLED==='true' && bound.stable() && profile();
    if (!stable() || !await assertContinuousDailyActivated(env) || !stable()) return unverified;
    const reader=await releaseBRawReaderDigest(email);
    const [book,worker,,entity,trace,...cutover]=args;
    const exact=[book,worker,reader,entity,trace,...cutover,...key];
    const production=env.APP_ENV==='production'||env.RUNTIME_MODE==='production';
    const lineage=production? `AND ${protectedBDailySpendFor('s')}`:'';
    const pending=`FROM serial_pilot_release_b_raw_pending s WHERE ${scopeKey}`;
    const row=await db.prepare(`SELECT claim_token,ready_status,ready_stamp,origin_notice_identity,notice_style_digest,
      notice_sheet_id,notice_sheet_name,daily_sheet_id,daily_sheet_name,raw_sheet_id,raw_sheet_name,detail_sheet_id,detail_sheet_name
      ${pending} ${lineage}`).bind(...exact).first<Candidate>();
    if (!row || !stable()) return unverified;
    const pins=[...exact,row.claim_token,row.ready_status,row.ready_stamp,row.origin_notice_identity,row.notice_style_digest];
    const allow=async()=>stable() &&
      (await db.prepare(`SELECT 1 AS ok ${pending} ${observed} ${lineage}`).bind(...pins).first<{ok:number}>())?.ok===1 && stable();
    if (!await allow()) return unverified;

    const budget=new ReviewRequestBudget(16,'invocation');
    const oauth=await createGoogleOAuthLease(env,budget,60000);
    const policy={kind:'continuous-expense',budget,oauthLease:oauth,authorizeRead:allow,authorizeOnceWithOAuthLease:true,exactRanges:true} as const;
    const tabs=[
      {sheetId:row.notice_sheet_id,title:row.notice_sheet_name},
      {sheetId:row.daily_sheet_id,title:row.daily_sheet_name},
      {sheetId:row.raw_sheet_id,title:row.raw_sheet_name,ledger:true},
      {sheetId:row.detail_sheet_id,title:row.detail_sheet_name,ledger:true},
    ] as const;
    const ready=()=>stableNoticeStyleFingerprint(env,row.origin_notice_identity,row.ready_status,row.ready_stamp,
      budget,true,row.notice_sheet_id,allow,oauth,tabs);
    if (await ready()!==row.notice_style_digest) return unverified;
    const properties=await withProviderReadAuthority(env,policy,approved=>getSpreadsheetSheetProperties(env,approved));
    if (!stable() || !tabs.every(({sheetId,title})=>properties.filter(sheet=>sheet.sheetId===sheetId || sheet.title===title).length===1 &&
      properties.some(sheet=>sheet.sheetId===sheetId && sheet.title===title))) return unverified;
    await verifyInstalledReportFormulas(env,properties,policy);
    if (await ready()!==row.notice_style_digest || !stable()) return unverified;
    oauth.tokenFor(env);

    const operation=crypto.randomUUID(),lease=crypto.randomUUID(),pacingLimit=Number(env.STABLE_SHEETS_READ_BUDGET_PER_MINUTE??55);
    if (!stable()) return unverified;
    const owned=[...pins,operation,lease];
    try {
      await db.batch([
        // Keep the immutable predecessor check inside the transaction while
        // keeping the admission triggers below Workerd's SQL expression limit.
        ...(production?[db.prepare(`SELECT CASE WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_dispatches b
          WHERE b.round_id=? AND ${protectedBDailySpendFor('b')}) THEN 1 ELSE json_extract('invalid-json','$') END AS ok`)
          .bind(selection.roundId)]:[]),
        db.prepare(`INSERT INTO serial_pilot_release_b_raw_admissions
          (round_id,grant_digest,stage_index,operation_token,lease_token,pacing_limit,admitted_at,lease_until)
          SELECT s.round_id,s.grant_digest,0,?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'),
            strftime('%Y-%m-%dT%H:%M:%fZ','now','+15 minutes') ${pending} ${observed}`)
          .bind(operation,lease,pacingLimit,...pins),
        db.prepare(`SELECT CASE WHEN EXISTS(SELECT 1 ${activeAdmission}
          AND EXISTS(SELECT 1 FROM stable_sheet_pacing pace WHERE pace.spreadsheet_id=s.spreadsheet_id
            AND pace.last_admission_ms=CAST(round(unixepoch(a.admitted_at,'subsec')*1000) AS INTEGER)
            AND pace.window_minute=CAST(unixepoch(a.admitted_at)/60 AS INTEGER)
            AND pace.total_admissions>0 AND pace.reserved_units>=52))
          THEN 1 ELSE json_extract('invalid-json','$') END AS ok`).bind(...owned),
      ]);
    } catch { /* only this invocation's minted lease and operation may be recovered */ }
    if (!stable()) return unverified;
    const saved=await db.prepare(`SELECT a.round_id ${activeAdmission} ${lineage}`).bind(...owned).first<{round_id:string}>();
    return saved && stable()
      ? {outcome:'ADMITTED',stage:'EXPENSE_RAW',roundId:saved.round_id,operationToken:operation,leaseToken:lease} as const : unverified;
  } catch {
    return unverified;
  }
}
