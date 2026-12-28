import { isPilotJobId, pilotUuid } from '../admin/serial-pilot-identity';
import { sha256Hex } from '../shared/ids';
import type { Env, SheetsSyncJob } from '../types';
import { withProviderReadAuthority } from './approved-sheet-read';
import { batchUpdateSpreadsheetWithReply, getSpreadsheetSheetProperties } from './client';
import { assertContinuousDailyActivated } from './continuous-daily-route';
import { verifyInstalledReportFormulas } from './continuous-report-health';
import { createGoogleOAuthLease } from './google-auth';
import { captureReleaseBAdoptionProfile } from './release-b-adoption';
import { protectedBDailySpend } from './release-b-daily-proof';
import { bindReleaseBLeaseScope } from './release-b-queue';
import { ReviewRequestBudget } from './review-request-budget';
import { stableNoticeCompareAndSwapRequests, stableNoticeStyleFingerprint, stableNoticeTimestamp } from './stable-edit-notice';

type PauseEnv = Env & { ISSUE348_ROUND_B_RAW_PAUSE_ENABLED?: string };
type Mode = 'DISPATCH' | 'OBSERVE';
type Selection = {
  roundId: string; fingerprint: string; jobId: string; readyDigest: string;
  admissionGrantDigest: string; operationToken: string; leaseToken: string;
  grantDigest: string; externalFenceDigest: string;
};
type Scope = {
  ready_status: string; ready_stamp: string; origin_notice_identity: string; notice_style_digest: string;
  notice_sheet_id: number; notice_sheet_name: string; daily_sheet_id: number; daily_sheet_name: string;
  raw_sheet_id: number; raw_sheet_name: string; detail_sheet_id: number; detail_sheet_name: string;
  observer_attempt_token: string | null; posting_month: string; raw_lease_until: string;
};
type Attempt = {
  attempt_token: string; pause_stamp: string; request_body: string; request_digest: string; dispatch_token: string;
};

const paused = 'พักแก้ไฟล์';
const reconcile = {outcome:'RECONCILE'} as const;
const recorded = {outcome:'PAUSE_RECORDED',stage:'EXPENSE_RAW'} as const;
const digest = /^[a-f0-9]{64}$/;
const now = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const authority = `FROM serial_pilot_release_b_raw_pause_authority p
  WHERE p.spreadsheet_id=? AND p.pause_worker=? AND p.pause_reader=? AND p.expense_id=? AND p.trace_id=?
  AND p.notice_sheet_name=? AND p.daily_sheet_id=? AND p.daily_sheet_name=? AND p.raw_sheet_id=? AND p.raw_sheet_name=?
  AND p.detail_sheet_id=? AND p.detail_sheet_name=? AND p.round_id=? AND p.incident_fingerprint=? AND p.job_id=?
  AND p.ready_digest=? AND p.admission_grant_digest=? AND p.raw_operation_token=? AND p.raw_lease_token=?
  AND p.pause_grant_digest=? AND p.pause_fence=? AND p.mode=?
  AND EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_pause_integrity)`;
const noAttempt = 'NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_pause_attempts a WHERE a.round_id=p.round_id)';
const originalAttempt = `EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_pause_attempts a
  WHERE a.round_id=p.round_id AND a.grant_digest=p.pause_grant_digest AND a.attempt_token=? AND a.request_digest=?)`;
const spentAttempt = `EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_pause_spends s
  WHERE s.round_id=p.round_id AND s.attempt_token=p.observer_attempt_token AND s.attempt_token=? AND s.dispatch_token=?)`;
const hash = (values: readonly unknown[]) =>
  sha256Hex(new TextEncoder().encode(JSON.stringify(values)).buffer);
const protectedLineage = `EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_dispatches b
  WHERE b.round_id=? AND ${protectedBDailySpend})`;
const requireLineage = `SELECT CASE WHEN ${protectedLineage} THEN 1 ELSE json_extract('invalid-json','$') END AS ok`;

