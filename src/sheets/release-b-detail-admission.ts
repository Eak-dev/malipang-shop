import { isPilotJobId, pilotUuid } from '../admin/serial-pilot-identity';
import { sha256Hex } from '../shared/ids';
import type { Env, SheetsSyncJob } from '../types';
import { withProviderReadAuthority } from './approved-sheet-read';
import { getSpreadsheetSheetProperties } from './client';
import { assertContinuousDailyActivated } from './continuous-daily-route';
import { verifyInstalledReportFormulas } from './continuous-report-health';
import { createGoogleOAuthLease } from './google-auth';
import { InvocationBindingBudget } from './invocation-binding-budget';
import { captureReleaseBAdoptionProfile } from './release-b-adoption';
import { hasProtectedBDailySpend } from './release-b-daily-proof';
import { bindReleaseBLeaseScope } from './release-b-queue';
import { ReviewRequestBudget } from './review-request-budget';
import { stableNoticeStyleFingerprint } from './stable-edit-notice';
import { planStableExpenseProjections } from './stable-expense-projection-plan';
import { readReleaseBDetailAdmissionSource } from './stable-expense-source';

type DetailEnv = Env & { ISSUE348_ROUND_B_DETAIL_ADMISSION_ENABLED?: string };
type Selection = { roundId:string; fingerprint:string; jobId:string; readyDigest:string; grantDigest:string; externalFenceDigest:string };
type Scope = {
  source_revision:number; source_digest:string; raw_operation_token:string; origin_notice_identity:string; notice_style_digest:string;
  detail_ready_status:string; detail_ready_stamp:string; notice_sheet_id:number; notice_sheet_name:string;
  daily_sheet_id:number; daily_sheet_name:string; raw_sheet_id:number; raw_sheet_name:string; detail_sheet_id:number; detail_sheet_name:string;
  ledger_before_rows:number; ledger_write_mode:'APPEND'|'REPLACE';
};
type History = {nextStage:'DETAIL'|'FINAL'; itemCount:number; itemId:string|null; planDigest:string};
type HistoryRow = History & {planJson:string; sourceRevision:number; sourceDigest:string};
type Current = {next_stage:'DETAIL'|'FINAL'; first_item_id:string|null; detail_operation_token:string|null; detail_lease_token:string|null};

const unverified={outcome:'UNVERIFIED'} as const;
const digest=/^[a-f0-9]{64}$/;
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const integrity='EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admission_integrity)';
const authority=`FROM serial_pilot_release_b_detail_admission_authority p
  WHERE p.spreadsheet_id=? AND p.detail_worker=? AND p.detail_reader=? AND p.expense_id=? AND p.trace_id=?
  AND p.notice_sheet_name=? AND p.daily_sheet_id=? AND p.daily_sheet_name=? AND p.raw_sheet_id=? AND p.raw_sheet_name=?
  AND p.detail_sheet_id=? AND p.detail_sheet_name=? AND p.round_id=? AND p.incident_fingerprint=? AND p.job_id=?
  AND p.detail_ready_digest=? AND p.detail_grant_digest=? AND p.detail_fence=? AND ${integrity}
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admissions r WHERE r.round_id=p.round_id)`;
const observed=`AND p.source_revision=? AND p.source_digest=? AND p.detail_ready_status=? AND p.detail_ready_stamp=?
  AND p.origin_notice_identity=? AND p.notice_style_digest=?`;
const historicalKey=`p.spreadsheet_id=? AND p.round_id=? AND p.incident_fingerprint=? AND p.job_id=? AND p.detail_ready_digest=?
  AND p.detail_admission_grant_digest=? AND p.detail_fence=? AND ${integrity}`;
const hash=(values:readonly unknown[])=>sha256Hex(new TextEncoder().encode(JSON.stringify(values)).buffer);

function selectionKey(selection:Selection) {
  const {roundId,fingerprint,jobId,readyDigest,grantDigest,externalFenceDigest}=selection;
  if (!pilotUuid.test(roundId)||!isPilotJobId(jobId,false)||
      ![fingerprint,readyDigest,grantDigest,externalFenceDigest].every(value=>digest.test(value))) return null;
  return [roundId,fingerprint,jobId,readyDigest,grantDigest,externalFenceDigest] as const;
}

