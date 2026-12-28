import { isPilotJobId, pilotUuid } from '../admin/serial-pilot-identity';
import { sha256Hex } from '../shared/ids';
import type { Env, SheetsSyncJob } from '../types';
import { withProviderReadAuthority } from './approved-sheet-read';
import { batchUpdateSpreadsheetWithReply, getSpreadsheetSheetProperties } from './client';
import { assertContinuousDailyActivated } from './continuous-daily-route';
import { verifyInstalledReportFormulas } from './continuous-report-health';
import { createGoogleOAuthLease } from './google-auth';
import { InvocationBindingBudget } from './invocation-binding-budget';
import { captureReleaseBAdoptionProfile } from './release-b-adoption';
import { protectedBDailySpend } from './release-b-daily-proof';
import { releaseBDetailPlanDigest } from './release-b-detail-admission';
import { bindReleaseBLeaseScope } from './release-b-queue';
import { ReviewRequestBudget } from './review-request-budget';
import { stableNoticeCompareAndSwapRequests, stableNoticeStyleFingerprint, stableNoticeTimestamp } from './stable-edit-notice';
import { planStableExpenseProjections } from './stable-expense-projection-plan';
import { readReleaseBDetailPauseSource } from './stable-expense-source';

type PauseEnv = Env & { ISSUE348_ROUND_B_DETAIL_PAUSE_ENABLED?: string };
type Mode = 'DISPATCH' | 'OBSERVE';
type Selection = {
  roundId:string; fingerprint:string; jobId:string; readyDigest:string; planDigest:string;
  operationToken:string; leaseToken:string; grantDigest:string; externalFenceDigest:string;
};
type Scope = {
  stage_index:number; item_id:string; plan_json:string; plan_ready_digest:string; source_revision:number; source_digest:string;
  ready_status:string; ready_stamp:string; origin_notice_identity:string; notice_style_digest:string;
  notice_sheet_id:number; notice_sheet_name:string; daily_sheet_id:number; daily_sheet_name:string;
  raw_sheet_id:number; raw_sheet_name:string; detail_sheet_id:number; detail_sheet_name:string; raw_rows:number;
  observer_attempt_token:string|null; posting_month:string; lease_until:string;
};
type Attempt = {attempt_token:string; pause_stamp:string; request_body:string; request_digest:string; dispatch_token:string|null};
type History = {stageIndex:number;itemId:string;receiptDigest:string};

const paused='พักแก้ไฟล์';
const reconcile={outcome:'RECONCILE'} as const;
const digest=/^[a-f0-9]{64}$/;
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const integrity='EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_pause_integrity)';
const authority=`FROM serial_pilot_release_b_detail_pause_authority p
  WHERE p.spreadsheet_id=? AND p.pause_worker=? AND p.pause_reader=? AND p.expense_id=? AND p.trace_id=?
  AND p.notice_sheet_name=? AND p.daily_sheet_id=? AND p.daily_sheet_name=? AND p.raw_sheet_id=? AND p.raw_sheet_name=?
  AND p.detail_sheet_id=? AND p.detail_sheet_name=? AND p.round_id=? AND p.incident_fingerprint=? AND p.job_id=?
  AND p.predecessor_ready_digest=? AND p.plan_digest=? AND p.operation_token=? AND p.lease_token=?
  AND p.pause_grant_digest=? AND p.pause_fence=? AND p.mode=? AND ${integrity}`;
const witnessed=`AND p.stage_index=? AND p.item_id=? AND p.source_revision=? AND p.source_digest=? AND p.plan_json=?`;
const noAttempt='NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_pause_attempts a WHERE a.operation_token=p.operation_token)';
const originalAttempt=`EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_pause_attempts a
  WHERE a.operation_token=p.operation_token AND a.round_id=p.round_id AND a.stage_index=p.stage_index
    AND a.grant_digest=p.pause_grant_digest AND a.attempt_token=? AND a.request_digest=?)`;
const spent=`EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_pause_spends s
  WHERE s.operation_token=p.operation_token AND s.attempt_token=? AND s.dispatch_token=? AND s.request_digest=?)`;
const hash=(values:readonly unknown[])=>sha256Hex(new TextEncoder().encode(JSON.stringify(values)).buffer);
const protectedLineage=`EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_dispatches b
  WHERE b.round_id=? AND ${protectedBDailySpend})`;
