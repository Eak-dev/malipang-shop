import { isPilotJobId, pilotUuid } from '../admin/serial-pilot-identity';
import { sha256Hex } from '../shared/ids';
import type { Env, SheetsSyncJob } from '../types';
import { batchUpdateSpreadsheetWithReply } from './client';
import { assertContinuousDailyActivated } from './continuous-daily-route';
import { dailyPayloadDigest, dailySnapshotDigest } from './continuous-daily-write-evidence';
import { createGoogleOAuthLease } from './google-auth';
import { InvocationBindingBudget } from './invocation-binding-budget';
import { captureReleaseBAdoptionProfile } from './release-b-adoption';
import { protectedBDailySpend } from './release-b-daily-proof';
import { bindReleaseBLeaseScope } from './release-b-queue';
import { verifyReleaseCExecutionEvidence, type ReleaseCExecutionEvidence } from './release-c-execution-evidence';
import { ReviewRequestBudget } from './review-request-budget';
import { planScopedDailyInsert, scopedDailyPreimageReader, type ScopedDailyPreimageScope } from './scoped-daily-provider';
import { readHistoricalExpenseItemIds, readReleaseCDailySource } from './stable-expense-source';

type CDailyEnv=Env&{ ISSUE348_ROUND_C_DAILY_ENABLED?:string };
export type ReleaseCDailySelection={
  roundId:string;cJobId:string;adoptionDigest:string;leaseToken:string;grantDigest:string;externalFenceDigest:string;
};
type Selection=ReleaseCDailySelection;
type Scope=ReleaseCExecutionEvidence&Pick<ScopedDailyPreimageScope,'posting_month'|'notice_sheet_id'|'notice_sheet_name'|
  'daily_sheet_id'|'daily_sheet_name'|'raw_sheet_id'|'raw_sheet_name'|'detail_sheet_id'|'detail_sheet_name'>;

const reconcile={outcome:'RECONCILE'} as const;
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const digest=/^[a-f0-9]{64}$/;
const integrity='EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_integrity)';
const authority=`FROM serial_pilot_release_c_daily_authority a WHERE a.spreadsheet_id=? AND a.daily_worker=?
  AND a.daily_writer=? AND a.c_expense_id=? AND a.c_trace_id=? AND a.notice_sheet_name=?
  AND a.daily_sheet_id=? AND a.daily_sheet_name=? AND a.raw_sheet_id=? AND a.raw_sheet_name=?
  AND a.detail_sheet_id=? AND a.detail_sheet_name=? AND a.round_id=? AND a.c_job_id=? AND a.adoption_digest=?
  AND a.lease_token=? AND a.daily_grant_digest=? AND a.daily_fence=? AND ${integrity}`;
const witness=`AND a.c_claim_token=? AND a.c_source_revision=? AND a.c_source_digest=? AND a.pause_digest=?
  AND a.c_pause_stamp=? AND a.notice_style_digest=? AND a.origin_notice_identity=?
  AND a.pacing_admitted_ms=? AND a.pacing_total_admissions=?`;
const fresh='NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_preparations d WHERE d.round_id=a.round_id)';
const originalLineage=`SELECT 1 FROM serial_pilot_release_c_after_b_adoptions adoption
  JOIN serial_pilot_release_c_after_b_adoption_grants grant ON grant.grant_digest=adoption.grant_digest
    AND grant.round_id=adoption.round_id AND grant.external_fence_digest=?
  WHERE adoption.round_id=? AND adoption.c_job_id=? AND adoption.adoption_digest=? AND adoption.lease_token=?
    AND (adoption.park_bridge_digest IS NOT NULL OR EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_dispatches b
      WHERE b.round_id=adoption.round_id AND ${protectedBDailySpend}))`;
const requireOriginalLineage=`SELECT CASE WHEN EXISTS(${originalLineage})
  THEN 1 ELSE json_extract('invalid-json','$') END AS ok`;