export function releaseBDetailAdmissionReaderDigest(email:string) {
  return hash(['MP348_RELEASE_B_DETAIL_ADMISSION_READER_V1',email]);
}

export function releaseBDetailPlanDigest(book:string,roundId:string,readyDigest:string,sourceRevision:number,
  sourceDigest:string,ordered:readonly string[]) {
  return hash(['MP348_RELEASE_B_DETAIL_PLAN_V1',book,roundId,readyDigest,sourceRevision,sourceDigest,ordered]);
}

/** Historical plan metadata carries no permission to take over the lease. */
export async function readReleaseBDetailAdmission(env:Env,selection:Selection) {
  const key=selectionKey(selection),{DB:db,GOOGLE_SPREADSHEET_ID:book}=env;
  if (!key||!book) return unverified;
  try {
    if ((env.APP_ENV==='production'||env.RUNTIME_MODE==='production')&&!await hasProtectedBDailySpend(db,key[0])) return unverified;
    const row=await db.prepare(`SELECT p.next_stage AS nextStage,p.item_count AS itemCount,p.first_item_id AS itemId,
      p.plan_digest AS planDigest,p.plan_json AS planJson,p.source_revision AS sourceRevision,p.source_digest AS sourceDigest
      FROM serial_pilot_release_b_detail_admission_intents p WHERE ${historicalKey}`).bind(book,...key).first<HistoryRow>();
    if (!row||!Number.isSafeInteger(row.sourceRevision)||row.sourceRevision<0||!digest.test(row.sourceDigest)) return unverified;
    const {nextStage,itemCount,itemId,planDigest,planJson,sourceRevision,sourceDigest}=row;
    const ordered:unknown=JSON.parse(planJson);
    if (!Array.isArray(ordered)||ordered.length!==itemCount||ordered.length>500||
        !ordered.every(value=>typeof value==='string'&&/^item_[A-Za-z0-9_-]{1,128}$/.test(value))||
        new Set(ordered).size!==itemCount||JSON.stringify(ordered)!==planJson||
        (ordered[0]??null)!==itemId||nextStage!==(itemCount===0?'FINAL':'DETAIL')||
        await releaseBDetailPlanDigest(book,key[0],key[3],sourceRevision,sourceDigest,ordered)!==planDigest||
        env.DB!==db||env.GOOGLE_SPREADSHEET_ID!==book) return unverified;
    return {outcome:'ADMISSION_RECORDED',nextStage,itemCount,itemId,planDigest} as const;
  } catch {
    return unverified;
  }
}