export function releaseBRawPauseReaderDigest(email: string): Promise<string> {
  return hash(['MP348_RELEASE_B_RAW_PAUSE_READER_V1',email]);
}

/** Dormant notice-only RAW boundary. The grant's external fence must exclude
 * other physical workbook writers through provider dispatch or observation.
 * Sheets evaluates the two findReplace requests independently.
 */
export async function transitionReleaseBRawPause(env: PauseEnv, job: SheetsSyncJob, selection: Selection, mode: Mode) {
  try {
    const {roundId,fingerprint,jobId,readyDigest,admissionGrantDigest,operationToken,leaseToken,grantDigest,externalFenceDigest}=selection;
    const {CF_VERSION_METADATA:version,GOOGLE_SERVICE_ACCOUNT_EMAIL:email}=env;
    if ((mode!=='DISPATCH' && mode!=='OBSERVE') || job.kind!=='SHEETS_SYNC' ||
        !email || !/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(email) ||
        ![roundId,operationToken,leaseToken,version?.id??''].every(value=>pilotUuid.test(value)) ||
        !isPilotJobId(jobId,false) ||
        ![fingerprint,readyDigest,admissionGrantDigest,grantDigest,externalFenceDigest].every(value=>digest.test(value))) return reconcile;
    const profile=captureReleaseBAdoptionProfile(env);
    if (!profile || env.ISSUE348_ROUND_B_RAW_PAUSE_ENABLED!=='true') return reconcile;
    const bound=await bindReleaseBLeaseScope(env,job);
    if (!bound) return reconcile;
    const stable=()=>env.ISSUE348_ROUND_B_RAW_PAUSE_ENABLED==='true' && bound.stable() && profile();
    if (!stable() || !await assertContinuousDailyActivated(env) || !stable()) return reconcile;
    const {db,args}=bound;
    const production=env.APP_ENV==='production'||env.RUNTIME_MODE==='production';
    const [book,worker,,entity,trace,...cutover]=args;
    const reader=await releaseBRawPauseReaderDigest(email);
    const pins=[book,worker,reader,entity,trace,...cutover,roundId,fingerprint,jobId,readyDigest,admissionGrantDigest,
      operationToken,leaseToken,grantDigest,externalFenceDigest,mode];
    const scope=await db.prepare(`SELECT p.ready_status,p.ready_stamp,p.origin_notice_identity,p.notice_style_digest,
      p.notice_sheet_id,p.notice_sheet_name,p.daily_sheet_id,p.daily_sheet_name,p.raw_sheet_id,p.raw_sheet_name,
      p.detail_sheet_id,p.detail_sheet_name,p.observer_attempt_token,p.posting_month,p.raw_lease_until ${authority}`).bind(...pins).first<Scope>();
    if (!scope || !stable()) return reconcile;
    const grant=await db.prepare(`SELECT expires_at FROM serial_pilot_release_b_raw_pause_grants
      WHERE grant_digest=? AND revoked_at IS NULL AND expires_at<=? AND expires_at>${now}`)
      .bind(grantDigest,scope.raw_lease_until).first<{expires_at:string}>();
    if (!grant) return reconcile;
    const live=()=>{
      const clock=Date.now();
      return stable() && clock<Date.parse(grant.expires_at) &&
        new Date(clock+7*60*60*1000).toISOString().slice(0,7)===scope.posting_month;
    };
    // Check the immutable predecessor separately from the nested 0083 views.
    const lineage=async()=>live() && (!production ||
      (await db.prepare(`SELECT 1 AS ok WHERE ${protectedLineage}`).bind(roundId).first<{ok:number}>())?.ok===1) && live();
    if (!await lineage()) return reconcile;

    const requestsFor=(stamp:string)=>stableNoticeCompareAndSwapRequests(scope.notice_sheet_id,
      [scope.ready_status,scope.ready_stamp],[paused,stamp]);
    const requestDigest=(body:string)=>hash(['MP348_RELEASE_B_RAW_PAUSE_POST_V1',book,roundId,admissionGrantDigest,
      operationToken,leaseToken,readyDigest,':batchUpdate',body]);
    const existing=await db.prepare(`SELECT a.attempt_token,a.pause_stamp,a.request_body,a.request_digest,s.dispatch_token
      FROM serial_pilot_release_b_raw_pause_attempts a LEFT JOIN serial_pilot_release_b_raw_pause_spends s
      ON s.round_id=a.round_id AND s.attempt_token=a.attempt_token AND s.request_digest=a.request_digest
      WHERE a.round_id=?`).bind(roundId).first<Attempt>();
    if (!live() || (mode==='DISPATCH' ? existing!==null :
      !existing?.dispatch_token || existing.attempt_token!==scope.observer_attempt_token)) return reconcile;

    const budget=new ReviewRequestBudget(16,'invocation');
    const oauth=await createGoogleOAuthLease(env,budget,60000);
    const checkProvider=async (status:string,stamp:string,predicate:string,parameters:string[])=>{
      const allow=async ()=>live() && (await db.prepare(`SELECT 1 AS ok ${authority} AND ${predicate}`)
        .bind(...pins,...parameters).first<{ok:number}>())?.ok===1 && live();
      const policy={kind:'continuous-expense',budget,oauthLease:oauth,authorizeRead:allow,authorizeOnceWithOAuthLease:true,exactRanges:true} as const;
      const tabs=[
        {sheetId:scope.notice_sheet_id,title:scope.notice_sheet_name,ledger:false},
        {sheetId:scope.daily_sheet_id,title:scope.daily_sheet_name,ledger:false},
        {sheetId:scope.raw_sheet_id,title:scope.raw_sheet_name,ledger:true},
        {sheetId:scope.detail_sheet_id,title:scope.detail_sheet_name,ledger:true},
      ] as const;
      const exactNotice=()=>stableNoticeStyleFingerprint(env,scope.origin_notice_identity,status,stamp,
        budget,true,scope.notice_sheet_id,allow,oauth,tabs);
      if (await exactNotice()!==scope.notice_style_digest) return false;
      const properties=await withProviderReadAuthority(env,policy,approved=>getSpreadsheetSheetProperties(env,approved));
      if (!tabs.every(({sheetId,title,ledger})=>properties.filter(sheet=>sheet.sheetId===sheetId || sheet.title===title).length===1 &&
        properties.some(sheet=>sheet.sheetId===sheetId && sheet.title===title &&
          (!ledger || sheet.columnCount===26 && sheet.rowCount>=2 && sheet.rowCount<=5000)))) return false;
      await verifyInstalledReportFormulas(env,properties,policy);
      return await exactNotice()===scope.notice_style_digest && live();
    };

    if (mode==='OBSERVE' && existing?.dispatch_token) {
      const proof=await hash(['MP348_RELEASE_B_RAW_PAUSE_OBSERVATION_V1',book,roundId,operationToken,leaseToken,readyDigest,
        grantDigest,externalFenceDigest,existing.attempt_token,existing.dispatch_token,existing.request_digest,
        scope.origin_notice_identity,scope.notice_style_digest,paused,existing.pause_stamp]);
      const readApplied=async()=>{
        if (!await lineage()) return false;
        const row=await db.prepare(`SELECT 1 AS ok ${authority} AND ${spentAttempt}
          AND EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_pause_results r WHERE r.round_id=p.round_id
            AND r.attempt_token=? AND r.dispatch_token=? AND r.observation_grant_digest=p.pause_grant_digest
            AND r.observation_digest=?)`).bind(...pins,existing.attempt_token,existing.dispatch_token,
            existing.attempt_token,existing.dispatch_token,proof).first<{ok:number}>();
        return row?.ok===1 && live();
      };
      if (JSON.stringify({requests:requestsFor(existing.pause_stamp)})!==existing.request_body ||
          await requestDigest(existing.request_body)!==existing.request_digest || !live()) return reconcile;
      if (await readApplied()) return recorded;
      const apply=db.prepare(`INSERT INTO serial_pilot_release_b_raw_pause_results
        (round_id,attempt_token,dispatch_token,observation_grant_digest,observation_digest,verified_at)
        SELECT p.round_id,?,?,p.pause_grant_digest,?,${now} ${authority} AND ${spentAttempt}`)
        .bind(existing.attempt_token,existing.dispatch_token,proof,...pins,existing.attempt_token,existing.dispatch_token);
      if (!await checkProvider(paused,existing.pause_stamp,spentAttempt,[existing.attempt_token,existing.dispatch_token])) return reconcile;
      oauth.tokenFor(env);
      if (!live()) return reconcile;
      try {
        if (production) await db.batch([db.prepare(requireLineage).bind(roundId),apply]);
        else await apply.run();
      } catch { /* Read back only this original result. */ }
      return await readApplied() ? recorded : reconcile;
    }

    const stamp=stableNoticeTimestamp();
    if (stamp===scope.ready_stamp || !live() || !budget.reserveMutation()) return reconcile;
    try {
      const requests=requestsFor(stamp);
      const body=JSON.stringify({requests});
      const bodyDigest=await requestDigest(body);
      const attempt=crypto.randomUUID(), dispatch=crypto.randomUUID();
      if (!live()) return reconcile;
      const prepare=db.prepare(`INSERT INTO serial_pilot_release_b_raw_pause_attempts
        (round_id,grant_digest,attempt_token,pause_stamp,request_body,request_digest,prepared_at)
        SELECT p.round_id,p.pause_grant_digest,?,?,?,?,${now} ${authority} AND ${noAttempt} RETURNING attempt_token`)
        .bind(attempt,stamp,body,bodyDigest,...pins);
      const prepared=production ? (await db.batch<{attempt_token:string}>([db.prepare(requireLineage).bind(roundId),prepare]))[1]?.results?.[0]
        : await prepare.first<{attempt_token:string}>();
      if (prepared?.attempt_token!==attempt || !live()) return reconcile;
      const spend=db.prepare(`INSERT INTO serial_pilot_release_b_raw_pause_spends
        (round_id,attempt_token,dispatch_token,request_digest,started_at)
        SELECT p.round_id,?,?,?,${now} ${authority} AND ${originalAttempt} RETURNING dispatch_token`)
        .bind(attempt,dispatch,bodyDigest,...pins,attempt,bodyDigest);
      await batchUpdateSpreadsheetWithReply(env,requests,async ()=>{
        if (!await checkProvider(scope.ready_status,scope.ready_stamp,originalAttempt,[attempt,bodyDigest])) {
          throw Error('RELEASE_B_RAW_PAUSE_PREIMAGE');
        }
        oauth.tokenFor(env);
        if (!live()) throw Error('RELEASE_B_RAW_PAUSE_DISPATCH_UNVERIFIED');
        const spent=production ? (await db.batch<{dispatch_token:string}>([db.prepare(requireLineage).bind(roundId),spend]))[1]?.results?.[0]
          : await spend.first<{dispatch_token:string}>();
        if (spent?.dispatch_token!==dispatch || !await lineage()) throw Error('RELEASE_B_RAW_PAUSE_DISPATCH_UNVERIFIED');
        const current=await db.prepare(`SELECT 1 AS ok ${authority} AND ${originalAttempt}
          AND EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_pause_spends s
            WHERE s.round_id=p.round_id AND s.attempt_token=? AND s.dispatch_token=? AND s.request_digest=?)`)
          .bind(...pins,attempt,bodyDigest,attempt,dispatch,bodyDigest).first<{ok:number}>();
        if (current?.ok!==1||!live()) throw Error('RELEASE_B_RAW_PAUSE_DISPATCH_UNVERIFIED');
      },budget,oauth);
      return reconcile;
    } finally {
      budget.releaseMutation();
    }
  } catch {
    return reconcile;
  }
}