const requireLineage=`SELECT CASE WHEN ${protectedLineage} THEN 1 ELSE json_extract('invalid-json','$') END AS ok`;

async function hasProtectedLineage(db:D1Database,roundId:string) {
  return (await db.prepare(`SELECT 1 AS ok WHERE ${protectedLineage}`).bind(roundId).first<{ok:number}>())?.ok===1;
}

function selectionKey(selection:Selection) {
  const {roundId,fingerprint,jobId,readyDigest,planDigest,operationToken,leaseToken,grantDigest,externalFenceDigest}=selection;
  if (![roundId,operationToken,leaseToken].every(value=>pilotUuid.test(value))||!isPilotJobId(jobId,false)||
      ![fingerprint,readyDigest,planDigest,grantDigest,externalFenceDigest].every(value=>digest.test(value))) return null;
  return [roundId,fingerprint,jobId,readyDigest,planDigest,operationToken,leaseToken,grantDigest,externalFenceDigest] as const;
}

export function releaseBDetailPauseReaderDigest(email:string) {
  return hash(['MP348_RELEASE_B_DETAIL_PAUSE_READER_V1',email]);
}

/** Read the original paired-notice receipt after a Worker or grant changes. */
export async function readReleaseBDetailPause(env:Env,selection:Selection) {
  const key=selectionKey(selection),{DB:db,GOOGLE_SPREADSHEET_ID:book}=env;
  if (!key||!book) return reconcile;
  try {
    const row=await db.prepare(`SELECT result.stage_index AS stageIndex,result.item_id AS itemId,result.observation_digest AS receiptDigest
      FROM serial_pilot_release_b_detail_pause_lineage p
      JOIN serial_pilot_release_b_detail_pause_results result ON result.operation_token=p.operation_token
        AND result.round_id=p.round_id AND result.stage_index=p.stage_index AND result.item_id=p.item_id
        AND result.lease_token=p.lease_token AND result.plan_digest=p.plan_digest
      JOIN serial_pilot_release_b_detail_pause_attempts a ON a.operation_token=p.operation_token
        AND a.round_id=p.round_id AND a.stage_index=p.stage_index AND a.attempt_token=result.attempt_token
      JOIN serial_pilot_release_b_detail_pause_spends s ON s.operation_token=p.operation_token AND s.attempt_token=a.attempt_token
        AND s.dispatch_token=result.dispatch_token AND s.request_digest=a.request_digest AND s.started_at>=a.prepared_at
      JOIN serial_pilot_release_b_detail_pause_grants original ON original.grant_digest=a.grant_digest AND original.mode='DISPATCH'
        AND original.round_id=p.round_id AND original.stage_index=p.stage_index AND original.operation_token=p.operation_token
        AND original.lease_token=p.lease_token AND original.plan_digest=p.plan_digest AND original.owner_grant_digest=p.owner_grant_digest
        AND original.approved_at<=a.prepared_at AND s.started_at<original.expires_at
        AND (original.revoked_at IS NULL OR s.started_at<=original.revoked_at)
      JOIN serial_pilot_release_b_detail_pause_grants observer ON observer.grant_digest=result.observation_grant_digest
        AND observer.mode='OBSERVE' AND observer.observer_attempt_token=a.attempt_token AND observer.round_id=p.round_id
        AND observer.stage_index=p.stage_index AND observer.operation_token=p.operation_token AND observer.lease_token=p.lease_token
        AND observer.plan_digest=p.plan_digest AND observer.owner_grant_digest=p.owner_grant_digest
        AND s.started_at<=observer.approved_at AND observer.approved_at<=result.verified_at AND result.verified_at<observer.expires_at
        AND (observer.revoked_at IS NULL OR result.verified_at<=observer.revoked_at)
      JOIN serial_pilot_release_b_detail_pause_grants requested ON requested.grant_digest IN (original.grant_digest,observer.grant_digest)
      WHERE p.spreadsheet_id=? AND p.round_id=? AND p.incident_fingerprint=? AND p.job_id=? AND p.predecessor_ready_digest=?
        AND p.plan_digest=? AND p.operation_token=? AND p.lease_token=? AND requested.grant_digest=? AND requested.external_fence_digest=?
        AND ${integrity}`).bind(book,...key).first<History>();
    const production=env.APP_ENV==='production'||env.RUNTIME_MODE==='production';
    return row&&digest.test(row.receiptDigest)&&(!production||await hasProtectedLineage(db,key[0]))&&
      env.DB===db&&env.GOOGLE_SPREADSHEET_ID===book
      ? {outcome:'PAUSE_HISTORY',stage:'DETAIL',...row} as const : reconcile;
  } catch {
    return reconcile;
  }
}