const insertPreparation=`INSERT INTO serial_pilot_release_c_daily_preparations
  (round_id,grant_digest,prepare_token,adoption_digest,lease_token,c_claim_token,c_source_revision,c_source_digest,marker,target_row,
   before_rows,before_columns,blank_tail,before_digest,payload_digest,request_body,request_digest,prepared_at)`;
const unsent='NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_dispatches d WHERE d.round_id=a.round_id)';
const prepared=`EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_retained d WHERE d.round_id=a.round_id
  AND d.adoption_digest=a.adoption_digest AND d.lease_token=a.lease_token AND d.daily_grant_digest=a.daily_grant_digest
  AND d.prepare_token=? AND d.request_digest=? AND d.journal_state='IN_FLIGHT' AND d.journal_updated_at=d.prepared_at)`;
const sent=`EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_dispatches s
  JOIN serial_pilot_release_c_daily_preparations d ON d.round_id=s.round_id AND d.prepare_token=s.prepare_token AND d.request_digest=s.request_digest
  WHERE d.round_id=a.round_id AND d.adoption_digest=a.adoption_digest AND d.lease_token=a.lease_token
    AND d.grant_digest=a.daily_grant_digest AND s.prepare_token=? AND s.request_digest=? AND s.dispatch_token=?
    AND EXISTS(SELECT 1 FROM stable_projection_writes j WHERE j.spreadsheet_id=a.spreadsheet_id AND j.entity_type='EXPENSE'
      AND j.entity_id=a.c_expense_id AND j.projection='DAILY' AND j.sheet_id=a.daily_sheet_id AND j.sheet_name=a.daily_sheet_name
      AND j.source_version=1 AND j.source_digest=a.c_source_digest AND j.operation_token=a.c_claim_token
      AND j.state='IN_FLIGHT' AND j.updated_at=d.prepared_at))`;

function selectionKey(request:Selection) {
  const {roundId,cJobId,adoptionDigest,leaseToken,grantDigest,externalFenceDigest}=request;
  if(![roundId,leaseToken].every(value=>pilotUuid.test(value))||!isPilotJobId(cJobId,false)||
    ![adoptionDigest,grantDigest,externalFenceDigest].every(value=>digest.test(value))) return null;
  return [roundId,cJobId,adoptionDigest,leaseToken,grantDigest,externalFenceDigest] as const;
}

/** Digest used by the later read-only observer to reconstruct the original canonical POST. */
export function releaseCDailyRequestDigest(book:string,request:Selection,scope:Pick<Scope,'c_claim_token'|'c_source_revision'|
  'c_source_digest'|'pause_digest'|'pacing_admitted_ms'|'pacing_total_admissions'>,body:string) {
  return sha256Hex(new TextEncoder().encode(JSON.stringify(['MP348_RELEASE_C_DAILY_POST_V1',book,request.roundId,request.cJobId,
    request.adoptionDigest,request.leaseToken,request.grantDigest,request.externalFenceDigest,scope.c_claim_token,
    scope.c_source_revision,scope.c_source_digest,scope.pause_digest,scope.pacing_admitted_ms,scope.pacing_total_admissions,
    ':batchUpdate',body])).buffer);
}

/** Only the invocation that receives its own PREPARED and spend replies can
 * proceed. Any outcome leaves the original C claim for independent observation. */