/** Dormant read-only Sheets admission for the first DETAIL, or the empty FINAL cursor. */
export async function admitReleaseBDetail(env:DetailEnv,job:SheetsSyncJob,selection:Selection) {
  try {
    const key=selectionKey(selection),email=env.GOOGLE_SERVICE_ACCOUNT_EMAIL,version=env.CF_VERSION_METADATA?.id;
    if (!key||!version||!pilotUuid.test(version)||!email||!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(email)||
        job.kind!=='SHEETS_SYNC') return unverified;
    const profile=captureReleaseBAdoptionProfile(env);
    if (!profile||env.ISSUE348_ROUND_B_DETAIL_ADMISSION_ENABLED!=='true') return unverified;
    const bound=await bindReleaseBLeaseScope(env,job);
    if (!bound) return unverified;
    const stable=()=>bound.stable()&&profile()&&env.ISSUE348_ROUND_B_DETAIL_ADMISSION_ENABLED==='true';
    const [,worker,,entity,trace,...cutover]=bound.args;
    const sheets={...env,DB:new InvocationBindingBudget({d1:50,queue:1}).wrapD1(bound.db)};
    const {DB:db,GOOGLE_SPREADSHEET_ID:book}=sheets;
    const [roundId,,,readyDigest,grantDigest,externalFenceDigest]=key;
    if ((env.APP_ENV==='production'||env.RUNTIME_MODE==='production')&&!await hasProtectedBDailySpend(db,roundId)) return unverified;
    const reader=await releaseBDetailAdmissionReaderDigest(email);
    const pins=[book,worker,reader,entity,trace,...cutover,...key];
    const scope=await db.prepare(`SELECT p.* ${authority}`).bind(...pins).first<Scope>();
    if (!scope||!stable()||!await assertContinuousDailyActivated(sheets)||!stable()) return unverified;
    const witnessed=[...pins,scope.source_revision,scope.source_digest,scope.detail_ready_status,
      scope.detail_ready_stamp,scope.origin_notice_identity,scope.notice_style_digest];
    const readSource=()=>readReleaseBDetailAdmissionSource(sheets,job,scope.raw_operation_token,
      {roundId,grantDigest,readyDigest,worker:version,reader,externalFenceDigest});
    const source=await readSource();
    if (!source||source.revision!==scope.source_revision||source.digest!==scope.source_digest||!stable()) return unverified;
    const ordered=planStableExpenseProjections(source).details.map(item=>item.itemId);
    const plan=JSON.stringify(ordered),planDigest=await releaseBDetailPlanDigest(book,roundId,readyDigest,source.revision,source.digest,ordered);
    const allow=async()=>stable()&&(await db.prepare(`SELECT 1 AS ok ${authority} ${observed}`)
      .bind(...witnessed).first<{ok:number}>())?.ok===1&&stable();
    if (!await allow()) return unverified;

    const budget=new ReviewRequestBudget(16,'invocation'),oauth=await createGoogleOAuthLease(sheets,budget,60000);
    const policy={kind:'continuous-expense',budget,oauthLease:oauth,authorizeRead:allow,authorizeOnceWithOAuthLease:true,exactRanges:true} as const;
    const physical=[
      {sheetId:scope.notice_sheet_id,title:scope.notice_sheet_name},
      {sheetId:scope.daily_sheet_id,title:scope.daily_sheet_name},
      {sheetId:scope.raw_sheet_id,title:scope.raw_sheet_name,ledger:true,rows:scope.ledger_before_rows+(scope.ledger_write_mode==='APPEND'?1:0)},
      {sheetId:scope.detail_sheet_id,title:scope.detail_sheet_name,ledger:true},
    ] as const;
    const ready=()=>stableNoticeStyleFingerprint(sheets,scope.origin_notice_identity,scope.detail_ready_status,scope.detail_ready_stamp,
      budget,true,scope.notice_sheet_id,allow,oauth,physical);
    if (await ready()!==scope.notice_style_digest) return unverified;
    const properties=await withProviderReadAuthority(sheets,policy,approved=>getSpreadsheetSheetProperties(sheets,approved));
    if (!physical.every(({sheetId,title})=>properties.filter(p=>p.sheetId===sheetId||p.title===title).length===1 &&
        properties.some(p=>p.sheetId===sheetId&&p.title===title))) return unverified;
    await verifyInstalledReportFormulas(sheets,properties,policy);
    const latest=await readSource();
    if (!latest||latest.digest!==source.digest||latest.fingerprint!==source.fingerprint||latest.revision!==source.revision||!stable()) return unverified;

    const hasItems=ordered.length>0;
    const token=crypto.randomUUID(),operation=hasItems?crypto.randomUUID():null,lease=hasItems?crypto.randomUUID():null;
    const pacing=hasItems?Number(env.STABLE_SHEETS_READ_BUDGET_PER_MINUTE??55):null;
    const apply=db.prepare(`INSERT INTO serial_pilot_release_b_detail_admissions
      (round_id,grant_digest,ready_digest,admission_token,plan_json,plan_digest,operation_token,lease_token,pacing_limit,admitted_at,lease_until)
      SELECT p.round_id,p.detail_grant_digest,p.detail_ready_digest,?,?,?,?,?,?,${now},
        CASE WHEN ? IS NOT NULL THEN strftime('%Y-%m-%dT%H:%M:%fZ','now','+15 minutes') END
      ${authority} ${observed}`).bind(token,plan,planDigest,operation,lease,pacing,lease,...witnessed);
    if (await ready()!==scope.notice_style_digest||!stable()) return unverified;
    oauth.tokenFor(sheets);
    if (!stable()) return unverified;
    try { await apply.run(); } catch { /* Only this invocation's exact applied receipt resolves the reply. */ }

    const saved=await db.prepare(`SELECT p.next_stage,p.first_item_id,p.detail_operation_token,p.detail_lease_token
      FROM serial_pilot_release_b_detail_admission_intents p JOIN serial_pilot_release_b_detail_admission_grants g
        ON g.grant_digest=p.detail_admission_grant_digest AND g.round_id=p.round_id
      WHERE ${historicalKey} AND p.detail_admission_token=? AND p.plan_digest=? AND p.plan_json=?
        AND p.source_revision=? AND p.source_digest=?
        AND g.worker_version=? AND g.reader_digest=? AND g.revoked_at IS NULL AND g.expires_at>${now}
        AND p.posting_month=strftime('%Y-%m','now','+7 hours')
        AND EXISTS(SELECT 1 FROM stable_source_revision rev WHERE rev.singleton=1 AND rev.revision=p.source_revision)
        AND EXISTS(SELECT 1 FROM serial_pilot_rounds r JOIN serial_pilot_release_round_scopes s USING(round_id)
          WHERE r.round_id=p.round_id AND r.state='OPEN' AND s.spreadsheet_id=p.spreadsheet_id
            AND s.fingerprint=p.incident_fingerprint AND s.source_revision=p.source_revision)
        AND EXISTS(SELECT 1 FROM continuous_daily_cutovers c WHERE c.spreadsheet_id=p.spreadsheet_id AND c.state='ACTIVE'
          AND c.legacy_sheet_id=p.notice_sheet_id AND c.legacy_sheet_name=p.notice_sheet_name
          AND c.continuous_sheet_id=p.daily_sheet_id AND c.continuous_sheet_name=p.daily_sheet_name
          AND c.raw_sheet_id=p.raw_sheet_id AND c.raw_sheet_name=p.raw_sheet_name
          AND c.detail_sheet_id=p.detail_sheet_id AND c.detail_sheet_name=p.detail_sheet_name)
        AND ((p.next_stage='FINAL' AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admission_scope old
          WHERE old.round_id=p.round_id AND old.raw_operation_token=p.raw_operation_token AND old.raw_lease_token=p.raw_lease_token))
        OR (p.next_stage='DETAIL' AND p.detail_operation_token=? AND p.detail_lease_token=? AND p.detail_lease_until>${now}
          AND EXISTS(SELECT 1 FROM sync_jobs j WHERE j.job_id=p.job_id AND j.entity_type='EXPENSE' AND j.entity_key=p.expense_id
            AND j.entity_version=p.source_version AND j.trace_id=p.trace_id AND j.status='PROCESSING' AND j.attempt_count=3
            AND j.last_error IS NULL AND j.next_attempt_at IS NULL AND j.lease_token=p.detail_lease_token
            AND j.lease_until=p.detail_lease_until AND j.updated_at=p.detail_admitted_at)
          AND EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.spreadsheet_id=p.spreadsheet_id
            AND c.operation_token=p.detail_operation_token AND c.state='HELD' AND c.phase='SERIAL_PILOT_ADOPTED'
            AND c.review_reason IS NULL AND c.notice_stamp IS NULL AND c.notice_identity IS NULL AND c.updated_at=p.detail_admitted_at)
          AND EXISTS(SELECT 1 FROM stable_sheet_pacing c WHERE c.spreadsheet_id=p.spreadsheet_id
            AND c.last_admission_ms=CAST(round(unixepoch(p.detail_admitted_at,'subsec')*1000) AS INTEGER)
            AND c.window_minute=CAST(unixepoch(p.detail_admitted_at)/60 AS INTEGER) AND c.reserved_units BETWEEN 52 AND p.detail_pacing_limit)
          AND EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.epoch_id AND o.operation_token=p.raw_operation_token
            AND o.state='VERIFIED' AND o.admitted_at=p.raw_admitted_at AND o.verified_at=p.detail_admitted_at)
          AND EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.epoch_id AND o.operation_token=p.detail_operation_token
            AND o.state='ADMITTED' AND o.admitted_at=p.detail_admitted_at AND o.verified_at IS NULL)))`)
      .bind(book,...key,token,planDigest,plan,source.revision,source.digest,version,reader,operation,lease).first<Current>();
    if (!saved||!stable()) return unverified;
    if (saved.next_stage==='FINAL'&&!hasItems) return {outcome:'FINAL_RECORDED',nextStage:'FINAL'} as const;
    return saved.next_stage==='DETAIL'&&saved.first_item_id===ordered[0]&&operation&&lease
      ? {outcome:'ADMITTED',stage:'DETAIL',itemId:saved.first_item_id,operationToken:operation,leaseToken:lease} as const : unverified;
  } catch {
    return unverified;
  }
}