/** Dormant paired notice only. The physical writer fence spans the reads and
 * conditional POST. The item ordinal is derived from the retained operation.
 */
export async function transitionReleaseBDetailPause(env:PauseEnv,job:SheetsSyncJob,selection:Selection,mode:Mode) {
  try {
    const key=selectionKey(selection),version=env.CF_VERSION_METADATA?.id,email=env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
    if (!key||!version||!pilotUuid.test(version)||!email||!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(email)||
        job.kind!=='SHEETS_SYNC'||(mode!=='DISPATCH'&&mode!=='OBSERVE')) return reconcile;
    const [roundId,,,readyDigest,planDigest,operationToken,leaseToken,grantDigest,externalFenceDigest]=key;
    const profile=captureReleaseBAdoptionProfile(env);
    if (!profile||env.ISSUE348_ROUND_B_DETAIL_PAUSE_ENABLED!=='true') return reconcile;
    const bound=await bindReleaseBLeaseScope(env,job);
    if (!bound) return reconcile;
    const stable=()=>bound.stable()&&profile()&&env.ISSUE348_ROUND_B_DETAIL_PAUSE_ENABLED==='true';
    const [,worker,,entity,trace,...tabs]=bound.args;
    const sheets={...env,DB:new InvocationBindingBudget({d1:50,queue:1}).wrapD1(bound.db)};
    const {DB:db,GOOGLE_SPREADSHEET_ID:book}=sheets;
    const reader=await releaseBDetailPauseReaderDigest(email);
    const pins=[book,worker,reader,entity,trace,...tabs,...key,mode];
    const scope=await db.prepare(`SELECT p.* ${authority}`).bind(...pins).first<Scope>();
    if (!scope||!stable()||!await assertContinuousDailyActivated(sheets)||!stable()) return reconcile;
    const production=env.APP_ENV==='production'||env.RUNTIME_MODE==='production';
    const grant=await db.prepare(`SELECT expires_at FROM serial_pilot_release_b_detail_pause_grants
      WHERE grant_digest=? AND revoked_at IS NULL AND expires_at>${now}`)
      .bind(grantDigest).first<{expires_at:string}>();
    if (!grant) return reconcile;
    // OBSERVE may finish an exact spent request after lease expiry. Only DISPATCH can write Sheets.
    const grantEnd=Date.parse(grant.expires_at);
    const deadline=mode==='DISPATCH'?Math.min(grantEnd,Date.parse(scope.lease_until)):grantEnd;
    const active=()=>{
      const clock=Date.now();
      return stable()&&clock<deadline&&new Date(clock+7*60*60*1000).toISOString().slice(0,7)===scope.posting_month;
    };
    const lineage=async()=>active()&&(!production||await hasProtectedLineage(db,roundId))&&active();
    if (!await lineage()) return reconcile;
    const exact=[...pins,scope.stage_index,scope.item_id,scope.source_revision,scope.source_digest,scope.plan_json];
    const live=`${authority} ${witnessed}`;
    const readSource=()=>readReleaseBDetailPauseSource(sheets,job,operationToken,
      {roundId,grantDigest,planDigest,worker:version,reader,externalFenceDigest});
    const source=await readSource();
    if (!source||source.revision!==scope.source_revision||source.digest!==scope.source_digest||!active()) return reconcile;
    const ordered=planStableExpenseProjections(source).details.map(item=>item.itemId);
    if (JSON.stringify(ordered)!==scope.plan_json||ordered[scope.stage_index-1]!==scope.item_id||
        await releaseBDetailPlanDigest(book,roundId,scope.plan_ready_digest,source.revision,source.digest,ordered)!==planDigest||!active()) return reconcile;
    const existing=await db.prepare(`SELECT a.attempt_token,a.pause_stamp,a.request_body,a.request_digest,s.dispatch_token
      FROM serial_pilot_release_b_detail_pause_attempts a LEFT JOIN serial_pilot_release_b_detail_pause_spends s
      ON s.operation_token=a.operation_token AND s.attempt_token=a.attempt_token AND s.request_digest=a.request_digest
      WHERE a.operation_token=? AND a.round_id=? AND a.stage_index=?`).bind(operationToken,roundId,scope.stage_index).first<Attempt>();
    if (!active()||(mode==='DISPATCH'?existing!==null:
      !existing?.dispatch_token||existing.attempt_token!==scope.observer_attempt_token)) return reconcile;

    const requestsFor=(stamp:string)=>stableNoticeCompareAndSwapRequests(scope.notice_sheet_id,
      [scope.ready_status,scope.ready_stamp],[paused,stamp]);
    const hashRequest=(body:string)=>hash(['MP348_RELEASE_B_DETAIL_PAUSE_POST_V1',book,roundId,operationToken,leaseToken,
      planDigest,readyDigest,scope.stage_index,scope.item_id,':batchUpdate',body]);
    const budget=new ReviewRequestBudget(16,'invocation');
    const checkProvider=async(status:string,stamp:string,predicate:string,parameters:string[],oauth:Awaited<ReturnType<typeof createGoogleOAuthLease>>)=>{
      const allow=async()=>active()&&(await db.prepare(`SELECT 1 AS ok ${live} AND ${predicate}`)
        .bind(...exact,...parameters).first<{ok:number}>())?.ok===1&&active();
      const policy={kind:'continuous-expense',budget,oauthLease:oauth,authorizeRead:allow,authorizeOnceWithOAuthLease:true,exactRanges:true} as const;
      const physical=[
        {sheetId:scope.notice_sheet_id,title:scope.notice_sheet_name},
        {sheetId:scope.daily_sheet_id,title:scope.daily_sheet_name},
        {sheetId:scope.raw_sheet_id,title:scope.raw_sheet_name,ledger:true,rows:scope.raw_rows},
        {sheetId:scope.detail_sheet_id,title:scope.detail_sheet_name,ledger:true},
      ] as const;
      const notice=()=>stableNoticeStyleFingerprint(sheets,scope.origin_notice_identity,status,stamp,
        budget,true,scope.notice_sheet_id,allow,oauth,physical);
      if (await notice()!==scope.notice_style_digest) return false;
      const properties=await withProviderReadAuthority(sheets,policy,approved=>getSpreadsheetSheetProperties(sheets,approved));
      if (!physical.every(({sheetId,title})=>properties.filter(p=>p.sheetId===sheetId||p.title===title).length===1 &&
          properties.some(p=>p.sheetId===sheetId&&p.title===title))) return false;
      await verifyInstalledReportFormulas(sheets,properties,policy);
      const latest=await readSource();
      if (!latest||latest.revision!==source.revision||latest.digest!==source.digest||latest.fingerprint!==source.fingerprint||!active()) return false;
      return await notice()===scope.notice_style_digest&&active();
    };

    if (mode==='OBSERVE'&&existing?.dispatch_token) {
      const observation=await hash(['MP348_RELEASE_B_DETAIL_PAUSE_OBSERVATION_V1',book,roundId,operationToken,leaseToken,
        planDigest,readyDigest,scope.stage_index,scope.item_id,grantDigest,externalFenceDigest,existing.attempt_token,existing.dispatch_token,
        existing.request_digest,scope.origin_notice_identity,scope.notice_style_digest,paused,existing.pause_stamp]);
      const witness=[existing.attempt_token,existing.dispatch_token,existing.request_digest];
      const readApplied=async()=>{
        if (!await lineage()) return false;
        const row=await db.prepare(`SELECT 1 AS ok ${live} AND p.observer_attempt_token=? AND ${spent}
          AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_pause_results r WHERE r.operation_token=p.operation_token
            AND r.round_id=p.round_id AND r.stage_index=p.stage_index AND r.item_id=p.item_id AND r.lease_token=p.lease_token
            AND r.plan_digest=p.plan_digest AND r.attempt_token=? AND r.dispatch_token=?
            AND r.observation_grant_digest=p.pause_grant_digest AND r.observation_digest=?)`)
          .bind(...exact,existing.attempt_token,...witness,existing.attempt_token,existing.dispatch_token,observation).first<{ok:number}>();
        return row?.ok===1&&active();
      };
      if (JSON.stringify({requests:requestsFor(existing.pause_stamp)})!==existing.request_body||
          await hashRequest(existing.request_body)!==existing.request_digest||!active()) return reconcile;
      const recorded={outcome:'PAUSE_RECORDED',stage:'DETAIL',stageIndex:scope.stage_index,itemId:scope.item_id} as const;
      if (await readApplied()) return recorded;
      const oauth=await createGoogleOAuthLease(sheets,budget,60000);
      const apply=db.prepare(`INSERT INTO serial_pilot_release_b_detail_pause_results
        (operation_token,round_id,stage_index,item_id,lease_token,plan_digest,attempt_token,dispatch_token,observation_grant_digest,observation_digest,verified_at)
        SELECT p.operation_token,p.round_id,p.stage_index,p.item_id,p.lease_token,p.plan_digest,?,?,p.pause_grant_digest,?,${now}
        ${live} AND p.observer_attempt_token=? AND ${spent}`)
        .bind(existing.attempt_token,existing.dispatch_token,observation,...exact,existing.attempt_token,...witness);
      if (!await checkProvider(paused,existing.pause_stamp,`p.observer_attempt_token=? AND ${spent}`,
          [existing.attempt_token,...witness],oauth)) return reconcile;
      oauth.tokenFor(sheets);
      if (!active()) return reconcile;
      try {
        if (production) await db.batch([db.prepare(requireLineage).bind(roundId),apply]);
        else await apply.run();
      } catch { /* Read back only the exact original result. */ }
      return await readApplied()?recorded:reconcile;
    }

    const oauth=await createGoogleOAuthLease(sheets,budget,60000);
    const stamp=stableNoticeTimestamp();
    if (stamp===scope.ready_stamp||!active()||!budget.reserveMutation()) return reconcile;
    try {
      const requests=requestsFor(stamp),body=JSON.stringify({requests}),bodyDigest=await hashRequest(body);
      const attempt=crypto.randomUUID(),dispatch=crypto.randomUUID();
      if (!active()) return reconcile;
      const prepare=db.prepare(`INSERT INTO serial_pilot_release_b_detail_pause_attempts
        (operation_token,round_id,stage_index,grant_digest,attempt_token,pause_stamp,request_body,request_digest,prepared_at)
        SELECT p.operation_token,p.round_id,p.stage_index,p.pause_grant_digest,?,?,?,?,${now} ${live} AND ${noAttempt} RETURNING attempt_token`)
        .bind(attempt,stamp,body,bodyDigest,...exact);
      // Keep the predecessor check in the same transaction as the 0088 write without deepening its trigger expression.
      const prepared=production ? (await db.batch<{attempt_token:string}>([db.prepare(requireLineage).bind(roundId),prepare]))[1]?.results?.[0]
        : await prepare.first<{attempt_token:string}>();
      if (prepared?.attempt_token!==attempt||!active()) return reconcile;
      const spend=db.prepare(`INSERT INTO serial_pilot_release_b_detail_pause_spends
        (operation_token,attempt_token,dispatch_token,request_digest,started_at)
        SELECT p.operation_token,?,?,?,${now} ${live} AND ${originalAttempt} RETURNING dispatch_token`)
        .bind(attempt,dispatch,bodyDigest,...exact,attempt,bodyDigest);
      await batchUpdateSpreadsheetWithReply(sheets,requests,async()=>{
        if (!await checkProvider(scope.ready_status,scope.ready_stamp,originalAttempt,[attempt,bodyDigest],oauth)) {
          throw Error('RELEASE_B_DETAIL_PAUSE_PREIMAGE');
        }
        oauth.tokenFor(sheets);
        if (!active()) throw Error('RELEASE_B_DETAIL_PAUSE_DISPATCH_UNVERIFIED');
        const spentGrant=production ? (await db.batch<{dispatch_token:string}>([db.prepare(requireLineage).bind(roundId),spend]))[1]?.results?.[0]
          : await spend.first<{dispatch_token:string}>();
        if (spentGrant?.dispatch_token!==dispatch||!await lineage()) throw Error('RELEASE_B_DETAIL_PAUSE_DISPATCH_UNVERIFIED');
        const current=await db.prepare(`SELECT 1 AS ok ${live} AND ${originalAttempt} AND ${spent}`)
          .bind(...exact,attempt,bodyDigest,attempt,dispatch,bodyDigest).first<{ok:number}>();
        if (current?.ok!==1||!active()) throw Error('RELEASE_B_DETAIL_PAUSE_DISPATCH_UNVERIFIED');
        oauth.tokenFor(sheets);
      },budget,oauth);
      return reconcile;
    } finally {
      budget.releaseMutation();
    }
  } catch {
    return reconcile;
  }
}