export async function dispatchReleaseCDaily(env:CDailyEnv,job:SheetsSyncJob,selection:Selection) {
  try {
    const request={...selection},key=selectionKey(request),version=env.CF_VERSION_METADATA?.id;
    if(!key||!version||!pilotUuid.test(version)||job.kind!=='SHEETS_SYNC')return reconcile;
    const profile=captureReleaseBAdoptionProfile(env);
    if(!profile||env.ISSUE348_ROUND_C_DAILY_ENABLED!=='true')return reconcile;
    const bound=await bindReleaseBLeaseScope(env,job);
    if(!bound)return reconcile;
    const writer=bound.args[2];
    if(typeof writer!=='string')return reconcile;
    const stable=()=>bound.stable()&&profile()&&env.CF_VERSION_METADATA?.id===version&&env.ISSUE348_ROUND_C_DAILY_ENABLED==='true';
    const sheets={...env,DB:new InvocationBindingBudget({d1:50,queue:1}).wrapD1(bound.db)};
    const {DB:db,GOOGLE_SPREADSHEET_ID:book}=sheets;
    const pins=[...bound.args,...key];
    const p=await db.prepare(`SELECT a.* ${authority} AND ${fresh}`).bind(...pins).first<Scope>();
    if(!p||!stable()||!/^[A-Za-z0-9_-]{1,256}$/.test(book))return reconcile;
    const production=env.APP_ENV==='production'||env.RUNTIME_MODE==='production';
    const lineageArgs=[request.externalFenceDigest,request.roundId,request.cJobId,request.adoptionDigest,request.leaseToken];
    const stillProtected=async()=>!production||(await db.prepare(originalLineage).bind(...lineageArgs).first())!==null;
    if(!await stillProtected()||!stable())return reconcile;
    const grant=production?await db.prepare(`SELECT expires_at FROM serial_pilot_release_c_daily_grants
      WHERE grant_digest=? AND round_id=? AND adoption_digest=? AND lease_token=? AND revoked_at IS NULL`)
      .bind(request.grantDigest,request.roundId,request.adoptionDigest,request.leaseToken).first<{expires_at:string}>():null;
    const deadline=grant?Math.min(Date.parse(grant.expires_at),Date.parse(p.lease_until)):NaN;
    const active=()=>{
      const clock=Date.now();
      return stable()&&(!production||(clock<deadline&&new Date(clock+7*60*60*1000).toISOString().slice(0,7)===p.posting_month));
    };
    if(!active())return reconcile;
    const target=await assertContinuousDailyActivated(sheets);
    if(target?.sheetId!==p.daily_sheet_id||target.sheet!==p.daily_sheet_name||p.notice_sheet_name!=='รายวัน'||!active())return reconcile;
    if(!await verifyReleaseCExecutionEvidence(db,book,p)||!active())return reconcile;
    const live=`${authority} ${witness}`;
    const args=[...pins,p.c_claim_token,p.c_source_revision,p.c_source_digest,p.pause_digest,p.c_pause_stamp,p.notice_style_digest,
      p.origin_notice_identity,p.pacing_admitted_ms,p.pacing_total_admissions];
    const readSource=()=>readReleaseCDailySource(sheets,job,p.c_claim_token,{...request,worker:version,writer});
    const source=await readSource();
    if(!source||source.revision!==p.c_source_revision||source.digest!==p.c_source_digest||!active())return reconcile;

    let preparedHere:{token:string;digest:string}|undefined;
    const authorizeRead=async()=>{
      if(!active())return false;
      const original=preparedHere;
      const current=await db.prepare(`SELECT 1 AS ok ${live} AND ${original?prepared:fresh} AND ${unsent}`)
        .bind(...args,...(original?[original.token,original.digest]:[])).first<{ok:number}>();
      return current?.ok===1&&original===preparedHere&&active();
    };
    const itemIds=await readHistoricalExpenseItemIds(sheets,source);
    const budget=new ReviewRequestBudget(32,'invocation'),oauth=await createGoogleOAuthLease(sheets,budget,60_000);
    const scope={...p,claim_token:p.c_claim_token,origin_notice_stamp:p.c_pause_stamp};
    const capture=scopedDailyPreimageReader(sheets,scope,source,job.entityKey,itemIds,{budget,oauth,authorizeRead,stable:active,readSource},true);
    const baseline=await capture(false);
    const marker='INSERT_'+crypto.randomUUID().replaceAll('-','');
    const plan=planScopedDailyInsert(source,scope,baseline.grid,marker);
    if(!plan||!active()||!budget.reserveMutation())return reconcile;
    try {
      const {coordinates,payload,requestBody}=plan;
      const [beforeDigest,payloadDigest,requestDigest]=await Promise.all([
        dailySnapshotDigest(baseline.grid.before,coordinates),dailyPayloadDigest(payload),releaseCDailyRequestDigest(book,request,p,requestBody),
      ]);
      const token=crypto.randomUUID(),dispatch=crypto.randomUUID();
      if(!active())return reconcile;
      const evidence=[marker,coordinates.row,coordinates.rowCount,coordinates.columnCount,Number(plan.blankTail),
        beforeDigest,payloadDigest,requestBody,requestDigest];
      const save=production
        ? db.prepare(`${insertPreparation} VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,${now}) RETURNING prepare_token`)
          .bind(request.roundId,request.grantDigest,token,request.adoptionDigest,request.leaseToken,p.c_claim_token,
            p.c_source_revision,p.c_source_digest,...evidence)
        : db.prepare(`${insertPreparation}
        SELECT a.round_id,a.daily_grant_digest,?,a.adoption_digest,a.lease_token,a.c_claim_token,a.c_source_revision,a.c_source_digest,
          ?,?,?,?,?,?,?,?,?,${now} ${live} AND ${fresh} RETURNING prepare_token`)
        .bind(token,...evidence,...args);
      const requireLineage=()=>db.prepare(requireOriginalLineage).bind(...lineageArgs);
      // Check the live witness inside the same transaction as the immutable preparation.
      const saved=production ? (await db.batch<{prepare_token:string}>([
        requireLineage(),
        db.prepare(`WITH live_witness AS MATERIALIZED (SELECT 1 ${live} AND ${fresh})
          SELECT CASE WHEN EXISTS(SELECT 1 FROM live_witness) THEN 1 ELSE json_extract('invalid-json','$') END AS ok`).bind(...args),
        save,
      ]))[2]?.results?.[0] : await save.first<{prepare_token:string}>();
      if(saved?.prepare_token!==token||!active())return reconcile;
      preparedHere={token,digest:requestDigest};
      const {requests}=JSON.parse(requestBody) as {requests:unknown[]};
      if(!Array.isArray(requests)||JSON.stringify({requests})!==requestBody||!active())return reconcile;
      // The insert guard checks current authority and exact canonical evidence
      // in this statement. The original token pins the full immutable preparation.
      const spend=db.prepare(`INSERT INTO serial_pilot_release_c_daily_dispatches
        (round_id,prepare_token,dispatch_token,request_digest,started_at)
        VALUES (?,?,?,?,${now}) RETURNING dispatch_token`)
        .bind(request.roundId,token,dispatch,requestDigest);
      await batchUpdateSpreadsheetWithReply(sheets,requests,async()=>{
        const current=await capture(true);
        if(JSON.stringify(current.legacy)!==JSON.stringify(baseline.legacy)||JSON.stringify(current.tabs)!==JSON.stringify(baseline.tabs)||
          await dailySnapshotDigest(current.grid.before,coordinates)!==beforeDigest||!active())throw Error('C_DAILY_PREIMAGE');
        oauth.tokenFor(sheets);
        const spent=production?(await db.batch<{dispatch_token:string}>([requireLineage(),spend]))[1]?.results?.[0]
          :await spend.first<{dispatch_token:string}>();
        if(spent?.dispatch_token!==dispatch||!active())throw Error('C_DAILY_SPEND');
        const liveSpend=await db.prepare(`SELECT 1 AS ok ${live} AND ${sent}`).bind(...args,token,requestDigest,dispatch).first<{ok:number}>();
        if(liveSpend?.ok!==1||!active()||!await stillProtected()||!active())throw Error('C_DAILY_SPEND');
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
